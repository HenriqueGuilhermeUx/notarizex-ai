'use strict';

// "Seu Direito by NexJud" — canal WhatsApp via SmartBots (módulo invisível).
//
// REIMPLEMENTAÇÃO (10/12/2026 ~23:45 -03): o código anterior foi perdido
// (o /tmp foi limpo). Reescrito a partir do desenho em
// workspace/proactivity/ecossistema-ia-juridica-v1/RELATORIO-whatsapp.md.
// Nada de comportamento novo inventado; as decisões tomadas onde o relatório
// era ambíguo estão marcadas com "DECISÃO" e registradas no relatório.
//
// O canal vive no repo HenriqueGuilhermeUx/notarizex-ai e é interceptado em
// kapso-webhook.js (mesmo padrão da Nexa em lib/nexa-reactive-onboarding.js):
// o estado vive na última mensagem enviada (sem tabela nova) e a edge
// function `seu-direito` (repo nexjud, PR #144) é a única autoridade do
// limite (3 perguntas/dia por número; 6/dia para quem se cadastra).
//
// Contrato com a edge function (POST {SEU_DIREITO_FUNCTION_URL},
// Authorization: Bearer {SEU_DIREITO_SERVICE_KEY}):
//   ask:      {action:'ask', question, channel:'whatsapp', anonymous_id}
//             -> 200 {question_id, answer:{o_que_a_lei_diz, o_que_significa,
//                      proximos_passos}, sources, has_foundation, topic,
//                      sensitive, fallback, limit, remaining_today}
//             -> 429 {limit:true, needs_signup:true, remaining_today:0}
//             -> 200 {sensitive:true, needs_human:true, reason, topic, message}
//             -> 200 {needs_cnj:true, topic, limit, message, remaining_today}
//   lead:     {action:'lead', channel:'whatsapp', anonymous_id, name, phone,
//              consent:{granted:true, method:'whatsapp_reply_sim',
//                       text:'SIM', at}}
//             -> {ok:true, lead_id} (fase 1: routing_mode='internal')
//   register: {action:'register', channel:'whatsapp', anonymous_id, name,
//              email, consent:{granted:true, method:'whatsapp_register',
//              text, at}}
//             -> {ok:true, registered:true, limit:6, remaining_today}
//
// Regras: o número cru nunca sai do SmartBots (a function recebe só o
// anonymous_id = sha256 dos dígitos); nome/telefone só vão na chamada de
// lead, depois de consentimento explícito; e-mail de cadastro e número CNJ
// são redigidos do inbox/payload gravados (plan.redactInbound); nada de
// resposta automática em tema sensível; sem config, falha fechada.

const crypto = require('crypto');

const SEU_DIREITO_BOT_ID = 'site-nexjud-seu-direito';
const CNJ_TEST_URL = 'https://nexjudsolucoes.com.br/';
const FUNCTION_TIMEOUT_MS = 20000;

// Textos exatos do funil (RELATORIO-whatsapp.md §3). Nenhuma mensagem fixa
// usa "sua vara": o funil ancora em "seu processo" e no teste de CNJ.
const WELCOME =
  'Olá! Eu sou o *Seu Direito*, a IA gratuita do NexJud. 👋 Tire dúvidas de direito em linguagem simples — trabalho, consumidor, família, INSS, dívidas e trânsito. Você tem *3 perguntas gratuitas por dia*, sem cadastro. É só escrever sua dúvida. ⚠️ Eu informo e organizo, mas não sou advogada e não substituo uma consulta jurídica.';

const LIMIT_REACHED =
  'Você já usou suas *3 perguntas gratuitas de hoje*. Amanhã você tem mais 3, sem cadastro. Se quiser continuar hoje, faça um cadastro rápido: responda com seu nome e e-mail (ex.: Maria Silva, maria@email.com).';

const REGISTERED = 'Cadastro feito! Você já pode continuar perguntando. 👍';

