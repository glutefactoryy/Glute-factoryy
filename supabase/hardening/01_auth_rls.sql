-- GluteFactory hardening 01: Supabase Auth link + RLS + bucket privado.
-- NO ejecutar hasta: (1) backup hecho, (2) 00_usuarios_auth_y_rpc.sql
-- ejecutado (usuarios Auth creados/enlazados + RPC admin_*), (3) código Auth
-- desplegado y Pol ha entrado en su móvil. Activar esto con el código
-- antiguo deja fuera a admins y clientas. Ver ACTIVACION.md.
-- Idempotente: se puede re-ejecutar.

begin;

-- ─── Enlace ficha <-> usuario Auth ──────────────────────────────────────────
alter table public.admins  add column if not exists auth_user_id uuid references auth.users(id) on delete set null;
alter table public.clients add column if not exists auth_user_id uuid references auth.users(id) on delete set null;
create unique index if not exists admins_auth_user_id_key  on public.admins  (auth_user_id) where auth_user_id is not null;
create unique index if not exists clients_auth_user_id_key on public.clients (auth_user_id) where auth_user_id is not null;

-- ─── Helpers (security definer: leen admins/clients saltando RLS) ───────────
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins a where a.auth_user_id = auth.uid());
$$;

create or replace function public.my_admin_id() returns text
language sql stable security definer set search_path = public as $$
  select a.id from public.admins a where a.auth_user_id = auth.uid() limit 1;
$$;

create or replace function public.my_client_id() returns text
language sql stable security definer set search_path = public as $$
  select c.id from public.clients c where c.auth_user_id = auth.uid() limit 1;
$$;

