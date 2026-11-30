import { Pool } from 'pg';

export function createFalConfigStore({ db, env, tasks }) {
  const pool = env.AINEW_CONFIG_DATABASE_URL
    ? new Pool({
        connectionString: env.AINEW_CONFIG_DATABASE_URL,
        max: 2,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
      })
    : null;
  const cache = new Map();
  const taskForPriceKey = new Map(Object.entries(tasks).map(([task, row]) => [row[2], task]));

  const ready = (async () => {
    if (!pool) {
      console.warn('AINEW_CONFIG_DATABASE_URL haijawekwa; fal.ai config inatumia SQLite ya muda.');
      return;
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ainew_fal_config (
        task TEXT PRIMARY KEY,
        model TEXT NOT NULL DEFAULT '',
        input_template TEXT NOT NULL DEFAULT '',
        provider_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
        customer_price DOUBLE PRECISION NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'TZS',
        notes TEXT NOT NULL DEFAULT '',
        updated_at BIGINT NOT NULL DEFAULT 0
      )
    `);

    // Seed only missing AINEW rows from the old local store; never overwrite Postgres values.
    for (const [task, row] of Object.entries(tasks)) {
      const oldConfig = db.prepare('SELECT model,input_template,updated_at FROM studio_fal_config WHERE task=?').get(task);
      const oldPrice = db.prepare('SELECT provider_cost,customer_price,currency,notes,updated_at FROM admin_pricing WHERE config_key=?').get(row[2]);
      await pool.query(
        `INSERT INTO ainew_fal_config
          (task,model,input_template,provider_cost,customer_price,currency,notes,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (task) DO NOTHING`,
        [
          task,
          oldConfig?.model || '',
          oldConfig?.input_template || '',
          Number(oldPrice?.provider_cost || 0),
          Number(oldPrice?.customer_price || 0),
          oldPrice?.currency || 'TZS',
          oldPrice?.notes || '',
          Number(oldConfig?.updated_at || oldPrice?.updated_at || 0),
        ],
      );
    }

    const result = await pool.query('SELECT * FROM ainew_fal_config');
    for (const row of result.rows) {
      cache.set(row.task, row);
      const priceKey = tasks[row.task][2];
      db.prepare("UPDATE admin_pricing SET provider_cost=?,customer_price=?,currency=?,notes=?,updated_at=? WHERE config_key=?")
        .run(Number(row.provider_cost || 0), Number(row.customer_price || 0), row.currency || 'TZS', row.notes || '', Number(row.updated_at || 0), priceKey);
    }
    console.log('AINEW fal.ai configuration storage: PostgreSQL imeunganishwa.');
  })();

  const middleware = async (_req, res, next) => {
    try {
      await ready;
      next();
    } catch (error) {
      console.error('AINEW fal.ai PostgreSQL haipatikani:', error.message);
      res.status(503).json({ error: 'Hifadhi ya mipangilio ya fal.ai haipatikani. Kagua AINEW_CONFIG_DATABASE_URL kwenye Render.' });
    }
  };

  const getConfig = task => {
    const row = cache.get(task);
    const spec = tasks[task];
    if (pool) return { model: row?.model || env[spec[0]] || '', template: row?.input_template || env[spec[1]] || '' };
    const local = db.prepare('SELECT model,input_template FROM studio_fal_config WHERE task=?').get(task);
    return { model: local?.model || env[spec[0]] || '', template: local?.input_template || env[spec[1]] || '' };
  };

  const getPrice = key => {
    if (pool) {
      const task = taskForPriceKey.get(key);
      return Number(cache.get(task)?.customer_price || 0);
    }
    return Number(db.prepare('SELECT customer_price FROM admin_pricing WHERE config_key=?').get(key)?.customer_price || 0);
  };

  const saveConfig = async (task, model, template, updatedAt) => {
    await ready;
    if (!pool) {
      db.prepare(`INSERT INTO studio_fal_config(task,model,input_template,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(task) DO UPDATE SET model=excluded.model,input_template=excluded.input_template,updated_at=excluded.updated_at`)
        .run(task, model, template, updatedAt);
      return;
    }
    const result = await pool.query(
      `INSERT INTO ainew_fal_config(task,model,input_template,updated_at)
       VALUES($1,$2,$3,$4)
       ON CONFLICT(task) DO UPDATE SET
         model=EXCLUDED.model,input_template=EXCLUDED.input_template,updated_at=EXCLUDED.updated_at
       RETURNING * `,
      [task, model, template, updatedAt],
    );
    cache.set(task, result.rows[0]);
  };

  const savePrice = async (task, { providerCost, customerPrice, currency = 'TZS', notes, updatedAt }) => {
    await ready;
    const spec = tasks[task];
    if (!pool) {
      db.prepare("UPDATE admin_pricing SET provider_cost=?,customer_price=?,currency=?,notes=?,updated_at=? WHERE config_key=?")
        .run(providerCost, customerPrice, currency, notes, updatedAt, spec[2]);
      return;
    }
    const result = await pool.query(
      `UPDATE ainew_fal_config
       SET provider_cost=$1,customer_price=$2,currency=$3,notes=$4,updated_at=$5
       WHERE task=$6 RETURNING *`,
      [providerCost, customerPrice, currency, notes, updatedAt, task],
    );
    if (!result.rows[0]) throw new Error('Rekodi ya fal.ai haijapatikana kwenye PostgreSQL.');
    cache.set(task, result.rows[0]);
  };

  return { middleware, getConfig, getPrice, saveConfig, savePrice, ready };
}
