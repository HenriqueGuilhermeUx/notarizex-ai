const crypto=require('crypto');
const fetch=require('node-fetch');
const {WhatsAppClient}=require('@kapso/whatsapp-cloud-api');
const nexaReactive=require('./lib/nexa-reactive-onboarding');
const voice=require('./lib/whatsapp-voice');
const seuDireito=require('./lib/seu-direito-whatsapp');
const kapsoAccounts=require('./lib/kapso-accounts');

const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':'*'};
function reply(c,b){return{statusCode:c,headers,body:JSON.stringify(b)}}
function clean(v){return String(v||'').trim()}
function digits(v){return clean(v).replace(/\D/g,'')}
function env(name){return process.env[name]||''}
function header(ev,name){const h=ev.headers||{};return h[name]||h[name.toLowerCase()]||h[name.toUpperCase()]||''}
function rawBuffer(ev){return ev.isBase64Encoded?Buffer.from(ev.body||'','base64'):Buffer.from(String(ev.body||''),'utf8')}
function safeEqual(a,b){if(!a||!b)return false;const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function verifyHmac(raw,signature,secret){if(!signature||!secret)return false;const expected=crypto.createHmac('sha256',secret).update(raw).digest('hex');return safeEqual(expected,signature)}
function authorized(ev,raw){return kapsoAccounts.authorizedWebhook({signature:clean(header(ev,'x-webhook-signature')),legacyToken:env('KAPSO_WEBHOOK_TOKEN'),suppliedToken:clean(ev.queryStringParameters&&ev.queryStringParameters.token)},raw)}
async function db(path,opt={}){const url=env('SUPABASE_URL'),key=env('SUPABASE_SERVICE_ROLE_KEY');if(!url||!key)throw new Error('Supabase service role nao configurado');return fetch(url+'/rest/v1/'+path,{...opt,headers:{'Content-Type':'application/json',apikey:key,Authorization:'Bearer '+key,...(opt.headers||{})}})}
async function createAudit(data){try{const r=await db('smartbot_kapso_webhook_events',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(data)});if(!r.ok)return null;const rows=await r.json();return rows[0]&&rows[0].id}catch(e){return null}}
async function updateAudit(id,status,error){if(!id)return;try{await db('smartbot_kapso_webhook_events?id=eq.'+encodeURIComponent(id),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status,error:error||null,processed_at:new Date().toISOString()})})}catch(e){}}
async function recordUsage(botId,eventType,direction,metadata={}){try{const r=await db('smartbot_usage_events',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({bot_id:botId,event_type:eventType,channel:'whatsapp',quantity:1,unit:'message',metadata:{provider:'kapso',direction,...metadata}})});if(!r.ok)console.error('smartbot usage save failed',r.status)}catch(e){console.error('smartbot usage save error',e.message)}}
async function botForPhone(phoneNumberId){if(!phoneNumberId)return null;const r=await db('smartbot_whatsapp_config?provider_phone_number_id=eq.'+encodeURIComponent(phoneNumberId)+'&provider=eq.kapso&select=*&limit=1');const a=r.ok?await r.json():[];return a[0]||null}
function textFromMessage(m){if(voice.inboundAudio(m))return '';return clean((m&&m.text&&m.text.body)||(m&&m.kapso&&m.kapso.content)||(m&&m.body)||'')}
function v2Inbound(raw){if(!raw||!raw.message||!raw.phone_number_id)return null;const m=raw.message;const direction=clean(m&&m.kapso&&m.kapso.direction);if(direction&&direction!=='inbound')return null;const conv=raw.conversation||{};return{phoneNumberId:clean(raw.phone_number_id||conv.phone_number_id),phone:digits(conv.phone_number||m.from||m.wa_id),name:clean(conv.contact_name||conv.username),text:textFromMessage(m),message:m}}
async function upsertInbox(botId,phone,name,text,intent,status='new'){const r=await db('smartbot_whatsapp_inbox?bot_id=eq.'+encodeURIComponent(botId)+'&contact_phone=eq.'+encodeURIComponent(phone)+'&limit=1');const rows=r.ok?await r.json():[];const patch={bot_id:botId,contact_phone:phone,contact_name:name||rows[0]?.contact_name||null,last_message:text,intent,status,source:'whatsapp_kapso',updated_at:new Date().toISOString()};let w;if(rows[0])w=await db('smartbot_whatsapp_inbox?id=eq.'+rows[0].id,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)});else w=await db('smartbot_whatsapp_inbox',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)});if(!w.ok)throw new Error(await w.text());return (await w.json())[0]}
async function saveInbound(botId,inbox,phone,name,text,msg,raw){const r=await db('smartbot_whatsapp_messages',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({bot_id:botId,inbox_id:inbox&&inbox.id,direction:'inbound',contact_phone:phone,contact_name:name,message:text,provider:'kapso',provider_message_id:clean(msg&&msg.id)||null,payload:raw,delivery_status:'received',status_updated_at:new Date().toISOString()})});if(!r.ok)throw new Error(await r.text())}
async function callBrain(botId,phone,name,text){try{const r=await fetch((env('URL')||'https://smartbots.club')+'/.netlify/functions/smartbot-conversation-router',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({botId,visitorId:'wa_'+phone,channel:'whatsapp',contactPhone:phone,contactName:name||null,message:text})});const j=await r.json().catch(()=>({success:false}));if(!r.ok)return{success:false,error:j.error||('brain http '+r.status)};return j}catch(e){return{success:false,error:e.message}}}
// Segunda conta Kapso: o bot do Seu Direito responde com a chave da
// conta dele (KAPSO_API_KEY_SEU_DIREITO); sem ela, sem cliente e sem
// envio (falha fechada). Outros bots seguem na KAPSO_API_KEY atual.
function kapsoClient(botId){const apiKey=kapsoAccounts.kapsoApiKeyForBot(botId);return apiKey?new WhatsAppClient({baseUrl:'https://api.kapso.ai/meta/whatsapp',kapsoApiKey:apiKey}):null}
async function sendReply(phoneNumberId,to,body,botId){const client=kapsoClient(botId);if(!client||!phoneNumberId||!body)return null;return client.messages.sendText({phoneNumberId,to,body})}
async function getNexaInbox(botId,phone) {
  const r=await db('smartbot_whatsapp_inbox?bot_id=eq.'+encodeURIComponent(botId)+
    '&contact_phone=eq.'+encodeURIComponent(phone)+'&select=id,status&limit=1');
  if(!r.ok)throw new Error('Nexa inbox indisponivel');
  return (await r.json())[0]||null;
}

