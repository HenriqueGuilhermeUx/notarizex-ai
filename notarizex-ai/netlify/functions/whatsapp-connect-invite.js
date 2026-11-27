const { EMAIL_FROM } = require('./lib/email-from');
const crypto=require('crypto');
const fetch=require('node-fetch');
const whatsappConfig=require('./whatsapp-config');

const headers={'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'OPTIONS, POST'};
function reply(c,b){return{statusCode:c,headers,body:JSON.stringify(b)}}
function clean(v,max=0){const s=String(v||'').trim();return max?s.slice(0,max):s}
function hashToken(token){return crypto.createHash('sha256').update(String(token)).digest('hex')}
async function db(path,opt={}){const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;if(!url||!key)throw new Error('Supabase service role não configurado.');return fetch(url+'/rest/v1/'+path,{...opt,headers:{'Content-Type':'application/json',apikey:key,Authorization:'Bearer '+key,...(opt.headers||{})}})}
async function rows(res,label){if(!res.ok)throw new Error(label+': '+(await res.text()).slice(0,700));const raw=await res.text();return raw?JSON.parse(raw):[]}
async function resolveInvite(token){const hash=hashToken(token);const data=await rows(await db('smartbot_connection_invites?token_hash=eq.'+encodeURIComponent(hash)+'&purpose=eq.whatsapp_connect&select=*&limit=1'),'convite');const invite=data[0];if(!invite)throw new Error('Link inválido.');if(invite.revoked_at)throw new Error('Este link foi revogado.');if(new Date(invite.expires_at).getTime()<Date.now())throw new Error('Este link expirou. Solicite um novo link.');const bots=await rows(await db('website_bots?bot_id=eq.'+encodeURIComponent(invite.bot_id)+'&select=bot_id,company_name,client_token,status,owner_name,owner_email,owner_whatsapp,email&limit=1'),'SmartBot');if(!bots[0]||!bots[0].client_token)throw new Error('SmartBot indisponível.');return{invite,bot:bots[0]}}
function sanitizeConfig(c){c=c||{};return{phone:c.phone||'',businessName:c.businessName||'',autoReply:c.autoReply===true,status:c.status||'pending',connected:c.connected===true,connectionType:c.connectionType||null,messageWebhookStatus:c.messageWebhookStatus||null,lifecycleStatus:c.lifecycleStatus||null,connectedAt:c.connectedAt||null,connectionError:c.connectionError||null}}
function normalizeConnectionType(v){v=clean(v).toLowerCase();return v==='coexistence'||v==='dedicated'?v:null}
async function callConfig(bot,action,connectionType){const result=await whatsappConfig.handler({httpMethod:'POST',headers:{},body:JSON.stringify({botId:bot.bot_id,clientToken:bot.client_token,action,connectionType:normalizeConnectionType(connectionType)})});let body={};try{body=JSON.parse(result.body||'{}')}catch{}if(result.statusCode>=400||body.success===false)throw new Error(body.error||'Falha ao acessar conexão WhatsApp.');return body}
async function touch(invite,patch={}){await db('smartbot_connection_invites?id=eq.'+encodeURIComponent(invite.id),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({last_used_at:new Date().toISOString(),...patch})})}
async function restoreActiveBotAutoReply(bot,config){if(bot.status!=='active'||!config||config.connected!==true||config.autoReply===true)return config;const saved=await rows(await db('smartbot_whatsapp_config?bot_id=eq.'+encodeURIComponent(bot.bot_id),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({auto_reply:true,updated_at:new Date().toISOString()})}),'reativar atendimento automático');if(saved[0])config.autoReply=true;return config}
async function requestAssistedHelp(bot,selectedMode){
  const now=new Date().toISOString(),mode=clean(selectedMode,40)||'help';
  const existing=await rows(await db('smartbot_whatsapp_onboarding_help?bot_id=eq.'+encodeURIComponent(bot.bot_id)+'&status=in.(pending,in_progress)&select=*&order=created_at.desc&limit=1'),'pedido de ajuda');
  const payload={company_name:bot.company_name||null,contact_name:bot.owner_name||null,contact_email:bot.owner_email||bot.email||null,contact_whatsapp:bot.owner_whatsapp||null,selected_mode:mode,last_requested_at:now,updated_at:now,metadata:{channel:'secure_connect',reason:'customer_requested_assistance'}};
  let item;
  if(existing[0]){const r=await db('smartbot_whatsapp_onboarding_help?id=eq.'+encodeURIComponent(existing[0].id),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(payload)});item=(await rows(r,'atualizar pedido de ajuda'))[0];}
  else{const r=await db('smartbot_whatsapp_onboarding_help',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({bot_id:bot.bot_id,...payload,status:'pending',source:'secure_connect',requested_at:now})});item=(await rows(r,'criar pedido de ajuda'))[0];}
  if(item&&!item.notified_at&&process.env.RESEND_API_KEY){
    const to=clean(process.env.SMARTBOTS_ALERT_EMAIL||process.env.SUPPORT_EMAIL||'henriquecampos66@gmail.com');
    const lines=[`Empresa: ${bot.company_name||bot.bot_id}`,`Contato: ${bot.owner_name||'-'}`,`E-mail: ${bot.owner_email||bot.email||'-'}`,`WhatsApp: ${bot.owner_whatsapp||'-'}`,`Cenário informado: ${mode}`,'','Cliente pediu ajuda para conectar o WhatsApp ao SmartBots.'];
    const mail=await fetch('https://api.resend.com/emails',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.RESEND_API_KEY},body:JSON.stringify({from:EMAIL_FROM,to,subject:`SmartBots: ajuda de WhatsApp — ${bot.company_name||bot.bot_id}`,text:lines.join('\n')})}).catch(()=>null);
    if(mail&&mail.ok){await db('smartbot_whatsapp_onboarding_help?id=eq.'+encodeURIComponent(item.id),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({notified_at:now,updated_at:now})});item.notified_at=now;}
  }
  return item;
}
exports.handler=async(event)=>{
  if(event.httpMethod==='OPTIONS')return{statusCode:204,headers,body:''};
  if(event.httpMethod!=='POST')return reply(405,{success:false,error:'Method Not Allowed'});
  try{
    const body=JSON.parse(event.body||'{}'),token=clean(body.invite,300),action=clean(body.action||'status'),connectionType=normalizeConnectionType(body.connectionType),selectedMode=clean(body.selectedMode,40);if(!token)return reply(422,{success:false,error:'Link de conexão ausente.'});
    const {invite,bot}=await resolveInvite(token);await touch(invite);
    if(action==='request_help'){const help=await requestAssistedHelp(bot,selectedMode||'help');return reply(200,{success:true,companyName:bot.company_name,helpRequested:true,requestId:help?.id||null,message:'Pedido recebido. Nossa equipe vai ajudar você a concluir a conexão.'});}
    if(action==='start'){const result=await callConfig(bot,'connect_start',connectionType);if(result.preparing===true)return reply(200,{success:true,companyName:bot.company_name,preparing:true,message:result.message||'Estamos preparando sua conexão do WhatsApp. Tente novamente em alguns instantes.',retryAfterSeconds:Number(result.retryAfterSeconds||30)});return reply(200,{success:true,companyName:bot.company_name,alreadyConnected:result.alreadyConnected===true,setupUrl:result.setupUrl||null,expiresAt:result.expiresAt||null,connectionType:result.connectionType||connectionType||null,config:sanitizeConfig(result.config)});}
    if(action==='status'){const result=await callConfig(bot,'connect_status');let config=sanitizeConfig(result.config),connected=config.connected===true;if(connected){config=await restoreActiveBotAutoReply(bot,config);if(!invite.completed_at)await touch(invite,{completed_at:new Date().toISOString()})}return reply(200,{success:true,companyName:bot.company_name,setupStatus:result.setupStatus||null,setupError:result.setupError||null,config,completed:connected});}
    return reply(422,{success:false,error:'Ação inválida.'});
  }catch(error){console.error('[WhatsAppConnectInvite]',error.message);return reply(400,{success:false,error:error.message||'Falha no link de conexão.',code:error.code||null})}
};