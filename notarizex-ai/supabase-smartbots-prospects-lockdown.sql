-- SmartBots — fecha o acesso anônimo às tabelas de prospecção.
-- Rode DEPOIS do deploy que faz prospects-list, apify-import-prospects e
-- crm-smartbots-summary usarem a SUPABASE_SERVICE_ROLE_KEY.
-- Antes, estas tabelas estavam com RLS desligado e "grant all" para anon:
-- qualquer pessoa com a anon key podia ler, alterar ou apagar os leads.

alter table public.smartbot_prospects enable row level security;
alter table public.smartbot_instagram_audits enable row level security;

revoke all on table public.smartbot_prospects from anon, authenticated;
revoke all on table public.smartbot_instagram_audits from anon, authenticated;

grant all on table public.smartbot_prospects to service_role;
grant all on table public.smartbot_instagram_audits to service_role;
