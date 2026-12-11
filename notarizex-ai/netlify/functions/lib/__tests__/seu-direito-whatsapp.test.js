'use strict';

// Testes unitários do canal WhatsApp do "Seu Direito by NexJud".
// Zero dependências: node --test. Sem rede, sem Kapso, sem Supabase reais.
// A function é mockada por teste (fetchImpl injetado).

const test = require('node:test');
const assert = require('node:assert/strict');

const lib = require('../lib/seu-direito-whatsapp');

const ENV = {
  SEU_DIREITO_FUNCTION_URL: 'https://test.functions.supabase.co/seu-direito',
  SEU_DIREITO_SERVICE_KEY: 'test-key',
};
const PHONE = '5511999999999';
const BOT = 'site-nexjud-seu-direito';

function throwingFetch() {
  return async () => { throw new Error('function nao deveria ser chamada'); };
}

function askOk(overrides = {}) {
  return {
    question_id: 'q-1',
    answer: {
      o_que_a_lei_diz: 'A lei prevê que o empregado demitido sem justa causa tem direito ao aviso prévio e ao FGTS.',
      o_que_significa: 'No seu caso, isso significa que a empresa precisa pagar essas verbas na rescisão.',
      proximos_passos: 'Junte a carteira de trabalho e o termo de rescisão e procure o sindicato.',
    },
    sources: [{ type: 'lei', ref: 'CLT, art. 7º', url: 'https://www.planalto.gov.br/ccivil_03/decreto-lei/del5452.htm' }],
    has_foundation: true,
    topic: 'trabalho',
    sensitive: false,
    fallback: false,
    limit: 3,
    remaining_today: 2,
    ...overrides,
  };
}

function cannedAnswer() {
  return askOk().answer;
}

// turn() com padrões: bot Seu Direito, contato Maria Silva, sem histórico.
async function turn(message, opts = {}) {
  return lib.resolveSeuDireitoTurn({
    botId: opts.botId !== undefined ? opts.botId : BOT,
    message,
    phone: opts.phone !== undefined ? opts.phone : PHONE,
    name: opts.name !== undefined ? opts.name : 'Maria Silva',
    latestOutbound: opts.latestOutbound || '',
    humanPending: Boolean(opts.humanPending),
    fetchImpl: opts.fetchImpl || throwingFetch(),
    env: opts.env !== undefined ? opts.env : ENV,
  });
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    return handler(body, opts);
  };
  fn.calls = calls;
  return fn;
}

function okJson(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('1. isSeuDireito: id padrão, outro bot e override por env', () => {
  assert.equal(lib.isSeuDireito(BOT), true);
  assert.equal(lib.isSeuDireito('site-nexa-20260923-live'), false);
  assert.equal(lib.isSeuDireito('outro-bot'), false);
  assert.equal(lib.isSeuDireito('site-custom', { SEU_DIREITO_BOT_ID: 'site-custom' }), true);
  assert.equal(lib.isSeuDireito(BOT, { SEU_DIREITO_BOT_ID: 'site-custom' }), false);
});

test('2. anonymousId: sha256 hex de 64 chars, determinístico, sem número cru', () => {
  const id = lib.anonymousId(PHONE);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, lib.anonymousId('55 11 99999-9999'));
  assert.notEqual(id, lib.anonymousId('5511888888888'));
  assert.equal(id, lib.anonymousId(PHONE));
});

test('3. sensibilidade criminal: assalto/roubo disparam handoff', () => {
  assert.deepEqual(lib.classifySensitivity('sofri um roubo ontem'), { sensitive: true, reason: 'criminal' });
  assert.deepEqual(lib.classifySensitivity('fui vítima de um assalto'), { sensitive: true, reason: 'criminal' });
  assert.deepEqual(lib.classifySensitivity('preciso de um boletim de ocorrência'), { sensitive: true, reason: 'criminal' });
});

test('4. sensibilidade violência doméstica tem razão própria', () => {
  assert.deepEqual(lib.classifySensitivity('meu marido me bate'), { sensitive: true, reason: 'violencia_domestica' });
  assert.deepEqual(lib.classifySensitivity('quero uma medida protetiva, lei maria da penha'), { sensitive: true, reason: 'violencia_domestica' });
});

test('5. sensibilidade urgência: prisão, despejo e suicídio', () => {
  assert.deepEqual(lib.classifySensitivity('estão me prendendo agora'), { sensitive: true, reason: 'urgencia' });
  assert.deepEqual(lib.classifySensitivity('quero me matar, não aguento mais'), { sensitive: true, reason: 'urgencia' });
  assert.deepEqual(lib.classifySensitivity('o despejo é hoje, preciso de ajuda urgente'), { sensitive: true, reason: 'urgencia' });
});

