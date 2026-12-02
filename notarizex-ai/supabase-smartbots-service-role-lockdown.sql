-- SmartBots — fecha o acesso pela chave pública (anon) às tabelas do SmartBots.
--
-- Rode SOMENTE depois do deploy na Netlify em que todas as funções passaram a usar
-- SUPABASE_SERVICE_ROLE_KEY. A partir daqui, só o servidor (service role) lê e grava
-- nessas tabelas; a anon key deixa de abrir qualquer dado de cliente.
--
-- Tabelas de outros produtos no mesmo banco (nexa_*, staff_*) NÃO são alteradas.
-- Idempotente: pode ser executado mais de uma vez. Tabelas inexistentes são ignoradas.

do $$
declare
  t text;
  smartbots_tables text[] := array[
    'website_bots',
    'whatsapp_bots',
    'chat_history',
    'whatsapp_threads',
    'whatsapp_history',
    'smartbot_account_deletion_requests',
    'smartbot_admin_auth',
    'smartbot_agenda_config',
    'smartbot_appointments',
    'smartbot_automation_events',
    'smartbot_catalog_config',
    'smartbot_catalog_items',
    'smartbot_commercial_settings',
    'smartbot_connection_invites',
    'smartbot_conversations',
    'smartbot_cost_models',
    'smartbot_imported_contacts',
    'smartbot_instagram_audits',
    'smartbot_kapso_platform_events',
    'smartbot_kapso_webhook_events',
    'smartbot_knowledge',
    'smartbot_leads',
    'smartbot_messages',
    'smartbot_minisites',
    'smartbot_mobile_signups',
    'smartbot_nexoffice_bindings',
    'smartbot_profiles',
    'smartbot_prospects',
    'smartbot_provider_capacity_queue',
    'smartbot_provider_incidents',
    'smartbot_provider_settings',
    'smartbot_scheduling_bookings',
    'smartbot_scheduling_resources',
    'smartbot_scheduling_service_resources',
    'smartbot_scheduling_services',
    'smartbot_scheduling_sessions',
    'smartbot_subscriptions',
    'smartbot_usage_events',
    'smartbot_whatsapp_config',
    'smartbot_whatsapp_inbox',
    'smartbot_whatsapp_messages',
    'smartbot_whatsapp_onboarding_help'
  ];
begin
  -- Inclui também qualquer outra tabela smartbot_* criada por scripts antigos.
  smartbots_tables := array(
    select distinct x from (
      select unnest(smartbots_tables) as x
      union
      select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'smartbot\_%'
    ) s order by 1
  );

  foreach t in array smartbots_tables loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on table public.%I from anon, authenticated', t);
      execute format('grant all on table public.%I to service_role', t);
      raise notice 'protegida: %', t;
    else
      raise notice 'não existe (ignorada): %', t;
    end if;
  end loop;
end $$;

-- Conferência: deve listar as tabelas acima com rls = true e anon_* = false.
select c.relname as tabela,
       c.relrowsecurity as rls,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_le,
       has_table_privilege('anon', c.oid, 'INSERT') as anon_grava,
       has_table_privilege('anon', c.oid, 'DELETE') as anon_apaga
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind = 'r'
  and (c.relname like 'smartbot\_%' or c.relname in ('website_bots', 'whatsapp_bots', 'whatsapp_threads', 'whatsapp_history', 'chat_history'))
order by 1;
