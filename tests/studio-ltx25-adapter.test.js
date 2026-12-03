import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLtx25Charge, validateLtx25Request } from '../studio-ltx25-adapter.js';

test('LTX request validation accepts the pilot duration and aspect-ratio contract', () => {
  assert.deepEqual(validateLtx25Request({
    prompt: 'A sunrise over Mount Kilimanjaro',
    durationSeconds: 8,
    aspectRatio: '9:16',
    seed: 12
  }), {
    prompt: 'A sunrise over Mount Kilimanjaro',
    durationSeconds: 8,
    aspectRatio: '9:16',
    seed: 12,
    quality: 'standard'
  });
});

test('LTX request validation rejects empty prompts, unsupported durations and invalid seeds', () => {
  assert.throws(() => validateLtx25Request({ prompt: ' ' }), /maelezo ya video/);
  assert.throws(() => validateLtx25Request({ prompt: 'test', durationSeconds: 15 }), /sekunde 6, 8 au 10/);
  assert.throws(() => validateLtx25Request({ prompt: 'test', seed: -1 }), /Seed si sahihi/);
});

test('LTX price estimate multiplies the approved per-second rate by exact clip duration', () => {
  assert.equal(calculateLtx25Charge(10, 350), 3500);
  assert.equal(calculateLtx25Charge(6, 500), 3000);
  assert.throws(() => calculateLtx25Charge(0, 350));
  assert.throws(() => calculateLtx25Charge(10, -1));
});
