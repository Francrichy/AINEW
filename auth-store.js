import { Pool } from 'pg';

const COLUMNS = 'id,email,phone,name,pass,plan,expires,credit_used,created,video_credits,video_expires';

export function createPersistentUserStore({ db, env }) {
  const pool = env.AINEW_CONFIG_DATABASE_URL
    ? new Pool({
        connectionString: env.AINEW_CONFIG_DATABASE_URL,
        max: 2,
        connectionTimeoutMillis: 8000,
        idleTimeoutMillis: 30000,
      })
    : null;

  const ready = (async () => {
    if (!pool) {
      console.warn('AINEW_CONFIG_DATABASE_URL haijawekwa; akaunti zitabaki kwenye SQLite ya muda.');
      return;
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ainew_users (
        id BIGINT PRIMARY KEY,
        email TEXT UNIQUE,
        phone TEXT UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        pass TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        expires BIGINT NOT NULL DEFAULT 0,
        credit_used DOUBLE PRECISION NOT NULL DEFAULT 0,
        created BIGINT NOT NULL DEFAULT 0,
        video_credits INTEGER NOT NULL DEFAULT 0,
        video_expires BIGINT NOT NULL DEFAULT 0
      )
    `);

    const localUsers = db.prepare(`SELECT ${COLUMNS} FROM users ORDER BY id`).all();
    for (const user of localUsers) {
      await pool.query(
        `INSERT INTO ainew_users (${COLUMNS})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET
           email=EXCLUDED.email, phone=EXCLUDED.phone, name=EXCLUDED.name,
           pass=EXCLUDED.pass, plan=EXCLUDED.plan, expires=EXCLUDED.expires,
           credit_used=EXCLUDED.credit_used, created=EXCLUDED.created,
           video_credits=EXCLUDED.video_credits, video_expires=EXCLUDED.video_expires`,
        [user.id,user.email,user.phone,user.name,user.pass,user.plan,user.expires,user.credit_used,user.created,user.video_credits,user.video_expires],
      );
    }

    const result = await pool.query(`SELECT ${COLUMNS} FROM ainew_users ORDER BY id`);
    const restore = db.prepare(`INSERT INTO users (${COLUMNS})
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        email=excluded.email, phone=excluded.phone, name=excluded.name,
        pass=excluded.pass, plan=excluded.plan, expires=excluded.expires,
        credit_used=excluded.credit_used, created=excluded.created,
        video_credits=excluded.video_credits, video_expires=excluded.video_expires`);
    const restoreAll = db.transaction(rows => {
      for (const row of rows) {
        restore.run(Number(row.id),row.email,row.phone,row.name,row.pass,row.plan,
          Number(row.expires || 0),Number(row.credit_used || 0),Number(row.created || 0),
          Number(row.video_credits || 0),Number(row.video_expires || 0));
      }
    });
    restoreAll(result.rows);
    console.log('AINEW akaunti: PostgreSQL imehifadhi na kurejesha watumiaji ' + result.rows.length + '.');
  })();

  async function save(user) {
    await ready;
    if (!pool) return;
    await pool.query(
      `INSERT INTO ainew_users (${COLUMNS})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET
         email=EXCLUDED.email, phone=EXCLUDED.phone, name=EXCLUDED.name,
         pass=EXCLUDED.pass, plan=EXCLUDED.plan, expires=EXCLUDED.expires,
         credit_used=EXCLUDED.credit_used, created=EXCLUDED.created,
         video_credits=EXCLUDED.video_credits, video_expires=EXCLUDED.video_expires`,
      [user.id,user.email,user.phone,user.name,user.pass,user.plan,user.expires,user.credit_used,user.created,user.video_credits,user.video_expires],
    );
  }

  return { ready, save, pool };
}
