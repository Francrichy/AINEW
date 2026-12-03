// PawaPay Checkout and Refund callbacks.
// Callback payloads are notifications only. Verify each event against the
// authenticated Merchant API before acknowledging it; never credit/debit wallets here.
export function registerPawaPayStatusCallbacks(app, { env }) {
  const base = String(env.PAWAPAY_API_URL || (env.PAWAPAY_ENV === 'sandbox'
    ? 'https://api.sandbox.pawapay.io'
    : 'https://api.pawapay.io')).replace(/\/+$/, '');

  async function fetchCanonical(resource, id) {
    if (!env.PAWAPAY_API_TOKEN) throw new Error('PawaPay API token haijawekwa.');
    const response = await fetch(base + '/v2/' + resource + '/' + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + env.PAWAPAY_API_TOKEN, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error('PawaPay status lookup failed: HTTP ' + response.status);
    if (payload?.status === 'NOT_FOUND') return null;
    return payload?.data || payload;
  }

  const validId = value => /^[a-f0-9-]{36}$/i.test(String(value || ''));

  app.post('/api/webhooks/pawapay/checkouts', async (req, res) => {
    const checkoutId = String(req.body?.checkoutId || '').trim();
    if (!validId(checkoutId)) return res.status(400).json({ error: 'checkoutId si sahihi.' });
    try {
      const canonical = await fetchCanonical('checkouts', checkoutId);
      if (!canonical) return res.status(200).json({ received: true, ignored: true });
      if (String(canonical.checkoutId || '') !== checkoutId) {
        return res.status(409).json({ error: 'PawaPay checkout ID mismatch.' });
      }
      const callbackStatus = String(req.body?.status || '').toUpperCase();
      const verifiedStatus = String(canonical.status || '').toUpperCase();
      if (!callbackStatus || callbackStatus !== verifiedStatus) {
        return res.status(409).json({ error: 'Checkout status haijalingana na rekodi ya PawaPay.' });
      }
      // AINEW currently creates direct deposits, not hosted checkouts.
      // Do not activate plans or credit wallets from a checkout callback.
      return res.status(200).json({ received: true, verified: true, status: verifiedStatus });
    } catch (error) {
      console.error('PawaPay checkout callback verification:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kuthibitisha checkout kwa sasa.' });
    }
  });

  app.post('/api/webhooks/pawapay/refunds', async (req, res) => {
    const refundId = String(req.body?.refundId || '').trim();
    if (!validId(refundId)) return res.status(400).json({ error: 'refundId si sahihi.' });
    try {
      const canonical = await fetchCanonical('refunds', refundId);
      if (!canonical) return res.status(200).json({ received: true, ignored: true });
      if (String(canonical.refundId || '') !== refundId) {
        return res.status(409).json({ error: 'PawaPay refund ID mismatch.' });
      }
      const checks = [
        ['status', 'status'],
        ['amount', 'amount'],
        ['currency', 'currency'],
        ['country', 'country']
      ];
      for (const [callbackField, canonicalField] of checks) {
        if (String(req.body?.[callbackField] ?? '').toUpperCase() !==
            String(canonical[canonicalField] ?? '').toUpperCase()) {
          return res.status(409).json({ error: 'Refund ' + callbackField + ' haijalingana na rekodi ya PawaPay.' });
        }
      }
      // Refund initiation and local refund accounting are not implemented yet.
      // This receiver verifies provider events but deliberately makes no balance changes.
      return res.status(200).json({ received: true, verified: true, status: String(canonical.status || '').toUpperCase() });
    } catch (error) {
      console.error('PawaPay refund callback verification:', error.message);
      return res.status(503).json({ error: 'Imeshindikana kuthibitisha refund kwa sasa.' });
    }
  });
}
