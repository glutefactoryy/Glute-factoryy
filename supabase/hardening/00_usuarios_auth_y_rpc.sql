-- GluteFactory hardening 00: usuarios Auth + RPC de administración SIN
-- service_role en Vercel (rediseño 2026-12-23: el pegado protegido de la
-- secret key a Vercel está bloqueado y Pol no hace ese paso).
--
-- Ejecutar en el SQL Editor del dashboard ANTES de desplegar el código Auth
-- y ANTES de 01_auth_rls.sql. No activa RLS ni toca el bucket: la app actual
-- sigue funcionando igual tras ejecutarlo. Idempotente en lo posible:
-- re-ejecutarlo no duplica usuarios Auth ni resetea contraseñas.
--
-- Qué hace:
--   1. Columnas auth_user_id en admins/clients (+ índices únicos).
--   2. Email de Pol: su ficha admin (id 'admin-pol') pasa a
--      glutefactoryy@gmail.com (decisión de Pol, 2026-12-23).
--   3. Crea usuarios Supabase Auth para Pol y las clientas CON email válido,
--      conservando su contraseña actual (hasheada con bcrypt/pgcrypto desde
--      la columna en texto plano; nunca se imprime ninguna contraseña).
--      Alekos y las 9 clientas sin email quedan SIN usuario Auth (decisión
--      de Pol): no podrán entrar hasta ponerles email y resetearles la
--      contraseña desde la app; Pol sigue viendo todos los perfiles.
--   4. Funciones RPC admin_* (SECURITY DEFINER) para crear/resetear/cambiar
--      email/borrar usuarios Auth desde la app con el JWT del admin, sin
--      ningún secreto en Vercel. Cada RPC exige que auth.uid() sea un admin
--      enlazado en public.admins; anon y clientas no pueden ejecutarlas
--      (sin GRANT) y aunque pudieran, la guarda interna las rechaza.

begin;

create extension if not exists pgcrypto with schema extensions;

-- ─── 1. Enlace ficha <-> usuario Auth ───────────────────────────────────────
alter table public.admins  add column if not exists auth_user_id uuid references auth.users(id) on delete set null;
alter table public.clients add column if not exists auth_user_id uuid references auth.users(id) on delete set null;
create unique index if not exists admins_auth_user_id_key  on public.admins  (auth_user_id) where auth_user_id is not null;
create unique index if not exists clients_auth_user_id_key on public.clients (auth_user_id) where auth_user_id is not null;

-- Las fichas nuevas ya no guardan contraseña en texto plano (vive hasheada en
-- Auth): password debe admitir NULL. Idempotente.
alter table public.admins  alter column password drop not null;
alter table public.clients alter column password drop not null;

-- ─── 2. Email de Pol ────────────────────────────────────────────────────────
update public.admins set email = 'glutefactoryy@gmail.com' where id = 'admin-pol';

-- ─── Helpers internos (sin GRANT a nadie: solo los usa el owner) ────────────
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins a where a.auth_user_id = auth.uid());
$$;

create or replace function public.gf_require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'solo_admin' using errcode = '42501';
  end if;
end $$;

-- Crea un usuario Auth email+contraseña confirmado, como haría la Admin API.
create or replace function public.gf_create_auth_user(p_email text, p_password text)
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid := gen_random_uuid(); v_email text := lower(trim(p_email));
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_invalido'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'password_corta'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    raise exception 'email_en_uso';
  end if;
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change_token_new,
    email_change_token_current, email_change, created_at, updated_at)
  values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated',
    'authenticated', v_email, crypt(p_password, gen_salt('bf')),
    now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
    '', '', '', '', '', now(), now());
  insert into auth.identities (
    id, user_id, identity_data, provider, provider_id,
    last_sign_in_at, created_at, updated_at)
  values (
    gen_random_uuid(), v_id,
    jsonb_build_object('sub', v_id::text, 'email', v_email,
                       'email_verified', true, 'phone_verified', false),
    'email', v_id::text, now(), now(), now());
  return v_id;
end $$;

revoke all on function public.gf_require_admin(), public.gf_create_auth_user(text, text)
  from public, anon, authenticated;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- ─── 3. Migración: crear/enlazar usuarios Auth conservando la contraseña ────
