import test from 'node:test';
import assert from 'node:assert/strict';
import { registerStudioPikaRoutes } from '../studio-pika-adapter.js';

function makeDb() {
  const rows = [];
  return {
    rows,
    exec() {},
    prepare(sql) {
      return {
        all: () => [],
        run: (...args) => { rows.push({ sql, args }); return { changes: 1 }; },
        get: () => null
      };
    }
  };
}
function makeApp() {
  const routes = new Map();
  return {
    routes,
    get(path, ...handlers) { routes.set('GET ' + path, handlers.at(-1)); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers.at(-1)); }
  };
}
function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() {} };
}

test('Labs test is restricted to the internal account and does not touch Wallet functions', async () => {
  const app = makeApp(), db = makeDb();
  let walletCalls = 0, requestBody;
  const longPrompt = 'Enoch stands on Mount Hermon. ' + 'Cinematic detail. '.repeat(100);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /pika-h3-flex\/text-to-video$/);
    assert.equal(options.headers['X-API-Key'], 'test-secret');
    requestBody = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ id: 'pika-job-1' }) };
  };
  try {
    registerStudioPikaRoutes(app, {
      db, need: (_req, _res, next) => next(), env: { PIKA_API_KEY: 'test-secret' },
      cashWalletBalance: () => { walletCalls++; return 0; },
      consumeWalletCredits: () => { walletCalls++; },
      creditCashWallet: () => { walletCalls++; },
      studioS3: {}, R2_BUCKET: 'test-bucket', pluginTestAllowed: user => user.email === 'francrichy@gmail.com'
    });
    const handler = app.routes.get('POST /api/studio/pika/labs/test');
    const denied = response();
    await handler({ user: { id: 2, email: 'customer@example.com' }, body: { prompt: 'A sunrise over the ocean' } }, denied);
    assert.equal(denied.statusCode, 403);

    const accepted = response();
    await handler({ user: { id: 1, email: 'francrichy@gmail.com' }, body: { prompt: longPrompt, durationSeconds: 15, resolution: '1080p' } }, accepted);
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.body.walletChargedTzs, 0);
    assert.equal(requestBody.duration, 15);
    assert.equal(requestBody.prompt, longPrompt.trim());
    assert.equal(requestBody.resolution, '1080p');
    assert.equal(walletCalls, 0);
    const insert = db.rows.find(row => row.sql.includes('INSERT INTO studio_pika_jobs'));
    assert.ok(insert);
    assert.ok(insert.sql.includes("VALUES(?,?,?,?,?,?,0,NULL,NULL,0,'internal_test'"));
    assert.equal(insert.args[2], longPrompt.trim());
    assert.equal(insert.args[3], 15);
  } finally { globalThis.fetch = originalFetch; }
});

test('Customer Pika generation stays gated, while the internal admin can generate without Wallet billing', async () => {
  const app = makeApp(), db = makeDb();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /pika-h3-flex\/text-to-video$/);
    assert.equal(options.headers['X-API-Key'], 'test-secret');
    return { ok: true, status: 200, json: async () => ({ id: 'admin-pika-job' }) };
  };
  try {
    registerStudioPikaRoutes(app, {
      db, need: (_req, _res, next) => next(), env: { PIKA_API_KEY: 'test-secret' },
      studioS3: {}, R2_BUCKET: 'test-bucket',
      pluginTestAllowed: user => user.email === 'francrichy@gmail.com'
    });
    const handler = app.routes.get("POST /api/studio/pika/jobs");
    const customer = response();
    await handler({ user: { id: 2, email: 'customer@example.com' }, body: { prompt: 'A cinematic product video' } }, customer);
    assert.equal(customer.statusCode, 503);
    assert.match(customer.body.error, /wateja bado umezimwa/);

    const admin = response();
    await handler({ user: { id: 1, email: 'francrichy@gmail.com' }, body: { prompt: 'A cinematic product video', durationSeconds: 5, resolution: '480p' } }, admin);
    assert.equal(admin.statusCode, 202);
    assert.equal(admin.body.billingMode, 'internal_test');
    const insert = db.rows.find(row => row.sql.includes('INSERT INTO studio_pika_jobs'));
    assert.ok(insert);
    assert.equal(insert.args[13], 'internal_test');
    assert.equal(insert.args[6], 0);
    assert.equal(db.rows.some(row => row.sql.includes('billing_status=\'charged\'')), false);
  } finally { globalThis.fetch = originalFetch; }
});

test('Labs status is restricted and reports readiness without exposing credentials', async () => {
  const app = makeApp(), db = makeDb();
  registerStudioPikaRoutes(app, {
    db, need: (_req, _res, next) => next(), env: { PIKA_API_KEY: 'test-secret' },
    cashWalletBalance() {}, consumeWalletCredits() {}, creditCashWallet() {},
    studioS3: {}, R2_BUCKET: 'test-bucket', pluginTestAllowed: user => user.email === 'francrichy@gmail.com'
  });
  const handler = app.routes.get('GET /api/studio/pika/labs/status');
  const denied = response();
  handler({ user: { email: 'customer@example.com' } }, denied);
  assert.equal(denied.statusCode, 403);
  const allowed = response();
  handler({ user: { email: 'francrichy@gmail.com' } }, allowed);
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.body.ready, true);
  assert.equal(allowed.body.durationSeconds, 15);
  assert.equal(allowed.body.resolution, '1080p');
  assert.equal(allowed.body.walletChargedTzs, 0);
  assert.equal(JSON.stringify(allowed.body).includes('test-secret'), false);
});
