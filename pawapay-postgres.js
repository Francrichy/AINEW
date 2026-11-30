import express from 'express';
import { randomUUID } from 'node:crypto';
import { getPawaPayLiveGate } from './pawapay-live-gate.js';
import { creditCashWalletInTransaction } from './db/billing-postgres.js';
import { activatePostgresSubscription, activatePostgresVideoPackage } from './db/subscriptions-postgres.js';

export function registerPostgresPawaPayRoutes(app, { db, need, env, videoPackages = {}, notify = async () => {}, fetchImpl = globalThis.fetch, clock = () => Date.now(), uuid = randomUUID }) {
  const router = express.Router();
  const base = String(env.PAWAPAY_API_URL || (env.PAWAPAY_ENV === 'sandbox'
    ? 'https://api.sandbox.pawapay.io' : 'https://api.pawapay.io')).replace(/\/+$/, '');
  const configured = () => Boolean(env.PAWAPAY_API_TOKEN);
  const liveGate = () => getPawaPayLiveGate(env);

  async function getDeposit(depositId) {
    if (!configured()) throw new Error('PawaPay API token haijawekwa.');
    const response = await fetchImpl(base + '/v2/deposits/' + encodeURIComponent(depositId), {
      headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error('PawaPay status lookup imeshindwa: HTTP ' + response.status);
    const result = data?.data || data;
    return Array.isArray(result) ? (result[0] || {}) : result;
  }

  router.get('/config', need, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      provider: 'pawapay', configured: configured(),
      environment: env.PAWAPAY_ENV === 'sandbox' ? 'sandbox' : 'live',
      callbackPath: '/api/webhooks/pawapay/deposits',
      supports: ['subscription', 'wallet_topup', 'video_package'],
      readyForPayments: false,
      note: 'Malipo ya Live hubaki yamefungwa hadi runtime yote iwe PostgreSQL, majaribio ya callback/idempotency yapite, na ruhusa ya Live iwekwe wazi.',
    });
  });

  const handleDepositCallback = async (req, res) => {
    const depositId = String(req.body?.depositId || '').trim();
    if (!/^[a-f0-9-]{36}$/i.test(depositId)) return res.status(400).json({ error: 'depositId si sahihi.' });
    const pending = await db.query("SELECT * FROM payments WHERE ref=$1 AND status='pending'", [depositId]);
    const payment = pending.rows[0];
    if (!payment) return res.status(200).json({ received: true, ignored: true });

    try {
      const verified = await getDeposit(depositId);
      if (String(verified.depositId || '') !== depositId) return res.status(409).json({ error: 'PawaPay deposit ID mismatch.' });
      if (String(verified.status || '').toUpperCase() !== 'COMPLETED') {
        return res.status(200).json({ received: true, status: verified.status || 'UNKNOWN' });
      }
      if (String(verified.country || '').toUpperCase() !== 'TZA' || String(verified.currency || '').toUpperCase() !== 'TZS') {
        return res.status(409).json({ error: 'Nchi au sarafu ya muamala hailingani.' });
      }
      const expected = Number(payment.amount_tzs || 0);
      const received = Number(verified.depositAmount || verified.depositedAmount || verified.amount || 0);
      if (!(expected > 0) || received !== expected) return res.status(409).json({ error: 'Kiasi kilichopokelewa hakilingani na kiasi kilichotarajiwa.' });

      const applied = await db.transaction(async tx => {
        const locked = await tx.query("SELECT * FROM payments WHERE id=$1 AND ref=$2 FOR UPDATE", [payment.id, depositId]);
        const current = locked.rows[0];
        if (!current || current.status !== 'pending') return false;

        if (current.plan === 'wallet_topup') {
          await creditCashWalletInTransaction(tx, current.user_id, expected, 'pawapay:' + depositId, 'Wallet top-up kupitia PawaPay');
        } else if (videoPackages[current.plan]) {
          await activatePostgresVideoPackage(tx, current.user_id, videoPackages[current.plan]);
        } else {
          await activatePostgresSubscription(tx, current.user_id, current.plan, 30, current.id);
        }
        const changed = await tx.query(
          "UPDATE payments SET status='approved' WHERE id=$1 AND status='pending' RETURNING id",
          [current.id],
        );
        return changed.rows.length === 1;
      });
      if (applied) await notify('PawaPay: malipo yamethibitishwa. Deposit ' + depositId + ', kiasi TZS ' + expected);
      return res.status(200).json({ received: true, applied });
    } catch (error) {
      console.error('PawaPay callback verification:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kuthibitisha muamala kwa sasa.' });
    }
  };

  router.post('/deposits', need, async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'PawaPay haijaunganishwa.' });
    if (env.PAWAPAY_ENV !== 'sandbox' && !liveGate().allowed) {
      return res.status(403).json({ error: 'PawaPay Live imefungwa hadi PostgreSQL runtime, ukaguzi wa malipo, token na mipangilio yote ithibitishwe.' });
    }
    const amount = Math.round(Number(req.body?.amountTzs));
    const phoneRaw = String(req.body?.phone || '').replace(/[\s()+.-]/g, '');
    let phone = phoneRaw;
    if (/^0[67]\d{8}$/.test(phone)) phone = '255' + phone.slice(1);
    else if (/^[67]\d{8}$/.test(phone)) phone = '255' + phone;
    const correspondent = String(req.body?.correspondent || '').trim().toUpperCase();
    const allowed = String(env.PAWAPAY_TZA_CORRESPONDENTS || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
    if (!Number.isInteger(amount) || amount < 1000 || amount > 2000000) return res.status(400).json({ error: 'Kiasi kiwe kati ya TZS 1,000 na TZS 2,000,000.' });
    if (!/^255[67]\d{8}$/.test(phone)) return res.status(400).json({ error: 'Namba ya simu si sahihi. Tumia namba ya Tanzania.' });
    if (!allowed.length) return res.status(503).json({ error: 'Mitandao ya PawaPay Tanzania haijasanidiwa na Admin bado.' });
    if (!allowed.includes(correspondent)) return res.status(400).json({ error: 'Mtandao uliochagua haujaidhinishwa kwenye usanidi wa PawaPay.' });

    const depositId = uuid();
    const customerTimestamp = new Date(clock()).toISOString();
    const payer = { type: 'MSISDN', address: { value: phone } };
    await db.query(
      "INSERT INTO payments(user_id,plan,phone,ref,created,amount_tzs,status) VALUES($1,'wallet_topup',$2,$3,$4,$5,'pending')",
      [req.user.id, phone, depositId, clock(), amount],
    );
    try {
      const response = await fetchImpl(base + '/v2/deposits', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ depositId, amount: String(amount), currency: 'TZS', country: 'TZA', correspondent, payer, customerTimestamp, statementDescription: 'Mlimani Wallet' }),
        signal: AbortSignal.timeout(20000),
      });
      const payload = await response.json().catch(() => ({}));
      const result = Array.isArray(payload) ? (payload[0] || {}) : (payload?.data || payload);
      if (!response.ok || String(result.status || '').toUpperCase() !== 'ACCEPTED') {
        await db.query("UPDATE payments SET status='rejected' WHERE ref=$1 AND status='pending'", [depositId]);
        return res.status(502).json({ error: result.rejectionReason?.rejectionMessage || payload.errorMessage || 'PawaPay haikukubali ombi la deposit.', depositId, providerStatus: result.status || 'REJECTED' });
      }
      return res.status(202).json({ ok: true, depositId, status: result.status, message: 'Ombi limetumwa. Thibitisha malipo kwenye simu yako.' });
    } catch (error) {
      console.error('PawaPay deposit initiation:', error.message);
      return res.status(202).json({ ok: true, depositId, status: 'UNKNOWN', message: 'Ombi limetumwa kwa ukaguzi. Usirudie malipo; subiri uthibitisho.' });
    }
  });

  router.post('/webhooks/pawapay/deposits', handleDepositCallback);
  app.use('/api/pawapay', router);
  app.post('/api/webhooks/pawapay/deposits', handleDepositCallback);
}
