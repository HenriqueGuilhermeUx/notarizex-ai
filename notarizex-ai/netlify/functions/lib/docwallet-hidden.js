'use strict';
/**
 * DocWallet "escondido" no SmartBots — cliente de servico (rodada 3, 11/12/2026).
 * INERTE: nenhuma function importa este arquivo ainda; ligar exige rota
 * autenticada no painel/backend (workspace/plano da sessao, NUNCA do corpo,
 * nunca no widget publico nem no chat sem auth) + chaves + staging.
 * DESLIGADO por padrao: sem DOCWALLET_HIDDEN_ENABLED=true, zero rede.
 *
 * Contrato backend docwallet-backend #41 (frente A, rodada 3):
 * - Auth Bearer dwsk_<prefix>.<segredo>; produto vem da chave.
 * - POST /api/service/v1/documents {title, content_text XOR pdf_base64,
 *   filename?, external_ref, workspace_ref, workspace_limits} — so guarda.
 * - POST /api/service/v1/signatures {title, content XOR pdf_base64, filename?,
 *   parties[{name,email?,phone?}], signature_mode, external_ref,
 *   workspace_ref, workspace_limits}. ICP EXIGE pdf_base64.
 * - workspace = EMPRESA CLIENTE do SmartBots; isolamento estrito entre
 *   empresas (quota/documentos/idempotencia por workspace).
 * - GET /api/service/v1/usage?workspace_ref=<ref>[&period=YYYY-MM]
 * - 402 {code:"service_quota", scope, metric, limit, used, workspace_ref, period}
 * - Webhook SOMENTE signature.completed, HMAC t.rawBody (300s), dedupe eventId
 *   com persistencia no receptor.
 * - SEM acoplamento ao WhatsApp/Kapso: este cliente nao envia mensagem; link
 *   de assinatura vai pelo canal que ja existir, decisao separada.
 * Envs server-only (so nomes): DOCWALLET_HIDDEN_ENABLED=false,
 * DOCWALLET_BASE_URL, DOCWALLET_API_KEY, DOCWALLET_WEBHOOK_SECRET.
 */
const { createHmac, timingSafeEqual } = require('node:crypto');

const DOCWALLET_PRODUCT = 'smartbots';
// Lancamento R$99 (fundador) e regular R$149 (completo): mesma franquia inicial.
const DOCWALLET_PLAN_LIMITS = Object.freeze({
  fundador: Object.freeze({ documents: 200, electronicSignatures: 20, icpSignatures: 5 }),
  completo: Object.freeze({ documents: 200, electronicSignatures: 20, icpSignatures: 5 }),
});
const DOCWALLET_DOCUMENT_KINDS = Object.freeze(['contrato_prestacao', 'termo_adesao', 'documento_final']);

class DocWalletHiddenError extends Error {
  constructor(code, message, extra = {}) {
    super(message); this.name = 'DocWalletHiddenError'; this.code = code;
    this.status = extra.status; this.quota = extra.quota;
  }
}

