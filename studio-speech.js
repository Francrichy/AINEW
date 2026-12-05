import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

export const SPEECH_VOICES = Object.freeze({
  rehema: { id: 'sw-TZ-RehemaNeural', name: 'Rehema', gender: 'female' },
  daudi: { id: 'sw-TZ-DaudiNeural', name: 'Daudi', gender: 'male' }
});

export function validateSpeechInput({ voiceText = '', voice = 'rehema', durationSeconds = 5 } = {}) {
  const text = String(voiceText || '').trim();
  const selected = String(voice || 'rehema').toLowerCase();
  if (!Object.hasOwn(SPEECH_VOICES, selected)) {
    throw Object.assign(new Error('Chagua sauti ya Rehema au Daudi.'), { status: 400 });
  }
  const maxChars = Number(durationSeconds) * 18;
  if (text.length > maxChars) {
    throw Object.assign(new Error('Mazungumzo ni marefu kwa video hii. Punguza hadi herufi ' + maxChars + ' ili sauti isikatike.'), { status: 400 });
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) {
    throw Object.assign(new Error('Ondoa alama zisizokubalika kwenye maandishi ya sauti.'), { status: 400 });
  }
  return { voiceText: text, voice: selected, voiceId: SPEECH_VOICES[selected].id, maxChars };
}

export function calculateSpeechChargeTzs(text, usdTzs, markup = 4, usdPerMillionChars = 15) {
  const characters = String(text || '').length;
  if (!characters) return 0;
  const fx = Number(usdTzs), multiplier = Number(markup), rate = Number(usdPerMillionChars);
  if (![fx, multiplier, rate].every(Number.isFinite) || fx <= 0 || multiplier < 1 || rate <= 0) {
    throw new Error('Viwango vya bei ya Azure Speech si sahihi.');
  }
  return Math.ceil((characters * rate / 1_000_000) * fx * multiplier - 1e-9);
}

export function buildSpeechSsml(text, voiceId) {
  if (!Object.values(SPEECH_VOICES).some(voice => voice.id === voiceId)) {
    throw new Error('Sauti ya Kiswahili haijaruhusiwa.');
  }
  const escaped = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  return '<speak version="1.0" xml:lang="sw-TZ"><voice name="' + voiceId + '">' + escaped + '</voice></speak>';
}

export function azureSpeechConfig(env = process.env) {
  const key = String(env.AZURE_SPEECH_KEY || '').trim();
  const region = String(env.AZURE_SPEECH_REGION || '').trim().toLowerCase();
  if (!key || !/^[a-z0-9-]{2,40}$/.test(region)) return null;
  return { key, region };
}

export async function synthesizeSwahiliSpeech({ text, voiceId, env = process.env }) {
  const config = azureSpeechConfig(env);
  if (!config) throw Object.assign(new Error('Azure Speech haijaunganishwa. Admin anahitaji kuweka AZURE_SPEECH_KEY na AZURE_SPEECH_REGION.'), { status: 503 });
  const response = await fetch('https://' + config.region + '.tts.speech.microsoft.com/cognitiveservices/v1', {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': config.key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
      'User-Agent': 'Mlimani-Labs-Studio'
    },
    body: buildSpeechSsml(text, voiceId),
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    const error = new Error('Azure Speech imeshindwa kutengeneza sauti (' + response.status + ').');
    error.status = response.status >= 400 && response.status < 500 ? 502 : response.status;
    error.providerDetail = detail;
    throw error;
  }
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  if (type && !type.includes('audio') && !type.includes('octet-stream')) {
    throw new Error('Azure Speech haikurudisha faili la audio linalotarajiwa.');
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length < 128 || audio.length > 10 * 1024 * 1024 || audio.toString('ascii', 0, 3) !== 'ID3' && !(audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)) {
    throw new Error('Faili la sauti kutoka Azure halijapita ukaguzi wa MP3.');
  }
  return audio;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('FFmpeg haikupatikana kwenye server.'));
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('FFmpeg imeshindwa kuchanganya sauti: ' + stderr.slice(-900))));
  });
}

export async function mixVideoWithSpeech({ videoBytes, speechBytes, durationSeconds }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mlimani-speech-'));
  const inputVideo = path.join(dir, 'pika.mp4');
  const inputSpeech = path.join(dir, 'swahili.mp3');
  const outputVideo = path.join(dir, 'final.mp4');
  try {
    await Promise.all([writeFile(inputVideo, videoBytes), writeFile(inputSpeech, speechBytes)]);
    const common = ['-y', '-i', inputVideo, '-i', inputSpeech];
    const output = ['-map', '0:v:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', String(durationSeconds), '-movflags', '+faststart', outputVideo];
    try {
      await runFfmpeg([...common, '-filter_complex', '[0:a:0]volume=0.22[amb];[1:a:0]volume=1.0[voice];[amb][voice]amix=inputs=2:duration=longest:dropout_transition=2[a]', '-map', '[a]', ...output]);
    } catch {
      await runFfmpeg([...common, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', String(durationSeconds), '-movflags', '+faststart', outputVideo]);
    }
    const info = await stat(outputVideo);
    if (!info.size) throw new Error('FFmpeg imetoa faili tupu.');
    return await readFile(outputVideo);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
