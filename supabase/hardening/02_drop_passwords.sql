-- GluteFactory hardening 02: borrar contraseñas en texto plano.
-- Ejecutar SOLO después de verificar en real: admin entra, clienta entra,
-- anon no lee nada, y todos los que deben entrar tienen usuario Auth
-- enlazado (auth_user_id no nulo). A partir de aquí la reversión al login
-- antiguo ya no es posible sin restaurar el backup.
begin;
alter table public.admins  drop column if exists password;
alter table public.clients drop column if exists password;
-- password_changed se conserva: marca si ya personalizó su contraseña Auth.
commit;