test('6. falsos positivos: "ameaça de negativação" não é sensível', () => {
  assert.deepEqual(lib.classifySensitivity('ameaça de negativação no Serasa, o que faço?'), { sensitive: false, reason: null });
  assert.deepEqual(lib.classifySensitivity('posso pedir demissão sem perder direitos?'), { sensitive: false, reason: null });
  assert.deepEqual(lib.classifySensitivity('meu patrão ameaçou me mandar embora'), { sensitive: false, reason: null });
});

test('7. detectCnj: formato CNJ, 20 dígitos corridos e negativos', () => {
  assert.equal(lib.detectCnj('meu processo é 1234567-89.2024.8.26.0100, e agora?'), '1234567-89.2024.8.26.0100');
  assert.equal(lib.detectCnj('segue o número 12345678901234567890'), '12345678901234567890');
  assert.equal(lib.detectCnj('meu processo 12345'), null);
  assert.equal(lib.detectCnj('quanto tempo demora uma ação trabalhista?'), null);
});

test('8. sensível: handoff geral sem chamar a function', async () => {
  const plan = await turn('sofri um roubo ontem, o que faço?');
  assert.equal(plan.handled, true);
  assert.equal(plan.reply, lib.SENSITIVE_GENERAL);
  assert.equal(plan.handoffRequested, true);
  assert.equal(plan.intent, 'handoff');
  assert.equal(plan.reason, 'sensitive_criminal');
});

test('9. violência doméstica: mensagem com 180 e 190, sem chamar a function', async () => {
  const plan = await turn('meu marido me bate, preciso de ajuda');
  assert.equal(plan.reply, lib.SENSITIVE_DV);
  assert.match(plan.reply, /180/);
  assert.match(plan.reply, /190/);
  assert.equal(plan.handoffRequested, true);
  assert.equal(plan.reason, 'sensitive_violencia_domestica');
});

test('10. CNJ colado: redirect + redação, sem chamar a function; needs_cnj da function idem', async () => {
  const plan = await turn('analisa meu processo 1234567-89.2024.8.26.0100 por favor');
  assert.equal(plan.reply, lib.CNJ_REDIRECT);
  assert.equal(plan.redactInbound, true);
  assert.equal(plan.redactText, '[número de processo omitido]');
  assert.equal(plan.reason, 'cnj_redirect');

  const fetchImpl = mockFetch(() => okJson({ needs_cnj: true, topic: 'outro', limit: 3, message: 'x', remaining_today: 3 }));
  const viaFunction = await turn('quero saber do meu processo', { fetchImpl });
  assert.equal(viaFunction.reply, lib.CNJ_REDIRECT);
  assert.equal(viaFunction.redactInbound, true);
  assert.equal(viaFunction.reason, 'cnj_from_function');
});

test('11. pedido de humano: handoff sem chamar a function', async () => {
  const plan = await turn('quero falar com um atendente');
  assert.equal(plan.reply, lib.SENSITIVE_GENERAL);
  assert.equal(plan.handoffRequested, true);
  assert.equal(plan.reason, 'requested_human');
  const plan2 = await turn('atendente, por favor');
  assert.equal(plan2.handoffRequested, true);
});

test('12. saudação: boas-vindas sem gastar pergunta e sem chamar a function', async () => {
  const plan = await turn('oi');
  assert.equal(plan.reply, lib.WELCOME);
  assert.equal(plan.reason, 'greeting');
  const plan2 = await turn('bom dia!');
  assert.equal(plan2.reply, lib.WELCOME);
});