/**
 * Persist opt-out independently of inbox.status, lead scoring, and message history.
 * Service-role only table. Idempotent across duplicate provider webhooks.
 */
async function recordNexaOptOut(botId,phone,providerMessageId) {
  if (!nexaReactive.isNexa(botId) || !/^\d{8,20}$/.test(phone) || !providerMessageId)
    throw new Error('Nexa opt-out identifiers invalid');
  const response=await db('nexa_whatsapp_suppression?on_conflict=bot_id,contact_phone',{
    method:'POST',
    headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},
    body:JSON.stringify({
      bot_id:botId,contact_phone:phone,
      source:'whatsapp_inbound_stop',
      provider_message_id:providerMessageId
    })
  });
  if(!response.ok) {
    // Do not claim opt-out was saved when the database did not acknowledge it.
    throw new Error('Nexa opt-out persistence unavailable');
  }
}

async function nexMsgProcessed(botId,providerMessageId) {
  if(!providerMessageId)return null;
  const r=await db('smartbot_whatsapp_messages?bot_id=eq.'+encodeURIComponent(botId)+
    '&provider=eq.kapso&direction=eq.inbound&provider_message_id=eq.'+
    encodeURIComponent(providerMessageId)+'&select=id&limit=1');
  if(!r.ok)throw new Error('Nexa webhook dedupe indisponivel');
  return Boolean((await r.json())[0]);
}

