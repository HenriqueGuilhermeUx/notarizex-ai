'use strict';

// Testes da segunda conta Kapso (Seu Direito). Zero dependências:
// node --test. Sem rede, sem Kapso real, sem segredo real.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const lib = require('../kapso-accounts');

const BOT = 'site-nexjud-seu-direito';
const ENV = {
  KAPSO_API_KEY: 'chave-principal-teste',
  KAPSO_API_KEY_SEU_DIREITO: 'chave-seu-direito-teste',
  KAPSO_MESSAGE_WEBHOOK_SECRET: 'segredo-principal-teste',
  KAPSO_MESSAGE_WEBHOOK_SECRET_2: 'segredo-segunda-conta-teste',
};

function sign(raw, secret) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

test('Seu Direito usa a segunda chave; outros bots seguem na atual', () => {
  assert.equal(lib.kapsoApiKeyForBot(BOT, ENV), 'chave-seu-direito-teste');
  assert.equal(lib.kapsoApiKeyForBot('site-nexa-20260923-live', ENV), 'chave-principal-teste');
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', ENV), 'chave-principal-teste');
  assert.equal(lib.kapsoApiKeyForBot('', ENV), 'chave-principal-teste');
});

test('sem a env nova, Seu Direito falha fechado e canal atual não muda', () => {
  const semNova = { KAPSO_API_KEY: 'chave-principal-teste' };
  assert.equal(lib.kapsoApiKeyForBot(BOT, semNova), '');
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', semNova), 'chave-principal-teste');
  assert.equal(lib.kapsoApiKeyForBot(BOT, {}), '');
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', {}), '');
});

test('override do bot por env acompanha o canal', () => {
  const env = { ...ENV, SEU_DIREITO_BOT_ID: 'site-custom' };
  assert.equal(lib.kapsoApiKeyForBot('site-custom', env), 'chave-seu-direito-teste');
  assert.equal(lib.kapsoApiKeyForBot(BOT, env), 'chave-principal-teste');
});

test('webhook aceita os dois segredos e recusa segredo errado', () => {
  const raw = Buffer.from(JSON.stringify({ phone_number_id: '123' }), 'utf8');
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET) }, raw, ENV), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET_2) }, raw, ENV), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, 'segredo-errado') }, raw, ENV), false);
  assert.equal(lib.authorizedWebhook({ signature: 'assinatura-lixo' }, raw, ENV), false);
});

test('sem segundo segredo, comportamento atual idêntico', () => {
  const raw = Buffer.from('{}', 'utf8');
  const soPrincipal = { KAPSO_MESSAGE_WEBHOOK_SECRET: ENV.KAPSO_MESSAGE_WEBHOOK_SECRET };
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET) }, raw, soPrincipal), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET_2) }, raw, soPrincipal), false);
});

test('token legado continua valendo sem assinatura', () => {
  const raw = Buffer.from('{}', 'utf8');
  assert.equal(lib.authorizedWebhook({ legacyToken: 'tok', suppliedToken: 'tok' }, raw, {}), true);
  assert.equal(lib.authorizedWebhook({ legacyToken: 'tok', suppliedToken: 'outro' }, raw, {}), false);
  assert.equal(lib.authorizedWebhook({}, raw, {}), false);
});

test('capacidade da conta principal não conta o Seu Direito', () => {
  assert.equal(lib.countsTowardMainCapacity(BOT, ENV), false);
  assert.equal(lib.countsTowardMainCapacity('qualquer-cliente', ENV), true);
  assert.equal(lib.countsTowardMainCapacity('', ENV), true);
});
