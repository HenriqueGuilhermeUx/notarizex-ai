// MyDataMed → SmartBots: provisionamento do bot da clínica (draft).
//
// POST /.netlify/functions/mydatamed-activation
// Header: x-mydatamed-secret = MYDATAMED_ACTIVATION_SECRET (comparação em
// tempo constante). Sem o segredo, 401. Sem MYDATAMED_ACTIVATION_SECRET
// configurado, 503 — a ponte nasce desligada.
//
// O que faz: cria (ou atualiza) website_bots + smartbot_profiles +
// smartbot_knowledge com o template "MyDataMed Clínica" e devolve o bot_id.
// O que NÃO faz: não toca o Kapso, não cria smartbot_whatsapp_config, não
// conecta número nenhum, não envia mensagem. A conexão do número continua
// sendo o Embedded Signup da Kapso, feito pelo profissional, e só acontece
// quando houver número livre (fila de espera no portal, caso contrário).
//
// Antes da primeira execução, confirmar as colunas de smartbot_profiles e
// smartbot_knowledge no Supabase do SmartBots — os nomes usados aqui são os
// mesmos que smartbot-brain.js lê (assistant_name, tone, primary_goal,
// qualification_questions, guardrails, handoff_triggers, lead_fields,
// intent_guidance, ai_model, memory_messages).
//
// Body:
// {
//   "professional_user_id": "uuid do auth.users no MyDataMed",
//   "clinic": { "clinic_name", "display_name", "specialty", "city", "state",
//     "address", "insurances": [], "booking_url", "precheck_url",
//     "standard_answers": { "horarios", "convenio", "valores", "endereco", "retorno" } },
//   "handoff": { "contact_name", "contact_channel", "hours" }
// }

const { timingSafeEqual } = require('node:crypto');
const {
  MYDATAMED_CLINIC_PROFILE,
  buildClinicKnowledge,
} = require('./lib/mydatamed-clinic-profile');

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-mydatamed-secret',
  'Access-Control-Allow-Methods': 'OPTIONS,POST',
};

function reply(statusCode, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

function safeEqual(received, expected) {
  if (!received || !expected) return false;
  const a = Buffer.from(String(received));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

async function db(path, options = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase nao configurado');
  return fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.headers || {}),
    },
  });
}

async function asRows(response, label) {
  if (!response.ok) throw new Error(`${label}: ${(await response.text()).slice(0, 500)}`);
  const raw = await response.text();
  return raw ? JSON.parse(raw) : [];
}

function clean(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return reply(200, { ok: true });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method_not_allowed' });

  const expectedSecret = process.env.MYDATAMED_ACTIVATION_SECRET || '';
  if (!expectedSecret) return reply(503, { error: 'bridge_not_configured' });
  if (!safeEqual(event.headers['x-mydatamed-secret'] || event.headers['X-Mydatamed-Secret'] || '', expectedSecret)) {
    return reply(401, { error: 'unauthorized' });
  }

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return reply(400, { error: 'invalid_json' });
  }

  const professionalUserId = clean(body.professional_user_id);
  if (!professionalUserId) return reply(400, { error: 'professional_user_id obrigatório' });
  const clinic = body.clinic && typeof body.clinic === 'object' ? body.clinic : {};
  const handoff = body.handoff && typeof body.handoff === 'object' ? body.handoff : {};

  const botId = `mydatamed-${professionalUserId}`;
  const companyName = clean(clinic.clinic_name || clinic.display_name || 'Clínica MyDataMed');

  try {
    // 1) Bot (website_bots) — sem pagamento, sem número. Status 'active' aqui
    // significa "perfil pronto", não "respondendo no WhatsApp": o bot só
    // responde depois da conexão do número via Kapso.
    const botRow = {
      bot_id: botId,
      company_name: companyName,
      business_description: MYDATAMED_CLINIC_PROFILE.business_context,
      knowledge_text: buildClinicKnowledge(clinic).map((item) => `${item.title}\n${item.content}`).join('\n\n'),
      plan: 'mydatamed',
      status: 'active',
    };
    const botRes = await db('website_bots', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(botRow),
    });
    await asRows(botRes, 'website_bots');

    // 2) Perfil do cérebro (smartbot_profiles) com o template da clínica.
    const profileRow = {
      bot_id: botId,
      active: true,
      assistant_name: MYDATAMED_CLINIC_PROFILE.assistant_name,
      language: MYDATAMED_CLINIC_PROFILE.language,
      tone: MYDATAMED_CLINIC_PROFILE.tone,
      primary_goal: MYDATAMED_CLINIC_PROFILE.primary_goal,
      business_context: MYDATAMED_CLINIC_PROFILE.business_context,
      audience: MYDATAMED_CLINIC_PROFILE.audience,
      response_style: MYDATAMED_CLINIC_PROFILE.response_style,
      qualification_questions: MYDATAMED_CLINIC_PROFILE.qualification_questions,
      guardrails: MYDATAMED_CLINIC_PROFILE.guardrails,
      handoff_triggers: MYDATAMED_CLINIC_PROFILE.handoff_triggers,
      lead_fields: MYDATAMED_CLINIC_PROFILE.lead_fields,
      intent_guidance: MYDATAMED_CLINIC_PROFILE.intent_guidance,
      ai_model: MYDATAMED_CLINIC_PROFILE.ai_model,
      memory_messages: MYDATAMED_CLINIC_PROFILE.memory_messages,
    };
    const profileRes = await db('smartbot_profiles', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(profileRow),
    });
    await asRows(profileRes, 'smartbot_profiles');

    // 3) Base de conhecimento inicial (dados do portal, só administrativo).
    const knowledge = buildClinicKnowledge({ ...clinic, standard_answers: clinic.standard_answers || {} });
    for (const item of knowledge) {
      const res = await db('smartbot_knowledge', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({
          bot_id: botId,
          title: item.title,
          content: item.content,
          source_type: item.source_type,
          is_active: true,
        }),
      });
      await asRows(res, 'smartbot_knowledge');
    }

    return reply(201, {
      ok: true,
      bot_id: botId,
      company_name: companyName,
      scheduling_template: MYDATAMED_CLINIC_PROFILE.scheduling_template,
      handoff,
      next_steps: [
        'Perfil "MyDataMed Clínica" aplicado no SmartBots.',
        'Próximo passo: conectar o número da clínica via Kapso Embedded Signup (whatsapp-config.js). Sem número livre, o profissional fica na fila de espera — nada é contratado aqui.',
        'Depois: o bot emite eventos para o portal (smartbot.appointment_*, smartbot.precheck_completed, smartbot.handoff_requested).',
      ],
      limits: {
        never: ['diagnóstico', 'prescrição', 'interpretação de exame', 'triagem médica (COFEN 735/2024)', 'promessa de resultado clínico ou cura'],
      },
    });
  } catch (error) {
    return reply(500, { error: error.message || 'activation_failed' });
  }
};
