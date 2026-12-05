import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAiProviderCatalog } from '../ai-provider-registry.js';

const ltxEnv = enabled => ({
  RUNPOD_API_KEY: 'runpod-secret',
  RUNPOD_LTX25_ENDPOINT_ID: 'endpoint-id',
  LTX25_CUSTOMER_ENABLED: enabled ? 'true' : 'false',
  R2_BUCKET: 'mlimani-ai-videos',
  R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'r2-access-secret',
  R2_SECRET_ACCESS_KEY: 'r2-secret-secret'
});

test('Pika H3 Flex is registered but customer video remains disabled until explicitly enabled', () => {
  const catalog = buildAiProviderCatalog({
    ...ltxEnv(false),
    PIKA_API_KEY: 'pika-secret',
    POLLINATIONS_API_KEY: 'pollinations-secret',
    OPENROUTER_API_KEY: 'openrouter-secret',
    ELEVENLABS_API_KEY: 'eleven-secret'
  });
  const pika = catalog.providers.find(provider => provider.id === 'pika');
  const ltx = catalog.providers.find(provider => provider.id === 'ltx25');
  const video = catalog.services.find(service => service.id === 'video_generation');
  assert.equal(pika.credentialConfigured, true);
  assert.equal(pika.integrationStatus, 'active');
  assert.equal(pika.ready, false);
  assert.equal(pika.selected, false);
  assert.equal(ltx.credentialConfigured, true);
  assert.equal(ltx.ready, false);
  assert.equal(ltx.selected, false);
  assert.equal(video.available, false);
  assert.deepEqual(video.providers.map(provider => provider.id), ['pika', 'ltx25']);
  assert.equal(catalog.services.find(service => service.id === 'image_generation').available, true);
  assert.deepEqual(catalog.providers.find(provider => provider.id === 'pollinations').services, ['image_generation']);
  assert.equal(catalog.services.find(service => service.id === 'music_generation').available, true);
  assert.equal(catalog.services.find(service => service.id === 'chat').available, true);
  const serialized = JSON.stringify(catalog);
  for (const secret of ['runpod-secret', 'r2-access-secret', 'r2-secret-secret', 'openrouter-secret', 'eleven-secret', 'pollinations-secret', 'pika-secret']) {
    assert.equal(serialized.includes(secret), false);
  }
});

test('LTX-2.5 becomes ready only when explicitly enabled and all RunPod/R2 settings exist', () => {
  const enabled = buildAiProviderCatalog(ltxEnv(true));
  const ltx = enabled.providers.find(provider => provider.id === 'ltx25');
  const video = enabled.services.find(service => service.id === 'video_generation');
  assert.equal(ltx.ready, true);
  assert.equal(ltx.selected, true);
  assert.equal(video.available, true);
  assert.deepEqual(video.activeProviderIds, ['ltx25']);

  const missingR2 = buildAiProviderCatalog({
    RUNPOD_API_KEY: 'runpod-secret',
    RUNPOD_LTX25_ENDPOINT_ID: 'endpoint-id',
    LTX25_CUSTOMER_ENABLED: 'true'
  });
  assert.equal(missingR2.providers.find(provider => provider.id === 'ltx25').ready, false);
});

test('Music, Chat, Live Talk, voice and image services remain independent from LTX video', () => {
  const catalog = buildAiProviderCatalog({
    LIVEAVATAR_API_KEY: 'live-secret',
    ELEVENLABS_API_KEY: 'eleven-secret',
    OPENROUTER_API_KEY: 'openrouter-secret',
    CARTESIA_API_KEY: 'cartesia-secret',
    DEEPGRAM_API_KEY: 'deepgram-secret',
    STABILITY_API_KEY: 'stability-secret'
  });
  for (const id of ['liveavatar', 'elevenlabs', 'openrouter-chat', 'cartesia', 'deepgram', 'stability']) {
    assert.equal(catalog.providers.find(provider => provider.id === id).ready, true);
  }
  assert.equal(catalog.services.find(service => service.id === 'music_generation').available, true);
  assert.equal(catalog.services.find(service => service.id === 'chat').available, true);
  assert.equal(catalog.services.find(service => service.id === 'live_call').available, true);
  assert.equal(catalog.services.find(service => service.id === 'voice_generation').available, true);
  assert.equal(catalog.services.find(service => service.id === 'image_generation').available, true);
  assert.equal(catalog.services.some(service => service.id === 'avatar_video'), false);
  assert.equal(catalog.services.some(service => service.id === 'motion'), false);
});

test('Replicate Animation is not advertised as active until its server routes are registered', () => {
  const catalog = buildAiProviderCatalog({ REPLICATE_API_TOKEN: 'replicate-secret' });
  const replicate = catalog.providers.find(provider => provider.id === 'replicate');
  assert.equal(replicate.credentialConfigured, true);
  assert.equal(replicate.integrationStatus, 'planned');
  assert.equal(replicate.ready, false);
  assert.equal(catalog.services.find(service => service.id === 'animation').available, false);
});

test('Pika H3 Flex becomes ready only when explicitly enabled and R2 settings exist', () => {
  const env = {
    PIKA_API_KEY: 'pika-secret',
    PIKA_CUSTOMER_ENABLED: 'true',
    R2_BUCKET: 'mlimani-ai-videos',
    R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
    R2_ACCESS_KEY_ID: 'r2-access-secret',
    R2_SECRET_ACCESS_KEY: 'r2-secret-secret'
  };
  const catalog = buildAiProviderCatalog(env);
  const pika = catalog.providers.find(provider => provider.id === 'pika');
  const video = catalog.services.find(service => service.id === 'video_generation');
  assert.equal(pika.ready, true);
  assert.equal(pika.selected, true);
  assert.equal(video.available, true);
  assert.ok(video.activeProviderIds.includes('pika'));
  assert.equal(JSON.stringify(catalog).includes('pika-secret'), false);
});