test('13. pergunta: ask com corpo certo e resposta formatada em 3 partes', async () => {
  const fetchImpl = mockFetch(() => okJson(askOk()));
  const plan = await turn('fui demitida sem justa causa, quais são meus direitos?', { fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  const body = fetchImpl.calls[0];
  assert.equal(body.action, 'ask');
  assert.equal(body.channel, 'whatsapp');
  assert.equal(body.anonymous_id, lib.anonymousId(PHONE));
  assert.equal(body.question, 'fui demitida sem justa causa, quais são meus direitos?');
  assert.ok(!JSON.stringify(body).includes(PHONE), 'número cru não sai do SmartBots');

  assert.match(plan.reply, /\*O que a lei diz\*/);
  assert.match(plan.reply, /\*O que isso significa no seu caso\*/);
  assert.match(plan.reply, /\*Próximos passos\*/);
  assert.match(plan.reply, /\*Fundamento\*/);
  assert.match(plan.reply, /CLT, art\. 7º/);
  assert.match(plan.reply, /não é advogada/);
  assert.match(plan.reply, /Você ainda tem 2 perguntas gratuitas hoje\./);
  assert.match(plan.reply, /Quer a análise do seu caso\?/);
  assert.equal(plan.reason, 'answered');
});

test('14. restante: 1 pergunta no singular e 0 como última do dia', () => {
  const one = lib.formatAnswer(cannedAnswer(), [], false, 1);
  assert.match(one, /Você ainda tem 1 pergunta gratuita hoje\./);
  const zero = lib.formatAnswer(cannedAnswer(), [], false, 0);
  assert.match(zero, /Essa foi sua última pergunta gratuita de hoje\./);
  assert.doesNotMatch(zero, /Você ainda tem 0 perguntas/);
});

test('15. limite: ask 429 vira mensagem de limite; ask 400 repassa o erro', async () => {
  const limitFetch = mockFetch(() => okJson({ error: 'limite', limit: true, needs_signup: true, remaining_today: 0 }, 429));
  const plan = await turn('posso processar meu patrão?', { fetchImpl: limitFetch });
  assert.equal(plan.reply, lib.LIMIT_REACHED);
  assert.equal(plan.reason, 'limit_reached');

  const shortFetch = mockFetch(() => okJson({ error: 'Escreva sua dúvida com um pouco mais de detalhe (pelo menos 10 caracteres).' }, 400));
  const short = await turn('FGTS?', { fetchImpl: shortFetch });
  assert.match(short.reply, /mais de detalhe/);
  assert.equal(short.reason, 'ask_rejected');
});

test('16. needs_human da function: handoff sem exibir resposta automática', async () => {
  const fetchImpl = mockFetch(() => okJson({ sensitive: true, needs_human: true, reason: 'criminal', topic: 'outro', message: 'mensagem interna' }));
  // Pergunta inocente para o classificador do canal; a function sinaliza
  // needs_human (defesa em profundidade: o canal não pode confiar só nele).
  const plan = await turn('fui demitida, e agora?', { fetchImpl });
  assert.equal(plan.reply, lib.SENSITIVE_GENERAL);
  assert.equal(plan.handoffRequested, true);
  assert.equal(plan.reason, 'sensitive_from_function');
  assert.doesNotMatch(plan.reply, /mensagem interna/);
});

test('17. function fora do ar: indisponível, sem inventar resposta', async () => {
  const fetchImpl = async () => { throw new Error('fetch failed'); };
  const plan = await turn('fui demitida, e agora?', { fetchImpl });
  assert.equal(plan.reply, lib.UNAVAILABLE);
  assert.equal(plan.reason, 'function_unavailable');
  assert.doesNotMatch(plan.reply, /O que a lei diz/);
});

test('18. sem config: indisponível e fetch nunca chamado', async () => {
  const plan = await turn('fui demitida, e agora?', { env: {}, fetchImpl: throwingFetch() });
  assert.equal(plan.reply, lib.UNAVAILABLE);
  assert.equal(plan.reason, 'function_not_configured');
});

test('19. funil SIM: pede o consentimento, sem chamar a function', async () => {
  const answer = lib.formatAnswer(cannedAnswer(), askOk().sources, true, 2);
  const plan = await turn('SIM', { latestOutbound: answer });
  assert.equal(plan.reply, lib.CONSENT_REQUEST);
  assert.equal(plan.reason, 'funnel_yes');
});

test('20. consentimento SIM: lead com phone/name/consent; falha e sem nome cobertos', async () => {
  const fetchImpl = mockFetch(() => okJson({ ok: true, lead_id: 'lead-1' }));
  const plan = await turn('SIM', { latestOutbound: lib.CONSENT_REQUEST, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  const body = fetchImpl.calls[0];
  assert.equal(body.action, 'lead');
  assert.equal(body.channel, 'whatsapp');
  assert.equal(body.anonymous_id, lib.anonymousId(PHONE));
  assert.equal(body.name, 'Maria Silva');
  assert.equal(body.phone, PHONE);
  assert.equal(body.consent.granted, true);
  assert.equal(body.consent.method, 'whatsapp_reply_sim');
  assert.equal(body.consent.text, 'SIM');
  assert.ok(body.consent.at);
  assert.equal(plan.reply, lib.LEAD_REGISTERED);
  assert.equal(plan.reason, 'lead_registered');

  const failing = mockFetch(() => okJson({ error: 'x' }, 500));
  const failed = await turn('SIM', { latestOutbound: lib.CONSENT_REQUEST, fetchImpl: failing });
  assert.equal(failed.reply, lib.LEAD_FAILED);
  assert.equal(failed.reason, 'lead_failed');

  const noName = await turn('SIM', { latestOutbound: lib.CONSENT_REQUEST, name: '' });
  assert.equal(noName.reply, lib.LEAD_ASK_NAME);
  assert.equal(noName.reason, 'lead_name_missing');
});

test('21. consentimento NÃO: sem lead, mensagem educada', async () => {
  const plan = await turn('NÃO', { latestOutbound: lib.CONSENT_REQUEST });
  assert.equal(plan.reply, lib.CONSENT_DECLINED);
  assert.equal(plan.reason, 'consent_declined');
});

test('22. cadastro após o limite: register com name/email/consent + redação', async () => {
  const fetchImpl = mockFetch(() => okJson({ ok: true, registered: true, limit: 6, remaining_today: 6 }));
  const plan = await turn('Maria Silva, maria@email.com', { latestOutbound: lib.LIMIT_REACHED, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  const body = fetchImpl.calls[0];
  assert.equal(body.action, 'register');
  assert.equal(body.name, 'Maria Silva');
  assert.equal(body.email, 'maria@email.com');
  assert.equal(body.consent.granted, true);
  assert.equal(body.consent.method, 'whatsapp_register');
  assert.equal(plan.reply, lib.REGISTERED);
  assert.equal(plan.reason, 'registered');
  assert.equal(plan.redactInbound, true);
  assert.equal(plan.redactText, '[cadastro omitido]');
});

test('23. cadastro com formato inválido: pede o formato, sem chamar a function', async () => {
  const plan = await turn('só maria', { latestOutbound: lib.LIMIT_REACHED });
  assert.equal(plan.reply, lib.REGISTER_FORMAT);
  assert.equal(plan.reason, 'register_format');
});

test('24. formatação sem fontes: sem seção Fundamento (não inventa)', () => {
  const text = lib.formatAnswer(cannedAnswer(), [], false, 2);
  assert.doesNotMatch(text, /\*Fundamento\*/);
  assert.match(text, /\*O que a lei diz\*/);
  assert.match(text, /Você ainda tem 2 perguntas gratuitas hoje\./);
});

test('25. regressão dos marcadores: cada marcador é substring da mensagem real', () => {
  const cases = [
    [lib.STATE_MARKERS.consent, lib.CONSENT_REQUEST],
    [lib.STATE_MARKERS.register, lib.LIMIT_REACHED],
    [lib.STATE_MARKERS.funnel, lib.FUNNEL],
    [lib.STATE_MARKERS.leadName, lib.LEAD_ASK_NAME],
  ];
  for (const [marker, message] of cases) {
    assert.ok(
      lib.normalize(message).includes(marker),
      `marcador "${marker}" não é substring da mensagem enviada`,
    );
  }
  // E os marcadores de fato disparam o estado certo na máquina.
  assert.ok(lib.normalize(lib.formatAnswer(cannedAnswer(), [], false, 2)).includes(lib.STATE_MARKERS.funnel));
});

test('26. nenhuma mensagem fixa usa "sua vara"', () => {
  const fixed = [
    lib.WELCOME, lib.LIMIT_REACHED, lib.REGISTERED, lib.REGISTER_FORMAT,
    lib.REGISTER_FAILED, lib.CONSENT_REQUEST, lib.CONSENT_DECLINED,
    lib.LEAD_REGISTERED, lib.LEAD_ASK_NAME, lib.LEAD_FAILED,
    lib.SENSITIVE_GENERAL, lib.SENSITIVE_DV, lib.CNJ_REDIRECT,
    lib.UNAVAILABLE, lib.FUNNEL, lib.DISCLAIMER,
  ];
  assert.ok(fixed.length >= 16);
  for (const msg of fixed) {
    assert.doesNotMatch(msg, /sua vara/i, `mensagem fixa com "sua vara": ${msg.slice(0, 60)}`);
  }
});

test('27. humanPending: silêncio, handoff mantido, sem chamar a function', async () => {
  const plan = await turn('qualquer pergunta aqui', { humanPending: true });
  assert.equal(plan.reply, null);
  assert.equal(plan.handoffRequested, true);
  assert.equal(plan.reason, 'human_pending');
});
