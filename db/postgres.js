import pg from 'pg';

const { Pool } = pg;

/**
 * Asynchronous PostgreSQL boundary for AINEW.
 *
 * The prepare/get/all/run helpers intentionally return Promises. They ease
 * the route-by-route migration from better-sqlite3 without pretending that
 * PostgreSQL is synchronous. Every caller must await database operations.
 */
function bindParameters(sql) {
  let index = 0, out = '', quote = null, lineComment = false, blockComment = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i], next = sql[i + 1];
    if (lineComment) { out += ch; if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { out += ch; if (ch === '*' && next === '/') { out += next; i++; blockComment = false; } continue; }
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (next === quote) { out += next; i++; }
        else quote = null;
      } else if (ch === '\\' && next) { out += next; i++; }
      continue;
    }
    if (ch === '-' && next === '-') { out += ch + next; i++; lineComment = true; continue; }
    if (ch === '/' && next === '*') { out += ch + next; i++; blockComment = true; continue; }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    if (ch === '?') { out += '$' + (++index); continue; }
    out += ch;
  }
  return out;
}

function normalizeSql(input) {
  if (typeof input !== 'string' || !input.trim()) throw new TypeError('SQL query lazima iwe maandishi yasiyo tupu.');
  if (/^\s*INSERT\s+OR\s+REPLACE\b/i.test(input)) {
    throw new Error('INSERT OR REPLACE haihamishiki moja kwa moja kwenda PostgreSQL; tumia ON CONFLICT DO UPDATE iliyo wazi.');
  }
  const ignore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(input);
  let sql = input.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
  sql = bindParameters(sql);
  if (ignore && !/\bON\s+CONFLICT\b/i.test(sql)) sql = sql.replace(/;?\s*$/, ' ON CONFLICT DO NOTHING');
  return sql;
}

function createExecutor(execute) {
  return Object.freeze({
    async query(sql, values = []) { return execute(normalizeSql(sql), values); },
    prepare(sql) {
      return Object.freeze({
        async get(...values) {
          const result = await execute(normalizeSql(sql), values);
          return result.rows?.[0];
        },
        async all(...values) {
          const result = await execute(normalizeSql(sql), values);
          return result.rows || [];
        },
        async run(...values) {
          const result = await execute(normalizeSql(sql), values);
          return { changes: result.rowCount || 0, rows: result.rows || [], lastInsertRowid: result.rows?.[0]?.id };
        },
      });
    },
    async exec(sql) { return execute(normalizeSql(sql), []); },
  });
}

export function createPostgresDatabase({
  connectionString = process.env.DATABASE_URL,
  sslMode = process.env.PGSSLMODE,
  max = 10,
  connectionTimeoutMillis = 10000,
  idleTimeoutMillis = 30000,
  PoolClass = Pool,
} = {}) {
  if (!connectionString) throw new Error('DATABASE_URL haijawekwa. AINEW PostgreSQL haijafunguliwa.');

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
  const executor = createExecutor((sql, values) => {
    assertOpen();
    return pool.query(sql, values);
  });

  return Object.freeze({
    ...executor,
    async transaction(work) {
      assertOpen();
      if (typeof work !== 'function') throw new TypeError('transaction inahitaji callback.');
      const client = await pool.connect();
      const tx = createExecutor((sql, values) => client.query(sql, values));
      let began = false;
      try {
        await client.query('BEGIN');
        began = true;
        const result = await work(tx);
        await client.query('COMMIT');
        began = false;
        return result;
      } catch (error) {
        if (began) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) { error.rollbackError = rollbackError; }
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async healthcheck() {
      assertOpen();
      const result = await pool.query('SELECT 1 AS ok');
      return result.rows?.[0]?.ok === 1;
    },
    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  });
}
