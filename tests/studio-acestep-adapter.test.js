import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAcestepPayload } from '../studio-acestep-adapter.js';

test('ACE-Step payload uses the Mlimani Music Amapiano defaults', () => {
  const payload = buildAcestepPayload({
    prompt: 'South African Amapiano, deep rolling log drum and warm baritone vocals',
    lyrics: '[Chorus] Bwana ni mchungaji wangu',
    durationSeconds: 60,
    bpm: 135,
    vocalLanguage: 'sw',
  }, {});
  assert.equal(payload.model, 'acestep-v15-turbo');
  assert.equal(payload.lm_model_path, 'acestep-5Hz-lm-0.6B');
  assert.equal(payload.bpm, 135);
  assert.equal(payload.audio_duration, 60);
  assert.equal(payload.vocal_language, 'sw');
  assert.equal(payload.audio_format, 'mp3');
  assert.equal(payload.batch_size, 1);
  assert.match(payload.lyrics, /Bwana ni mchungaji wangu/);
});

test('instrumental ACE-Step payload removes lyrics and explicitly requests no vocals', () => {
  const payload = buildAcestepPayload({
    prompt: 'South African Amapiano instrumental',
    lyrics: 'This should not be sent',
    instrumental: true,
  }, {});
  assert.equal(payload.lyrics, '');
  assert.match(payload.prompt, /no singing.*no spoken voice.*no vocals/i);
});
