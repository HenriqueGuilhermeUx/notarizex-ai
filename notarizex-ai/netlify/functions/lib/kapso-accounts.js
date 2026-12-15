'use strict';

// Segunda conta Kapso (Seu Direito by NexJud).
//
// O número do Seu Direito vive numa conta Kapso separada da conta
// principal do SmartBots. Entrada já roteia por phone_number_id para o
// bot dono; aqui fica só a regra de saída/autorização:
// - bot do Seu Direito responde com KAPSO_API_KEY_SEU_DIREITO e, sem
//   essa env, falha fechada (nunca cai na chave da conta principal,
//   que a Kapso recusaria para um número de outra conta);
// - todos os outros bots seguem na KAPSO_API_KEY atual, idêntico a hoje;
// - o webhook aceita o segredo principal ou o segundo segredo
//   (KAPSO_MESSAGE_WEBHOOK_SECRET_2), para rotacionar/revogar um canal
//   sem derrubar o outro;
// - o bot do Seu Direito não conta na capacidade da conta principal.

const crypto = require('crypto');

const SEU_DIREITO_BOT_ID_PADRAO = 'site-nexjud-seu-direito';

function clean(v) { return String(v || '').trim(); }

function seuDireitoBotId(env = process.env) {
  return clean(env.SEU_DIREITO_BOT_ID) || SEU_DIREITO_BOT_ID_PADRAO;
}

function isSeuDireitoBot(botId, env = process.env) {
  return clean(botId) !== '' && clean(botId) === seuDireitoBotId(env);
}

// Chave de saída por bot. Sem a env nova, o Seu Direito retorna ''
// (quem chama trata como sem cliente = não envia), e o canal atual
// não muda em nada.
function kapsoApiKeyForBot(botId, env = process.env) {
  if (isSeuDireitoBot(botId, env)) return clean(env.KAPSO_API_KEY_SEU_DIREITO);
  return clean(env.KAPSO_API_KEY);
}

function webhookSecrets(env = process.env) {
  return [clean(env.KAPSO_MESSAGE_WEBHOOK_SECRET), clean(env.KAPSO_MESSAGE_WEBHOOK_SECRET_2)]
    .filter(Boolean);
}

function safeEqual(a, b) {
  if (!a || !b) return false;
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function verifyHmac(raw, signature, secret) {
  if (!signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(expected, signature);
}

// Mesma semântica do authorized() original, aceitando os dois segredos:
// com assinatura e algum segredo configurado, valida HMAC contra
// qualquer um deles; sem isso, cai no token legado da query.
function authorizedWebhook({ signature, legacyToken, suppliedToken } = {}, raw, env = process.env) {
  const sig = clean(signature);
  const secrets = webhookSecrets(env);
  if (sig && secrets.length) return secrets.some((s) => verifyHmac(raw, sig, s));
  const legacy = clean(legacyToken);
  const supplied = clean(suppliedToken);
  return Boolean(legacy && supplied && safeEqual(legacy, supplied));
}

// O número da segunda conta não consome vaga da conta principal.
function countsTowardMainCapacity(botId, env = process.env) {
  return !isSeuDireitoBot(botId, env);
}

module.exports = {
  SEU_DIREITO_BOT_ID_PADRAO,
  seuDireitoBotId,
  isSeuDireitoBot,
  kapsoApiKeyForBot,
  webhookSecrets,
  authorizedWebhook,
  countsTowardMainCapacity,
};
