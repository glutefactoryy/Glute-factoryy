-- GluteFactory hardening 00b: corrección de admin_create_person
-- (fallo real 2026-12-23: Pol no pudo crear a una clienta,
-- «No se pudo crear a la clienta»).
--
-- Causa: jsonb_populate_record rellena con NULL las columnas ausentes del
-- jsonb y el insert select * pisa los DEFAULT de la tabla; created_at y
-- updated_at son NOT NULL, así que la ficha fallaba y la transacción
-- revertía también el usuario Auth. Además se asegura que password admita
-- NULL (las fichas nuevas no guardan contraseña en texto plano).
--
-- Ejecutar en el SQL Editor del dashboard. Idempotente. No activa RLS ni
-- borra contraseñas.

begin;

alter table public.admins  alter column password drop not null;
alter table public.clients alter column password drop not null;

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

revoke all on function public.admin_create_person(text, jsonb, text)
  from public, anon;
grant execute on function public.admin_create_person(text, jsonb, text)
  to authenticated;

commit;
