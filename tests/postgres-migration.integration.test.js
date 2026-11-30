import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import crypto from 'node:crypto';

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL;

test('PostgreSQL migration applies the AINEW schema without creating Fleet storage', {
  skip: !connectionString,
}, async () => {
  const pool = new Pool({
    connectionString,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
    max: 1,
  });
  try {
    const migration = await pool.query(
      "SELECT version FROM schema_migrations WHERE version = $1",
      ['0001_ainew_baseline'],
    );
    assert.equal(migration.rowCount, 1, 'baseline migration version should be recorded');

    const expectedTables = [
      'users', 'daily', 'bots', 'api_keys', 'connections', 'plugin_prefs',
      'payments', 'partner_applications', 'composio_usage', 'studio_chat_sessions',
      'live_talk_sessions', 'wallet_balances', 'credits_ledger', 'subscription_plans',
      'user_subscriptions', 'admin_pricing', 'studio_film_jobs', 'studio_async_jobs',
      'studio_fal_config', 'studio_fal_jobs',
    ];
    const result = await pool.query(
      'SELECT table_name FROM information_schema.tables WHERE table_schema = $1',
      ['public'],
    );
    const actualTables = new Set(result.rows.map((row) => row.table_name));
    for (const table of expectedTables) {
      assert.ok(actualTables.has(table), 'missing AINEW table: ' + table);
    }
    assert.equal(actualTables.has('app_kv'), false, 'MlimaniFleet app_kv must not be created in AINEW database');

    const paymentRefIndex = await pool.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1",
      ['payments_ref_unique'],
    );
    assert.equal(paymentRefIndex.rowCount, 1, 'PawaPay payment reference must be unique');
    assert.match(paymentRefIndex.rows[0].indexdef, /UNIQUE INDEX.*\(ref\).*WHERE \(ref IS NOT NULL\)/i);

  } finally {
    await pool.end();
  }
});


test('PostgreSQL rejects duplicate non-null PawaPay payment references', {
  skip: !connectionString,
}, async () => {
  const pool = new Pool({
    connectionString,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
    max: 1,
  });
  const client = await pool.connect();
  const reference = 'test-pawapay-' + crypto.randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO payments (ref, status) VALUES ($1, 'pending')",
      [reference],
    );
    await assert.rejects(
      client.query(
        "INSERT INTO payments (ref, status) VALUES ($1, 'pending')",
        [reference],
      ),
      (error) => error.code === '23505',
      'duplicate provider reference must fail with PostgreSQL unique_violation',
    );
    await client.query('ROLLBACK');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
