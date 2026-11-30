import test from 'node:test';
import assert from 'node:assert/strict';
import { activatePostgresSubscription, activatePostgresVideoPackage } from '../db/subscriptions-postgres.js';

function makeTx({ plan = { chat_credits: 100, video_credits: 5, live_talk_credits: 10, advertisement_credits: 2 }, user = true } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, values = []) => {
      calls.push({ sql, values });
      if (/SELECT id FROM users/.test(sql)) return { rows: user ? [{ id: values[0] }] : [] };
      if (/SELECT chat_credits/.test(sql)) return { rows: plan ? [plan] : [] };
      if (/INSERT INTO user_subscriptions/.test(sql)) return { rows: [{ id: 55 }] };
      if (/SELECT service,balance FROM wallet_balances/.test(sql)) return { rows: [{ service: 'chat', balance: 20 }] };
      if (/UPDATE users SET video_credits/.test(sql)) return { rows: user ? [{ id: values[2] }] : [] };
      return { rows: [], rowCount: 1 };
    },
  };
}

test('subscription activation replaces old subscription credits and grants configured services', async () => {
  const tx = makeTx();
  const result = await activatePostgresSubscription(tx, 8, 'biashara', 30, 44);
  assert.equal(result.subscriptionId, 55);
  assert.equal(result.plan, 'biashara');
  assert.deepEqual(result.grants.map(([service]) => service), ['chat', 'video', 'live_talk', 'advertisement']);
  assert.ok(tx.calls.some(call => /FOR UPDATE/.test(call.sql)));
  assert.ok(tx.calls.some(call => /subscription_replaced/.test(call.sql)));
  assert.equal(tx.calls.filter(call => /subscription_credit/.test(call.sql)).length, 4);
});

test('subscription activation rejects unknown user or inactive plan', async () => {
  await assert.rejects(activatePostgresSubscription(makeTx({ user: false }), 999, 'free'));
  await assert.rejects(activatePostgresSubscription(makeTx({ plan: null }), 8, 'missing'));
});

test('video package activation updates only the requested account', async () => {
  const tx = makeTx();
  const result = await activatePostgresVideoPackage(tx, 8, { credits: 10, days: 30 });
  assert.equal(result.credits, 10);
  assert.ok(tx.calls.some(call => /UPDATE users SET video_credits/.test(call.sql) && call.values[2] === 8));
});