const REGISTER_FORMAT =
  'Não consegui ler seu nome e e-mail. Responda no formato: Maria Silva, maria@email.com';

const REGISTER_FAILED =
  'Não consegui fazer seu cadastro agora. Tente de novo em alguns minutos.';

const CONSENT_REQUEST =
  'Posso registrar seu nome e WhatsApp para a equipe do NexJud entrar em contato sobre o seu caso? Responda SIM para autorizar ou NÃO para continuar só com as perguntas gratuitas.';

const CONSENT_DECLINED =
  'Sem problema! Você pode continuar com as perguntas gratuitas. E o teste gratuito do CNJ está aqui quando precisar: https://nexjudsolucoes.com.br/';

const LEAD_REGISTERED =
  'Pronto! Registrei seu contato para a triagem interna do NexJud. A equipe vai te chamar aqui no WhatsApp. Enquanto isso, você pode fazer o teste gratuito do CNJ: https://nexjudsolucoes.com.br/';

const LEAD_ASK_NAME =
  'Qual é o seu nome completo? Responda com seu nome para eu registrar seu contato.';

const LEAD_FAILED =
  'Não consegui registrar seu contato agora. Tente de novo em alguns minutos.';

const SENSITIVE_GENERAL =
  'Esse assunto precisa de atendimento humano, então não vou responder por aqui. Registrei seu contato para a equipe do NexJud te atender. Se você está em perigo imediato, ligue 190.';

const SENSITIVE_DV =
  'Você não está sozinha. Se estiver em perigo agora, ligue 190. Para ajuda sigilosa e gratuita, ligue 180 (Central de Atendimento à Mulher). Registrei seu contato para a equipe do NexJud te atender com cuidado — sem nenhuma pergunta automática por aqui.';

const CNJ_REDIRECT =
  'Para analisar um processo específico, preciso do número CNJ — e por aqui não consigo abrir o processo. Faça o teste gratuito no site do NexJud: https://nexjudsolucoes.com.br/ (sem cadastro, é só colar o número). Por segurança, não envie o número do processo por aqui.';

const UNAVAILABLE =
  'Não consegui consultar a resposta agora. Tente de novo em alguns minutos.';

const FUNNEL =
  'Quer a análise do seu caso? Faça o teste gratuito do CNJ no site do NexJud: https://nexjudsolucoes.com.br/ (sem cadastro — é só colar o número do processo). Se preferir que a equipe do NexJud te chame aqui no WhatsApp, responda SIM.';

// Disclaimer oficial do produto (mesmo texto da edge function, logic.ts).
const DISCLAIMER =
  'Esta IA informa e organiza — não é advogada e não substitui uma consulta jurídica. Não prometemos resultado, prazo certo ou valor de indenização. Confira os fundamentos citados antes de agir.';

// Marcadores de estado: substrings EXATAS (normalizadas) das mensagens reais
// enviadas. Nunca atravessam negrito com `*` — foi o bug corrigido no
// desenho original: um marcador que cruzava `*...*` nunca casava.
const STATE_MARKERS = Object.freeze({
  consent: 'posso registrar seu nome e whatsapp',
  register: 'faca um cadastro rapido',
  funnel: 'equipe do nexjud te chame aqui no whatsapp',
  leadName: 'qual e o seu nome completo',
});

function clean(v) { return String(v || '').trim(); }

function digits(v) { return clean(v).replace(/\D/g, ''); }

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

function isSeuDireito(botId, env) {
  const e = env || process.env;
  const expected = clean(e.SEU_DIREITO_BOT_ID) || SEU_DIREITO_BOT_ID;
  return String(botId || '') === expected;
}

function isGenericGreeting(value) {
  const text = normalize(value).replace(/[!?.,:;]+/g, '').trim();
  return /^(oi+|ola+|oie+|alo|bom dia|boa tarde|boa noite|ola seu direito|oi seu direito|tudo bem|hey|hello|iniciar|start|menu)$/.test(text);
}

