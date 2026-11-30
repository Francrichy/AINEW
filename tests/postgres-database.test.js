import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresDatabase } from '../db/postgres.js';

function fakePoolClass({ failAt = null } = {}) {
  const state = { poolQueries: [], clientQueries: [], released: 0, ended: 0, connects: 0 };
  class FakePool {
    constructor(config) { state.config = config; }
    async query(sql, values) {
      state.poolQueries.push({ sql, values });
      if (failAt === sql) throw new Error('query failed');
      return { rows: [{ ok: 1 }] };
    }
    async connect() {
      state.connects++;
      return {
        query: async (sql, values) => {
          state.clientQueries.push({ sql, values });
          if (failAt === sql) throw new Error('query failed');
          return { rows: [] };
        },
        release: () => { state.released++; },
      };
    }
    async end() { state.ended++; }
  }
  return { PoolClass: FakePool, state };
}

test('PostgreSQL database requires a connection string and uses AINEW pool identity', () => {
  assert.throws(() => createPostgresDatabase({ connectionString: '' }), /DATABASE_URL/);
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  assert.equal(state.config.application_name, 'ainew');
  assert.equal(state.config.max, 10);
  return db.close();
});

test('query uses parameterized values and healthcheck checks the connection', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await db.query('SELECT $1::int', [7]);
  assert.deepEqual(state.poolQueries[0], { sql: 'SELECT $1::int', values: [7] });
  assert.equal(await db.healthcheck(), true);
  await db.close();
});

test('transaction commits and releases its client', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  const value = await db.transaction(async tx => {
    await tx.query('UPDATE wallet_balances SET balance=$1 WHERE user_id=$2', [12, 3]);
    return 'committed';
  });
  assert.equal(value, 'committed');
  assert.deepEqual(state.clientQueries.map(x => x.sql), ['BEGIN', 'UPDATE wallet_balances SET balance=$1 WHERE user_id=$2', 'COMMIT']);
  assert.equal(state.released, 1);
  await db.close();
});

test('transaction rolls back on failure and releases its client', async () => {
  const { PoolClass, state } = fakePoolClass({ failAt: 'UPDATE wallet_balances SET balance=$1' });
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await assert.rejects(db.transaction(async tx => {
    await tx.query('UPDATE wallet_balances SET balance=$1', [0]);
  }), /query failed/);
  assert.deepEqual(state.clientQueries.map(x => x.sql), ['BEGIN', 'UPDATE wallet_balances SET balance=$1', 'ROLLBACK']);
  assert.equal(state.released, 1);
  await db.close();
});

test('closed pool rejects further queries and closes only once', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await db.close();
  await db.close();
  await assert.rejects(db.query('SELECT 1'), /imefungwa/);
  assert.equal(state.ended, 1);
});

test('async prepared statements bind SQLite-style placeholders safely', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await db.prepare("SELECT * FROM users WHERE email=? AND note='? value' -- ? ignored\nAND id=?").get('a@example.com', 9);
  assert.deepEqual(state.poolQueries[0], {
    sql: "SELECT * FROM users WHERE email=$1 AND note='? value' -- ? ignored\nAND id=$2",
    values: ['a@example.com', 9]
  });
  await db.close();
});

test('async prepared statements translate INSERT OR IGNORE and reject unsafe REPLACE', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await db.prepare('INSERT OR IGNORE INTO plugin_prefs(user_id,plugin_id) VALUES(?,?)').run(4, 'drive');
  assert.equal(state.poolQueries[0].sql, 'INSERT INTO plugin_prefs(user_id,plugin_id) VALUES($1,$2) ON CONFLICT DO NOTHING');
  await assert.rejects(db.prepare('INSERT OR REPLACE INTO users(id,email) VALUES(?,?)').run(1, 'x'), /haihamishiki/);
  await db.close();
});

test('transaction exposes the same async prepared query helpers', async () => {
  const { PoolClass, state } = fakePoolClass();
  const db = createPostgresDatabase({ connectionString: 'postgres://test', PoolClass });
  await db.transaction(async tx => {
    await tx.prepare('UPDATE users SET name=? WHERE id=?').run('Francis', 1);
    await tx.prepare('SELECT * FROM users WHERE id=?').get(1);
  });
  assert.deepEqual(state.clientQueries.map(x => x.sql), [
    'BEGIN',
    'UPDATE users SET name=$1 WHERE id=$2',
    'SELECT * FROM users WHERE id=$1',
    'COMMIT'
  ]);
  await db.close();
});
