import { randomUUID } from 'node:crypto';

const normalizePhone = value => {
  let phone = String(value || '').replace(/[\s()+.-]/g, '');
  if (/^0[67]\d{8}$/.test(phone)) phone = '255' + phone.slice(1);
  else if (/^[67]\d{8}$/.test(phone)) phone = '255' + phone;
  return /^255[67]\d{8}$/.test(phone) ? phone : null;
};

const SUBSCRIPTION_PLANS = Object.freeze({
  starter: { name: 'Starter', priceTzs: 3000, credits: 300000 },
  standard: { name: 'Standard', priceTzs: 9000, credits: 900000 },
  pro: { name: 'Pro', priceTzs: 30000, credits: 3000000 },
  enterprise: { name: 'Enterprise', priceTzs: 100000, credits: 10000000 },
});

export function registerClickPesaManualRoutes(app, { pool, need, admin, db }) {
  const getSubscriptionPlan = key => {
    if (String(key || '').toLowerCase() === 'enterprise') return null;
    const row = db?.prepare('SELECT name,monthly_price_tzs,video_credits,duration_days,status FROM subscription_plans WHERE plan_key=?').get(key);
    if (row) return row.status === 'active' ? { name: row.name, priceTzs: Number(row.monthly_price_tzs), credits: Number(row.video_credits), durationDays: Number(row.duration_days) || 30 } : null;
    return SUBSCRIPTION_PLANS[key] ? { ...SUBSCRIPTION_PLANS[key], durationDays: 30 } : null;
  };
  let schemaReady;
  const ensureSchema = () => schemaReady ||= Promise.all([pool.query('ALTER TABLE ainew_wallet_payments ADD COLUMN IF NOT EXISTS customer_note TEXT'),pool.query('ALTER TABLE ainew_wallet_payments ADD COLUMN IF NOT EXISTS credit_amount BIGINT')]);
  // The merchant BillPay number is static. Requests stay pending until an Admin
  // checks the ClickPesa merchant dashboard and approves them manually.
  app.post('/api/clickpesa/manual/topups', need, async (req, res) => {
    const amount = Number(req.body?.amountTzs);
    const phone = normalizePhone(req.body?.phone);
    const note = String(req.body?.note || '').trim().slice(0, 500);
    if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 2000000) {
      return res.status(400).json({ error: 'Kiasi kiwe kati ya TZS 1,000 na TZS 2,000,000.' });
    }
    if (!phone) return res.status(400).json({ error: 'Weka namba sahihi ya simu uliyotumia kulipia.' });
    if (note.length < 5) return res.status(400).json({ error: 'Andika ujumbe mfupi wa uthibitisho wa muamala.' });
    const ref = randomUUID();
    const now = Date.now();
    try {
      await ensureSchema();
      const result = await pool.query(
        `INSERT INTO ainew_wallet_payments
          (user_id,plan,phone,ref,created,amount_tzs,status,provider,provider_status,customer_note,updated_at)
         VALUES($1,'wallet_topup',$2,$3,$4,$5,'pending','clickpesa_manual','MANUAL_REVIEW',$6,$4)
         RETURNING ref,status,amount_tzs,created`,
        [req.user.id, phone, ref, now, amount, note],
      );
      return res.status(201).json({ ok: true, request: result.rows[0], billPayNumber: '5046' });
    } catch (error) {
      console.error('[ClickPesa manual top-up] create:', error.message);
      return res.status(503).json({ error: 'Ombi halijahifadhiwa. Tafadhali jaribu tena.' });
    }
  });

  app.post('/api/clickpesa/manual/subscriptions', need, async (req, res) => {
    const planKey = String(req.body?.planKey || '').trim().toLowerCase();
    const plan = getSubscriptionPlan(planKey);
    const phone = normalizePhone(req.body?.phone);
    const note = String(req.body?.note || '').trim().slice(0, 500);
    if (!plan) return res.status(400).json({ error: 'Chagua kifurushi sahihi.' });
    if (!phone) return res.status(400).json({ error: 'Weka namba sahihi ya simu uliyotumia kulipia.' });
    if (note.length < 5) return res.status(400).json({ error: 'Andika ujumbe mfupi wa uthibitisho wa muamala.' });
    const ref = randomUUID(), now = Date.now();
    try {
      await ensureSchema();
      const result = await pool.query(
        `INSERT INTO ainew_wallet_payments
          (user_id,plan,phone,ref,created,amount_tzs,status,provider,provider_status,customer_note,credit_amount,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,'pending','clickpesa_manual','MANUAL_REVIEW',$7,$8,$5)
         RETURNING ref,status,amount_tzs,created`,
        [req.user.id, 'subscription_' + planKey, phone, ref, now, plan.priceTzs, note, plan.credits],
      );
      return res.status(201).json({ ok: true, request: result.rows[0], plan: { key: planKey, name: plan.name, credits: plan.credits }, billPayNumber: '5046' });
    } catch (error) {
      console.error('[ClickPesa subscription] create:', error.message);
      return res.status(503).json({ error: 'Ombi la usajili halijahifadhiwa. Tafadhali jaribu tena.' });
    }
  });
  app.get('/api/clickpesa/manual/subscription', need, async (req, res) => {
    try {
      const now = Date.now();
      const active = await pool.query("SELECT plan_key,starts_at,ends_at,status FROM ainew_studio_video_subscriptions WHERE user_id=$1 AND status='active' AND ends_at>$2 ORDER BY ends_at DESC LIMIT 1", [req.user.id, now]);
      const balance = await pool.query("SELECT COALESCE(SUM(balance),0) AS credits FROM ainew_wallet_balances WHERE user_id=$1 AND service='video' AND (expires_at IS NULL OR expires_at>$2)", [req.user.id, now]);
      return res.json({ subscription: active.rows[0] || null, videoCredits: Number(balance.rows[0]?.credits || 0) });
    } catch (error) {
      console.error('[ClickPesa subscription] status:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kupakia hali ya usajili.' });
    }
  });
  app.post('/api/clickpesa/manual/video-credits', need, async (req, res) => {
    const credits = Number(req.body?.credits);
    const amountTzs = Math.ceil(credits / 100 * 1.1);
    const phone = normalizePhone(req.body?.phone);
    const note = String(req.body?.note || '').trim().slice(0, 500);
    if (!Number.isSafeInteger(credits) || credits < 100000 || credits > 100000000) return res.status(400).json({ error: 'Chagua credits kati ya 100,000 na 100,000,000.' });
    if (!phone) return res.status(400).json({ error: 'Weka namba sahihi ya simu uliyotumia kulipia.' });
    if (note.length < 5) return res.status(400).json({ error: 'Andika ujumbe mfupi wa uthibitisho wa muamala.' });
    const ref = randomUUID(), now = Date.now();
    try {
      await ensureSchema();
      const result = await pool.query(
        `INSERT INTO ainew_wallet_payments(user_id,plan,phone,ref,created,amount_tzs,status,provider,provider_status,customer_note,credit_amount,updated_at)
         VALUES($1,'video_credit_topup',$2,$3,$4,$5,'pending','clickpesa_manual','MANUAL_REVIEW',$6,$7,$4)
         RETURNING ref,status,amount_tzs,credit_amount,created`,
        [req.user.id, phone, ref, now, amountTzs, note, credits],
      );
      return res.status(201).json({ ok: true, request: result.rows[0], credits, amountTzs, surchargePercent: 10, billPayNumber: '5046' });
    } catch (error) {
      console.error('[ClickPesa video credits] create:', error.message);
      return res.status(503).json({ error: 'Ombi la credits halijahifadhiwa. Tafadhali jaribu tena.' });
    }
  });
  app.get('/api/admin/clickpesa/manual/topups', admin, async (_req, res) => {
    try {
      await ensureSchema();
      const result = await pool.query(
        `SELECT id,user_id,plan,phone,ref,created,amount_tzs,credit_amount,status,customer_note
           FROM ainew_wallet_payments
          WHERE (plan='wallet_topup' OR plan IN ('subscription_starter','subscription_standard','subscription_pro','subscription_enterprise','video_credit_topup')) AND provider='clickpesa_manual'
          ORDER BY created DESC,id DESC LIMIT 100`,
      );
      res.set('Cache-Control', 'no-store');
      return res.json({ requests: result.rows });
    } catch (error) {
      console.error('[ClickPesa manual top-up] list:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kupakia maombi ya ClickPesa.' });
    }
  });

  app.get('/api/admin/clickpesa/manual/subscriptions', admin, async (_req, res) => {
    try {
      const result = await pool.query(
        `SELECT s.id,s.user_id,s.plan_key,s.status,s.starts_at,s.ends_at,s.payment_id,COALESCE(b.balance,0) AS remaining_credits
           FROM ainew_studio_video_subscriptions s
           LEFT JOIN ainew_wallet_balances b ON b.user_id=s.user_id AND b.service='video' AND b.bucket='subscription'
          ORDER BY s.starts_at DESC LIMIT 100`
      );
      res.set('Cache-Control','no-store');
      return res.json({ subscriptions: result.rows });
    } catch (error) {
      console.error('[ClickPesa subscriptions] list:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kupakia usajili wa Studio.' });
    }
  });
  app.post('/api/admin/clickpesa/manual/topups/:ref/approve', admin, async (req, res) => {
    const ref = String(req.params.ref || '');
    const client = await pool.connect();
    try {
      await ensureSchema();
      await client.query('BEGIN');
      const found = await client.query(
        `SELECT * FROM ainew_wallet_payments
          WHERE ref=$1 AND provider='clickpesa_manual'
          FOR UPDATE`, [ref],
      );
      const payment = found.rows[0];
      if (!payment) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Ombi halijapatikana.' }); }
      if (payment.status === 'approved') { await client.query('COMMIT'); return res.json({ ok: true, alreadyApproved: true }); }
      if (payment.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Ombi hili halisubiri tena uthibitisho.' }); }

      const amount = Number(payment.amount_tzs);
      if (String(payment.plan || '').startsWith('subscription_')) {
        const planKey = String(payment.plan).slice('subscription_'.length);
        const plan = getSubscriptionPlan(planKey);
        if (!plan || amount !== plan.priceTzs || Number(payment.credit_amount) !== plan.credits) throw new Error('Kifurushi, bei au credits za usajili zimebadilika tangu ombi lilipotumwa. Tathmini ombi upya.');
        const subscriptionRef = 'clickpesa_subscription:' + ref;
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [subscriptionRef]);
        const existing = await client.query('SELECT user_id,amount FROM ainew_wallet_ledger WHERE reference=$1', [subscriptionRef]);
        if (existing.rowCount && (String(existing.rows[0].user_id) !== String(payment.user_id)
          || Math.abs(Number(existing.rows[0].amount) - plan.credits) > 0.000001)) {
          throw new Error('Subscription ledger reference conflict.');
        }
        if (!existing.rowCount) {
          const now = Date.now(), expiresAt = now + plan.durationDays * 86400e3;
          await client.query(
            `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
             VALUES($1,'video','subscription',0,$2,$3)
             ON CONFLICT(user_id,service,bucket) DO NOTHING`, [payment.user_id, expiresAt, now],
          );
          const locked = await client.query(
            `SELECT balance FROM ainew_wallet_balances
              WHERE user_id=$1 AND service='video' AND bucket='subscription' FOR UPDATE`, [payment.user_id],
          );
          const previous = Number(locked.rows[0]?.balance || 0);
          if (previous > 0) {
            await client.query(
              `INSERT INTO ainew_wallet_ledger
               (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
               VALUES($1,'video','subscription','subscription_replaced',$2,0,$3,$4,$5)`,
              [payment.user_id, -previous, subscriptionRef + ':replace', 'Credits za usajili wa awali zimebadilishwa.', now],
            );
          }
          await client.query(
            `UPDATE ainew_wallet_balances SET balance=$1,expires_at=$2,updated_at=$3
              WHERE user_id=$4 AND service='video' AND bucket='subscription'`,
            [plan.credits, expiresAt, now, payment.user_id],
          );
          await client.query(
            `INSERT INTO ainew_wallet_ledger
             (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
             VALUES($1,'video','subscription','subscription_credit',$2,$3,$4,$5,$6)`,
            [payment.user_id, plan.credits, plan.credits, subscriptionRef, 'Usajili wa mwezi ' + plan.name + ' — credits za video', now],
          );
        }
        await client.query("UPDATE ainew_studio_video_subscriptions SET status='expired' WHERE user_id=$1 AND status='active'", [payment.user_id]);
        await client.query(`INSERT INTO ainew_studio_video_subscriptions(user_id,plan_key,status,starts_at,ends_at,payment_id,created_at) VALUES($1,$2,'active',$3,$4,$5,$3) ON CONFLICT(payment_id) DO NOTHING`, [payment.user_id, planKey, Date.now(), Date.now() + plan.durationDays * 86400e3, payment.id]);
      } else if (payment.plan === 'video_credit_topup') {
        const credits = Number(payment.credit_amount || 0), expectedAmount = Math.ceil(credits / 100 * 1.1);
        if (!Number.isSafeInteger(credits) || credits < 100000 || amount !== expectedAmount) throw new Error('Kiasi cha malipo ya credits hakilingani na ombi.');
        const creditRef = 'clickpesa_video_credits:' + ref;
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [creditRef]);
        const existing = await client.query('SELECT user_id,amount FROM ainew_wallet_ledger WHERE reference=$1', [creditRef]);
        if (existing.rowCount && (String(existing.rows[0].user_id) !== String(payment.user_id) || Math.abs(Number(existing.rows[0].amount) - credits) > 0.000001)) throw new Error('Video credit ledger reference conflict.');
        if (!existing.rowCount) {
          const now = Date.now();
          await client.query(`INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at) VALUES($1,'video','purchased',0,NULL,$2) ON CONFLICT(user_id,service,bucket) DO NOTHING`, [payment.user_id, now]);
          const locked = await client.query(`SELECT balance FROM ainew_wallet_balances WHERE user_id=$1 AND service='video' AND bucket='purchased' FOR UPDATE`, [payment.user_id]);
          const balance = Number(locked.rows[0]?.balance || 0) + credits;
          await client.query(`UPDATE ainew_wallet_balances SET balance=$1,expires_at=NULL,updated_at=$2 WHERE user_id=$3 AND service='video' AND bucket='purchased'`, [balance, now, payment.user_id]);
          await client.query(`INSERT INTO ainew_wallet_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at) VALUES($1,'video','purchased','video_credit_topup',$2,$3,$4,$5,$6)`, [payment.user_id, credits, balance, creditRef, 'Ununuzi wa credits za ziada za video kupitia ClickPesa', now]);
        }
      } else if (payment.plan !== 'wallet_topup') {
        throw new Error('Aina ya ombi la malipo haitambuliki.');
      }
      if (payment.plan === 'wallet_topup') {
      const ledgerRef = 'clickpesa_manual:' + ref;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ledgerRef]);
      const existing = await client.query('SELECT user_id,amount FROM ainew_wallet_ledger WHERE reference=$1', [ledgerRef]);
      if (existing.rowCount && (String(existing.rows[0].user_id) !== String(payment.user_id)
        || Math.abs(Number(existing.rows[0].amount) - amount) > 0.000001)) {
        throw new Error('Ledger reference conflict.');
      }
      if (!existing.rowCount) {
        const now = Date.now();
        await client.query(
          `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
           VALUES($1,'cash','purchased',0,NULL,$2)
           ON CONFLICT(user_id,service,bucket) DO NOTHING`, [payment.user_id, now],
        );
        const locked = await client.query(
          `SELECT balance FROM ainew_wallet_balances
            WHERE user_id=$1 AND service='cash' AND bucket='purchased' FOR UPDATE`, [payment.user_id],
        );
        const balance = Number(locked.rows[0]?.balance || 0) + amount;
        await client.query(
          `UPDATE ainew_wallet_balances SET balance=$1,expires_at=NULL,updated_at=$2
            WHERE user_id=$3 AND service='cash' AND bucket='purchased'`,
          [balance, now, payment.user_id],
        );
        await client.query(
          `INSERT INTO ainew_wallet_ledger
           (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
           VALUES($1,'cash','purchased','cash_topup',$2,$3,$4,$5,$6)`,
          [payment.user_id, amount, balance, ledgerRef, 'Wallet top-up kupitia ClickPesa BillPay', now],
        );
      }
      }
      await client.query(
        `UPDATE ainew_wallet_payments SET status='approved',provider_status='MANUALLY_VERIFIED',updated_at=$1 WHERE id=$2`,
        [Date.now(), payment.id],
      );
      await client.query('COMMIT');
      return res.json({ ok: true, credited: payment.plan === 'wallet_topup' ? amount : payment.plan === 'video_credit_topup' ? Number(payment.credit_amount) : SUBSCRIPTION_PLANS[String(payment.plan).slice('subscription_'.length)].credits, subscription: String(payment.plan).startsWith('subscription_'), videoCredits: payment.plan === 'video_credit_topup' ? Number(payment.credit_amount) : undefined });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[ClickPesa manual top-up] approve:', error.message);
      return res.status(500).json({ error: 'Imeshindikana kuidhinisha ombi.' });
    } finally { client.release(); }
  });

  app.post('/api/admin/clickpesa/manual/topups/:ref/reject', admin, async (req, res) => {
    const ref = String(req.params.ref || '');
    const reason = String(req.body?.reason || 'Malipo hayajathibitishwa kwenye ClickPesa.').trim().slice(0, 300);
    try {
      await ensureSchema();
      const result = await pool.query(
        `UPDATE ainew_wallet_payments
            SET status='rejected',provider_status='MANUALLY_REJECTED',rejection_reason=$1,updated_at=$2
          WHERE ref=$3 AND provider='clickpesa_manual' AND status='pending'
          RETURNING id`,
        [reason, Date.now(), ref],
      );
      if (!result.rowCount) return res.status(409).json({ error: 'Ombi halipo au tayari limefanyiwa uamuzi.' });
      return res.json({ ok: true });
    } catch (error) {
      console.error('[ClickPesa manual top-up] reject:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kukataa ombi.' });
    }
  });
}
