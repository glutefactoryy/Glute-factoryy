-- Reversión de emergencia de 01_auth_rls.sql (antes de ejecutar 02).
-- Deja la app como estaba: sin RLS y bucket público, para que el código
-- antiguo vuelva a funcionar. NO borra auth_user_id ni usuarios Auth.
-- Usar solo si la activación rompe el acceso; después hay que reintentar
-- el endurecimiento, no quedarse así (es el estado del aviso crítico).
begin;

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
    execute format('alter table public.%I disable row level security', t);
    execute format('grant all on public.%I to anon, authenticated', t);
  end loop;
end $$;

update storage.buckets set public = true where id = 'checkin-photos';

commit;
