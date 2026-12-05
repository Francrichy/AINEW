import test from 'node:test';
import assert from 'node:assert/strict';
import { registerStudioPikaRoutes } from '../studio-pika-adapter.js';

function makeApp() {
  const routes = new Map();
  return { routes, get(path, ...handlers) { routes.set(path, handlers.at(-1)); } };
}

test('Pika status check uses X-API-Key and read-only billing balance endpoint', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, status: 200, json: async () => ({ balance: 12.5, currency: 'USD' }) };
  };
  try {
    const app = makeApp();
    registerStudioPikaRoutes(app, { need: (_req, _res, next) => next(), env: { PIKA_API_KEY: 'test-secret' }, pluginTestAllowed: () => true });
    const handler = app.routes.get('/api/studio/pika/status');
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ user: { id: 1 } }, response);
    assert.equal(request.url, 'https://api.dev.pika.art/v1/billing/balance');
    assert.equal(request.options.headers['X-API-Key'], 'test-secret');
    assert.equal(response.body.authenticated, true);
    assert.equal(response.body.balance, 12.5);
    assert.equal(response.body.generationEnabled, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('Pika status is restricted to the internal test account', async () => {
  const app = makeApp();
  registerStudioPikaRoutes(app, { need: (_req, _res, next) => next(), env: { PIKA_API_KEY: 'test-secret' }, pluginTestAllowed: () => false });
  const response = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await app.routes.get('/api/studio/pika/status')({ user: { id: 2 } }, response);
  assert.equal(response.statusCode, 403);
});

test('Pika status fails closed when no key is configured', async () => {
  const app = makeApp();
  registerStudioPikaRoutes(app, { need: (_req, _res, next) => next(), env: {}, pluginTestAllowed: () => true });
  const response = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await app.routes.get('/api/studio/pika/status')({ user: { id: 1 } }, response);
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.authenticated, false);
});
