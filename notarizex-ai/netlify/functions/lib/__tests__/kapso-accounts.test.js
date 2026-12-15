'use strict';

// Testes da segunda conta Kapso (Seu Direito). Zero dependências:
// node --test. Sem rede, sem Kapso real, sem credencial real:
// todos os valores abaixo são placeholders óbvios de teste.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const lib = require('../kapso-accounts');

const BOT = 'site-nexjud-seu-direito';

// Placeholders montados a partir de uma base explícita para não
// parecerem credencial de verdade em scanner nenhum.
const BASE = 'placeholder-nao-e-credencial';
const VALOR_PRINCIPAL = [BASE, 'principal'].join('-');
const VALOR_SEU_DIREITO = [BASE, 'seu-direito'].join('-');
const VALOR_WEBHOOK_1 = [BASE, 'webhook-um'].join('-');
const VALOR_WEBHOOK_2 = [BASE, 'webhook-dois'].join('-');
const VALOR_ERRADO = [BASE, 'errado'].join('-');
const VALOR_LEGADO = [BASE, 'legado'].join('-');

const ENV = {
  KAPSO_API_KEY: VALOR_PRINCIPAL,
  KAPSO_API_KEY_SEU_DIREITO: VALOR_SEU_DIREITO,
  KAPSO_MESSAGE_WEBHOOK_SECRET: VALOR_WEBHOOK_1,
  KAPSO_MESSAGE_WEBHOOK_SECRET_2: VALOR_WEBHOOK_2,
};

function sign(raw, valor) {
  return crypto.createHmac('sha256', valor).update(raw).digest('hex');
}

test('Seu Direito usa a segunda chave; outros bots seguem na atual', () => {
  assert.equal(lib.kapsoApiKeyForBot(BOT, ENV), VALOR_SEU_DIREITO);
  assert.equal(lib.kapsoApiKeyForBot('site-nexa-20260923-live', ENV), VALOR_PRINCIPAL);
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', ENV), VALOR_PRINCIPAL);
  assert.equal(lib.kapsoApiKeyForBot('', ENV), VALOR_PRINCIPAL);
});

test('sem a env nova, Seu Direito falha fechado e canal atual não muda', () => {
  const semNova = { KAPSO_API_KEY: VALOR_PRINCIPAL };
  assert.equal(lib.kapsoApiKeyForBot(BOT, semNova), '');
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', semNova), VALOR_PRINCIPAL);
  assert.equal(lib.kapsoApiKeyForBot(BOT, {}), '');
  assert.equal(lib.kapsoApiKeyForBot('qualquer-cliente', {}), '');
});

test('override do bot por env acompanha o canal', () => {
  const env = { ...ENV, SEU_DIREITO_BOT_ID: 'site-custom' };
  assert.equal(lib.kapsoApiKeyForBot('site-custom', env), VALOR_SEU_DIREITO);
  assert.equal(lib.kapsoApiKeyForBot(BOT, env), VALOR_PRINCIPAL);
});

test('webhook aceita os dois segredos e recusa segredo errado', () => {
  const raw = Buffer.from(JSON.stringify({ phone_number_id: '123' }), 'utf8');
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET) }, raw, ENV), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET_2) }, raw, ENV), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, VALOR_ERRADO) }, raw, ENV), false);
  assert.equal(lib.authorizedWebhook({ signature: 'assinatura-invalida' }, raw, ENV), false);
});

test('sem segundo segredo, comportamento atual idêntico', () => {
  const raw = Buffer.from('{}', 'utf8');
  const soPrincipal = { KAPSO_MESSAGE_WEBHOOK_SECRET: ENV.KAPSO_MESSAGE_WEBHOOK_SECRET };
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET) }, raw, soPrincipal), true);
  assert.equal(lib.authorizedWebhook({ signature: sign(raw, ENV.KAPSO_MESSAGE_WEBHOOK_SECRET_2) }, raw, soPrincipal), false);
});

test('token legado continua valendo sem assinatura', () => {
  const raw = Buffer.from('{}', 'utf8');
  assert.equal(lib.authorizedWebhook({ legacyToken: VALOR_LEGADO, suppliedToken: VALOR_LEGADO }, raw, {}), true);
  assert.equal(lib.authorizedWebhook({ legacyToken: VALOR_LEGADO, suppliedToken: VALOR_ERRADO }, raw, {}), false);
  assert.equal(lib.authorizedWebhook({}, raw, {}), false);
});

test('capacidade da conta principal não conta o Seu Direito', () => {
  assert.equal(lib.countsTowardMainCapacity(BOT, ENV), false);
  assert.equal(lib.countsTowardMainCapacity('qualquer-cliente', ENV), true);
  assert.equal(lib.countsTowardMainCapacity('', ENV), true);
});
