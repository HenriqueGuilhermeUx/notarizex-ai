'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const voice = require('../netlify/functions/lib/whatsapp-voice');

const audioMsg = (kapso = {}) => ({ id: 'wamid.1', type: 'audio', audio: { id: 'media_1', mime_type: 'audio/ogg; codecs=opus', voice: true }, kapso });

test('reconhece áudio e ignora texto', () => {
  assert.equal(voice.inboundAudio({ type: 'text', text: { body: 'oi' } }), null);
  const a = voice.inboundAudio(audioMsg({ transcript: { text: 'quero saber do pix' }, media_url: 'https://api.kapso.ai/media/1' }));
  assert.equal(a.mediaId, 'media_1');
  assert.equal(a.transcript, 'quero saber do pix');
  assert.equal(a.mediaUrl, 'https://api.kapso.ai/media/1');
});

test('usa a transcrição do Kapso quando existe', async () => {
  const r = await voice.resolveInboundText(audioMsg({ transcript: { text: 'Bom dia' } }), '', {});
  assert.deepEqual(r, { text: 'Bom dia', fromAudio: true, source: 'kapso' });
});

test('transcreve pela OpenAI quando o Kapso não trouxe texto', async () => {
  const calls = [];
  const client = { media: { download: async () => new Uint8Array([1, 2, 3, 4]).buffer } };
  const fetchImpl = async (url, init) => {
    calls.push(url);
    assert.equal(init.headers.Authorization, 'Bearer sk-test');
    return new Response(JSON.stringify({ text: 'qual o horário de vocês?' }), { status: 200 });
  };
  const r = await voice.resolveInboundText(audioMsg(), '', { client, phoneNumberId: 'p1', openAiApiKey: 'sk-test', fetchImpl });
  assert.deepEqual(r, { text: 'qual o horário de vocês?', fromAudio: true, source: 'openai' });
  assert.deepEqual(calls, ['https://api.openai.com/v1/audio/transcriptions']);
});

test('falha na transcrição vira texto vazio (o bot pede para escrever)', async () => {
  const client = { media: { download: async () => { throw new Error('x'); } } };
  const r = await voice.resolveInboundText(audioMsg(), '', { client, openAiApiKey: 'k' });
  assert.equal(r.text, '');
  assert.equal(r.source, 'failed');
  assert.match(voice.AUDIO_NOT_UNDERSTOOD, /não consegui entender/);
});

test('não baixa mídia de URL fora do Kapso', async () => {
  let fetched = false;
  const msg = audioMsg({ media_url: 'https://evil.example/a.ogg' });
  const r = await voice.resolveInboundText(msg, '', { client: null, openAiApiKey: 'k', fetchImpl: async () => { fetched = true; return new Response('x'); } });
  assert.equal(fetched, false);
  assert.equal(r.source, 'failed');
});

test('áudio grande demais é recusado antes de baixar', async () => {
  const msg = audioMsg({ media_data: { byte_size: 20 * 1024 * 1024 } });
  const r = await voice.resolveInboundText(msg, '', { client: { media: { download: async () => { throw new Error('não deveria baixar'); } } }, openAiApiKey: 'k' });
  assert.equal(r.error, 'audio_too_large');
});

test('texto falado tira links, markdown e emojis', () => {
  assert.equal(voice.speakableText('*Oi!* 😀 Veja https://x.com/abc agora.'), 'Oi! Veja agora.');
  assert.equal(voice.speakableText('https://x.com'), null);
  const long = 'Frase longa de teste. '.repeat(60);
  assert.ok(voice.speakableText(long).length <= 700);
});

test('só responde com voz se o cliente mandou áudio e o bot tem voz ligada', () => {
  assert.equal(voice.shouldReplyWithVoice({ cfg: { voice_replies: true }, fromAudio: true, reply: 'Claro!' }), true);
  assert.equal(voice.shouldReplyWithVoice({ cfg: { voice_replies: true }, fromAudio: false, reply: 'Claro!' }), false);
  assert.equal(voice.shouldReplyWithVoice({ cfg: { voice_replies: false }, fromAudio: true, reply: 'Claro!' }), false);
  assert.equal(voice.shouldReplyWithVoice({ cfg: {}, fromAudio: true, reply: 'Claro!' }), false);
});

test('nota de voz: Kokoro primeiro, OpenAI de reserva, sempre em OPUS', async () => {
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(url);
    assert.equal(JSON.parse(init.body).response_format, 'opus');
    if (url.includes('kokoro')) return new Response('down', { status: 503 });
    return new Response(new Uint8Array([79, 103, 103, 83]), { status: 200 });
  };
  const env = { SMARTBOT_TTS_PROVIDER: 'kokoro', KOKORO_TTS_URL: 'https://kokoro.interno', OPENAI_API_KEY: 'k' };
  const buf = await voice.synthesizeVoiceNote('Olá', { env, fetchImpl });
  assert.equal(buf.toString(), 'OggS');
  assert.deepEqual(urls, ['https://kokoro.interno/v1/audio/speech', 'https://api.openai.com/v1/audio/speech']);
});

test('envio da nota de voz sobe a mídia e manda como voz', async () => {
  const sent = {};
  const client = {
    media: { upload: async (p) => { sent.upload = p; return { id: 'm9' }; } },
    messages: { sendAudio: async (p) => { sent.audio = p; return { messages: [{ id: 'wamid.voice' }] }; } },
  };
  const fetchImpl = async () => new Response(new Uint8Array([1, 2]), { status: 200 });
  const r = await voice.sendVoiceNote({ client, phoneNumberId: 'p1', to: '5511999999999', text: 'Tudo certo!', env: { OPENAI_API_KEY: 'k' }, fetchImpl });
  assert.equal(sent.upload.type, 'audio/ogg');
  assert.deepEqual(sent.audio.audio, { id: 'm9', voice: true });
  assert.equal(r.messages[0].id, 'wamid.voice');
});
