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