async function lastNexaOutbound(botId,phone) {
  const r=await db('smartbot_whatsapp_messages?bot_id=eq.'+encodeURIComponent(botId)+
    '&contact_phone=eq.'+encodeURIComponent(phone)+
    '&direction=eq.outbound&select=message&order=created_at.desc&limit=1');
  if(!r.ok)throw new Error('Nexa menu history indisponivel');
  return (await r.json())[0]?.message||'';
}

// Helpers genéricos (os da Nexa não foram tocados): inbox e última mensagem
// enviada de qualquer bot, usados pelo Seu Direito.
async function getInbox(botId,phone) {
  const r=await db('smartbot_whatsapp_inbox?bot_id=eq.'+encodeURIComponent(botId)+
    '&contact_phone=eq.'+encodeURIComponent(phone)+'&select=id,status&limit=1');
  if(!r.ok)throw new Error('Seu Direito inbox indisponivel');
  return (await r.json())[0]||null;
}

// Dedupe do Seu Direito (mesmo desenho da Nexa em nexMsgProcessed): a
// mensagem inbound já gravada em smartbot_whatsapp_messages com o
// provider_message_id é o registro de "já processada" (saveInbound grava
// esse id). Reentrega do webhook com o mesmo id não processa de novo —
// sem isso, cada reentrega consumiria outra pergunta do limite diário.
async function seuDireitoMsgProcessed(botId,providerMessageId) {
  if(!providerMessageId)return null;
  const r=await db('smartbot_whatsapp_messages?bot_id=eq.'+encodeURIComponent(botId)+
    '&provider=eq.kapso&direction=eq.inbound&provider_message_id=eq.'+
    encodeURIComponent(providerMessageId)+'&select=id&limit=1');
  if(!r.ok)throw new Error('Seu Direito webhook dedupe indisponivel');
  return Boolean((await r.json())[0]);
}

async function lastOutbound(botId,phone) {
  const r=await db('smartbot_whatsapp_messages?bot_id=eq.'+encodeURIComponent(botId)+
    '&contact_phone=eq.'+encodeURIComponent(phone)+
    '&direction=eq.outbound&select=message&order=created_at.desc&limit=1');
  if(!r.ok)throw new Error('Seu Direito menu history indisponivel');
  return (await r.json())[0]?.message||'';
}

