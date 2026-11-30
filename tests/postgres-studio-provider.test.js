import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateVoiceMinutes, registerPostgresStudioProviderRoutes } from '../studio-provider-adapters-postgres.js';

test('Studio voice estimates use one billed minute for short scripts', () => {
  assert.equal(estimateVoiceMinutes('Habari Mlimani'), 1);
  assert.equal(estimateVoiceMinutes(Array(301).fill('neno').join(' ')), 3);
});

test('PostgreSQL Studio provider routes register voice, speech and image endpoints', async () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); } };
  const db = { query: async () => ({ rows: [] }) };
  const wallet = { cashWalletBalance: async () => 0, consumeWalletCredits: async () => ({}), creditCashWallet: async () => ({}) };
  await registerPostgresStudioProviderRoutes(app, { db, need: (_req,_res,next) => next(), env: {}, wallet });
  for (const path of ['/api/studio/voice/estimate','/api/studio/speech/estimate','/api/studio/speech/transcribe','/api/studio/image/estimate','/api/studio/image']) {
    assert.ok(app.routes.some(route => route[1] === path), 'missing route ' + path);
  }
  assert.ok(app.routes.every(route => route[2].at(-1) instanceof Function));
});
