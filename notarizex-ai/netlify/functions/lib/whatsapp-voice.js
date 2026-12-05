'use strict';
// Áudio no WhatsApp (SmartBots e Theo/Nexa):
// - entende o áudio recebido (transcrição do Kapso ou, na falta dela, da OpenAI);
// - quando o cliente falou por áudio e o bot tem voz ligada, manda também uma nota de voz.
// O texto da resposta continua sendo enviado sempre: links, valores e chaves ficam legíveis.

const MAX_AUDIO_BYTES = 8 * 1024 * 1024; // ~8 min de nota de voz
const MAX_SPOKEN_CHARS = 700;

function clean(v) { return String(v || '').trim(); }

/** Dados do áudio recebido, ou null se a mensagem não for áudio. */
function inboundAudio(message) {
  const m = message || {};
  const audio = m.audio || (m.type === 'audio' ? {} : null);
  if (!audio) return null;
  const kapso = m.kapso || {};
  const media = kapso.media_data || {};
  const transcript = clean(kapso.transcript && kapso.transcript.text);
  return {
    mediaId: clean(audio.id) || null,
    mimeType: clean(audio.mime_type || media.content_type) || 'audio/ogg',
    mediaUrl: clean(kapso.media_url || media.url) || null,
    byteSize: Number(media.byte_size) || null,
    voice: audio.voice !== false,
    transcript: transcript || null,
  };
}

/** Transcrição em português pela OpenAI. */
async function transcribeAudio(bytes, mimeType, { apiKey, fetchImpl = fetch, model } = {}) {
  if (!apiKey) throw new Error('transcription_not_configured');
  if (!bytes || !bytes.length) throw new Error('audio_empty');
  if (bytes.length > MAX_AUDIO_BYTES) throw new Error('audio_too_large');
  const form = new FormData();
  const ext = /mpeg|mp3/.test(mimeType) ? 'mp3' : /mp4|m4a|aac/.test(mimeType) ? 'm4a' : 'ogg';
  form.append('file', new Blob([bytes], { type: mimeType || 'audio/ogg' }), `audio.${ext}`);
  form.append('model', model || process.env.SMARTBOT_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe');
  form.append('language', 'pt');
  const r = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) throw new Error(`transcription_http_${r.status}`);
  const j = await r.json().catch(() => ({}));
  return clean(j.text);
}

function toBuffer(result) {
  if (!result) return null;
  if (Buffer.isBuffer(result)) return result;
  if (result instanceof ArrayBuffer) return Buffer.from(result);
  if (ArrayBuffer.isView(result)) return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  return null;
}

/** Baixa o áudio pelo SDK do Kapso; se falhar, pela URL de mídia do Kapso. */
async function downloadAudio(audio, { client, phoneNumberId, apiKey, fetchImpl = fetch }) {
  if (audio.byteSize && audio.byteSize > MAX_AUDIO_BYTES) throw new Error('audio_too_large');
  if (client && audio.mediaId) {
    try {
      const result = await client.media.download({ mediaId: audio.mediaId, phoneNumberId });
      const buf = toBuffer(result) || (result && typeof result.arrayBuffer === 'function' ? Buffer.from(await result.arrayBuffer()) : null);
      if (buf && buf.length) return buf;
    } catch (_) { /* tenta a URL abaixo */ }
  }
  if (audio.mediaUrl && /^https:\/\/([a-z0-9-]+\.)*kapso\.ai\//i.test(audio.mediaUrl)) {
    const r = await fetchImpl(audio.mediaUrl, { headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(20000) });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
  }
  throw new Error('audio_download_failed');
}

/**
 * Texto que o bot deve processar. Para áudio: transcrição do Kapso, senão da OpenAI.
 * Retorna { text, fromAudio, source } — text vazio quando não deu para entender.
 */
