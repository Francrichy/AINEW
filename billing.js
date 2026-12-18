import express from 'express';
import { randomUUID } from 'crypto';
import { registerStudioProviderRoutes } from './studio-provider-adapters.js';
import { registerStudioAsyncProviderRoutes } from './studio-async-provider-adapters.js';
import { cashWalletBalance as pgCashWalletBalance, listWalletHistory, adjustWalletBalance } from './wallet-postgres.js';

const DEFAULT_PRICING = [
  ['chat', 'Chat', 'chat', 'per_1000_tokens', 0, 0, 'TZS', 'Gharama na bei bado hazijathibitishwa'],
  ['video', 'Video', 'video', 'per_video_5s', 0, 0, 'TZS', 'Gharama na bei bado hazijathibitishwa'],
  ['live_talk', 'Live Talk', 'live_talk', 'per_minute', 0, 0, 'TZS', 'Gharama na bei bado hazijathibitishwa'],
  ['advertisement_15', 'Advertisement 15s', 'advertisement', 'per_ad', 0, 150, 'credits', 'Bei ya majaribio; si bei rasmi'],
  ['advertisement_30', 'Advertisement 30s', 'advertisement', 'per_ad', 0, 250, 'credits', 'Bei ya majaribio; si bei rasmi'],
  ['image', 'Image', 'image', 'per_image', 0, 0, 'TZS', 'Gharama na bei bado hazijathibitishwa'],
  ['markup_multiplier', 'Supplier markup multiplier', 'billing', 'multiplier', 0, 4, 'x', 'Bei ya matumizi = gharama ya mtoa huduma ×4; Admin anaweza kuongeza'],
  ['usd_tzs', 'USD/TZS exchange rate', 'billing', 'exchange_rate', 0, 2600, 'TZS/USD', 'Weka kiwango cha sasa cha kubadilisha USD kwenda TZS'],
  ['live_talk_minute_tzs', 'Live Talk kwa dakika', 'live_talk', 'per_minute', 0, 0, 'TZS', 'Bei ya mteja kwa dakika moja; weka baada ya kuthibitisha gharama.'],
  ['advertisement_15_tzs', 'Tangazo la sekunde 15', 'advertisement', 'per_ad', 0, 0, 'TZS', 'Bei ya mteja kwa tangazo la sekunde 15; weka baada ya kuthibitisha gharama.'],
  ['studio_music_minute_tzs', 'Mlimani Studio Music kwa dakika', 'studio_music', 'per_minute', 0, 0, 'TZS', 'Bei ya mteja kwa dakika ya muziki; weka baada ya kuthibitisha gharama za provider na leseni.'],
  ['studio_voice_minute_tzs', 'Mlimani Studio Voice-over kwa dakika', 'studio_voice', 'per_minute', 0, 0, 'TZS', 'Bei ya mteja kwa dakika ya sauti; weka baada ya kuthibitisha gharama za provider.'],
  ['studio_ltx25_720p_second_tzs', 'LTX-2.5 Video 720p kwa sekunde', 'studio_video', 'per_second', 0, 345, 'TZS', 'Bei iliyoidhinishwa na Admin: TZS 345 kwa sekunde. Uzalishaji unabaki umezimwa mpaka LTX endpoint na R2 vithibitishwe.'],
  ['studio_ltx25_1080p_second_tzs', 'LTX-2.5 Video 1080p kwa sekunde', 'studio_video', 'per_second', 0, 480, 'TZS', 'Bei ya kuanzia iliyoidhinishwa: TZS 480 kwa sekunde; Admin anaweza kuibadilisha. Uzalishaji unabaki umezimwa mpaka LTX endpoint na R2 vithibitishwe.'],
  ['studio_pika_480p_second_tzs', 'Mlimani Labs Video 480p kwa sekunde (Pika)', 'studio_video', 'per_second', 27.9, 180, 'TZS', 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 180/sec.'],
  ['studio_pika_768p_second_tzs', 'Mlimani Labs Video 768p kwa sekunde (Pika)', 'studio_video', 'per_second', 55.8, 360, 'TZS', 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 360/sec.'],
  ['studio_pika_1080p_second_tzs', 'Mlimani Labs Video 1080p kwa sekunde (Pika)', 'studio_video', 'per_second', 97.65, 495, 'TZS', 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 495/sec.'],
  ['studio_pika_2k_second_tzs', 'Mlimani Labs Video 2K kwa sekunde (Pika)', 'studio_video', 'per_second', 107.2, 300, 'TZS', 'Makadirio ya gharama ya provider kwa text-to-video; thibitisha dhidi ya invoice ya Pika. Bei ya mteja iliyoidhinishwa: TZS 300/sec.'],
  ['studio_pika_4k_second_tzs', 'Mlimani Labs Video 4K kwa sekunde (Pika)', 'studio_video', 'per_second', 214.4, 500, 'TZS', 'Makadirio ya gharama ya provider kwa text-to-video; thibitisha dhidi ya invoice ya Pika. Bei ya mteja iliyoidhinishwa: TZS 500/sec.'],
  ['studio_film_minute_tzs', 'Legacy · Studio Film kwa dakika (haitumiki)', 'studio_film', 'legacy_per_minute', 0, 0, 'TZS', 'Mpangilio wa zamani; Long Video Creator sasa hutumia bei kwa sekunde.'],
  ['studio_film_second_tzs', 'Long Video Creator kwa sekunde', 'studio_film', 'per_second', 0, 0, 'TZS', 'Bei ya kila sekunde ya video iliyozalishwa; weka baada ya kuthibitisha gharama za provider na rendering. Huduma hubaki imezimwa bei ikiwa 0.'],
  ['studio_animation_tzs', 'Mlimani Animation Studio kwa kazi', 'studio_animation', 'per_animation', 0, 0, 'TZS', 'Bei ya mteja kwa animation moja; weka baada ya kuchagua model na kuthibitisha gharama za Replicate.'],
];

const DEFAULT_PLANS = [
  ['free', 'Bure', 0, 0, 30, 0, 0, 0, 0, 0, 'active'],
  // Legacy AI platform plans are retained for existing accounts.
  ['kawaida', 'Kawaida (Legacy)', 10000, 10000, 30, 1, 10000, 0, 0, 0, 'inactive'],
  ['biashara', 'Biashara (Legacy)', 30000, 30000, 30, 10, 30000, 0, 0, 0, 'inactive'],
  ['kampuni', 'Kampuni (Legacy)', 100000, 100000, 30, 50, 100000, 0, 0, 0, 'inactive'],
  // Mlimani Labs Studio monthly video-credit subscriptions.
  ['starter', 'Starter', 3000, 300000, 30, 0, 0, 300000, 0, 0, 'active'],
  ['standard', 'Standard', 9000, 900000, 30, 0, 0, 900000, 0, 0, 'active'],
  ['pro', 'Pro', 30000, 3000000, 30, 0, 0, 3000000, 0, 0, 'active'],
  ['enterprise', 'Enterprise', 100000, 10000000, 30, 0, 0, 10000000, 0, 0, 'active']
];

export function initializeBilling(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wallet_balances (
      user_id INTEGER NOT NULL,
      service TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('subscription','purchased')),
      balance REAL NOT NULL DEFAULT 0 CHECK(balance >= 0),
      expires_at INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(user_id, service, bucket)
    );
    CREATE TABLE IF NOT EXISTS credits_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      service TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('subscription','purchased')),
      entry_type TEXT NOT NULL,
      amount REAL NOT NULL,
      balance_after REAL NOT NULL,
      reference TEXT UNIQUE,
      description TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS credits_ledger_user_created ON credits_ledger(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS subscription_plans (
      plan_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      monthly_price_tzs REAL NOT NULL DEFAULT 0,
      monthly_credits REAL NOT NULL DEFAULT 0,
      duration_days INTEGER NOT NULL DEFAULT 30,
      bots INTEGER NOT NULL DEFAULT 0,
      chat_credits REAL NOT NULL DEFAULT 0,
      video_credits REAL NOT NULL DEFAULT 0,
      live_talk_credits REAL NOT NULL DEFAULT 0,
      advertisement_credits REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      plan_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      renews_at INTEGER,
      auto_renew INTEGER NOT NULL DEFAULT 0,
      payment_id INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS user_subscriptions_user ON user_subscriptions(user_id, ends_at DESC);
    CREATE TABLE IF NOT EXISTS billing_migrations (
      migration_key TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_pricing (
      config_key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      service TEXT NOT NULL,
      unit TEXT NOT NULL,
      provider_cost REAL NOT NULL DEFAULT 0,
      customer_price REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'TZS',
      notes TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();
  const planInsert = db.prepare(`INSERT OR IGNORE INTO subscription_plans
    (plan_key,name,monthly_price_tzs,monthly_credits,duration_days,bots,chat_credits,video_credits,live_talk_credits,advertisement_credits,status,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const p of DEFAULT_PLANS) planInsert.run(...p, now);

  const priceInsert = db.prepare(`INSERT OR IGNORE INTO admin_pricing
    (config_key,label,service,unit,provider_cost,customer_price,currency,notes,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const p of DEFAULT_PRICING) priceInsert.run(...p, now);
  const ltxPricingMigration = db.prepare("SELECT 1 FROM billing_migrations WHERE migration_key='ltx25_customer_rates_2026_12_04'").get();
  if (!ltxPricingMigration) {
    const applyLtxPricing = db.transaction(() => {
      db.prepare("UPDATE admin_pricing SET customer_price=345,notes='Bei iliyoidhinishwa na Admin: TZS 345 kwa sekunde. Uzalishaji unabaki umezimwa mpaka LTX endpoint na R2 vithibitishwe.',updated_at=? WHERE config_key='studio_ltx25_720p_second_tzs'").run(now);
      db.prepare("UPDATE admin_pricing SET customer_price=480,notes='Bei ya kuanzia iliyoidhinishwa: TZS 480 kwa sekunde; Admin anaweza kuibadilisha. Uzalishaji unabaki umezimwa mpaka LTX endpoint na R2 vithibitishwe.',updated_at=? WHERE config_key='studio_ltx25_1080p_second_tzs'").run(now);
      db.prepare("INSERT INTO billing_migrations(migration_key,applied_at) VALUES('ltx25_customer_rates_2026_12_04',?)").run(now);
    });
    applyLtxPricing();
  }
  const pikaPricingMigration = db.prepare("SELECT 1 FROM billing_migrations WHERE migration_key='pika_customer_rates_2026_12_10'").get();
  if (!pikaPricingMigration) {
    const applyPikaPricing = db.transaction(() => {
      const rates = [
        ['studio_pika_480p_second_tzs', 180, 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 180/sec.'],
        ['studio_pika_768p_second_tzs', 360, 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 360/sec.'],
        ['studio_pika_1080p_second_tzs', 495, 'Gharama ya provider ni makadirio ya awali, si invoice iliyothibitishwa. Bei ya mteja iliyoidhinishwa: TZS 495/sec.']
      ];
      const update = db.prepare('UPDATE admin_pricing SET customer_price=?,notes=?,updated_at=? WHERE config_key=?');
      for (const [key, price, notes] of rates) update.run(price, notes, now, key);
      db.prepare("INSERT INTO billing_migrations(migration_key,applied_at) VALUES('pika_customer_rates_2026_12_10',?)").run(now);
    });
    applyPikaPricing();
  }

  db.prepare("DELETE FROM admin_pricing WHERE config_key IN ('video_5s_tzs','video_realistic_5s_tzs','video_stylized_5s_tzs','video_cartoon_5s_tzs','studio_video_second_tzs','studio_motion_second_tzs','studio_avatar_video_second_tzs','fal_image_tzs','fal_video_second_tzs','fal_music_minute_tzs','fal_voice_1000_chars_tzs','fal_speech_minute_tzs','fal_animation_tzs','fal_motion_second_tzs','fal_avatar_video_second_tzs','fal_talking_photo_second_tzs')").run();

  db.prepare(`INSERT OR IGNORE INTO admin_pricing
    (config_key,label,service,unit,provider_cost,customer_price,currency,notes,updated_at)
    VALUES ('markup_multiplier','Markup multiplier','all','multiplier',4,4,'x','Lengo la sasa: gharama ya mtoa huduma mara 4; Admin anaweza kuongeza.',?)`).run(now);
  db.prepare(`INSERT OR IGNORE INTO admin_pricing
    (config_key,label,service,unit,provider_cost,customer_price,currency,notes,updated_at)
    VALUES ('usd_tzs','USD/TZS exchange rate','all','exchange_rate',2600,2600,'TZS','Weka kiwango cha ubadilishaji kinachotumika.',?)`).run(now);
}


// SQLite Wallet tables are retained only as a one-time migration source.
export function syncBillingPlans(db, plans) {
  const rows = db.prepare('SELECT plan_key,name,monthly_price_tzs,bots FROM subscription_plans').all();
  for (const row of rows) if (plans[row.plan_key]) Object.assign(plans[row.plan_key], { name: row.name, price: row.monthly_price_tzs, bots: row.bots });
}

export function registerBillingRoutes(app, { db, pool, need, admin, plans: runtimePlans, onPricingChange }) {
  registerStudioProviderRoutes(app, { db, pool, need, env: process.env });
  registerStudioAsyncProviderRoutes(app, { db, pool, need, env: process.env });
  const router = express.Router();
  router.get('/wallet', need, async (req, res) => {
    try {
      const result = await pool.query('SELECT service,bucket,balance,expires_at,updated_at FROM ainew_wallet_balances WHERE user_id=$1 ORDER BY service,bucket', [req.user.id]);
      const balances = result.rows.map(row => ({ ...row, balance: Number(row.balance) }));
      res.set('Cache-Control', 'no-store');
      res.json({ balances, cashBalanceTzs: await pgCashWalletBalance(pool, req.user.id) });
    } catch (error) {
      console.error('Wallet PostgreSQL read:', error.message);
      res.status(503).json({ error: 'Wallet haipatikani kwa sasa.' });
    }
  });
  router.get('/wallet/ledger', need, async (req, res) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
      const entries = await listWalletHistory(pool, req.user.id, limit);
      res.set('Cache-Control', 'no-store');
      res.json({ entries });
    } catch (error) {
      console.error('Wallet PostgreSQL history:', error.message);
      res.status(503).json({ error: 'Historia ya miamala haipatikani kwa sasa.' });
    }
  });
  router.get('/subscription', need, (req, res) => {
    const subscription = db.prepare('SELECT s.*,p.name,p.monthly_price_tzs FROM user_subscriptions s LEFT JOIN subscription_plans p ON p.plan_key=s.plan_key WHERE s.user_id=? ORDER BY s.id DESC LIMIT 1').get(req.user.id) || null;
    res.json({ subscription });
  });

  router.get('/admin/billing/overview', admin, async (_req, res) => {
    const totals = {
      users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      activeSubscriptions: db.prepare("SELECT COUNT(*) AS n FROM user_subscriptions WHERE status='active' AND ends_at>?").get(Date.now()).n,
      walletRows: Number((await pool.query('SELECT COUNT(*) AS n FROM ainew_wallet_balances')).rows[0].n),
      ledgerEntries: Number((await pool.query('SELECT COUNT(*) AS n FROM ainew_wallet_ledger')).rows[0].n)
    };
    res.json({ totals });
  });
  router.get('/admin/billing/pricing', admin, (_req, res) => {
    res.json({ pricing: db.prepare('SELECT * FROM admin_pricing ORDER BY service,config_key').all() });
  });
  router.post('/admin/billing/pricing', admin, async (req, res) => {
    const b = req.body || {};
    const key = String(b.config_key || '').trim();
    if (!/^[a-z0-9_]{2,80}$/.test(key)) return res.status(400).json({ error: 'Kitambulisho cha bei si sahihi.' });
    const existing = db.prepare('SELECT * FROM admin_pricing WHERE config_key=?').get(key);
    if (!existing) return res.status(404).json({ error: 'Mpangilio wa bei haupo. Ongeza aina mpya kupitia usimamizi wa mfumo.' });
    const providerCost = Number(b.provider_cost), customerPrice = Number(b.customer_price);
    if (!Number.isFinite(providerCost) || providerCost < 0 || !Number.isFinite(customerPrice) || customerPrice < 0) return res.status(400).json({ error: 'Gharama na bei lazima ziwe namba zisizo hasi.' });
    if (key === 'markup_multiplier' && customerPrice < 4) return res.status(400).json({ error: 'Markup haiwezi kuwa chini ya x4.' });
    if (key === 'usd_tzs' && customerPrice <= 0) return res.status(400).json({ error: 'Weka kiwango halali cha USD/TZS.' });
    const notes = String(b.notes ?? existing.notes).slice(0,500);
    db.prepare('UPDATE admin_pricing SET provider_cost=?,customer_price=?,notes=?,updated_at=? WHERE config_key=?').run(providerCost, customerPrice, notes, Date.now(), key);
    try {
      if (typeof onPricingChange === 'function') await onPricingChange(key, customerPrice);
    } catch (error) {
      console.error('Admin pricing persistence failed:', error.message);
      return res.status(503).json({ error: 'Bei imehifadhiwa kwa muda lakini haikuweza kusawazishwa kwenye hifadhi ya kudumu. Jaribu tena.' });
    }
    res.json({ ok: true, pricing: db.prepare('SELECT * FROM admin_pricing WHERE config_key=?').get(key) });
  });
  router.get('/admin/billing/subscriptions', admin, (req, res) => {
    const limit=Math.min(200,Math.max(1,Number(req.query.limit)||50));
    res.json({subscriptions:db.prepare('SELECT s.*,u.email,u.phone,u.name,p.name AS plan_name FROM user_subscriptions s JOIN users u ON u.id=s.user_id LEFT JOIN subscription_plans p ON p.plan_key=s.plan_key ORDER BY s.id DESC LIMIT ?').all(limit)});
  });
  router.get('/admin/billing/plans', admin, (_req, res) => {
    res.json({ plans: db.prepare('SELECT * FROM subscription_plans ORDER BY monthly_price_tzs').all() });
  });
  router.post('/admin/billing/plans', admin, (req, res) => {
    const b = req.body || {}, key = String(b.plan_key || '').trim();
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(key)) return res.status(400).json({ error: 'Plan key si sahihi.' });
    const name = String(b.name || '').trim().slice(0,80);
    const vals = ['monthly_price_tzs','monthly_credits','duration_days','bots','chat_credits','video_credits','live_talk_credits','advertisement_credits'].map(k => Number(b[k]));
    if (!name || vals.some((v,i) => !Number.isFinite(v) || v < 0) || !Number.isInteger(vals[2]) || vals[2] < 1) return res.status(400).json({ error: 'Jina, bei na credits lazima ziwe sahihi; muda uwe siku kamili.' });
    db.prepare(`INSERT INTO subscription_plans
      (plan_key,name,monthly_price_tzs,monthly_credits,duration_days,bots,chat_credits,video_credits,live_talk_credits,advertisement_credits,status,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(plan_key) DO UPDATE SET name=excluded.name,monthly_price_tzs=excluded.monthly_price_tzs,monthly_credits=excluded.monthly_credits,duration_days=excluded.duration_days,bots=excluded.bots,chat_credits=excluded.chat_credits,video_credits=excluded.video_credits,live_talk_credits=excluded.live_talk_credits,advertisement_credits=excluded.advertisement_credits,status=excluded.status,updated_at=excluded.updated_at`)
      .run(key,name,...vals,String(b.status||'active')==='inactive'?'inactive':'active',Date.now());
    if (runtimePlans?.[key]) Object.assign(runtimePlans[key], { name, price: vals[0], bots: vals[3] });
    res.json({ ok:true, plan:db.prepare('SELECT * FROM subscription_plans WHERE plan_key=?').get(key) });
  });
  router.post('/admin/billing/adjust', admin, async (req, res) => {
    const b = req.body || {};
    const userId = Number(b.user_id);
    const service = String(b.service || '').trim();
    const bucket = b.bucket === 'purchased' ? 'purchased' : 'subscription';
    const amount = Number(b.amount);
    if (!Number.isInteger(userId) || userId < 1 || !db.prepare('SELECT 1 FROM users WHERE id=?').get(userId)) {
      return res.status(400).json({ error: 'Mtumiaji hajapatikana.' });
    }
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(service) || !Number.isFinite(amount) || amount === 0) {
      return res.status(400).json({ error: 'Huduma au kiasi si sahihi.' });
    }
    try {
      const result = await adjustWalletBalance(pool, {
        userId, service, bucket, amount,
        expiresAt: bucket === 'subscription' ? (Number(b.expires_at) || null) : null,
        description: String(b.description || 'Marekebisho ya Admin').slice(0, 300),
        reference: 'admin:' + randomUUID(),
      });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });
  app.use('/api', router);
}
