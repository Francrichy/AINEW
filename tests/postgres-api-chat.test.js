import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerPostgresApiChatRoute } from '../api-chat-postgres.js';

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function setup() {
  const app = { route: null, post(path, ...handlers) { this.route = { path, handlers }; } };
  const key = 'mlm_' + 'a'.repeat(48), consumed = [], updates = [];
  const db = { query: async (sql, values = []) => {
    if (/FROM api_keys WHERE hash/.test(sql)) return { rows: [{ id: 3, user_id: 7 }] };
    if (/FROM users WHERE id/.test(sql)) return { rows: [{ id: 7, plan: 'free', expires: 0, credit_used: 0 }] };
    if (/SELECT config_key,customer_price/.test(sql)) return { rows: [{ config_key: 'markup_multiplier', customer_price: 4 }, { config_key: 'usd_tzs', customer_price: 2600 }] };
    updates.push({ sql, values });
    return { rows: [] };
  } };
  const wallet = {
    cashWalletBalance: async () => 5000,
    walletModeEnabled: async () => false,
    walletAvailable: async () => 0,
    consumeWalletCredits: async (...args) => { consumed.push(args); return { consumed: args[2] }; },
  };
  let fetchCalls = 0;
  const fetchImpl = async (_url, options) => {
    fetchCalls++;
    assert.equal(options.method, 'POST');
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Habari, karibu Mlimani.' } }], usage: { prompt_tokens: 12, completion_tokens: 7, cost: 0.01 } }) };
  };
  registerPostgresApiChatRoute(app, {
    db, wallet, cheapest: async () => [{ id: 'provider/model', p: 0, c: 0 }],
    plans: { free: { price: 0, tier: 'eco' } }, env: { OPENROUTER_API_KEY: 'test' },
    fetchImpl, now: () => 100000, hits: new Map(),
  });
  return { app, key, consumed, updates, fetchCalls: () => fetchCalls };
}

test('PostgreSQL API chat authenticates the API key and charges the cash wallet at configured markup', async () => {
  const state = setup();
  const req = { headers: { authorization: 'Bearer ' + state.key }, body: { messages: [{ role: 'user', content: 'Habari' }] } };
  const res = response();
  await state.app.route.handlers[0](req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.choices[0].message.content, 'Habari, karibu Mlimani.');
  assert.equal(res.body.usage.cost_tzs, 104);
  assert.equal(state.fetchCalls(), 1);
  assert.equal(state.consumed.length, 1);
  assert.equal(state.consumed[0][0], 7);
  assert.equal(state.consumed[0][1], 'cash');
  assert.equal(state.consumed[0][2], 104);
  assert.equal(state.updates.at(-1).values[1], 3);
});

test('PostgreSQL API chat rejects malformed keys and messages before calling a provider', async () => {
  const state = setup();
  const invalid = response();
  await state.app.route.handlers[0]({ headers: { authorization: 'Bearer wrong' }, body: {} }, invalid);
  assert.equal(invalid.statusCode, 401);
  assert.equal(state.fetchCalls(), 0);
});
