'use strict';
const crypto = require('crypto');
const fetch = require('node-fetch');

/**
 * Chave usada pelas funções para falar com o Supabase.
 * A service role fica só no servidor; a anon fica como fallback até a migração estar completa.
 */
function supabaseKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function header(event, name) {
  const headers = (event && event.headers) || {};
  return headers[name] || headers[name.toLowerCase()] || '';
}

/**
 * Segredo compartilhado obrigatório (falha fechada): sem a variável configurada,
 * a função recusa a chamada em vez de ficar aberta para qualquer um.
 * Retorna null quando autorizado, ou { statusCode, error } quando não.
 */
function requireSharedSecret(event, envName, headerName) {
  const expected = process.env[envName];
  if (!expected) return { statusCode: 503, error: `${envName} nao configurado no servidor` };
  if (!safeEqual(header(event, headerName), expected)) return { statusCode: 401, error: 'Acesso negado' };
  return null;
}

/** Confere se o clientToken pertence ao botId (mesma regra do painel). */
async function verifyClient(botId, clientToken) {
  const id = String(botId || '').trim();
  const token = String(clientToken || '').trim();
  if (!id || !token) return false;
  const url = process.env.SUPABASE_URL;
  const key = supabaseKey();
  if (!url || !key) throw new Error('Supabase nao configurado');
  const res = await fetch(
    `${url}/rest/v1/website_bots?bot_id=eq.${encodeURIComponent(id)}&client_token=eq.${encodeURIComponent(token)}&select=bot_id&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  );
  const rows = res.ok ? await res.json() : [];
  return Boolean(rows[0]);
}

module.exports = { supabaseKey, safeEqual, requireSharedSecret, verifyClient };
