import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresBilling, initializePostgresBilling } from '../db/billing-postgres.js';

function fakeDb({ balances = [], existing = null, fail = null } = {}) {
  const state = { calls: [], balances: balances.map(row => ({ ...row })), ledger: existing ? [{ id: existing, reference: 'ref-1' }] : [], txCount: 0 };
  const query = async (sql, values = []) => {
    state.calls.push({ sql, values });
    if (fail && fail(sql, values)) throw Object.assign(new Error('simulated database failure'), { code: 'XX000' });
    if (/SELECT pg_advisory_xact_lock/.test(sql)) return { rows: [{}], rowCount: 1 };
    if (/SELECT id FROM credits_ledger WHERE reference/.test(sql)) {
      return { rows: state.ledger.filter(row => row.reference === values[0]).slice(0, 1), rowCount: 1 };
    }
    if (/SELECT COALESCE\(SUM\(balance\)/.test(sql)) {
      const total = state.balances.filter(row => row.user_id === values[0] && row.service === values[1] && (row.expires_at == null || row.expires_at > values[2])).reduce((sum, row) => sum + row.balance, 0);
      return { rows: [{ balance: String(total) }], rowCount: 1 };
    }
    if (/INSERT INTO wallet_balances/.test(sql)) {
      const [userId, amount, now] = values;
      let row = state.balances.find(item => item.user_id === userId && item.service === 'cash' && item.bucket === 'purchased');
      if (!row) { row = { user_id: userId, service: 'cash', bucket: 'purchased', balance: 0, expires_at: null }; state.balances.push(row); }
      row.balance += amount; row.updated_at = now;
      return { rows: [{ balance: String(row.balance) }], rowCount: 1 };
    }
    if (/INSERT INTO credits_ledger/.test(sql)) {
      const id = state.ledger.length + 1;
      state.ledger.push({ id, reference: values[3] });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (/SELECT bucket,balance,expires_at FROM wallet_balances/.test(sql)) {
      return { rows: state.balances.filter(row => row.user_id === values[0] && row.service === values[1]).sort((a,b) => (a.bucket === 'subscription' ? -1 : 1)) };
    }
    if (/UPDATE wallet_balances SET balance/.test(sql)) {
      const [balance, updated, userId, service, bucket] = values;
      const row = state.balances.find(item => item.user_id === userId && item.service === service && item.bucket === bucket);
      if (row) { row.balance = balance; row.updated_at = updated; }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    state,
    query,
    transaction: async callback => { state.txCount++; const beforeBalances = state.balances.map(row => ({ ...row })); const beforeLedger = state.ledger.map(row => ({ ...row })); try { return await callback({ query }); } catch (error) { state.balances = beforeBalances; state.ledger = beforeLedger; throw error; } },
  };
}

test('PostgreSQL wallet credits are idempotent by payment reference', async () => {
  const db = fakeDb();
  const billing = createPostgresBilling(db);
  const first = await billing.creditCashWallet(7, 5000, 'ref-1');
  const second = await billing.creditCashWallet(7, 5000, 'ref-1');
  assert.equal(first.credited, true);
  assert.equal(first.balance, 5000);
  assert.equal(second.credited, false);
  assert.equal(second.balance, 5000);
  assert.equal(db.state.balances[0].balance, 5000);
  assert.equal(db.state.txCount, 2);
  assert.ok(db.state.calls.some(call => /pg_advisory_xact_lock/.test(call.sql)));
});

test('wallet consumption spends subscription credits before purchased credits', async () => {
  const db = fakeDb({ balances: [
    { user_id: 4, service: 'chat', bucket: 'subscription', balance: 3, expires_at: null },
    { user_id: 4, service: 'chat', bucket: 'purchased', balance: 10, expires_at: null },
  ] });
  const billing = createPostgresBilling(db);
  const result = await billing.consumeWalletCredits(4, 'chat', 8);
  assert.equal(result.consumed, 8);
  assert.equal(db.state.balances[0].balance, 0);
  assert.equal(db.state.balances[1].balance, 5);
  assert.deepEqual(result.touched.map(row => row.bucket), ['subscription', 'purchased']);
  assert.ok(db.state.calls.some(call => /FOR UPDATE/.test(call.sql)));
});

test('wallet consumption rejects insufficient funds so the transaction can roll back', async () => {
  const db = fakeDb({ balances: [
    { user_id: 9, service: 'video', bucket: 'purchased', balance: 2, expires_at: null },
  ] });
  const billing = createPostgresBilling(db);
  await assert.rejects(billing.consumeWalletCredits(9, 'video', 3), error => error.code === 'INSUFFICIENT_WALLET');
  assert.equal(db.state.balances[0].balance, 2, 'failed charge must roll back the balance update');
});

test('PostgreSQL billing initialization seeds default plans and prices idempotently', async () => {
  const statements = [];
  const db = {
    transaction: async callback => callback({
      query: async (sql, values) => { statements.push({ sql, values }); return { rows: [], rowCount: 1 }; },
    }),
  };
  await initializePostgresBilling(db);
  assert.equal(statements.length, 26);
  assert.ok(statements.filter(item => /subscription_plans/.test(item.sql)).length === 4);
  assert.ok(statements.filter(item => /admin_pricing/.test(item.sql)).length === 22);
  assert.ok(statements.every(item => /ON CONFLICT/.test(item.sql)));
});
