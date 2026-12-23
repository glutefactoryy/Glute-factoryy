# Endurecimiento GluteFactory — plan de activación (sin service_role)

Estado: código preparado en la rama `hardening/auth-rls-2026-12-23`
(worktree `~/workspace/glutefactory-app/repo-hardening`), build OK.
**Producción intacta**: no se ha desplegado nada ni ejecutado SQL.
Backup previo: `~/workspace/goals/app-de-glutefactory-para-clientas/hidden_files/backup-2026-12-23/`.

Rediseño 2026-12-23: **no hace falta `SUPABASE_SERVICE_ROLE_KEY` en Vercel**
(el pegado protegido de la secret key está bloqueado en los navegadores de
Muse y Pol no hace ese paso). Crear/resetear/cambiar email/borrar usuarios
Auth lo hacen funciones RPC `admin_*` en Postgres (SECURITY DEFINER, exigen
JWT de admin); las rutas `/api` reenvían el JWT del admin y RLS decide.

Reconciliado el 2026-12-23: los cambios sin commitear del repo principal ya
están en esta rama. Nota: main local va 6 commits por delante de
origin/main; esta rama parte de ese HEAD local (`582e47e`), así que al
desplegar hay que subir también esos 6 commits, no solo hardening.

## Decisiones de Pol (2026-12-23)

1. Su admin entra con **glutefactoryy@gmail.com** (ficha `admin-pol`).
2. **Alekos queda fuera** hasta que tenga email (sin usuario Auth).
3. Las **9 clientas sin email quedan fuera** por ahora (sin usuario Auth);
   Pol sigue viendo todos sus perfiles como admin. Cuando se les ponga
   email en la ficha, el reset de contraseña desde la app crea su usuario.
4. Recomendado tras activar: resetear contraseñas (han estado legibles en
   texto plano), admins primero.

## Qué cambia el código

- Login con Supabase Auth (email + contraseña, JWT con refresh). Sin sesión
  no se carga ningún dato; antes se cargaba todo con la clave pública.
- Todas las llamadas a Supabase llevan el JWT; RLS decide qué ve cada rol
  (admin todo, clienta solo lo suyo). Anon solo puede insertar en
  `access_requests` y `error_logs`.
- Bucket `checkin-photos` privado: fotos y PDFs se firman al cargar (1 h);
  las URLs públicas antiguas guardadas en BD se re-firman desde su ruta.
- Crear/resetear/borrar usuarios y cambiar emails: RPC `admin_create_person`,
  `admin_reset_password`, `admin_update_email`, `admin_delete_auth_user`
  (verifican dentro que `auth.uid()` es un admin enlazado; anon sin GRANT).
- Las rutas `/api/*` verifican el JWT contra Supabase Auth y reenvían ese
  JWT a REST/Storage; ningún secreto de Supabase en Vercel.
- Ninguna contraseña viaja ya al navegador ni se guarda en la ficha
  (tras ejecutar `02_drop_passwords.sql`).

## Orden de activación (con Pol probando en su móvil)

1. En el SQL Editor del dashboard (sesión de Pol con GitHub), ejecutar
   `00_usuarios_auth_y_rpc.sql` completo. Crea columnas `auth_user_id`,
   pone el email de Pol, crea usuarios Auth para Pol + clientas con email
   conservando su contraseña actual, y crea las RPC `admin_*`. No activa
   RLS: la app actual sigue funcionando. Revisar la verificación final:
   admins con_auth=1 (Pol), clients con_auth=11, sin_auth=9 + Alekos.
   Si algún aviso dice «no creado», parar y revisar antes de seguir.
2. Desplegar la rama a producción (merge + push, incluidos los 6 commits
   locales). Sin variables nuevas en Vercel.
3. **Pol prueba en su móvil**: entra con glutefactoryy@gmail.com y su
   contraseña de siempre, ve todas las clientas. La BD aún está abierta
   (sin RLS), así que si el login falla se revierte el despliegue y no se
   ha roto nada. Probar también crear una clienta de prueba y borrarla
   (ejercita las RPC) y resetear una contraseña.
4. Ejecutar `01_auth_rls.sql` completo en el SQL Editor (RLS en 24 tablas,
   políticas, bucket privado). Repetir las pruebas de abajo.
5. Cuando admin + una clienta reales hayan entrado bien y anon no lea
   nada, ejecutar `02_drop_passwords.sql`. A partir de aquí no hay vuelta
   al login antiguo sin restaurar backup.
6. Resetear contraseñas (decisión 4) y enviar accesos nuevos. A Alekos y a
   las 9 sin email: ponerles email en la ficha y resetear desde la app.

## Pruebas reales (paso 4, antes del 5)

- **Admin (Pol, móvil)**: entra, ve todas las clientas (también las 9 sin
  email y sus perfiles), abre un check-in con fotos (firmadas), abre un
  PDF de dieta/rutina, crea una clienta de prueba y la borra, resetea una
  contraseña, cambia un email.
- **Clienta real con email**: entra con su contraseña de siempre, ve solo
  lo suyo (dieta, rutina, reporte), sube fotos de check-in, guarda pesos
  de rutina. No ve a ninguna otra.
- **Anon** (sin sesión, con la clave publicable del JS):
  ```bash
  curl -s "https://ndaryiybcfgcqrypmpkk.supabase.co/rest/v1/clients?select=*" \
    -H "apikey: <publishable>" -H "Authorization: Bearer <publishable>"
  # Esperado: [] o 401, nunca filas. Repetir con admins y checkins.
  curl -sI "https://ndaryiybcfgcqrypmpkk.supabase.co/storage/v1/object/public/checkin-photos/<ruta-conocida>"
  # Esperado: 400/404 (bucket privado), no 200.
  # RPC admin sin sesión: debe fallar (401/403), nunca crear nada.
  curl -s -X POST "https://ndaryiybcfgcqrypmpkk.supabase.co/rest/v1/rpc/admin_reset_password" \
    -H "apikey: <publishable>" -H "Authorization: Bearer <publishable>" \
    -H "Content-Type: application/json" \
    -d '{"p_kind":"client","p_id":"x","p_password":"prueba123"}'
  ```
- **Formulario público** «Solicitar información» sin sesión: debe seguir
  pudiendo enviarse (anon insert en access_requests).

## Riesgos del enfoque RPC (asumidos y mitigados)

- Las RPC escriben directamente en `auth.users`/`auth.identities`: si
  Supabase cambia ese esquema interno, crear/resetear usuarios puede fallar
  (el login de los ya creados no se ve afectado). Mitigación: probar crear
  + resetear en el paso 3, antes de activar RLS; si falla, no se sigue.
- Una RPC SECURITY DEFINER mal guardada sería crítica: por eso cada una
  llama a `gf_require_admin()`, los helpers internos no tienen GRANT, las
  RPC solo tienen GRANT a `authenticated` y hay lista blanca de campos.
- Resetear cierra las sesiones del usuario reseteado (salvo si Pol se
  resetea a sí mismo): tendrá que volver a entrar con la nueva contraseña.

## Reversión

- Antes del paso 5: ejecutar `99_rollback.sql` (quita RLS, bucket público)
  y redesplegar el código anterior. La app vuelve a funcionar como hoy.
  Los usuarios Auth, `auth_user_id` y las RPC quedan; no estorban (las RPC
  siguen exigiendo JWT de admin).
- Después del paso 5: las contraseñas en texto plano ya no existen;
  revertir exige restaurar `admins`/`clients` desde el backup del
  2026-12-23.
