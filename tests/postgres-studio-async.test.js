import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReplicateInput, registerPostgresStudioAsyncRoutes } from '../studio-async-postgres.js';

test('Replicate async input template substitutes nested approved placeholders', () => {
  const result = buildReplicateInput('{"prompt":"{{prompt}}","image":"{{imageUrl}}","opts":{"seconds":"{{durationSeconds}}","ratio":"{{aspectRatio}}"}}', {
    prompt: 'Mlimani video', imageUrl: 'https://example.com/frame.png', durationSeconds: 5, aspectRatio: '16:9',
  });
  assert.deepEqual(result, { prompt: 'Mlimani video', image: 'https://example.com/frame.png', opts: { seconds: 5, ratio: '16:9' } });
});

test('Replicate async input rejects invalid templates', () => {
  assert.throws(() => buildReplicateInput('[]', { prompt: 'x' }), /JSON object/);
  assert.throws(() => buildReplicateInput('{"image":"{{imageUrl}}"}', { prompt: 'x' }), /prompt/);
});

test('PostgreSQL Studio async routes register all provider workflows', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); } };
  const db = { query: async () => ({ rows: [] }), transaction: async fn => fn({ query: async () => ({ rows: [] }) }) };
  const wallet = { cashWalletBalance: async () => 0 };
  const need = (_req, _res, next) => next();
  registerPostgresStudioAsyncRoutes(app, { db, need, env: {}, wallet });
  for (const [method, path] of [
    ['GET','/api/studio/motion/estimate'], ['POST','/api/studio/motion/jobs'],
    ['GET','/api/studio/avatar-video/estimate'], ['GET','/api/studio/animation/estimate'],
    ['POST','/api/studio/animation/jobs'], ['GET','/api/studio/heygen/catalog'],
    ['POST','/api/studio/avatar-video/jobs'], ['GET','/api/studio/async-jobs/:id'],
  ]) assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
});
