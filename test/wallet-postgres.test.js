import test from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { Pool } from 'pg';
import {
  initializePostgresWallet,
  cashWalletBalance,
  creditCashWallet,
  consumeWalletCredits,
  listWalletLedger,
  importLegacyWalletSnapshot,
  createWalletPayment,
  applyVerifiedWalletTopup,
  listWalletHistory,
  setWalletPaymentStatus,
  adjustWalletBalance,
} from '../wallet-postgres.js';

const databaseUrl = process.env.AINEW_TEST_DATABASE_URL;

test('PostgreSQL wallet: top-up is idempotent and ledger is durable', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const userId = 8_000_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  const first = await creditCashWallet(pool, userId, 2500, 'test:wallet:' + userId);
  const duplicate = await creditCashWallet(pool, userId, 2500, 'test:wallet:' + userId);

  assert.equal(first.credited, true);
  assert.equal(duplicate.credited, false);
  assert.equal(await cashWalletBalance(pool, userId), 2500);

  const entries = await listWalletLedger(pool, userId);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entry_type, 'cash_topup');
  assert.equal(entries[0].amount, 2500);
});

test('PostgreSQL wallet: insufficient debit rolls back without changing balance', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const userId = 8_100_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await creditCashWallet(pool, userId, 1000, 'test:wallet:seed:' + userId);
  await assert.rejects(
    consumeWalletCredits(pool, userId, 'cash', 1500, 'test insufficient debit'),
    error => error.code === 'INSUFFICIENT_WALLET',
  );
  assert.equal(await cashWalletBalance(pool, userId), 1000);
});


test('PostgreSQL wallet: concurrent duplicate top-ups credit exactly once', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const userId = 8_200_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  const reference = 'test:wallet:concurrent:' + userId;
  const results = await Promise.all(
    Array.from({ length: 8 }, () => creditCashWallet(pool, userId, 500, reference)),
  );

  assert.equal(results.filter(result => result.credited).length, 1);
  assert.equal(await cashWalletBalance(pool, userId), 500);
  assert.equal((await listWalletLedger(pool, userId)).length, 1);
});


test('PostgreSQL wallet: legacy snapshot import runs once without overwriting balances', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const userId = 8_300_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_migrations WHERE migration_key=$1', ['test:legacy:' + userId]);
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_payments WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  const snapshot = {
    balances: [{ user_id: userId, service: 'cash', bucket: 'purchased', balance: 1200, updated_at: Date.now() }],
    ledger: [{ id: 44, user_id: userId, service: 'cash', bucket: 'purchased', entry_type: 'cash_topup', amount: 1200, balance_after: 1200, reference: 'legacy:' + userId, description: 'legacy import', created_at: Date.now() }],
    payments: [{ id: 44, user_id: userId, plan: 'wallet_topup', phone: null, ref: 'deposit:' + userId, created: Date.now(), amount_tzs: 1200, status: 'approved' }],
  };
  const first = await importLegacyWalletSnapshot(pool, snapshot, 'test:legacy:' + userId);
  const second = await importLegacyWalletSnapshot(pool, snapshot, 'test:legacy:' + userId);
  assert.equal(first.imported, true);
  assert.equal(second.imported, false);
  assert.equal(await cashWalletBalance(pool, userId), 1200);
  assert.equal((await listWalletLedger(pool, userId)).length, 1);
});


test('PostgreSQL wallet: verified PawaPay top-up credits once and marks payment approved atomically', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const userId = 8_400_000_000 + randomInt(1_000_000);
  const depositId = 'test-pawapay-' + userId;
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_payments WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await createWalletPayment(pool, { userId, phone: '255700000000', depositId, amountTzs: 3000 });
  const first = await applyVerifiedWalletTopup(pool, depositId, 3000);
  const second = await applyVerifiedWalletTopup(pool, depositId, 3000);
  const payment = await pool.query('SELECT status FROM ainew_wallet_payments WHERE ref=$1', [depositId]);

  assert.equal(first.applied, true);
  assert.equal(second.alreadyApplied, true);
  assert.equal(payment.rows[0].status, 'approved');
  assert.equal(await cashWalletBalance(pool, userId), 3000);
  assert.equal((await listWalletLedger(pool, userId)).length, 1);
  const history = await listWalletHistory(pool, userId, 20);
  assert.equal(history.length, 1);
  assert.equal(history[0].source, 'ledger');
});


test('PostgreSQL wallet: repeated debit with the same operation key is charged once', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const userId = 8_500_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await creditCashWallet(pool, userId, 2000, 'test:wallet:debit-seed:' + userId);
  const first = await consumeWalletCredits(pool, userId, 'cash', 750, 'test debit', 'test:debit:' + userId);
  const second = await consumeWalletCredits(pool, userId, 'cash', 750, 'test debit', 'test:debit:' + userId);

  assert.equal(first.consumed, 750);
  assert.equal(second.alreadyConsumed, true);
  assert.equal(await cashWalletBalance(pool, userId), 1250);
});


test('PostgreSQL wallet: concurrent debits cannot overspend a shared balance', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const userId = 8_600_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await creditCashWallet(pool, userId, 1000, 'test:wallet:concurrent-debit:' + userId);
  const results = await Promise.allSettled([
    consumeWalletCredits(pool, userId, 'cash', 800, 'debit A', 'test:debit:A:' + userId),
    consumeWalletCredits(pool, userId, 'cash', 800, 'debit B', 'test:debit:B:' + userId),
  ]);

  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'INSUFFICIENT_WALLET').length, 1);
  assert.equal(await cashWalletBalance(pool, userId), 200);
});

test('PostgreSQL wallet: pending and rejected top-ups remain visible in transaction history', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const userId = 8_700_000_000 + randomInt(1_000_000);
  const pendingRef = 'test-history-pending-' + userId;
  const rejectedRef = 'test-history-rejected-' + userId;
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_payments WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await createWalletPayment(pool, { userId, phone: '255700000000', depositId: pendingRef, amountTzs: 1500 });
  await createWalletPayment(pool, { userId, phone: '255700000000', depositId: rejectedRef, amountTzs: 2500 });
  await setWalletPaymentStatus(pool, rejectedRef, 'rejected', 'REJECTED');
  const history = await listWalletHistory(pool, userId, 20);

  assert.deepEqual(new Set(history.map(row => row.status)), new Set(['pending', 'rejected']));
  assert.equal(history.length, 2);
});

test('PostgreSQL wallet: Admin adjustments are transactional and cannot make a balance negative', { skip: !databaseUrl }, async t => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const userId = 8_800_000_000 + randomInt(1_000_000);
  t.after(async () => {
    await pool.query('DELETE FROM ainew_wallet_ledger WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM ainew_wallet_balances WHERE user_id=$1', [userId]);
    await pool.end();
  });

  await initializePostgresWallet(pool);
  await adjustWalletBalance(pool, { userId, service: 'cash', bucket: 'purchased', amount: 500, reference: 'test:admin:add:' + userId });
  await adjustWalletBalance(pool, { userId, service: 'cash', bucket: 'purchased', amount: -200, reference: 'test:admin:remove:' + userId });
  await assert.rejects(
    adjustWalletBalance(pool, { userId, service: 'cash', bucket: 'purchased', amount: -400, reference: 'test:admin:overdraw:' + userId }),
    /chini ya sifuri/,
  );
  assert.equal(await cashWalletBalance(pool, userId), 300);
});
