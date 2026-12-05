-- SmartBots: responder áudio com áudio no WhatsApp (opcional por bot).
-- Rodar no Supabase do SmartBots ANTES do deploy que salva voice_replies.
alter table public.smartbot_whatsapp_config
  add column if not exists voice_replies boolean not null default false;

comment on column public.smartbot_whatsapp_config.voice_replies is
  'Quando o cliente manda áudio, o bot também responde com nota de voz (o texto é sempre enviado).';