do $$
declare r record; v_auth uuid;
begin
  for r in
    select 'admins' as tbl, id, email, password from public.admins
     where auth_user_id is null
    union all
    select 'clients', id, email, password from public.clients
     where auth_user_id is null
  loop
    if lower(trim(coalesce(r.email, ''))) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise notice 'sin email valido, queda fuera: % %', r.tbl, r.id;
      continue;
    end if;
    select u.id into v_auth from auth.users u
     where lower(u.email) = lower(trim(r.email)) limit 1;
    if v_auth is null then
      if length(coalesce(r.password, '')) < 1 then
        raise notice 'sin contrasena guardada, queda fuera: % %', r.tbl, r.id;
        continue;
      end if;
      begin
        v_auth := public.gf_create_auth_user(r.email, r.password);
      exception when others then
        raise notice 'no creado (%): % %', sqlerrm, r.tbl, r.id;
        continue;
      end;
    end if;
    -- No enlazar un usuario Auth ya enlazado a otra ficha.
    if exists (select 1 from public.admins  where auth_user_id = v_auth)
       or exists (select 1 from public.clients where auth_user_id = v_auth) then
      raise notice 'email ya enlazado a otra ficha, queda fuera: % %', r.tbl, r.id;
      continue;
    end if;
    execute format('update public.%I set auth_user_id = $1 where id = $2', r.tbl)
      using v_auth, r.id;
  end loop;
end $$;

