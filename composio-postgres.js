const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const monthKey = now => new Date(now()).toISOString().slice(0, 7);
const json = async response => response.json().catch(() => ({}));

export function createPostgresComposio({
  db, configs = [], plans = [], freePluginIds = [], apiKey, apiUrl = 'https://backend.composio.dev',
  siteUrl = '', encrypt, decrypt, pluginTestAllowed = () => true,
  freeUserMonthly = 100, freeGlobalMonthly = 10000, fetchImpl = globalThis.fetch,
  now = () => Date.now(), logger = console,
}) {
  if (!db?.query || !apiKey || typeof encrypt !== 'function' || typeof decrypt !== 'function' || typeof fetchImpl !== 'function') {
    throw new TypeError('PostgreSQL, Composio API key, encryption and fetch dependencies are required.');
  }
  const configFor = id => configs.find(item => item.id === id && item.authConfigId && Array.isArray(item.tools) && item.tools.length);
  const allowed = (plan, cfg) => plans.includes(plan) && (plan !== 'free' || freePluginIds.includes(cfg.id));
  const headers = { 'x-api-key': apiKey, 'Content-Type': 'application/json' };
  const call = async (url, options = {}) => {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(20000), headers: { ...headers, ...(options.headers || {}) } });
    const data = await json(response);
    if (!response.ok) throw Object.assign(new Error(data.error?.message || data.message || 'Composio request failed (HTTP ' + response.status + ').'), { status: response.status });
    return data;
  };
  const toolCache = new Map();

  async function loadTool(cfg, slug) {
    const key = cfg.id + ':' + slug;
    if (toolCache.has(key)) return toolCache.get(key);
    const data = await call(apiUrl.replace(/\/+$/, '') + '/api/v3/tools/' + encodeURIComponent(slug), { headers: { 'x-api-key': apiKey } });
    const schema = data.input_parameters || data.inputParameters;
    if (!schema || schema.type !== 'object') return null;
    const tool = { cx: true, name: 'cx_' + slug.toLowerCase(), plugin: cfg.id, slug, w: (cfg.write || []).includes(slug), d: String(data.description || slug).slice(0, 300), schema };
    toolCache.set(key, tool);
    return tool;
  }

  async function reserveFreeCall(userId, month) {
    return db.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('mlimani-composio-free-quota'))");
      const user = await tx.query('SELECT calls FROM composio_usage WHERE user_id=$1 AND month=$2 FOR UPDATE', [userId, month]);
      const used = Number(user.rows[0]?.calls || 0);
      const global = await tx.query('SELECT COALESCE(SUM(calls),0)::bigint AS calls FROM composio_usage WHERE month=$1', [month]);
      if (used >= freeUserMonthly) throw Object.assign(new Error('Umefikia kikomo cha Composio cha bure cha mwezi huu.'), { status: 429 });
      if (Number(global.rows[0]?.calls || 0) >= freeGlobalMonthly) throw Object.assign(new Error('Kikomo cha pamoja cha Composio cha bure kimefikiwa kwa mwezi huu.'), { status: 429 });
      await tx.query('INSERT INTO composio_usage(user_id,month,calls) VALUES($1,$2,1) ON CONFLICT(user_id,month) DO UPDATE SET calls=composio_usage.calls+1', [userId, month]);
      return { reserved: true };
    });
  }

  async function releaseFreeCall(userId, month) {
    await db.query('UPDATE composio_usage SET calls=GREATEST(0,calls-1) WHERE user_id=$1 AND month=$2', [userId, month]);
  }

  async function execute(userId, tool, args = {}) {
    const userResult = await db.query('SELECT plan FROM users WHERE id=$1', [userId]);
    const user = userResult.rows[0];
    if (!user || !pluginTestAllowed(user)) throw new Error('Plugins zipo kwenye majaribio ya ndani ya Mlimani Labs kwa sasa.');
    const cfg = configFor(tool.plugin);
    if (!cfg || !allowed(user.plan, cfg)) throw new Error('Plugin hii haiwezi kutumika kwenye mpango wako.');
    const connection = await db.query('SELECT secret,meta FROM connections WHERE user_id=$1 AND provider=$2', [userId, 'cx:' + cfg.id]);
    const row = connection.rows[0];
    if (!row) throw new Error('Muunganisho haupo.');
    let connectionMeta = {};
    try { connectionMeta = JSON.parse(row.meta || '{}'); } catch {}
    if (connectionMeta.status !== 'active') throw new Error('Muunganisho wa Composio bado haujathibitishwa.');
    const month = monthKey(now), isFree = user.plan === 'free';
    if (isFree) await reserveFreeCall(userId, month);
    try {
      const result = await call(apiUrl.replace(/\/+$/, '') + '/api/v3/tools/execute/' + encodeURIComponent(tool.slug), {
        method: 'POST',
        body: JSON.stringify({ connected_account_id: decrypt(row.secret), user_id: 'mlm-' + userId, arguments: args }),
      });
      if (result.successful === false) throw new Error(result.error?.message || result.error || 'Composio tool execution failed.');
      return result.data;
    } catch (error) {
      if (isFree) {
        try { await releaseFreeCall(userId, month); }
        catch (releaseError) { logger.error('Composio quota release failed:', releaseError.message); }
      }
      throw error;
    }
  }

  async function toolsForUser(user) {
    if (!pluginTestAllowed(user)) return { tools: [], notes: ['Plugins zipo kwenye majaribio ya ndani tu.'] };
    const result = await db.query("SELECT provider,meta FROM connections WHERE user_id=$1 AND provider LIKE 'cx:%'", [user.id]);
    const tools = [], notes = [];
    for (const row of result.rows) {
      let meta = {};
      try { meta = JSON.parse(row.meta || '{}'); } catch { continue; }
      const cfg = configFor(row.provider.slice(3));
      if (!cfg || !allowed(user.plan, cfg) || meta.status !== 'active') continue;
      for (const slug of cfg.tools) {
        try {
          const tool = await loadTool(cfg, slug);
          if (tool) tools.push(tool);
        } catch (error) { logger.error('Composio tool schema:', slug, error.message); }
      }
      notes.push('Composio ' + cfg.id + ' imeunganishwa kwenye akaunti hii.');
    }
    const specs = tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.d + (tool.w ? ' (inahitaji ruhusa ya mtumiaji)' : ''), parameters: tool.schema } }));
    return { tools, specs, notes };
  }

  function registerRoutes(app, { need, requirePluginTest = (_req,_res,next) => next() } = {}) {
    if (typeof need !== 'function') throw new TypeError('Authentication middleware is required.');
    app.post('/api/plugins/:id/connect', need, requirePluginTest, asyncRoute(async (req, res) => {
      const cfg = configFor(req.params.id);
      if (!cfg) return res.status(404).json({ error: 'Plugin hii bado haijawezeshwa.' });
      if (!allowed(req.user.plan, cfg)) return res.status(403).json({ error: 'Plugin hii inahitaji mpango wa kulipia.' });
      try {
        const linked = await call(apiUrl.replace(/\/+$/, '') + '/api/v3/connected_accounts/link', {
          method: 'POST',
          body: JSON.stringify({ auth_config_id: cfg.authConfigId, user_id: 'mlm-' + req.user.id, callback_url: siteUrl.replace(/\/+$/, '') + '/' }),
        });
        if (!linked.redirect_url || !linked.connected_account_id) throw new Error('Composio haikurudisha kiungo cha kuunganisha.');
        await db.query('INSERT INTO connections(user_id,provider,secret,meta,created) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,provider) DO UPDATE SET secret=EXCLUDED.secret,meta=EXCLUDED.meta,created=EXCLUDED.created',
          [req.user.id, 'cx:' + cfg.id, encrypt(linked.connected_account_id), JSON.stringify({ status: 'pending' }), now()]);
        return res.json({ url: linked.redirect_url });
      } catch (error) {
        logger.error('Composio link creation:', error.message);
        return res.status(error.status || 502).json({ error: 'Imeshindwa kuanzisha muunganisho. Jaribu tena.' });
      }
    }));
    app.post('/api/plugins/:id/verify', need, requirePluginTest, asyncRoute(async (req, res) => {
      const cfg = configFor(req.params.id);
      if (!cfg) return res.status(404).json({ error: 'Plugin hii bado haijawezeshwa.' });
      const found = await db.query('SELECT secret FROM connections WHERE user_id=$1 AND provider=$2', [req.user.id, 'cx:' + cfg.id]);
      if (!found.rows[0]) return res.status(404).json({ error: 'Hakuna muunganisho unaosubiri.' });
      try {
        const linked = await call(apiUrl.replace(/\/+$/, '') + '/api/v3.1/connected_accounts/' + encodeURIComponent(decrypt(found.rows[0].secret)), { headers: { 'x-api-key': apiKey } });
        if (linked.status === 'ACTIVE') {
          await db.query('UPDATE connections SET meta=$1 WHERE user_id=$2 AND provider=$3', [JSON.stringify({ status: 'active' }), req.user.id, 'cx:' + cfg.id]);
          return res.json({ status: 'active' });
        }
        return res.json({ status: 'pending' });
      } catch (error) {
        logger.error('Composio verification:', error.message);
        return res.status(502).json({ error: 'Imeshindwa kuthibitisha. Jaribu tena.' });
      }
    }));
    return app;
  }

  return { registerRoutes, loadTool, toolsForUser, execute };
}

export function createPostgresComposioAgentAdapter(composio) {
  if (typeof composio?.toolsForUser !== 'function' || typeof composio?.execute !== 'function') {
    throw new TypeError('Composio PostgreSQL adapter is required.');
  }
  const descriptors = new Map();
  return Object.freeze({
    async activeTools(user) {
      const result = await composio.toolsForUser(user);
      const tools = Array.isArray(result.tools) ? result.tools : [];
      descriptors.set(String(user.id), new Map(tools.map(tool => [tool.name, tool])));
      return { specs: result.specs || [], notes: result.notes || [] };
    },
    async getTool(user, name) {
      return descriptors.get(String(user.id))?.get(name) || null;
    },
    async executeTool(userId, name, args, { approved = false } = {}) {
      const tool = descriptors.get(String(userId))?.get(name);
      if (!tool) throw new Error('Composio tool haipo au muunganisho haujaidhinishwa.');
      if (tool.w && !approved) throw new Error('Kitendo hiki kinahitaji idhini ya mtumiaji.');
      return composio.execute(userId, tool, args);
    },
  });
}
