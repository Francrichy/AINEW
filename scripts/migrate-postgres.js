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

// Render Postgres accepts TLS. Keep certificate verification enabled when explicitly
// configured; Render-managed internal connections may use its platform TLS endpoint.
const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  max: 1,
  connectionTimeoutMillis: 10000,
});

try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const migrationPath = path.join(here, '..', 'migrations', '0001_ainew_baseline.sql');
    const sql = await fs.readFile(migrationPath, 'utf8');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('AINEW baseline migration imekamilika. Jedwali la MlimaniFleet public.app_kv halijaguswa.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  console.error('Migration imeshindwa; transaction imerudishwa nyuma:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