function stripPunct(value) {
  return normalize(value).replace(/[!?.,:;]+$/g, '').trim();
}

function isYes(value) {
  const text = stripPunct(value);
  return text === 'sim' || text.startsWith('sim ') ||
    ['pode', 'pode sim', 'pode registrar', 'autorizo', 'claro', 'claro que sim'].includes(text);
}

function isNo(value) {
  const text = stripPunct(value);
  return text === 'nao' || text.startsWith('nao ') || text.startsWith('nao,');
}

function isHumanRequest(value) {
  const text = normalize(value);
  return /\b(atendente|falar com (um )?humano|falar com atendente|quero (falar com )?(um )?atendente|pessoa da equipe|quero atendente|falar com uma pessoa|atendimento humano|falar com alguem)\b/.test(text);
}

// Padrões sensíveis: espelham os da edge function (logic.ts
// SENSITIVE_PATTERNS) + os do desenho (§2.3). "Ameaça" sozinha NÃO dispara:
// só ameaça física/de morte. "É crime...?" como pergunta geral também cai
// aqui — igual à function, que usa os mesmos termos.
const SENSITIVE_PATTERNS = [
  { reason: 'violencia_domestica', keywords: [
    'violencia domestica', 'maria da penha', 'medida protetiva',
    'marido me bate', 'meu marido me agred', 'companheiro me agride',
    'companheiro me bate', 'ele me bate', 'ele me agrediu',
    'agressao em casa', 'violencia contra a mulher', 'meu ex me ameacou',
  ] },
  { reason: 'criminal', keywords: [
    'homicidio', 'assassinato', 'estupro', 'abuso sexual',
    'trafico de drogas', 'sequestro', 'extorsao', 'roubo', 'furto',
    'assalto', 'fui preso', 'estou preso', 'mandado de prisao',
    'delegacia', 'boletim de ocorrencia', 'inquerito policial',
    'prisao preventiva', 'crime', 'criminal', 'denuncia crime',
    'flagrante', 'agressao', 'prisao',
  ] },
  { reason: 'urgencia', keywords: [
    'urgente', 'emergencia', 'estao me prendendo',
    'oficial de justica na porta', 'despejo hoje', 'despejo amanha',
    'audiencia hoje', 'audiencia amanha', 'prazo vence hoje',
    'prazo vence amanha', 'reintegracao de posse hoje',
    'vou ser despejado hoje', 'estou sendo despejado',
    'suicidio', 'me matar', 'quero me matar', 'perigo imediato',
    'ameaca de morte',
  ] },
];

function classifySensitivity(value) {
  const text = normalize(value);
  for (const group of SENSITIVE_PATTERNS) {
    if (group.keywords.some((k) => text.includes(k))) {
      return { sensitive: true, reason: group.reason };
    }
  }
  return { sensitive: false, reason: null };
}

// Número CNJ (20 dígitos), com ou sem pontuação — mesmo padrão da function
// (logic.ts detectCnjInQuestion).
function detectCnj(value) {
  const text = String(value || '');
  if (text.replace(/\D/g, '').length < 20) return null;
  const formatted = text.match(/\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}/);
  if (formatted) return formatted[0];
  const run = text.match(/\d{20}/);
  return run ? run[0] : null;
}

// anonymous_id: sha256 dos dígitos do número (64 hex, aceito pela function).
function anonymousId(phone) {
  const d = digits(phone) || 'unknown';
  return crypto.createHash('sha256').update(d).digest('hex');
}

