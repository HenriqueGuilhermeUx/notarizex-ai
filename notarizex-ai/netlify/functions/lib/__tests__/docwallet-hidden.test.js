'use strict';
// Rodar: node --test notarizex-ai/netlify/functions/lib/__tests__/docwallet-hidden.test.js
const { strict: assert } = require('node:assert');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');
const dw = require('../docwallet-hidden.js');

const ENV = { DOCWALLET_HIDDEN_ENABLED: 'true', DOCWALLET_BASE_URL: 'https://dw.example', DOCWALLET_API_KEY: 'dwsk_test.x' };
const base = { workspaceRef: 'empresa-1', planCode: 'fundador', externalRef: 'ref-1', title: 'Contrato', kind: 'contrato_prestacao', contentText: 'texto' };
function fakeFetch(capture, status = 201, payload = { document: { id: 'd1' }, signature: { id: 's1', status: 'pending', parties: [] } }) {
  return async (url, init) => { capture.push({ url, init }); return { ok: status < 300, status, json: async () => payload }; };
}

test('flag off = zero rede', async () => {
  let calls = 0;
  await assert.rejects(dw.createDocWalletDocument(base, { env: {}, fetchFn: async () => { calls++; } }), /nao habilitados/);
  assert.equal(calls, 0);
});
test('workspace da empresa + limites no payload, isolamento na idempotencia', async () => {
  const cap = [];
  await dw.createDocWalletDocument(base, { env: ENV, fetchFn: fakeFetch(cap) });
  const body = JSON.parse(cap[0].init.body);
  assert.equal(body.workspace_ref, 'empresa-1');
  assert.deepEqual(body.workspace_limits, { documents: 200, signatures: 20, icp: 5 });
  assert.match(cap[0].init.headers['idempotency-key'], /^smartbots:empresa-1:document:ref-1$/);
});
test('icp sem pdf recusa; 402 novo; usage por workspace', async () => {
  const cap = [];
  await assert.rejects(dw.createDocWalletSignature({ ...base, parties: [{ name: 'A', email: 'a@b.c' }], signatureMode: 'icp' },
    { env: ENV, fetchFn: fakeFetch(cap) }), /ICP exige pdfBase64/);
  assert.equal(cap.length, 0);
  const payload = { code: 'service_quota', scope: 'workspace', metric: 'documents', limit: 200, used: 200, workspace_ref: 'empresa-1', period: '2026-12', error: 'quota' };
  await assert.rejects(dw.createDocWalletDocument(base, { env: ENV, fetchFn: fakeFetch(cap, 402, payload) }),
    (e) => e.code === 'quota_exceeded' && e.quota.metric === 'documents' && e.quota.workspaceRef === 'empresa-1');
  await dw.getDocWalletUsage('empresa-1', { env: ENV, fetchFn: fakeFetch(cap, 200, { usage: {}, quotas: {} }) });
  assert.match(cap.at(-1).url, /\/usage\?workspace_ref=empresa-1$/);
});
test('webhook HMAC + dedupe; sem Kapso/WhatsApp neste cliente', async () => {
  const raw = JSON.stringify({ eventId: 'signature.completed:s1', type: 'signature.completed', signature: { id: 's1' } });
  const t = 1700000000;
  const sig = createHmac('sha256', 'segredo-teste').update(`${t}.${raw}`).digest('hex');
  assert.equal(dw.verifyDocWalletWebhook(raw, `t=${t},v1=${sig}`, 'segredo-teste', t), true);
  assert.equal(dw.verifyDocWalletWebhook(raw, `t=${t},v1=${sig}`, 'outro', t), false);
  const seen = new Set();
  const store = { has: (id) => seen.has(id), add: (id) => seen.add(id) };
  assert.equal(await dw.isDuplicateDocWalletEvent('e1', store), false);
  assert.equal(await dw.isDuplicateDocWalletEvent('e1', store), true);
  assert.equal(Object.keys(dw).some((k) => /kapso|whatsapp/i.test(k)), false);
});
