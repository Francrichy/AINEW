import express from 'express';
import { randomUUID } from 'node:crypto';
import { createPostgresBilling } from './db/billing-postgres.js';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const asNumber = value => Number(value ?? 0);
const safeCount = row => asNumber(row?.n);

export async function syncPostgresBillingPlans(db, plans) {
  const result = await db.query('SELECT plan_key,name,monthly_price_tzs,bots FROM subscription_plans');
  for (const row of result.rows) {
    if (plans?.[row.plan_key]) Object.assign(plans[row.plan_key], {
      name: row.name, price: asNumber(row.monthly_price_tzs), bots: asNumber(row.bots),
    });
  }
}

export function registerPostgresBillingRoutes(app, { db, need, admin, plans: runtimePlans, onPricingChange }) {
  const wallet = createPostgresBilling(db);
  const router = express.Router();

  router.get('/wallet', need, asyncRoute(async (req, res) => {
    const [balances, cashBalanceTzs] = await Promise.all([
      db.query('SELECT service,bucket,balance,expires_at,updated_at FROM wallet_balances WHERE user_id=$1 ORDER BY service,bucket', [req.user.id]),
      wallet.cashWalletBalance(req.user.id),
    ]);
    res.json({ balances: balances.rows, cashBalanceTzs });
  }));

  router.get('/wallet/ledger', need, asyncRoute(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const result = await db.query(
      'SELECT id,service,bucket,entry_type,amount,balance_after,reference,description,created_at FROM credits_ledger WHERE user_id=$1 ORDER BY id DESC LIMIT $2',
      [req.user.id, limit],
    );
    res.json({ entries: result.rows });
  }));

  router.get('/subscription', need, asyncRoute(async (req, res) => {
    const result = await db.query(
      'SELECT s.*,p.name,p.monthly_price_tzs FROM user_subscriptions s LEFT JOIN subscription_plans p ON p.plan_key=s.plan_key WHERE s.user_id=$1 ORDER BY s.id DESC LIMIT 1',
      [req.user.id],
    );
    res.json({ subscription: result.rows[0] || null });
  }));

  router.get('/admin/billing/overview', admin, asyncRoute(async (_req, res) => {
    const [users, subscriptions, balances, ledger] = await Promise.all([
      db.query('SELECT COUNT(*) AS n FROM users'),
      db.query("SELECT COUNT(*) AS n FROM user_subscriptions WHERE status='active' AND ends_at>$1", [Date.now()]),
      db.query('SELECT COUNT(*) AS n FROM wallet_balances'),
      db.query('SELECT COUNT(*) AS n FROM credits_ledger'),
    ]);
    res.json({ totals: {
      users: safeCount(users.rows[0]), activeSubscriptions: safeCount(subscriptions.rows[0]),
      walletRows: safeCount(balances.rows[0]), ledgerEntries: safeCount(ledger.rows[0]),
    } });
  }));

  router.get('/admin/billing/pricing', admin, asyncRoute(async (_req, res) => {
    const result = await db.query('SELECT * FROM admin_pricing ORDER BY service,config_key');
    res.json({ pricing: result.rows });
  }));

  router.post('/admin/billing/pricing', admin, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const key = String(body.config_key || '').trim();
    if (!/^[a-z0-9_]{2,80}$/.test(key)) return res.status(400).json({ error: 'Kitambulisho cha bei si sahihi.' });
    const existing = await db.query('SELECT * FROM admin_pricing WHERE config_key=$1', [key]);
    if (!existing.rows[0]) return res.status(404).json({ error: 'Mpangilio wa bei haupo. Ongeza aina mpya kupitia usimamizi wa mfumo.' });
    const providerCost = Number(body.provider_cost), customerPrice = Number(body.customer_price);
    if (!Number.isFinite(providerCost) || providerCost < 0 || !Number.isFinite(customerPrice) || customerPrice < 0) {
      return res.status(400).json({ error: 'Gharama na bei lazima ziwe namba zisizo hasi.' });
    }
    if (key === 'markup_multiplier' && customerPrice < 4) return res.status(400).json({ error: 'Markup haiwezi kuwa chini ya x4.' });
    if (key === 'usd_tzs' && customerPrice <= 0) return res.status(400).json({ error: 'Weka kiwango halali cha USD/TZS.' });
    const notes = String(body.notes ?? existing.rows[0].notes).slice(0, 500);
    await db.query(
      'UPDATE admin_pricing SET provider_cost=$1,customer_price=$2,notes=$3,updated_at=$4 WHERE config_key=$5',
      [providerCost, customerPrice, notes, Date.now(), key],
    );
    if (typeof onPricingChange === 'function') onPricingChange(key, customerPrice);
    const saved = await db.query('SELECT * FROM admin_pricing WHERE config_key=$1', [key]);
    res.json({ ok: true, pricing: saved.rows[0] });
  }));

  router.get('/admin/billing/subscriptions', admin, asyncRoute(async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const result = await db.query(
      'SELECT s.*,u.email,u.phone,u.name,p.name AS plan_name FROM user_subscriptions s JOIN users u ON u.id=s.user_id LEFT JOIN subscription_plans p ON p.plan_key=s.plan_key ORDER BY s.id DESC LIMIT $1',
      [limit],
    );
    res.json({ subscriptions: result.rows });
  }));

  router.get('/admin/billing/plans', admin, asyncRoute(async (_req, res) => {
    const result = await db.query('SELECT * FROM subscription_plans ORDER BY monthly_price_tzs');
    res.json({ plans: result.rows });
  }));

  router.post('/admin/billing/plans', admin, asyncRoute(async (req, res) => {
    const body = req.body || {}, key = String(body.plan_key || '').trim();
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(key)) return res.status(400).json({ error: 'Plan key si sahihi.' });
    const name = String(body.name || '').trim().slice(0, 80);
    const values = ['monthly_price_tzs','monthly_credits','duration_days','bots','chat_credits','video_credits','live_talk_credits','advertisement_credits'].map(k => Number(body[k]));
    if (!name || values.some(v => !Number.isFinite(v) || v < 0) || !Number.isInteger(values[2]) || values[2] < 1) {
      return res.status(400).json({ error: 'Jina, bei na credits lazima ziwe sahihi; muda uwe siku kamili.' });
    }
    const status = String(body.status || 'active') === 'inactive' ? 'inactive' : 'active';
    await db.query(
      `INSERT INTO subscription_plans
       (plan_key,name,monthly_price_tzs,monthly_credits,duration_days,bots,chat_credits,video_credits,live_talk_credits,advertisement_credits,status,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT(plan_key) DO UPDATE SET name=EXCLUDED.name,monthly_price_tzs=EXCLUDED.monthly_price_tzs,
       monthly_credits=EXCLUDED.monthly_credits,duration_days=EXCLUDED.duration_days,bots=EXCLUDED.bots,
       chat_credits=EXCLUDED.chat_credits,video_credits=EXCLUDED.video_credits,live_talk_credits=EXCLUDED.live_talk_credits,
       advertisement_credits=EXCLUDED.advertisement_credits,status=EXCLUDED.status,updated_at=EXCLUDED.updated_at`,
      [key, name, ...values, status, Date.now()],
    );
    if (runtimePlans?.[key]) Object.assign(runtimePlans[key], { name, price: values[0], bots: values[3] });
    const saved = await db.query('SELECT * FROM subscription_plans WHERE plan_key=$1', [key]);
    res.json({ ok: true, plan: saved.rows[0] });
  }));

  router.post('/admin/billing/adjust', admin, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const userId = Number(body.user_id), service = String(body.service || '').trim();
    const bucket = body.bucket === 'purchased' ? 'purchased' : 'subscription';
    const amount = Number(body.amount);
    if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ error: 'Mtumiaji hajapatikana.' });
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(service) || !Number.isFinite(amount) || amount === 0) {
      return res.status(400).json({ error: 'Huduma au kiasi si sahihi.' });
    }
    const reference = 'admin:' + randomUUID();
    try {
      const balance = await db.transaction(async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId + ':' + service + ':' + bucket]);
        const user = await tx.query('SELECT id FROM users WHERE id=$1', [userId]);
        if (!user.rows[0]) throw new Error('Mtumiaji hajapatikana.');
        const row = await tx.query(
          'SELECT balance FROM wallet_balances WHERE user_id=$1 AND service=$2 AND bucket=$3 FOR UPDATE',
          [userId, service, bucket],
        );
        const after = asNumber(row.rows[0]?.balance) + amount;
        if (after < 0) throw new Error('Salio haliwezi kuwa chini ya sifuri.');
        const now = Date.now();
        await tx.query(
          `INSERT INTO wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6)
           ON CONFLICT(user_id,service,bucket) DO UPDATE SET balance=EXCLUDED.balance,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at`,
          [userId, service, bucket, after, bucket === 'subscription' ? (Number(body.expires_at) || null) : null, now],
        );
        await tx.query(
          'INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [userId, service, bucket, amount > 0 ? 'admin_credit' : 'admin_debit', amount, after, reference, String(body.description || 'Marekebisho ya Admin').slice(0, 300), now],
        );
        return after;
      });
      res.json({ ok: true, balance, reference });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  }));

  app.use('/api', router);
  return wallet;
}