// Cadastro pós-limite: "Maria Silva, maria@email.com" (vírgula opcional).
function parseRegister(value) {
  const input = String(value || '').trim();
  const emailMatch = input.match(/[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/);
  if (!emailMatch) return null;
  const email = emailMatch[0];
  const name = input.replace(email, '').replace(/[,;]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (name.length < 2) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { name, email };
}

function remainingLine(remaining) {
  if (typeof remaining !== 'number') return '';
  if (remaining === 0) return 'Essa foi sua última pergunta gratuita de hoje.';
  if (remaining === 1) return 'Você ainda tem 1 pergunta gratuita hoje.';
  return 'Você ainda tem ' + remaining + ' perguntas gratuitas hoje.';
}

// Resposta em 3 partes + fundamento (só com fontes reais) + disclaimer +
// restante + funil. Sem fundamento, não inventa: a seção some.
function formatAnswer(answer, sources, hasFoundation, remaining) {
  const a = answer || {};
  const parts = [
    '*O que a lei diz*',
    clean(a.o_que_a_lei_diz),
    '',
    '*O que isso significa no seu caso*',
    clean(a.o_que_significa),
    '',
    '*Próximos passos*',
    clean(a.proximos_passos),
  ];
  if (hasFoundation && Array.isArray(sources) && sources.length > 0) {
    const lines = [];
    for (const s of sources) {
      const ref = clean(s && s.ref);
      const url = clean(s && s.url);
      if (ref) lines.push('- ' + ref + (url ? ' (' + url + ')' : ''));
    }
    if (lines.length > 0) parts.push('', '*Fundamento*', ...lines);
  }
  parts.push('', '⚠️ ' + DISCLAIMER);
  const rest = remainingLine(remaining);
  if (rest) parts.push('', rest);
  parts.push('', FUNNEL);
  return parts.join('\n');
}

async function postToFunction({ url, key, body, fetchImpl }) {
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FUNCTION_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: data || {} };
}

function functionConfig(env) {
  const url = clean(env.SEU_DIREITO_FUNCTION_URL);
  const key = clean(env.SEU_DIREITO_SERVICE_KEY);
  return { url, key, configured: Boolean(url && key) };
}

function unavailable(reason) {
  return { handled: true, reply: UNAVAILABLE, intent: 'duvida', handoffRequested: false, reason, functionError: true };
}

async function askQuestion({ phone, question, fetchImpl, env }) {
  const { url, key, configured } = functionConfig(env);
  if (!configured) return unavailable('function_not_configured');
  let post;
  try {
    post = await postToFunction({
      url, key, fetchImpl,
      body: { action: 'ask', question, channel: 'whatsapp', anonymous_id: anonymousId(phone) },
    });
  } catch (e) {
    return unavailable('function_unavailable');
  }
  const b = post.body || {};
  if (!post.ok) {
    if (post.status === 429 || b.limit === true || b.remaining_today === 0) {
      return { handled: true, reply: LIMIT_REACHED, intent: 'duvida', handoffRequested: false, reason: 'limit_reached' };
    }
    // Erro 400 da function (ex.: pergunta curta demais): o texto é
    // voltado ao usuário, então é repassado. Qualquer outro HTTP é falha.
    if (post.status === 400 && clean(b.error)) {
      return { handled: true, reply: clean(b.error), intent: 'duvida', handoffRequested: false, reason: 'ask_rejected' };
    }
    return unavailable('function_unavailable');
  }
  if (b.sensitive === true || b.needs_human === true) {
    const dv = b.reason === 'violencia_domestica';
    return { handled: true, reply: dv ? SENSITIVE_DV : SENSITIVE_GENERAL, intent: 'handoff', handoffRequested: true, reason: 'sensitive_from_function' };
  }
  if (b.needs_cnj === true) {
    return { handled: true, reply: CNJ_REDIRECT, intent: 'duvida', handoffRequested: false, reason: 'cnj_from_function', redactInbound: true, redactText: '[número de processo omitido]' };
  }
  if (b.answer) {
    return { handled: true, reply: formatAnswer(b.answer, b.sources, b.has_foundation, b.remaining_today), intent: 'duvida', handoffRequested: false, reason: 'answered' };
  }
  if (b.remaining_today === 0) {
    return { handled: true, reply: LIMIT_REACHED, intent: 'duvida', handoffRequested: false, reason: 'limit_reached' };
  }
  return unavailable('function_unavailable');
}

async function submitLead({ phone, name, fetchImpl, env }) {
  const { url, key, configured } = functionConfig(env);
  if (!configured) return unavailable('function_not_configured');
  let post;
  try {
    post = await postToFunction({
      url, key, fetchImpl,
      body: {
        action: 'lead', channel: 'whatsapp', anonymous_id: anonymousId(phone),
        name: clean(name), phone: digits(phone),
        consent: { granted: true, method: 'whatsapp_reply_sim', text: 'SIM', at: new Date().toISOString() },
      },
    });
  } catch (e) {
    return { handled: true, reply: LEAD_FAILED, intent: 'duvida', handoffRequested: false, reason: 'lead_failed', functionError: true };
  }
  if (post.ok && post.body && post.body.ok !== false) {
    return { handled: true, reply: LEAD_REGISTERED, intent: 'duvida', handoffRequested: false, reason: 'lead_registered' };
  }
  return { handled: true, reply: LEAD_FAILED, intent: 'duvida', handoffRequested: false, reason: 'lead_failed', functionError: true };
}

async function submitRegister({ phone, name, email, consentText, fetchImpl, env }) {
  const { url, key, configured } = functionConfig(env);
  if (!configured) return unavailable('function_not_configured');
  let post;
  try {
    post = await postToFunction({
      url, key, fetchImpl,
      body: {
        action: 'register', channel: 'whatsapp', anonymous_id: anonymousId(phone),
        name: clean(name), email: clean(email),
        // DECISÃO: o consentimento do cadastro é a própria resposta
        // (nome + e-mail) à mensagem de limite; o texto vai registrado
        // como prova de como o consentimento foi dado.
        consent: { granted: true, method: 'whatsapp_register', text: String(consentText || '').slice(0, 120), at: new Date().toISOString() },
      },
    });
  } catch (e) {
    return { handled: true, reply: REGISTER_FAILED, intent: 'duvida', handoffRequested: false, reason: 'register_failed', functionError: true };
  }
  if (post.ok && post.body && post.body.ok !== false) {
    return { handled: true, reply: REGISTERED, intent: 'duvida', handoffRequested: false, reason: 'registered', redactInbound: true, redactText: '[cadastro omitido]' };
  }
  if (post.status === 400) {
    return { handled: true, reply: REGISTER_FORMAT, intent: 'duvida', handoffRequested: false, reason: 'register_format' };
  }
  return { handled: true, reply: REGISTER_FAILED, intent: 'duvida', handoffRequested: false, reason: 'register_failed', functionError: true };
}

// Máquina de estados dirigida pela última mensagem enviada (mesmo padrão do
// menu da Nexa). Ordem: handoff pendente → sensível → CNJ → pedido de
// humano → estados pendentes (nome do lead / consentimento / cadastro /
// funil) → saudação → pergunta. Nenhum passo chama a function antes da
// hora; o bot nunca cai no cérebro comercial.
async function resolveSeuDireitoTurn({ botId, message, phone, name, latestOutbound, humanPending, fetchImpl, env } = {}) {
  const e = env || process.env;
  if (!isSeuDireito(botId, e)) return null;
  const input = String(message || '').trim();
  if (!input) return null;
  const last = normalize(latestOutbound || '');

  // Handoff humano pendente: não falar automaticamente.
  if (humanPending) {
    return { handled: true, reply: null, intent: 'handoff', handoffRequested: true, reason: 'human_pending' };
  }

  // 1. Sensível: handoff, sem chamar a function.
  const sens = classifySensitivity(input);
  if (sens.sensitive) {
    const dv = sens.reason === 'violencia_domestica';
    return { handled: true, reply: dv ? SENSITIVE_DV : SENSITIVE_GENERAL, intent: 'handoff', handoffRequested: true, reason: 'sensitive_' + sens.reason };
  }

  // 2. CNJ colado: redirect + redação, sem chamar a function.
  if (detectCnj(input)) {
    return { handled: true, reply: CNJ_REDIRECT, intent: 'duvida', handoffRequested: false, reason: 'cnj_redirect', redactInbound: true, redactText: '[número de processo omitido]' };
  }

  // 3. Pediu humano.
  if (isHumanRequest(input)) {
    return { handled: true, reply: SENSITIVE_GENERAL, intent: 'handoff', handoffRequested: true, reason: 'requested_human' };
  }

  // 4a. Aguardando o nome para o lead (contato sem nome no WhatsApp).
  if (last.includes(STATE_MARKERS.leadName)) {
    const leadName = input.replace(/\s+/g, ' ').trim();
    if (leadName.length < 2) {
      return { handled: true, reply: LEAD_ASK_NAME, intent: 'duvida', handoffRequested: false, reason: 'lead_name_retry' };
    }
    return await submitLead({ phone, name: leadName, fetchImpl, env: e });
  }

  // 4b. Aguardando consentimento do lead.
  if (last.includes(STATE_MARKERS.consent)) {
    if (isYes(input)) {
      const contactName = clean(name);
      if (!contactName) {
        return { handled: true, reply: LEAD_ASK_NAME, intent: 'duvida', handoffRequested: false, reason: 'lead_name_missing' };
      }
      return await submitLead({ phone, name: contactName, fetchImpl, env: e });
    }
    if (isNo(input)) {
      return { handled: true, reply: CONSENT_DECLINED, intent: 'duvida', handoffRequested: false, reason: 'consent_declined' };
    }
    // Mudou de assunto: segue como pergunta.
  }

  // 4c. Aguardando cadastro pós-limite.
  if (last.includes(STATE_MARKERS.register)) {
    const reg = parseRegister(input);
    if (!reg) {
      return { handled: true, reply: REGISTER_FORMAT, intent: 'duvida', handoffRequested: false, reason: 'register_format' };
    }
    return await submitRegister({ phone, name: reg.name, email: reg.email, consentText: input, fetchImpl, env: e });
  }

  // 4d. Funil ao fim de uma resposta: SIM pede o consentimento.
  if (last.includes(STATE_MARKERS.funnel)) {
    if (isYes(input)) {
      return { handled: true, reply: CONSENT_REQUEST, intent: 'duvida', handoffRequested: false, reason: 'funnel_yes' };
    }
    if (isNo(input)) {
      return { handled: true, reply: null, intent: 'duvida', handoffRequested: false, reason: 'funnel_declined' };
    }
    // Outra mensagem: segue como pergunta.
  }

  // 5. Saudação: boas-vindas, sem gastar pergunta.
  if (isGenericGreeting(input)) {
    return { handled: true, reply: WELCOME, intent: 'duvida', handoffRequested: false, reason: 'greeting' };
  }

  // 6. Pergunta: chama a function.
  return await askQuestion({ phone, question: input, fetchImpl, env: e });
}

module.exports = {
  SEU_DIREITO_BOT_ID,
  CNJ_TEST_URL,
  WELCOME,
  LIMIT_REACHED,
  REGISTERED,
  REGISTER_FORMAT,
  REGISTER_FAILED,
  CONSENT_REQUEST,
  CONSENT_DECLINED,
  LEAD_REGISTERED,
  LEAD_ASK_NAME,
  LEAD_FAILED,
  SENSITIVE_GENERAL,
  SENSITIVE_DV,
  CNJ_REDIRECT,
  UNAVAILABLE,
  FUNNEL,
  DISCLAIMER,
  STATE_MARKERS,
  normalize,
  isSeuDireito,
  isGenericGreeting,
  isYes,
  isNo,
  isHumanRequest,
  classifySensitivity,
  detectCnj,
  anonymousId,
  parseRegister,
  formatAnswer,
  postToFunction,
  resolveSeuDireitoTurn,
};