-- Avisar a todos los admins sin que la clienta pueda listar la tabla admins.
create or replace function public.notify_admins(
  p_type text, p_title text, p_body text,
  p_link_type text default null, p_link_id text default null,
  p_except_admin_id text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into public.admin_notifications (admin_id, type, title, body, link_type, link_id, read)
  select a.id, p_type, p_title, p_body, p_link_type, p_link_id, false
  from public.admins a
  where p_except_admin_id is null or a.id <> p_except_admin_id;
end $$;

revoke all on function public.is_admin(), public.my_admin_id(), public.my_client_id(), public.notify_admins(text,text,text,text,text,text) from public, anon;
grant execute on function public.is_admin(), public.my_admin_id(), public.my_client_id(), public.notify_admins(text,text,text,text,text,text) to authenticated;

-- ─── Guardas de columnas sensibles (RLS no limita columnas) ────────────────
-- Una clienta puede actualizar su ficha, pero no su email/estado/enlace Auth.
-- Admins quedan fuera de la guarda; las RPC admin_* actúan como admin.
create or replace function public.guard_clients_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.id := old.id; new.user_id := old.user_id; new.email := old.email;
    new.status := old.status; new.auth_user_id := old.auth_user_id;
    new.service_type := old.service_type; new.start_date := old.start_date;
    if to_jsonb(new) ? 'password' then
      new := jsonb_populate_record(new, jsonb_build_object(
        'password', to_jsonb(old)->'password',
        'password_changed', to_jsonb(old)->'password_changed',
        'drive_folder_id', to_jsonb(old)->'drive_folder_id',
        'drive_folder_url', to_jsonb(old)->'drive_folder_url'));
    end if;
  end if;
  return new;
end $$;

create or replace function public.guard_admins_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'not allowed';
  end if;
  -- El enlace Auth solo lo cambia un admin (directo o vía RPC admin_*,
  -- que ya exigieron JWT de admin); nadie más llega hasta aquí.
  return new;
end $$;

drop trigger if exists guard_clients_update on public.clients;
create trigger guard_clients_update before update on public.clients
  for each row execute function public.guard_clients_update();
drop trigger if exists guard_admins_update on public.admins;
create trigger guard_admins_update before update on public.admins
  for each row execute function public.guard_admins_update();

-- ─── RLS en las 24 tablas ───────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array[
    'access_requests','admin_messages','admin_notifications','admins',
    'base_diets','changelog','checkins','client_data','client_messages',
    'client_questionnaires','client_subscriptions','clients','coach_notes',
    'custom_exercises','custom_foods','diet_templates','error_logs',
    'login_attempts','payment_config','payment_history',
    'payment_notifications_sent','payment_settings','routine_templates',
    'weight_entries']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- Anon solo puede: pedir información y registrar un error de la pantalla pública.
grant insert on public.access_requests to anon;
grant insert on public.error_logs to anon;

-- ─── Políticas ──────────────────────────────────────────────────────────────
-- Macro manual por tabla: admin todo; clienta solo lo suyo.
do $$
declare
  t text;
  admin_only text[] := array[
    'admin_messages','login_attempts','payment_notifications_sent'];
  auth_read_admin_write text[] := array[
    'base_diets','changelog','custom_exercises','custom_foods',
    'diet_templates','payment_config','payment_settings','routine_templates'];
  own_all text[] := array[
    'checkins','client_messages','client_questionnaires','weight_entries'];
begin
  foreach t in array admin_only loop
    execute format('drop policy if exists %I on public.%I', t||'_admin_all', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t||'_admin_all', t);
  end loop;

  foreach t in array auth_read_admin_write loop
    execute format('drop policy if exists %I on public.%I', t||'_auth_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t||'_auth_read', t);
    execute format('drop policy if exists %I on public.%I', t||'_admin_write', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t||'_admin_write', t);
  end loop;

  foreach t in array own_all loop
    execute format('drop policy if exists %I on public.%I', t||'_admin_or_own', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin() or client_id = public.my_client_id()) with check (public.is_admin() or client_id = public.my_client_id())', t||'_admin_or_own', t);
  end loop;
end $$;

-- clients: admin todo; clienta lee y actualiza solo su ficha (guarda de columnas arriba).
drop policy if exists clients_admin_all on public.clients;
create policy clients_admin_all on public.clients for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists clients_own_read on public.clients;
create policy clients_own_read on public.clients for select to authenticated
  using (id = public.my_client_id());
drop policy if exists clients_own_update on public.clients;
create policy clients_own_update on public.clients for update to authenticated
  using (id = public.my_client_id()) with check (id = public.my_client_id());

-- admins: admin todo; nadie más (la clienta avisa vía notify_admins()).
drop policy if exists admins_admin_all on public.admins;
create policy admins_admin_all on public.admins for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- admin_notifications: admin lee/actualiza las suyas; insertar, vía RPC o admin.
drop policy if exists admin_notifications_admin_all on public.admin_notifications;
create policy admin_notifications_admin_all on public.admin_notifications for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- client_data / suscripciones / pagos: clienta solo lee lo suyo, escribe admin.
drop policy if exists client_data_read on public.client_data;
create policy client_data_read on public.client_data for select to authenticated
  using (public.is_admin() or client_id = public.my_client_id());
drop policy if exists client_data_admin_write on public.client_data;
create policy client_data_admin_write on public.client_data for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists client_subscriptions_read on public.client_subscriptions;
create policy client_subscriptions_read on public.client_subscriptions for select to authenticated
  using (public.is_admin() or client_id = public.my_client_id());
drop policy if exists client_subscriptions_admin_write on public.client_subscriptions;
create policy client_subscriptions_admin_write on public.client_subscriptions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists payment_history_read on public.payment_history;
create policy payment_history_read on public.payment_history for select to authenticated
  using (public.is_admin() or client_id = public.my_client_id());
drop policy if exists payment_history_admin_write on public.payment_history;
create policy payment_history_admin_write on public.payment_history for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- coach_notes: clienta lee lo suyo; solo escribe sus pesos de rutina y la
-- estructura leída de su PDF (no puede falsificar notas del entrenador).
drop policy if exists coach_notes_read on public.coach_notes;
create policy coach_notes_read on public.coach_notes for select to authenticated
  using (public.is_admin() or client_id = public.my_client_id());
drop policy if exists coach_notes_admin_write on public.coach_notes;
create policy coach_notes_admin_write on public.coach_notes for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists coach_notes_own_routine_write on public.coach_notes;
create policy coach_notes_own_routine_write on public.coach_notes for all to authenticated
  using (client_id = public.my_client_id() and type in ('exercise_weight','routine_structure'))
  with check (client_id = public.my_client_id() and type in ('exercise_weight','routine_structure'));

-- access_requests: formulario público (anon insert), resto admin.
drop policy if exists access_requests_anon_insert on public.access_requests;
create policy access_requests_anon_insert on public.access_requests for insert to anon, authenticated
  with check (true);
drop policy if exists access_requests_admin_all on public.access_requests;
create policy access_requests_admin_all on public.access_requests for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- error_logs: insertar desde pantalla pública o sesión; leer/gestionar, admin.
drop policy if exists error_logs_insert on public.error_logs;
create policy error_logs_insert on public.error_logs for insert to anon, authenticated
  with check (true);
drop policy if exists error_logs_admin_all on public.error_logs;
create policy error_logs_admin_all on public.error_logs for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ─── Bucket privado + políticas por carpeta ─────────────────────────────────
-- Rutas: <clientId>/semana-...jpg, dietas/<clientId>/..., rutinas/<clientId>/...
update storage.buckets set public = false where id = 'checkin-photos';

create or replace function public.storage_client_id(object_name text) returns text
language sql immutable as $$
  select case
    when (storage.foldername(object_name))[1] in ('dietas','rutinas')
      then (storage.foldername(object_name))[2]
    else (storage.foldername(object_name))[1]
  end;
$$;
revoke all on function public.storage_client_id(text) from public, anon;
grant execute on function public.storage_client_id(text) to authenticated;

drop policy if exists checkin_photos_admin_all on storage.objects;
create policy checkin_photos_admin_all on storage.objects for all to authenticated
  using (bucket_id = 'checkin-photos' and public.is_admin())
  with check (bucket_id = 'checkin-photos' and public.is_admin());

drop policy if exists checkin_photos_own on storage.objects;
create policy checkin_photos_own on storage.objects for all to authenticated
  using (bucket_id = 'checkin-photos'
         and public.storage_client_id(name) = public.my_client_id())
  with check (bucket_id = 'checkin-photos'
         and public.storage_client_id(name) = public.my_client_id());

commit;
