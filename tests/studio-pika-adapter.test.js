import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePikaPrice, calculatePikaSubscriptionCredits, validatePikaRequest, parsePikaUrl, buildPikaPrompt } from '../studio-pika-adapter.js';

test('Pika pricing uses the approved Billing Admin customer rates for all launch resolutions', () => {
  assert.equal(calculatePikaPrice(5, '480p', 2600, 4).customerPricePerSecondTzs, 180);
  assert.equal(calculatePikaPrice(5, '480p', 2600, 4).estimatedChargeTzs, 900);
  assert.equal(calculatePikaPrice(10, '480p', 2600, 4).estimatedChargeTzs, 1800);
  assert.equal(calculatePikaPrice(5, '768p', 2600, 4).estimatedChargeTzs, 1800);
  assert.equal(calculatePikaPrice(5, '1080p', 2600, 4).estimatedChargeTzs, 2475);
  assert.equal(calculatePikaPrice(5, '2k', 2600, 4).customerPricePerSecondTzs, 300);
  assert.equal(calculatePikaPrice(5, '2k', 2600, 4).estimatedChargeTzs, 1500);
  assert.equal(calculatePikaPrice(5, '4k', 2600, 4).customerPricePerSecondTzs, 500);
  assert.equal(calculatePikaPrice(5, '4k', 2600, 4).estimatedChargeTzs, 2500);
});

test('Pika native audio and dialogue do not add a separate speech charge', () => {
  const estimate = calculatePikaPrice(5, '480p', 2600, 4);
  assert.equal(estimate.videoChargeTzs, 900);
  assert.equal(estimate.speechChargeTzs, 0);
  assert.equal(estimate.estimatedChargeTzs, 900);
});

test('Pika customer request accepts 5, 10 and 15 second clips at the three agreed resolutions', () => {
  for (const durationSeconds of [5, 10, 15]) {
    for (const resolution of ['480p', '768p', '1080p']) {
      const result = validatePikaRequest({ prompt: 'A cinematic product video', durationSeconds, resolution });
      assert.equal(result.durationSeconds, durationSeconds);
      assert.equal(result.resolution, resolution);
    }
  }
});

test('Pika request rejects unsupported durations, resolutions and conflicting image inputs', () => {
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', durationSeconds: 6 }), /sekunde 5, 10 au 15/);
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', resolution: '720p' }), /ubora wa 480p, 720p au 1080p/);
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', resolution: '2k' }), /ubora wa 480p, 720p au 1080p/);
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', resolution: '4k' }), /ubora wa 480p, 720p au 1080p/);
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', avatar: 'ngina', imageDataUrl: 'data:image/png;base64,aGVsbG8=' }), /usichague vyote/);
});

test('Pika request defaults to 768p and 16:9 and validates image format', () => {
  const result = validatePikaRequest({ prompt: 'Valid prompt' });
  assert.equal(result.resolution, '768p');
  assert.equal(result.aspectRatio, '16:9');
  assert.throws(() => validatePikaRequest({ prompt: 'Valid prompt', imageDataUrl: 'not-an-image' }), /JPEG, PNG au WebP/);
});

test('Pika media URLs require HTTPS and an approved Pika host', () => {
  assert.equal(parsePikaUrl('https://cdn.pika.art/video.mp4').hostname, 'cdn.pika.art');
  assert.throws(() => parsePikaUrl('http://cdn.pika.art/video.mp4'), /seva salama ya huduma/);
  assert.throws(() => parsePikaUrl('https://example.com/video.mp4'), /seva salama ya huduma/);
  assert.throws(() => parsePikaUrl('https://cdn.pika.art.evil.example/video.mp4'), /seva salama ya huduma/);
  assert.equal(parsePikaUrl('https://upload.r2.pika.art/signed', { upload: true }).hostname, 'upload.r2.pika.art');
  assert.throws(() => parsePikaUrl('https://cdn.pika.art/signed', { upload: true }), /seva salama ya huduma/);
});

test('Pika request carries bounded dialogue and asks the model for synchronized native speech and lip movement', () => {
  const result = validatePikaRequest({ prompt: 'Product film', durationSeconds: 10, voice: 'daudi', voiceText: 'Karibu Tanzania' });
  assert.equal(result.voiceId, 'daudi');
  assert.equal(result.voiceText, 'Karibu Tanzania');
  assert.throws(() => validatePikaRequest({ prompt: 'Product film', durationSeconds: 5, voiceText: 'x'.repeat(91) }), /herufi 90/);
  const prompt = buildPikaPrompt(result.prompt, result.voiceText, result.voice);
  assert.match(prompt, /Karibu Tanzania/);
  assert.match(prompt, /natural adult Tanzanian man/);
  assert.match(prompt, /synchronized native stereo audio and natural mouth movements/);
  assert.throws(() => validatePikaRequest({ prompt: 'x'.repeat(8000), durationSeconds: 5, voiceText: 'Habari' }), /Punguza maelezo ya video/);
});


test('monthly video-credit rates follow the approved resolution tiers', () => {
  assert.equal(calculatePikaSubscriptionCredits(5, '480p'), 400);
  assert.equal(calculatePikaSubscriptionCredits(5, '768p'), 750);
  assert.equal(calculatePikaSubscriptionCredits(5, '1080p'), 1000);
  assert.equal(calculatePikaSubscriptionCredits(5, '2k'), 150000);
  assert.equal(calculatePikaSubscriptionCredits(5, '4k'), 250000);
  assert.throws(() => calculatePikaSubscriptionCredits(6, '480p'), /Muda au ubora/);
});
