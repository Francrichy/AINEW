const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

export function registerPostgresPluginPreferenceRoutes(app, {
  db, need, requirePluginTest = (_req,_res,next) => next(), catalog = [], builtinPlans = ['free','kawaida','biashara','kampuni'],
}) {
  if (!db?.query || typeof need !== 'function') throw new TypeError('PostgreSQL database and authentication middleware are required.');
  app.post('/api/plugins/:id/toggle', need, requirePluginTest, asyncRoute(async (req, res) => {
    const plugin = catalog.find(item => item.id === req.params.id && item.kind === 'builtin');
    if (!plugin) return res.status(404).json({ error: 'Plugin haipo.' });
    if (!builtinPlans.includes(req.user.plan)) return res.status(403).json({ error: 'Plugins zinahitaji mpango wa kulipia.' });
    await db.query(
      `INSERT INTO plugin_prefs(user_id,plugin_id,enabled) VALUES($1,$2,$3)
       ON CONFLICT(user_id,plugin_id) DO UPDATE SET enabled=EXCLUDED.enabled`,
      [req.user.id, plugin.id, req.body?.enabled ? 1 : 0],
    );
    return res.json({ ok: 1 });
  }));
  return app;
}
