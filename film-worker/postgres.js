import { Pool } from 'pg';

const connectionString = String(process.env.AINEW_CONFIG_DATABASE_URL || '').trim();
if (!connectionString) throw new Error('AINEW_CONFIG_DATABASE_URL haijawekwa. Film Worker inahitaji PostgreSQL ileile ya AINEW.');

const pool = new Pool({
  connectionString,
  max: 3,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 30000,
});

function placeholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => '$' + (++index));
}

export async function initFilmDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mlimani_film_jobs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL,
      language TEXT NOT NULL,
      scenes_json TEXT NOT NULL,
      external_job_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      completed_scenes INTEGER NOT NULL DEFAULT 0,
      total_scenes INTEGER NOT NULL,
      output_path TEXT,
      output_key TEXT,
      error TEXT,
      reference_image_path TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mlimani_film_jobs_owner_external
      ON mlimani_film_jobs(owner_id, external_job_id)
      WHERE external_job_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS mlimani_film_jobs_queue
      ON mlimani_film_jobs(status, created_at);
    CREATE TABLE IF NOT EXISTS mlimani_film_clips (
      job_id TEXT NOT NULL REFERENCES mlimani_film_jobs(id) ON DELETE CASCADE,
      clip_index INTEGER NOT NULL,
      scene_index INTEGER NOT NULL,
      part_index INTEGER NOT NULL,
      seconds INTEGER NOT NULL,
      target_seconds INTEGER NOT NULL DEFAULT 0,
      video_id TEXT,
      ltx_job_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      file_path TEXT,
      PRIMARY KEY(job_id, clip_index)
    );
  `);
}

export const db = {
  async run(sql, values = []) {
    return pool.query(placeholders(sql), values);
  },
  async get(sql, values = []) {
    const result = await pool.query(placeholders(sql), values);
    return result.rows[0] || null;
  },
  async all(sql, values = []) {
    const result = await pool.query(placeholders(sql), values);
    return result.rows;
  },
  async close() {
    await pool.end();
  },
};
