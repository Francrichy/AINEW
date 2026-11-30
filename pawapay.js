import express from 'express';
import { randomUUID } from 'crypto';
import { getPawaPayLiveGate } from './pawapay-live-gate.js';

// PawaPay callbacks are treated only as notifications. The callback body itself
// never authorizes a credit: we query PawaPay's authenticated API for the
// canonical deposit record before changing a user's balance or subscription.
export function registerPawaPayRoutes(app, { db, need, env, activate, activateVideo, videoPackages, creditCashWallet, notify }) {
  const router = express.Router();
  const base = String(env.PAWAPAY_API_URL || (env.PAWAPAY_ENV === 'sandbox'
    ? 'https://api.sandbox.pawapay.io'
    : 'https://api.pawapay.io')).replace(/\/+$/, '');

  const configured = () => Boolean(env.PAWAPAY_API_TOKEN);
  const liveGate = () => getPawaPayLiveGate(env);
  async function getDeposit(depositId) {
    if (!configured()) throw new Error('PawaPay API token haijawekwa.');
    const response = await fetch(base + '/v2/deposits/' + encodeURIComponent(depositId), {
      headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error('PawaPay status lookup imeshindwa: HTTP ' + response.status);
    const result = data?.data || data;
    return Array.isArray(result) ? (result[0] || {}) : result;
  }

  router.get('/config', need, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      provider: 'pawapay',
      configured: configured(),
      environment: env.PAWAPAY_ENV === 'sandbox' ? 'sandbox' : 'live',
      callbackPath: '/api/webhooks/pawapay/deposits',
      supports: ['subscription', 'wallet_topup', 'video_package'],
      readyForPayments: false,
      liveGate: liveGate(),
      note: 'Malipo ya Live hubaki yamefungwa hadi runtime yote iwe PostgreSQL, majaribio ya callback/idempotency yapite, na ruhusa ya Live iwekwe wazi.'
    });
  });

  const handleDepositCallback = async (req, res) => {
    const depositId = String(req.body?.depositId || '').trim();
    if (!/^[a-f0-9-]{36}$/i.test(depositId)) return res.status(400).json({ error: 'depositId si sahihi.' });

    // Only deposits explicitly created and linked by our application can be applied.
    const payment = db.prepare("SELECT * FROM payments WHERE ref=? AND status='pending'").get(depositId);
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
      if (!(expected > 0) || !(received >= expected)) {
        return res.status(409).json({ error: 'Kiasi kilichopokelewa hakilingani na kiasi kilichotarajiwa.' });
      }

      const apply = db.transaction(() => {
        const current = db.prepare("SELECT * FROM payments WHERE id=? AND status='pending'").get(payment.id);
        if (!current) return false;
        if (current.plan === 'wallet_topup') {
          creditCashWallet(db, current.user_id, expected, 'pawapay:' + depositId, 'Wallet top-up kupitia PawaPay');
        } else if (videoPackages[current.plan]) {
          activateVideo(current.user_id, current.plan);
        } else {
          activate(current.user_id, current.plan, 30, current.id);
        }
        const changed = db.prepare("UPDATE payments SET status='approved' WHERE id=? AND status='pending'").run(current.id);
        return changed.changes === 1;
      });
      const applied = apply();
      if (applied) await notify('PawaPay: malipo yamethibitishwa. Deposit ' + depositId + ', kiasi TZS ' + expected);
      return res.status(200).json({ received: true, applied });
    } catch (error) {
      console.error('PawaPay callback verification:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kuthibitisha muamala kwa sasa.' });
    }
  };

  // Sandbox-first wallet top-up initiation. Only merchant-enabled Tanzania
  // correspondents explicitly listed in PAWAPAY_TZA_CORRESPONDENTS are accepted.
  router.post('/deposits', need, async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'PawaPay haijaunganishwa.' });
    if (env.PAWAPAY_ENV !== 'sandbox' && !liveGate().allowed) return res.status(403).json({ error: 'PawaPay Live imefungwa hadi PostgreSQL runtime, ukaguzi wa malipo, token na mipangilio yote ithibitishwe.', liveGate: liveGate() });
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

    const depositId = randomUUID();
    const customerTimestamp = new Date().toISOString();
    const statementDescription = 'Mlimani Wallet';
    const payer = { type: 'MSISDN', address: { value: phone } };
    db.prepare("INSERT INTO payments(user_id,plan,phone,ref,created,amount_tzs,status) VALUES(?,'wallet_topup',?,?,?,?, 'pending')")
      .run(req.user.id, phone, depositId, Date.now(), amount);
    try {
      const response = await fetch(base + '/v2/deposits', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ depositId, amount: String(amount), currency: 'TZS', country: 'TZA', correspondent, payer, customerTimestamp, statementDescription }),
        signal: AbortSignal.timeout(20000)
      });
      const payload = await response.json().catch(() => ({}));
      const result = Array.isArray(payload) ? (payload[0] || {}) : (payload?.data || payload);
      if (!response.ok || String(result.status || '').toUpperCase() !== 'ACCEPTED') {
        db.prepare("UPDATE payments SET status='rejected' WHERE ref=? AND status='pending'").run(depositId);
        return res.status(502).json({ error: result.rejectionReason?.rejectionMessage || payload.errorMessage || 'PawaPay haikukubali ombi la deposit.', depositId, providerStatus: result.status || 'REJECTED' });
      }
      return res.status(202).json({ ok: true, depositId, status: result.status, message: 'Ombi limetumwa. Thibitisha malipo kwenye simu yako.' });
    } catch (error) {
      // Keep the pending record: a timeout can mean PawaPay accepted the request.
      console.error('PawaPay deposit initiation:', error.message);
      return res.status(202).json({ ok: true, depositId, status: 'UNKNOWN', message: 'Ombi limetumwa kwa ukaguzi. Usirudie malipo; subiri uthibitisho.' });
    }
  });

  router.post('/webhooks/pawapay/deposits', handleDepositCallback);

  app.use('/api/pawapay', router);
  app.post('/api/webhooks/pawapay/deposits', handleDepositCallback);
}
