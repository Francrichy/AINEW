import express from 'express';
import { randomUUID } from 'crypto';
import { registerPawaPayStatusCallbacks } from './pawapay-status-callbacks.js';
import { createWalletPayment, getWalletPayment, setWalletPaymentStatus, applyVerifiedWalletTopup } from './wallet-postgres.js';

// Tanzania mobile prefixes follow TCRA's 2026 numbering plan. PawaPay
// correspondents are limited to the four MNOs enabled for this checkout.

// Extract only the provider's human-readable rejection detail. Never persist the
// raw provider payload because it may contain payer or request metadata.
export function extractPawaPayRejectionDetails(payload) {
  const queue = [payload];
  const seen = new Set();
  const messages = [];
  const codes = [];
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) { queue.push(...value); continue; }
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase();
      if (['rejectionreason','rejectionmessage','errormessage','errordescription','description','detail','reason','message'].includes(normalized)
        && typeof child === 'string' && child.trim()) messages.push(child);
      if (['rejectioncode','errorcode','code'].includes(normalized)
        && (typeof child === 'string' || typeof child === 'number') && String(child).trim()) codes.push(String(child));
      if (child && typeof child === 'object') queue.push(child);
    }
  }
  const clean = value => String(value || '').replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/<\/?[a-z][^<>]*>/gi, ' ').replace(/\b(?:\+?255)?0?[67]\d{8}\b/g, '[namba]')
    .replace(/\s+/g, ' ').trim().slice(0, 240);
  return { message: clean(messages.find(v => clean(v))), code: clean(codes.find(v => clean(v))) };
}

export function extractPawaPayRejectionReason(payload) {
  return extractPawaPayRejectionDetails(payload).message;
}

export function buildPawaPayV2DepositPayload({ depositId, amountTzs, correspondent, phone, customerMessage = 'Mlimani Wallet' }) {
  return {
    depositId,
    amount: String(Math.round(Number(amountTzs))),
    currency: 'TZS',
    payer: {
      type: 'MMO',
      accountDetails: {
        provider: correspondent,
        phoneNumber: phone
      }
    },
    customerMessage
  };
}

export function detectTanzaniaCorrespondent(phone) {
  const byPrefix = {
    '25561': { code: 'HALOTEL_TZA', name: 'Halotel / HaloPesa' },
    '25562': { code: 'HALOTEL_TZA', name: 'Halotel / HaloPesa' },
    '25563': { code: 'HALOTEL_TZA', name: 'Halotel / HaloPesa' },
    '25565': { code: 'TIGO_TZA', name: 'Yas / Mixx by Yas' },
    '25567': { code: 'TIGO_TZA', name: 'Yas / Mixx by Yas' },
    '25570': { code: 'TIGO_TZA', name: 'Yas / Mixx by Yas' },
    '25571': { code: 'TIGO_TZA', name: 'Yas / Mixx by Yas' },
    '25577': { code: 'TIGO_TZA', name: 'Yas / Mixx by Yas' },
    '25566': { code: 'AIRTEL_TZA', name: 'Airtel Money' },
    '25568': { code: 'AIRTEL_TZA', name: 'Airtel Money' },
    '25569': { code: 'AIRTEL_TZA', name: 'Airtel Money' },
    '25578': { code: 'AIRTEL_TZA', name: 'Airtel Money' },
    '25572': { code: 'VODACOM_TZA', name: 'Vodacom / M-Pesa' },
    '25574': { code: 'VODACOM_TZA', name: 'Vodacom / M-Pesa' },
    '25575': { code: 'VODACOM_TZA', name: 'Vodacom / M-Pesa' },
    '25576': { code: 'VODACOM_TZA', name: 'Vodacom / M-Pesa' },
    '25579': { code: 'VODACOM_TZA', name: 'Vodacom / M-Pesa' }
  };
  return byPrefix[String(phone || '').slice(0, 5)] || null;
}

