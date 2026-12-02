'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { safeEqual, requireSharedSecret, supabaseKey } = require('../netlify/functions/lib/server-auth');

function withEnv(vars, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test('safeEqual compara sem aceitar vazio', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('', ''), false);
  assert.equal(safeEqual(undefined, 'x'), false);
});

test('segredo compartilhado falha fechado sem a variável', () =>
  withEnv({ N8N_WEBHOOK_SECRET: undefined }, () => {
    const denied = requireSharedSecret({ headers: { 'x-n8n-secret': 'qualquer' } }, 'N8N_WEBHOOK_SECRET', 'x-n8n-secret');
    assert.equal(denied.statusCode, 503);
  }));

test('segredo compartilhado exige o valor correto', () =>
  withEnv({ N8N_WEBHOOK_SECRET: 'segredo-de-teste' }, () => {
    assert.equal(requireSharedSecret({ headers: { 'x-n8n-secret': 'errado' } }, 'N8N_WEBHOOK_SECRET', 'x-n8n-secret').statusCode, 401);
    assert.equal(requireSharedSecret({ headers: { 'x-n8n-secret': 'segredo-de-teste' } }, 'N8N_WEBHOOK_SECRET', 'x-n8n-secret'), null);
  }));

test('service role tem prioridade sobre a anon key', () =>
  withEnv({ SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' }, () => {
    assert.equal(supabaseKey(), 'service');
  }));

test('n8n-summary recusa chamada sem segredo configurado', () =>
  withEnv({ N8N_WEBHOOK_SECRET: undefined }, async () => {
    const { handler } = require('../netlify/functions/n8n-summary');
    const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ botId: 'x' }) });
    assert.equal(res.statusCode, 503);
  }));

test('whatsapp-webhook recusa chamada sem segredo', () =>
  withEnv({ WHATSAPP_WEBHOOK_SECRET: 'segredo-wa' }, async () => {
    const { handler } = require('../netlify/functions/whatsapp-webhook.js');
    const res = await handler({ httpMethod: 'POST', headers: {}, queryStringParameters: {}, body: JSON.stringify({ botId: 'x', text: 'oi' }) });
    assert.equal(res.statusCode, 401);
  }));

test('apify-run-task exige login do painel', () =>
  withEnv({ APIFY_SMARTBOTS_SECRET: undefined, SUPABASE_URL: 'https://exemplo.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service' }, async () => {
    const Module = require('module');
    const original = Module._load;
    Module._load = function (request, ...rest) {
      if (request === 'node-fetch') return async () => ({ ok: true, json: async () => [] });
      return original.call(this, request, ...rest);
    };
    try {
      delete require.cache[require.resolve('../netlify/functions/lib/server-auth')];
      delete require.cache[require.resolve('../netlify/functions/apify-run-task')];
      const { handler } = require('../netlify/functions/apify-run-task');
      const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ task: 'prospects', botId: 'x', clientToken: 'falso' }) });
      assert.equal(res.statusCode, 403);
    } finally {
      Module._load = original;
      delete require.cache[require.resolve('../netlify/functions/lib/server-auth')];
    }
  }));