-- ─── 4. RPC de administración (solo JWT de admin) ───────────────────────────
-- Crear ficha + usuario Auth en una transacción: si la ficha falla, no queda
-- usuario Auth huérfano que pueda entrar.
create or replace function public.admin_create_person(
  p_kind text, p_person jsonb, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_table text; v_fields text[]; v_row jsonb; v_auth uuid; v_out jsonb;
  v_email text := lower(trim(coalesce(p_person->>'email', '')));
begin
  perform public.gf_require_admin();
  if p_kind = 'admin' then
    v_table := 'admins';
    v_fields := array['id','name','email','role','created_by'];
  elsif p_kind = 'client' then
    v_table := 'clients';
    v_fields := array['id','user_id','name','email','phone','age','height_cm',
      'gender','goal','personal_notes','injuries','status','start_date',
      'avatar','service_type','captador_id','entrenador_id'];
  else raise exception 'kind_invalido'; end if;
  if coalesce(p_person->>'id', '') = '' or trim(coalesce(p_person->>'name', '')) = '' then
    raise exception 'datos';
  end if;
  if exists (select 1 from public.clients where lower(email) = v_email)
     or exists (select 1 from public.admins where lower(email) = v_email) then
    raise exception 'email_en_uso';
  end if;
  v_auth := public.gf_create_auth_user(v_email, p_password);
  select coalesce(jsonb_object_agg(k, p_person->k), '{}'::jsonb) into v_row
    from unnest(v_fields) k where p_person ? k;
  -- jsonb_populate_record rellena con NULL las columnas ausentes y eso pisa
  -- los DEFAULT de la tabla: sin esto, created_at/updated_at (NOT NULL)
  -- hacían fallar la creación (visto en producción 2026-12-23).
  v_row := v_row || jsonb_build_object(
    'email', v_email, 'auth_user_id', v_auth, 'password_changed', false,
    'created_at', now(), 'updated_at', now());
  if p_kind = 'client' then
    v_row := v_row || jsonb_build_object(
      'status', coalesce(nullif(v_row->>'status', ''), 'active'),
      'service_type', coalesce(nullif(v_row->>'service_type', ''), 'full'));
  else
    v_row := v_row || jsonb_build_object(
      'role', coalesce(nullif(v_row->>'role', ''), 'admin'),
      'last_read', coalesce(v_row->'last_read', '{}'::jsonb));
  end if;
  execute format(
    'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)',
    v_table, v_table)
    using v_row;
  execute format('select to_jsonb(t) from public.%I t where t.id = $1', v_table)
    into v_out using p_person->>'id';
  return jsonb_build_object('ok', true, 'row', v_out - 'password');
end $$;

-- Resetear contraseña; si la ficha aún no tiene usuario Auth (p. ej. una de
-- las 9 sin email a la que ya se le puso email), lo crea en ese momento.
create or replace function public.admin_reset_password(
  p_kind text, p_id text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_table text; v_email text; v_auth uuid;
begin
  perform public.gf_require_admin();
  v_table := case p_kind when 'admin' then 'admins' when 'client' then 'clients' end;
  if v_table is null then raise exception 'kind_invalido'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'password_corta'; end if;
  execute format('select email, auth_user_id from public.%I where id = $1', v_table)
    into v_email, v_auth using p_id;
  if not found then raise exception 'no_existe'; end if;
  if v_auth is null then
    v_auth := public.gf_create_auth_user(v_email, p_password);
  else
    update auth.users
       set encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = now()
     where id = v_auth;
    -- Cerrar sesiones ajenas abiertas con la contraseña anterior.
    if v_auth <> auth.uid() then
      delete from auth.sessions where user_id = v_auth;
    end if;
  end if;
  execute format(
    'update public.%I set auth_user_id = $1, password_changed = false where id = $2', v_table)
    using v_auth, p_id;
  return jsonb_build_object('ok', true, 'email', lower(trim(v_email)));
end $$;

-- Cambiar email en Auth + ficha a la vez.
create or replace function public.admin_update_email(
  p_kind text, p_id text, p_email text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_table text; v_auth uuid; v_email text := lower(trim(coalesce(p_email, '')));
begin
  perform public.gf_require_admin();
  v_table := case p_kind when 'admin' then 'admins' when 'client' then 'clients' end;
  if v_table is null then raise exception 'kind_invalido'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_invalido'; end if;
  execute format('select auth_user_id from public.%I where id = $1', v_table)
    into v_auth using p_id;
  if not found then raise exception 'no_existe'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email
             and (v_auth is null or u.id <> v_auth))
     or exists (select 1 from public.clients where lower(email) = v_email
                and not (v_table = 'clients' and id = p_id))
     or exists (select 1 from public.admins where lower(email) = v_email
                and not (v_table = 'admins' and id = p_id)) then
    raise exception 'email_en_uso';
  end if;
  if v_auth is not null then
    update auth.users
       set email = v_email, email_confirmed_at = coalesce(email_confirmed_at, now()),
           updated_at = now()
     where id = v_auth;
    update auth.identities
       set identity_data = identity_data || jsonb_build_object('email', v_email),
           updated_at = now()
     where user_id = v_auth and provider = 'email';
  end if;
  execute format('update public.%I set email = $1 where id = $2', v_table)
    using v_email, p_id;
  return jsonb_build_object('ok', true, 'email', v_email);
end $$;

-- Borrar el usuario Auth (la ficha la borra la app antes; p_auth_user_id
-- cubre ese caso). Nunca a uno mismo ni un usuario enlazado a otra ficha.
create or replace function public.admin_delete_auth_user(
  p_kind text, p_id text, p_auth_user_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_table text; v_auth uuid; v_linked uuid;
begin
  perform public.gf_require_admin();
  v_table := case p_kind when 'admin' then 'admins' when 'client' then 'clients' end;
  if v_table is null then raise exception 'kind_invalido'; end if;
  execute format('select auth_user_id from public.%I where id = $1', v_table)
    into v_linked using p_id;
  v_auth := coalesce(v_linked, p_auth_user_id);
  if v_auth is null then return jsonb_build_object('ok', true); end if;
  if v_auth = auth.uid() then raise exception 'no_borrarte_a_ti'; end if;
  if v_linked is null and (
       exists (select 1 from public.admins  where auth_user_id = v_auth)
       or exists (select 1 from public.clients where auth_user_id = v_auth)) then
    raise exception 'enlazado_a_otra_ficha';
  end if;
  delete from auth.users where id = v_auth;  -- cascada: identities/sessions
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.admin_create_person(text, jsonb, text),
  public.admin_reset_password(text, text, text),
  public.admin_update_email(text, text, text),
  public.admin_delete_auth_user(text, text, uuid)
  from public, anon;
grant execute on function public.admin_create_person(text, jsonb, text),
  public.admin_reset_password(text, text, text),
  public.admin_update_email(text, text, text),
  public.admin_delete_auth_user(text, text, uuid)
  to authenticated;

commit;

-- ─── Verificación (sin contraseñas): quién puede entrar y quién queda fuera ─
select 'admins' as tabla, count(*) filter (where auth_user_id is not null) as con_auth,
       count(*) filter (where auth_user_id is null) as sin_auth
  from public.admins
union all
select 'clients', count(*) filter (where auth_user_id is not null),
       count(*) filter (where auth_user_id is null)
  from public.clients;

select 'admins' as tabla, id, name, email from public.admins where auth_user_id is null
union all
select 'clients', id, name, email from public.clients where auth_user_id is null;
