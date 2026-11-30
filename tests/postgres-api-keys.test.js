import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerPostgresApiKeyRoutes } from '../api-keys-postgres.js';

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function setup({ plan = 'paid', balance = 1000, count = 0 } = {}) {
  const app = { routes: [], post(path, ...handlers) { this.routes.push(['POST', path, handlers]); }, get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, delete(path, ...handlers) { this.routes.push(['DELETE', path, handlers]); } };
  const calls = [];
  const query = async (sql, values = []) => {
    calls.push({ sql, values });
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count }] };
    return { rows: [{ id: 4, name: 'Ufunguo', prefix: 'mlm_123456', created: 10, last_used: null }] };
  };
  const db = { query, transaction: async fn => fn({ query }) };
  const wallet = { cashWalletBalance: async () => balance };
  registerPostgresApiKeyRoutes(app, { db, need: (_req, _res, next) => next(), wallet, now: () => 99, makeKey: () => 'mlm_' + 'a'.repeat(48) });
  return { app, calls, db, plan };
}

test('PostgreSQL API key creation stores only a SHA-256 digest and returns the key once', async () => {
  const { app, calls } = setup();
  const route = app.routes.find(x => x[0] === 'POST' && x[1] === '/api/keys');
  const res = response();
  await route[2][1]({ user: { id: 7, plan: 'free' }, body: { name: 'Integration' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.key, 'mlm_' + 'a'.repeat(48));
  const insert = calls.find(x => /INSERT INTO api_keys/.test(x.sql));
  assert.equal(insert.values[0], 7);
  assert.equal(insert.values[2], 'mlm_aaaaaa');
  assert.equal(insert.values[3], createHash('sha256').update(res.body.key).digest('hex'));
  assert.equal(insert.values[4], 99);
  assert.ok(calls.some(x => /pg_advisory_xact_lock/.test(x.sql)), 'API key limit is checked under a per-user transaction lock');
});

test('PostgreSQL API key creation enforces wallet funding and a five-key limit', async () => {
  const empty = setup({ balance: 0 });
  const create = empty.app.routes.find(x => x[0] === 'POST' && x[1] === '/api/keys')[2][1];
  const noFunds = response();
  await create({ user: { id: 7, plan: 'free' }, body: {} }, noFunds);
  assert.equal(noFunds.statusCode, 402);

  const full = setup({ count: 5 });
  const fullCreate = full.app.routes.find(x => x[0] === 'POST' && x[1] === '/api/keys')[2][1];
  const tooMany = response();
  await fullCreate({ user: { id: 7, plan: 'paid' }, body: {} }, tooMany);
  assert.equal(tooMany.statusCode, 403);
});

test('PostgreSQL API key list and revoke are scoped to the authenticated owner', async () => {
  const { app, calls } = setup();
  const list = app.routes.find(x => x[0] === 'GET' && x[1] === '/api/keys')[2][1];
  const listRes = response();
  await list({ user: { id: 17 } }, listRes);
  assert.equal(listRes.body[0].id, 4);
  assert.deepEqual(calls.at(-1).values, [17]);

  const revoke = app.routes.find(x => x[0] === 'DELETE' && x[1] === '/api/keys/:id')[2][1];
  const revokeRes = response();
  await revoke({ user: { id: 17 }, params: { id: '4' } }, revokeRes);
  assert.equal(revokeRes.body.ok, 1);
  assert.deepEqual(calls.at(-1).values, ['4', 17]);
});