async function handleInbound(item,raw) {
  if(!item||!item.phoneNumberId||!item.phone)
    return {handled:false,reason:'missing inbound fields'};
  const audioIn=voice.inboundAudio(item.message);
  if(!item.text&&!audioIn)
    return {handled:false,reason:'missing inbound fields'};
  const cfg=await botForPhone(item.phoneNumberId);
  if(!cfg||!cfg.bot_id)
    return {handled:false,reason:'numero Kapso nao associado a bot SmartBots'};

  // Seu Direito: dedupe por provider_message_id ANTES de qualquer efeito
  // (transcrição de áudio, chamada à function que consome o limite diário,
  // gravação e resposta). Sem id não dá para deduplicar: falha fechada,
  // mesmo padrão da Nexa. Reentrega do mesmo id é ignorada.
  const isSeuDireito=seuDireito.isSeuDireito(cfg.bot_id);
  if(isSeuDireito) {
    const providerId=clean(item.message&&item.message.id);
    if(!providerId)return {handled:false,reason:'seu_direito_provider_message_id_missing'};
    if(await seuDireitoMsgProcessed(cfg.bot_id,providerId))
      return {handled:true,reason:'duplicate_ignored',inboundDuplicate:true};
  }

  // Áudio: entende pela transcrição (Kapso ou OpenAI) e segue o fluxo normal de texto.
  let fromAudio=false;
  if(audioIn) {
    const heard=await voice.resolveInboundText(item.message,'',{
      client:kapsoClient(cfg.bot_id),phoneNumberId:item.phoneNumberId,
      apiKey:kapsoAccounts.kapsoApiKeyForBot(cfg.bot_id),openAiApiKey:env('OPENAI_API_KEY')
    });
    fromAudio=true;
    await recordUsage(cfg.bot_id,'whatsapp_audio_received','inbound',
      {providerMessageId:clean(item.message&&item.message.id)||null,transcript:heard.source});
    if(!heard.text) {
      const inbox=await upsertInbox(cfg.bot_id,item.phone,item.name,'[áudio não compreendido]','duvida','new');
      await saveInbound(cfg.bot_id,inbox,item.phone,item.name,'[áudio não compreendido]',item.message,{removed_audio_payload:true});
      if(cfg.auto_reply===true) await sendReply(item.phoneNumberId,item.phone,voice.AUDIO_NOT_UNDERSTOOD,cfg.bot_id).catch(()=>null);
      return {handled:true,inboxId:inbox.id,reason:'audio_not_understood',audioSource:heard.source};
    }
    item={...item,text:heard.text};
  }

  const isNexa=nexaReactive.isNexa(cfg.bot_id);
  let plan=null;
  let originalInbox=null;
  let seuDireitoInbox=null;
  if(isNexa) {
    const providerId=clean(item.message&&item.message.id);
    if(!providerId)return {handled:false,reason:'nexa_provider_message_id_missing'};
    if(await nexMsgProcessed(cfg.bot_id,providerId))
      return {handled:true,reason:'duplicate_ignored',inboundDuplicate:true};
    originalInbox=await getNexaInbox(cfg.bot_id,item.phone);
    const numericChoice=/^[1-6]$/.test(item.text.trim());
    const latest=numericChoice
      ? await lastNexaOutbound(cfg.bot_id,item.phone) : '';
    plan=nexaReactive.resolveReactiveTurn({
      botId:cfg.bot_id,message:item.text,
      hasExistingInbox:Boolean(originalInbox),
      latestOutbound:latest,
      humanPending:originalInbox?.status==='human_needed'
    });
    // Must be durable before acknowledging SAIR / STOP to the customer.
    if(plan?.reason==='whatsapp_opt_out') {
      await recordNexaOptOut(cfg.bot_id,item.phone,providerId);
    }
  }

  // Seu Direito by NexJud: intercepta após o bloco Nexa, antes do cérebro
  // comercial (mesmo padrão da Nexa). O bot do NexJud nunca recebe
  // resposta comercial genérica.
  if(isSeuDireito) {
    seuDireitoInbox=await getInbox(cfg.bot_id,item.phone);
    const latest=await lastOutbound(cfg.bot_id,item.phone);
    plan=await seuDireito.resolveSeuDireitoTurn({
      botId:cfg.bot_id,message:item.text,phone:item.phone,name:item.name,
      latestOutbound:latest,
      humanPending:seuDireitoInbox?.status==='human_needed'
    });
  }

  // O bot Seu Direito nunca cai no cérebro comercial: sem plano, falha
  // fechada com a mensagem de indisponibilidade (não inventa resposta).
  const brain=plan
    ? {success:true,reply:plan.reply,intent:plan.intent,
       handoffRequested:Boolean(plan.handoffRequested),pipelineStatus:null}
    : isSeuDireito
      ? {success:true,reply:seuDireito.UNAVAILABLE,intent:'duvida',
         handoffRequested:false,pipelineStatus:null}
      : await callBrain(cfg.bot_id,item.phone,item.name,item.text);
  const intent=clean(brain.intent)||'duvida';
  const inboxStatus=brain.handoffRequested?'human_needed'
    :(brain.pipelineStatus==='pronto_para_contato'?'commercial_ready':'new');
  // Redact identifiers BEFORE either the inbox preview or message history
  // is written. The generic AI is bypassed for these sensitive messages.
  const safeInbound=(isNexa&&plan?.reason==='unsafe_identifier')
    ?'[identificador pessoal omitido]'
    :(isSeuDireito&&plan?.redactInbound)
      ?(plan.redactText||'[conteúdo omitido]')
      :(fromAudio?'[áudio] ':'')+item.text;
  const safeRaw=((isNexa&&plan?.reason==='unsafe_identifier')||(isSeuDireito&&plan?.redactInbound))
    ?{removed_sensitive_payload:true,providerMessageId:clean(item.message&&item.message.id)}
    :raw;
  const inbox=await upsertInbox(cfg.bot_id,item.phone,item.name,safeInbound,intent,inboxStatus);
  await saveInbound(cfg.bot_id,inbox,item.phone,item.name,safeInbound,item.message,safeRaw);
  await recordUsage(cfg.bot_id,'whatsapp_message_received','inbound',
    {providerMessageId:clean(item.message&&item.message.id)||null,intent});
  // Privacy-safe operational funnel. A webhook HTTP 200 is not evidence
  // of a delivered answer, a resolved case, or a completed human handoff.
  // Observabilidade do piloto Seu Direito (meta: 100 perguntas).
  if (isSeuDireito) await recordUsage(cfg.bot_id,'seu_direito_routed','inbound',{
    reason:plan?.reason||'general_ai',
    humanHandoffRequested:Boolean(brain.handoffRequested),
    aiResponseAvailable:Boolean(brain.success&&brain.reply),
    humanPendingBefore:Boolean(seuDireitoInbox?.status==='human_needed'),
  });
  if (isNexa) await recordUsage(cfg.bot_id,'nexa_support_routed','inbound',{
    reason:plan?.reason||'general_ai',
    humanHandoffRequested:Boolean(brain.handoffRequested),
    aiResponseAvailable:Boolean(brain.success&&brain.reply),
    humanPendingBefore:Boolean(originalInbox?.status==='human_needed'),
  });
  if(cfg.auto_reply===true&&brain.success&&brain.reply) {
    const sent=await sendReply(item.phoneNumberId,item.phone,brain.reply,cfg.bot_id);
    const providerMessageId=clean(sent&&sent.messages&&sent.messages[0]&&sent.messages[0].id)||null;
    await db('smartbot_whatsapp_messages',{
      method:'POST',headers:{Prefer:'return=minimal'},
      body:JSON.stringify({
        bot_id:cfg.bot_id,inbox_id:inbox.id,direction:'outbound',
        contact_phone:item.phone,contact_name:item.name,message:brain.reply,
        provider:'kapso',provider_message_id:providerMessageId,
        payload:sent,delivery_status:providerMessageId?'sent':'submitted',
        status_updated_at:new Date().toISOString()
      })
    }).catch(()=>null);
    // Distinguish provider-accepted messages from unconfirmed submissions.
    // Never count a missing provider ID as a successful outbound delivery.
    if(providerMessageId) {
      await recordUsage(cfg.bot_id,'whatsapp_message_sent','outbound',{providerMessageId,intent});
    } else if(isNexa) {
      await recordUsage(cfg.bot_id,'nexa_support_reply_unconfirmed','outbound',{reason:plan?.reason||'general_ai'});
    }
    // Cliente falou por áudio: responde também em áudio (o texto acima continua valendo).
    const sensitive=isNexa&&['unsafe_identifier','whatsapp_opt_out'].includes(plan?.reason);
    // Resposta em voz desligada para o Seu Direito: as respostas são
    // longas e têm links que precisam ficar legíveis; o texto continua
    // sendo enviado sempre.
    if(providerMessageId&&!sensitive&&!isSeuDireito&&voice.shouldReplyWithVoice({cfg,fromAudio,reply:brain.reply})) {
      try {
        const voiceSent=await voice.sendVoiceNote({client:kapsoClient(cfg.bot_id),phoneNumberId:item.phoneNumberId,to:item.phone,text:brain.reply});
        const voiceId=clean(voiceSent&&voiceSent.messages&&voiceSent.messages[0]&&voiceSent.messages[0].id)||null;
        if(voiceId) await recordUsage(cfg.bot_id,'whatsapp_voice_reply_sent','outbound',{providerMessageId:voiceId,intent});
      } catch(e) {
        await recordUsage(cfg.bot_id,'whatsapp_voice_reply_failed','outbound',{error:String(e.message||e).slice(0,120)});
      }
    }
  }
  return {
    handled:true,inboxId:inbox.id,intent,leadId:brain.leadId||null,
    pipelineStatus:brain.pipelineStatus||null,
    handoffRequested:!!brain.handoffRequested,
    brainSuccess:!!brain.success,brainError:brain.error||null,
    nexReactiveReason:plan?.reason||null,
    seuDireitoReason:isSeuDireito?(plan?.reason||null):null,
    fromAudio
  };
}
async function handleStatus(eventName,payload){const msg=payload&&payload.message||{};const providerMessageId=clean(msg.id);if(!providerMessageId)return{handled:false,reason:'status without message id'};const cfg=await botForPhone(clean(payload&&payload.phone_number_id));if(!cfg)return{handled:false,reason:'numero Kapso nao associado a bot SmartBots'};const status=clean(msg&&msg.kapso&&msg.kapso.status)||eventName.replace('whatsapp.message.','');const r=await db('smartbot_whatsapp_messages?provider=eq.kapso&provider_message_id=eq.'+encodeURIComponent(providerMessageId),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({delivery_status:status,status_updated_at:new Date().toISOString(),status_payload:payload})});const rows=r.ok?await r.json():[];return{handled:true,botId:cfg.bot_id,status,matched:rows.length>0,providerMessageId}}
exports.handler=async(ev)=>{if(ev.httpMethod!=='POST')return reply(200,{success:true});const rawBuf=rawBuffer(ev);if(!authorized(ev,rawBuf))return reply(401,{success:false,error:'Webhook nao autorizado'});const eventName=clean(header(ev,'x-webhook-event'));const idem=clean(header(ev,'x-idempotency-key'));let raw;try{raw=JSON.parse(rawBuf.toString('utf8')||'{}')}catch(e){return reply(400,{success:false,error:'JSON invalido'})}const isBatch=(String(header(ev,'x-webhook-batch')).toLowerCase()==='true'||raw.batch===true);const payloads=isBatch&&Array.isArray(raw.data)?raw.data:[raw];const preAudit=[];for(const payload of payloads){preAudit.push(await createAudit({event_name:eventName||null,idempotency_key:idem||null,is_batch:isBatch,phone_number_id:clean(payload&&payload.phone_number_id)||null,status:'received',payload}))}let handled=0;const results=[];for(let i=0;i<payloads.length;i++){const payload=payloads[i],auditId=preAudit[i];try{let r;if(eventName==='whatsapp.message.received'||(!eventName&&payload&&payload.message)){const item=v2Inbound(payload);if(!item)r={handled:false,reason:'not inbound message'};else r=await handleInbound(item,payload)}else if(['whatsapp.message.sent','whatsapp.message.delivered','whatsapp.message.read','whatsapp.message.failed'].includes(eventName)){r=await handleStatus(eventName,payload)}else r={handled:false,reason:'event ignored'};if(r.handled)handled++;await updateAudit(auditId,r.handled?'processed':'ignored',r.reason||r.brainError||null);results.push(r)}catch(e){await updateAudit(auditId,'error',e.message);results.push({handled:false,error:e.message})}}return reply(200,{success:true,handled,batch:isBatch,count:payloads.length,results})};