// PawaPay callbacks are treated only as notifications. The callback body itself
// never authorizes a credit: we query PawaPay's authenticated API for the
// canonical deposit record before changing a user's balance or subscription.
export function registerPawaPayRoutes(app, { db, pool, need, env, activate, activateVideo, videoPackages, notify }) {
  const router = express.Router();
  const base = String(env.PAWAPAY_API_URL || (env.PAWAPAY_ENV === 'sandbox'
    ? 'https://api.sandbox.pawapay.io'
    : 'https://api.pawapay.io')).replace(/\/+$/, '');

  const configured = () => Boolean(env.PAWAPAY_API_TOKEN);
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
      supports: ['wallet_topup'],
      correspondents: ['HALOTEL_TZA', 'TIGO_TZA', 'AIRTEL_TZA', 'VODACOM_TZA'],
      readyForPayments: configured(),
      note: 'Mitandao yote minne inayotambuliwa inaruhusiwa kutuma ombi; PawaPay ndiyo huthibitisha mitandao iliyoidhinishwa kwenye akaunti ya biashara.'
    });
  });

  const handleDepositCallback = async (req, res) => {
    const depositId = String(req.body?.depositId || '').trim();
    if (!/^[a-f0-9-]{36}$/i.test(depositId)) return res.status(400).json({ error: 'depositId si sahihi.' });

    // Only deposits explicitly created and linked by our application can be applied.
    const walletPayment = await getWalletPayment(pool, depositId);
    const legacyPayment = db.prepare("SELECT * FROM payments WHERE ref=? AND status='pending'").get(depositId);
    const payment = walletPayment || (legacyPayment?.plan !== 'wallet_topup' ? legacyPayment : null);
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

      if (walletPayment) {
        const result = await applyVerifiedWalletTopup(pool, depositId, expected);
        if (result.applied) await notify('PawaPay: malipo yamethibitishwa. Deposit ' + depositId + ', kiasi TZS ' + expected);
        return res.status(200).json({ received: true, applied: result.applied, alreadyApplied: Boolean(result.alreadyApplied) });
      }

      const apply = db.transaction(() => {
        const current = db.prepare("SELECT * FROM payments WHERE id=? AND status='pending'").get(payment.id);
        if (!current) return false;
        if (current.plan === 'wallet_topup') {
          throw new Error('Wallet top-up ya zamani haipo kwenye hifadhi ya PostgreSQL.');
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

  // Wallet top-ups work in Sandbox or Live, but only for merchant-approved correspondents.
  router.post('/deposits', need, async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'PawaPay haijaunganishwa.' });
    const amount = Math.round(Number(req.body?.amountTzs));
    const phoneRaw = String(req.body?.phone || '').replace(/[\s()+.-]/g, '');
    let phone = phoneRaw;
    if (/^0[67]\d{8}$/.test(phone)) phone = '255' + phone.slice(1);
    else if (/^[67]\d{8}$/.test(phone)) phone = '255' + phone;
    if (!Number.isInteger(amount) || amount < 1000 || amount > 2000000) return res.status(400).json({ error: 'Kiasi kiwe kati ya TZS 1,000 na TZS 2,000,000.' });
    if (!/^255[67]\d{8}$/.test(phone)) return res.status(400).json({ error: 'Namba ya simu si sahihi. Tumia namba ya Tanzania.' });
    // Determine the originally assigned mobile network from the TCRA prefix plan.
    const detected = detectTanzaniaCorrespondent(phone);
    if (!detected) return res.status(400).json({ error: 'Hatujatambua mtandao wa namba hii. Hakikisha ni namba ya simu ya Tanzania inayotumika.' });
    // Do not block a recognized MNO using our local allow-list. Send the request
    // to PawaPay and surface its authoritative merchant/network rejection reason.

    const depositId = randomUUID();
    const customerTimestamp = new Date().toISOString();
    const customerMessage = 'Mlimani Wallet';
    await createWalletPayment(pool, { userId: req.user.id, phone, depositId, amountTzs: amount });
    try {
      const depositPayload = buildPawaPayV2DepositPayload({
        depositId, amountTzs: amount, correspondent: detected.code, phone, customerMessage
      });
      const response = await fetch(base + '/v2/deposits', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(depositPayload),
        signal: AbortSignal.timeout(20000)
      });
      const responseText = await response.text();
      let payload = {};
      try { payload = responseText ? JSON.parse(responseText) : {}; }
      catch { payload = { message: responseText }; }
      const result = Array.isArray(payload) ? (payload[0] || {}) : (payload?.data || payload);
      if (!response.ok || String(result.status || '').toUpperCase() !== 'ACCEPTED') {
        const details = extractPawaPayRejectionDetails(payload);
        const providerStatus = String(result.status || (response.ok ? 'REJECTED' : 'HTTP_' + response.status)).toUpperCase();
        const rejectionReason = details.message
          || (details.code ? 'PawaPay imekataa ombi. Msimbo wa sababu: ' + details.code + '.' : 'PawaPay imekataa ombi (HTTP ' + response.status + ', hali ' + providerStatus + ') bila kutoa maelezo ya ziada.');
        // Keep diagnostics useful but never log payer details, tokens, or the raw provider payload.
        console.error('PawaPay deposit rejected:', JSON.stringify({
          httpStatus: response.status, providerStatus,
          rejectionCode: details.code || null,
          responseFields: Object.keys(result || {}).slice(0, 20)
        }));
        await setWalletPaymentStatus(pool, depositId, 'rejected', providerStatus, rejectionReason);
        return res.status(422).json({ error: rejectionReason, rejectionReason, depositId, providerStatus, providerCode: details.code || null });
      }
      return res.status(202).json({ ok: true, depositId, status: result.status, message: 'Ombi limetumwa. Thibitisha malipo kwenye simu yako.' });
    } catch (error) {
      // Keep the pending record: a timeout can mean PawaPay accepted the request.
      console.error('PawaPay deposit initiation:', error.message);
      return res.status(202).json({ ok: true, depositId, status: 'UNKNOWN', message: 'Ombi limetumwa kwa ukaguzi. Usirudie malipo; subiri uthibitisho.' });
    }
  });

  // Customer status refresh is authenticated and scoped to the customer's own deposit.
  router.get('/deposits/:depositId', need, async (req, res) => {
    const depositId = String(req.params.depositId || '').trim();
    const payment = await getWalletPayment(pool, depositId, req.user.id);
    if (!payment) return res.status(404).json({ error: 'Ombi la malipo halijapatikana.' });
    if (payment.status === 'approved') return res.json({ status: 'COMPLETED', credited: true });
    if (payment.status !== 'pending') return res.json({ status: payment.status.toUpperCase(), credited: false, rejectionReason: payment.rejection_reason || undefined });
    try {
      const verified = await getDeposit(depositId);
      if (String(verified.depositId || '') !== depositId) return res.status(409).json({ error: 'PawaPay deposit ID mismatch.' });
      const providerStatus = String(verified.status || 'PENDING').toUpperCase();
      if (providerStatus !== 'COMPLETED') {
        if (['REJECTED','FAILED','CANCELLED','EXPIRED'].includes(providerStatus)) {
          const rejectionReason = extractPawaPayRejectionReason(verified) || 'PawaPay imekataa ombi bila kutoa maelezo ya ziada.';
          await setWalletPaymentStatus(pool, depositId, 'rejected', providerStatus, rejectionReason);
          return res.json({ status: providerStatus, credited: false, rejectionReason });
        }
        return res.json({ status: providerStatus, credited: false });
      }
      if (String(verified.country || '').toUpperCase() !== 'TZA' || String(verified.currency || '').toUpperCase() !== 'TZS') return res.status(409).json({ error: 'Nchi au sarafu ya muamala hailingani.' });
      const expected = Number(payment.amount_tzs || 0);
      const received = Number(verified.depositAmount || verified.depositedAmount || verified.amount || 0);
      if (!(expected > 0) || received < expected) return res.status(409).json({ error: 'Kiasi kilichopokelewa hakilingani na kiasi kilichotarajiwa.' });
      const applied = await applyVerifiedWalletTopup(pool, depositId, expected);
      if (applied.applied) await notify('PawaPay: malipo yamethibitishwa. Deposit ' + depositId + ', kiasi TZS ' + expected);
      return res.json({ status: 'COMPLETED', credited: applied.applied || applied.alreadyApplied || payment.status === 'approved' });
    } catch (error) {
      console.error('PawaPay customer status check:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kuthibitisha hali ya malipo kwa sasa.' });
    }
  });

  router.post('/webhooks/pawapay/deposits', handleDepositCallback);

  app.use('/api/pawapay', router);
  app.post('/api/webhooks/pawapay/deposits', handleDepositCallback);
  registerPawaPayStatusCallbacks(app, { env });
}
