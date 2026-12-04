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
    resolution: '720p',
    quality: 'standard',
    avatar: null,
    imageDataUrl: null
  });
});

test('LTX request validation generates a fresh valid seed when none is supplied', () => {
  const seeds = Array.from({ length: 12 }, () => validateLtx25Request({ prompt: 'A calm ocean at sunrise' }).seed);
  assert.ok(seeds.every(seed => Number.isInteger(seed) && seed >= 0 && seed <= 2147483647));
  assert.ok(new Set(seeds).size > 1, 'default seed should vary between requests');
});

test('LTX request validation rejects empty prompts, unsupported durations and invalid seeds', () => {
  assert.throws(() => validateLtx25Request({ prompt: ' ' }), /maelezo ya video/);
  assert.throws(() => validateLtx25Request({ prompt: 'test', durationSeconds: 15 }), /sekunde 6, 8 au 10/);
  assert.throws(() => validateLtx25Request({ prompt: 'test', seed: -1 }), /Seed si sahihi/);
});

test('LTX request validation supports 720p and 1080p only', () => {
  assert.equal(validateLtx25Request({ prompt: 'Test', resolution: '720p' }).resolution, '720p');
  assert.equal(validateLtx25Request({ prompt: 'Test', resolution: '1080p' }).resolution, '1080p');
  assert.throws(() => validateLtx25Request({ prompt: 'Test', resolution: '4K' }), /Chagua 720p au 1080p/);
});

test('LTX price estimate multiplies the approved per-second rate by exact clip duration', () => {
  assert.equal(calculateLtx25Charge(10, 345), 3450);
  assert.equal(calculateLtx25Charge(6, 495), 2970);
  assert.throws(() => calculateLtx25Charge(0, 350));
  assert.throws(() => calculateLtx25Charge(10, -1));
});

test('LTX request validation accepts only the two curated Mlimani avatars', () => {
  assert.equal(validateLtx25Request({ prompt: 'Ngina walks into a room', avatar: 'ngina' }).avatar, 'ngina');
  assert.equal(validateLtx25Request({ prompt: 'Ethan speaks to camera', avatar: 'ethan' }).avatar, 'ethan');
  assert.throws(() => validateLtx25Request({ prompt: 'A presenter', avatar: 'unknown' }), /Chagua Ngina au Ethan/);
});

test('LTX request validation accepts a bounded JPEG data URL and rejects conflicting references', () => {
  const imageDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  assert.equal(validateLtx25Request({ prompt: 'A beach at sunrise', imageDataUrl }).imageDataUrl, imageDataUrl);
  assert.throws(() => validateLtx25Request({ prompt: 'A presenter', avatar: 'ngina', imageDataUrl }), /usichague vyote/);
  assert.throws(() => validateLtx25Request({ prompt: 'A beach', imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), /JPEG, PNG au WebP/);
});