function docWalletHiddenEnabled(env = process.env) { return env.DOCWALLET_HIDDEN_ENABLED === 'true'; }
function docWalletHiddenConfigured(env = process.env) { return Boolean(env.DOCWALLET_BASE_URL && env.DOCWALLET_API_KEY); }
function workspaceLimitsForPlan(plan) {
  const l = DOCWALLET_PLAN_LIMITS[plan];
  if (!l) throw new DocWalletHiddenError('invalid_input', `Plano sem franquia DocWallet: ${String(plan)}`);
  return { documents: l.documents, signatures: l.electronicSignatures, icp: l.icpSignatures };
}
function assertEnabledConfigured(env) {
  if (!docWalletHiddenEnabled(env)) throw new DocWalletHiddenError('disabled', 'Documentos/assinaturas ainda nao habilitados neste produto.');
  if (!docWalletHiddenConfigured(env)) throw new DocWalletHiddenError('not_configured', 'Integracao de documentos nao configurada.');
}
function idempotencyKey(op, workspaceRef, externalRef) {
  const key = `${DOCWALLET_PRODUCT}:${workspaceRef}:${op}:${externalRef}`;
  if (!String(workspaceRef || '').trim() || !String(externalRef || '').trim() || key.length > 180)
    throw new DocWalletHiddenError('invalid_input', 'workspaceRef/externalRef vazios ou Idempotency-Key > 180.');
  return key;
}
async function serviceRequest(path, init, opts = {}) {
  const env = opts.env || process.env;
  assertEnabledConfigured(env);
  const fetchFn = opts.fetchFn || fetch;
  const base = String(env.DOCWALLET_BASE_URL).replace(/\/$/, '');
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${env.DOCWALLET_API_KEY}` };
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;
  const res = await fetchFn(`${base}${path}`, {
    method: init.method, headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body;
  const message = typeof body.error === 'string' ? body.error : `DocWallet respondeu ${res.status}.`;
  if (res.status === 402 && body.code === 'service_quota') {
    const legacy = body.limit && typeof body.limit === 'object' ? body.limit : {};
    throw new DocWalletHiddenError('quota_exceeded', 'Franquia mensal de documentos/assinaturas acabou.', {
      status: 402,
      quota: { scope: body.scope, metric: body.metric || legacy.kind,
        limit: typeof body.limit === 'number' ? body.limit : legacy.limit,
        used: body.used ?? legacy.used, workspaceRef: body.workspace_ref, period: body.period },
    });
  }
  if (res.status === 409) throw new DocWalletHiddenError('idempotency_conflict', message, { status: 409 });
  if (res.status === 401 || res.status === 403) throw new DocWalletHiddenError('upstream_auth', message, { status: res.status });
  if (res.status === 404) throw new DocWalletHiddenError('upstream_not_found_or_disabled', message, { status: 404 });
  throw new DocWalletHiddenError('upstream', message, { status: res.status });
}
function contentFields(input) {
  const hasText = Boolean(String(input.contentText || '').trim());
  const hasPdf = Boolean(input.pdfBase64);
  if (hasText === hasPdf) throw new DocWalletHiddenError('invalid_input', 'Informe exatamente um de contentText ou pdfBase64.');
  return hasPdf
    ? { pdf_base64: input.pdfBase64, filename: input.filename || 'documento.pdf' }
    : { content_text: input.contentText, ...(input.filename ? { filename: input.filename } : {}) };
}
function validateCommon(input) {
  if (!DOCWALLET_DOCUMENT_KINDS.includes(input.kind))
    throw new DocWalletHiddenError('invalid_input', `Tipo de documento nao permitido: ${String(input.kind)}`);
  return workspaceLimitsForPlan(input.planCode);
}
async function createDocWalletDocument(input, opts = {}) {
  const workspace_limits = validateCommon(input);
  const body = await serviceRequest('/api/service/v1/documents', {
    method: 'POST',
    idempotencyKey: idempotencyKey('document', input.workspaceRef, input.externalRef),
    body: { title: input.title, external_ref: input.externalRef, workspace_ref: input.workspaceRef, workspace_limits, ...contentFields(input) },
  }, opts);
  const d = body.document || {};
  return { documentId: String(d.id || ''), title: String(d.title || input.title), sha256: String(d.sha256 || ''),
    sizeBytes: Number(d.sizeBytes || 0), externalRef: d.externalRef ?? input.externalRef, workspaceRef: input.workspaceRef };
}
async function createDocWalletSignature(input, opts = {}) {
  const workspace_limits = validateCommon(input);
  if (!input.parties?.length || input.parties.some((p) => !String(p.name || '').trim() || (!p.email && !p.phone)))
    throw new DocWalletHiddenError('invalid_input', 'Informe ao menos uma parte com nome e e-mail ou telefone.');
  if (input.signatureMode === 'icp' && !input.pdfBase64)
    throw new DocWalletHiddenError('invalid_input', 'Assinatura ICP exige pdfBase64 (PDF real); texto nao serve.');
  const fields = contentFields(input);
  const { content_text, ...rest } = fields;
  const body = await serviceRequest('/api/service/v1/signatures', {
    method: 'POST',
    idempotencyKey: idempotencyKey('signature', input.workspaceRef, input.externalRef),
    body: { title: input.title, signature_mode: input.signatureMode, parties: input.parties,
      external_ref: input.externalRef, workspace_ref: input.workspaceRef, workspace_limits,
      ...(content_text ? { content: content_text } : rest) },
  }, opts);
  const s = body.signature || {};
  return { signatureId: String(s.id || ''), status: String(s.status || 'pending'),
    mode: String(s.mode || input.signatureMode), source: s.source ?? null,
    parties: Array.isArray(s.parties) ? s.parties : [], workspaceRef: input.workspaceRef };
}
async function getDocWalletUsage(workspaceRef, opts = {}) {
  if (!String(workspaceRef || '').trim())
    throw new DocWalletHiddenError('invalid_input', 'workspaceRef obrigatorio para usage por workspace.');
  const q = new URLSearchParams({ workspace_ref: workspaceRef });
  if (opts.period) q.set('period', opts.period);
  const body = await serviceRequest(`/api/service/v1/usage?${q.toString()}`, { method: 'GET' }, opts);
  return { product: body.product, period: body.period, workspaceRef: body.workspace_ref ?? workspaceRef,
    usage: body.usage, quotas: body.quotas ?? body.limits };
}
function verifyDocWalletWebhook(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((s) => {
    const i = s.indexOf('='); return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
  }));
  const t = Number(parts.t); const v1 = parts.v1 || '';
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > 300 || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
function parseDocWalletWebhookEvent(rawBody) {
  try {
    const e = JSON.parse(rawBody);
    if (!e || typeof e.eventId !== 'string' || typeof e.type !== 'string') return null;
    return e;
  } catch { return null; }
}
async function isDuplicateDocWalletEvent(eventId, store) {
  if (await store.has(eventId)) return true;
  await store.add(eventId);
  return false;
}
module.exports = {
  DOCWALLET_PRODUCT, DOCWALLET_PLAN_LIMITS, DOCWALLET_DOCUMENT_KINDS, DocWalletHiddenError,
  docWalletHiddenEnabled, docWalletHiddenConfigured, workspaceLimitsForPlan,
  createDocWalletDocument, createDocWalletSignature, getDocWalletUsage,
  verifyDocWalletWebhook, parseDocWalletWebhookEvent, isDuplicateDocWalletEvent,
};
