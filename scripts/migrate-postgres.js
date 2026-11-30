import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL haijawekwa. Hakuna mabadiliko yaliyofanyika.');
  process.exit(1);
}
const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  max: 1,
  connectionTimeoutMillis: 10000,
});
const migrationsDir = path.join(here, '..', 'migrations');

try {
  const files = (await fs.readdir(migrationsDir))
    .filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();
  if (!files.length) throw new Error('Hakuna migration za SQL zilizopatikana.');
  const client = await pool.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    for (const file of files) {
      const existing = await client.query('SELECT version FROM schema_migrations WHERE version=$1', [file]);
      if (existing.rows.length) {
        console.log('Imesharunishwa tayari:', file);
        continue;
      }
      await client.query('BEGIN');
      try {
        const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [file]);
        await client.query('COMMIT');
        console.log('Migration imekamilika:', file);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(file + ': ' + error.message);
      }
    }
    console.log('AINEW PostgreSQL migrations zimekamilika. public.app_kv ya MlimaniFleet haijaguswa.');
  } finally {
    client.release();
  }
} catch (error) {
  console.error('Migration imeshindwa; migration iliyoshindwa imerudishwa nyuma:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
