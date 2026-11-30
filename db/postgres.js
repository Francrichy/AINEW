import pg from 'pg';

const { Pool } = pg;

/**
 * Small asynchronous PostgreSQL boundary for AINEW.
 *
 * This module deliberately exposes no SQLite-compatible synchronous API.
 * Callers must await query() and transaction(), which prevents an accidental
 * drop-in replacement from silently changing transaction semantics.
 */
export function createPostgresDatabase({
  connectionString = process.env.DATABASE_URL,
  sslMode = process.env.PGSSLMODE,
  max = 10,
  connectionTimeoutMillis = 10000,
  idleTimeoutMillis = 30000,
  PoolClass = Pool,
} = {}) {
  if (!connectionString) {
    throw new Error('DATABASE_URL haijawekwa. AINEW PostgreSQL haijafunguliwa.');
  }

  const pool = new PoolClass({
    connectionString,
    ssl: sslMode === 'disable' ? false : { rejectUnauthorized: false },
    max,
    connectionTimeoutMillis,
    idleTimeoutMillis,
    application_name: 'ainew',
  });

  let closed = false;

  function assertOpen() {
    if (closed) throw new Error('AINEW PostgreSQL connection pool imefungwa.');
  }

  return Object.freeze({
    async query(text, values = []) {
      assertOpen();
      if (typeof text !== 'string' || !text.trim()) {
        throw new TypeError('SQL query lazima iwe maandishi yasiyo tupu.');
      }
      return pool.query(text, values);
    },

    async transaction(work) {
      assertOpen();
      if (typeof work !== 'function') throw new TypeError('transaction inahitaji callback.');
      const client = await pool.connect();
      let began = false;
      try {
        await client.query('BEGIN');
        began = true;
        const result = await work({
          query: (text, values = []) => client.query(text, values),
        });
        await client.query('COMMIT');
        began = false;
        return result;
      } catch (error) {
        if (began) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) {
            error.rollbackError = rollbackError;
          }
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async healthcheck() {
      const result = await this.query('SELECT 1 AS ok');
      return result.rows?.[0]?.ok === 1;
    },

    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  });
}
