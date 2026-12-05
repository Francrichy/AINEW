const PIKA_API = 'https://api.dev.pika.art';

async function pikaRequest(env, route, options = {}) {
  if (!env.PIKA_API_KEY) throw Object.assign(new Error('PIKA_API_KEY haijawekwa kwenye Render Environment.'), { status: 503 });
  const response = await fetch(PIKA_API + route, {
    ...options,
    headers: { 'X-API-Key': env.PIKA_API_KEY, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.message || data.error?.message || data.error || 'Pika API error ' + response.status;
    throw Object.assign(new Error(String(message).slice(0, 400)), { status: response.status === 401 ? 401 : response.status >= 500 ? 502 : response.status });
  }
  return data;
}

export function registerStudioPikaRoutes(app, { need, env, pluginTestAllowed }) {
  app.get('/api/studio/pika/status', need, async (req, res) => {
    if (!pluginTestAllowed(req.user)) return res.status(403).json({ error: 'Ukaguzi wa Pika unaruhusiwa kwa akaunti ya Mlimani Labs pekee.' });
    if (!env.PIKA_API_KEY) return res.status(503).json({ configured: false, authenticated: false, error: 'PIKA_API_KEY haijawekwa kwenye Render Environment.' });
    try {
      // Read-only account balance request: validates the key without creating a billable media job.
      const balance = await pikaRequest(env, '/v1/billing/balance');
      const amount = Number(balance.balance ?? balance.available_balance ?? balance.org_balance ?? NaN);
      return res.json({
        configured: true,
        authenticated: true,
        provider: 'Pika API',
        check: 'read_only_billing_balance',
        balance: Number.isFinite(amount) ? amount : null,
        currency: balance.currency || 'USD',
        generationEnabled: false,
        note: 'Ufunguo umethibitishwa. Uzalishaji wa video bado umezimwa hadi modeli, bei na jaribio la matumizi viidhinishwe.'
      });
    } catch (error) {
      console.error('Pika API status check failed:', error.message);
      return res.status(error.status || 502).json({
        configured: true,
        authenticated: false,
        generationEnabled: false,
        error: error.status === 401 ? 'Pika haijakubali API key. Kagua key kwenye Render.' : 'Imeshindikana kuthibitisha akaunti ya Pika. Kagua dashboard na ujaribu tena.'
      });
    }
  });
}