async function resolveInboundText(message, fallbackText, deps = {}) {
  const audio = inboundAudio(message);
  if (!audio) return { text: clean(fallbackText), fromAudio: false, source: 'text' };
  if (audio.transcript) return { text: audio.transcript, fromAudio: true, source: 'kapso' };
  try {
    const bytes = await downloadAudio(audio, deps);
    const text = await transcribeAudio(bytes, audio.mimeType, { apiKey: deps.openAiApiKey, fetchImpl: deps.fetchImpl });
    return { text, fromAudio: true, source: text ? 'openai' : 'empty' };
  } catch (error) {
    return { text: '', fromAudio: true, source: 'failed', error: error.message };
  }
}

const AUDIO_NOT_UNDERSTOOD =
  'Recebi seu áudio, mas não consegui entender. Pode me mandar por escrito ou gravar de novo?';

/** Versão da resposta para falar: sem links, markdown nem emojis. Null se não fizer sentido falar. */
function speakableText(reply) {
  let t = clean(reply)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_~`>#]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length < 2) return null;
  if (t.length > MAX_SPOKEN_CHARS) {
    const cut = t.slice(0, MAX_SPOKEN_CHARS);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    t = (end > 200 ? cut.slice(0, end + 1) : cut).trim();
  }
  return t;
}

/** Só responde em voz se o cliente falou por áudio e o bot tem voz ligada. */
function shouldReplyWithVoice({ cfg, fromAudio, reply }) {
  return Boolean(cfg && cfg.voice_replies === true && fromAudio && speakableText(reply));
}

/** Nota de voz em OGG/OPUS (formato de áudio de voz do WhatsApp). */
async function synthesizeVoiceNote(text, { env = process.env, fetchImpl = fetch } = {}) {
  const useKokoro = env.SMARTBOT_TTS_PROVIDER === 'kokoro' && clean(env.KOKORO_TTS_URL);
  const attempts = [];
  if (useKokoro) {
    attempts.push({
      url: `${clean(env.KOKORO_TTS_URL).replace(/\/$/, '')}/v1/audio/speech`,
      headers: env.KOKORO_TTS_API_KEY ? { Authorization: `Bearer ${env.KOKORO_TTS_API_KEY}` } : {},
      body: { model: 'kokoro', voice: clean(env.KOKORO_TTS_VOICE) || 'pf_dora', input: text, response_format: 'opus' },
    });
  }
  if (env.OPENAI_API_KEY) {
    attempts.push({
      url: 'https://api.openai.com/v1/audio/speech',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      body: {
        model: clean(env.SMARTBOT_TTS_MODEL) || 'gpt-4o-mini-tts',
        voice: clean(env.SMARTBOT_TTS_VOICE) || 'coral',
        input: text,
        response_format: 'opus',
        instructions: 'Fale em português brasileiro natural, cordial e claro, como um atendente de WhatsApp.',
      },
    });
  }
  for (const attempt of attempts) {
    try {
      const r = await fetchImpl(attempt.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...attempt.headers },
        body: JSON.stringify(attempt.body),
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length) return buf;
    } catch (_) { /* próxima opção */ }
  }
  throw new Error('voice_synthesis_unavailable');
}

/** Sobe a nota de voz e envia como áudio de voz. Retorna a resposta do envio ou null. */
async function sendVoiceNote({ client, phoneNumberId, to, text, env, fetchImpl }) {
  const spoken = speakableText(text);
  if (!spoken) return null;
  const audio = await synthesizeVoiceNote(spoken, { env, fetchImpl });
  const uploaded = await client.media.upload({
    phoneNumberId,
    type: 'audio/ogg',
    file: new Blob([audio], { type: 'audio/ogg' }),
    fileName: 'resposta.ogg',
  });
  const mediaId = uploaded && uploaded.id;
  if (!mediaId) throw new Error('voice_upload_failed');
  return client.messages.sendAudio({ phoneNumberId, to, audio: { id: mediaId, voice: true } });
}

module.exports = {
  MAX_AUDIO_BYTES,
  AUDIO_NOT_UNDERSTOOD,
  inboundAudio,
  transcribeAudio,
  downloadAudio,
  resolveInboundText,
  speakableText,
  shouldReplyWithVoice,
  synthesizeVoiceNote,
  sendVoiceNote,
};
