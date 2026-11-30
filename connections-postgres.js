const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

async function providerJson(fetchImpl, url, token, headers = {}) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
  });
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: 400 });
  return response.json();
}

export function registerPostgresConnectionRoutes(app, {
  db, need, wallet, enc, env = process.env, fetchImpl = globalThis.fetch,
  pluginPlans = ['free','kawaida','biashara','kampuni'],
}) {
  if (!db?.query || typeof need !== 'function' || !wallet?.cashWalletBalance || typeof enc !== 'function') {
    throw new TypeError('PostgreSQL database, auth, wallet and encryption are required.');
  }
  const githubApi = env.GITHUB_API || 'https://api.github.com';
  const renderApi = env.RENDER_API || 'https://api.render.com/v1';

  app.get('/api/connections', need, asyncRoute(async (req, res) => {
    const result = await db.query('SELECT provider,meta,created FROM connections WHERE user_id=$1 ORDER BY provider', [req.user.id]);
    return res.json(result.rows.map(row => ({
      provider: row.provider,
      meta: typeof row.meta === 'string' ? JSON.parse(row.meta || '{}') : (row.meta || {}),
      created: row.created,
    })));
  }));

  app.post('/api/connections/:provider', need, asyncRoute(async (req, res) => {
    const provider = String(req.params.provider || ''), token = String(req.body?.token || '').trim();
    const defaultTarget = String(req.body?.default || '').trim().slice(0, 100);
    const allowed = pluginPlans.includes(req.user.plan) || (req.user.plan === 'free' && await wallet.cashWalletBalance(req.user.id) > 0);
    if (!allowed) return res.status(402).json({ error: 'Ongeza salio la Wallet ili kutumia miunganisho ya nje.' });
    if (!['github','render'].includes(provider) || token.length < 10) return res.status(400).json({ error: 'Weka token au API key sahihi.' });
    try {
      let meta;
      if (provider === 'github') {
        const user = await providerJson(fetchImpl, githubApi + '/user', token, { Accept: 'application/vnd.github+json', 'User-Agent': 'Mlimani-AI', 'X-GitHub-Api-Version': '2022-11-28' });
        meta = { login: user.login, defaultRepo: defaultTarget };
      } else {
        await providerJson(fetchImpl, renderApi + '/services?limit=1', token);
        meta = { defaultService: defaultTarget };
      }
      await db.query(
        `INSERT INTO connections(user_id,provider,secret,meta,created)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(user_id,provider)
         DO UPDATE SET secret=EXCLUDED.secret,meta=EXCLUDED.meta,created=EXCLUDED.created`,
        [req.user.id, provider, enc(token), JSON.stringify(meta), Date.now()],
      );
      return res.json({ ok: 1 });
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.status ? error.message : 'Token au API key haikubaliwi. Hakikisha ni sahihi na ina ruhusa.' });
    }
  }));

  app.delete('/api/connections/:provider', need, asyncRoute(async (req, res) => {
    await db.query('DELETE FROM connections WHERE user_id=$1 AND provider=$2', [req.user.id, req.params.provider]);
    return res.json({ ok: 1 });
  }));
  return app;
}
