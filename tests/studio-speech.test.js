import test from 'node:test';
import assert from 'node:assert/strict';
import { SPEECH_VOICES, validateSpeechInput, calculateSpeechChargeTzs, buildSpeechSsml, azureSpeechConfig } from '../studio-speech.js';

test('Swahili voice choices map to the two Tanzanian neural voices', () => {
  assert.equal(SPEECH_VOICES.rehema.id, 'sw-TZ-RehemaNeural');
  assert.equal(SPEECH_VOICES.daudi.id, 'sw-TZ-DaudiNeural');
});

test('speech input enforces voice choice and a duration-aware script limit', () => {
  assert.equal(validateSpeechInput({ voice: 'daudi', voiceText: 'Habari Tanzania', durationSeconds: 5 }).voiceId, 'sw-TZ-DaudiNeural');
  assert.throws(() => validateSpeechInput({ voice: 'other', voiceText: 'Habari' }), /Rehema au Daudi/);
  assert.throws(() => validateSpeechInput({ voiceText: 'x'.repeat(91), durationSeconds: 5 }), /herufi 90/);
});

test('Azure speech pricing charges by text character and applies the Studio markup', () => {
  assert.equal(calculateSpeechChargeTzs('', 2600, 4), 0);
  assert.equal(calculateSpeechChargeTzs('Habari', 2600, 4, 15), 1);
});

test('SSML escapes user text and only permits the two configured voices', () => {
  const ssml = buildSpeechSsml('A&B <bidhaa> "nzuri"', 'sw-TZ-RehemaNeural');
  assert.match(ssml, /A&amp;B &lt;bidhaa&gt; &quot;nzuri&quot;/);
  assert.throws(() => buildSpeechSsml('Hello', 'en-US-other'), /haijaruhusiwa/);
});

test('Azure Speech is fail-closed until both key and region exist', () => {
  assert.equal(azureSpeechConfig({}), null);
  assert.equal(azureSpeechConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: 'eastus' }).region, 'eastus');
  assert.equal(azureSpeechConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: 'https://bad' }), null);
});
