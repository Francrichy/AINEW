import { randomBytes, createHash } from 'node:crypto';
import { createPostgresBilling } from './db/billing-postgres.js';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const hashKey = value => createHash('sha256').update(value).digest('hex');

export function registerPostgresDeveloperRoutes(app, { db, need, env = process.env, wallet = createPostgresBilling(db), apiMax = 2000, apiRpm = 30 }) {
  app.get('/api/developer', need, asyncRoute(async (req, res) => {
    const balance = await wallet.cashWalletBalance(req.user.id);
    if (req.user.plan === 'free' && balance <= 0) return res.status(402).json({ error: 'Ongeza salio la Wallet kutumia API.' });
    return res.json({
      baseUrl: (env.SITE_URL || '').replace(/\\/$/, ''), endpoint: '/v1/chat',
      authentication: 'Bearer mlm_...', pricing: 'Matumizi halisi ya tokens hukatwa kwenye Cash Wallet kwa TZS.',
      limits: { walletBalanceTzs: balance, maxTokens: apiMax, requestsPerMinute: apiRpm },
      example: { method: 'POST', path: '/v1/chat', headers: { Authorization: 'Bearer YOUR_MLIMANI_API_KEY', 'Content-Type': 'application/json' }, body: { messages: [{ role: 'user', content: 'Habari Mlimani' }] } },
    });
  }));

  app.post('/api/keys', need, asyncRoute(async (req, res) => {
    if (req.user.plan === 'free' && await wallet.cashWalletBalance(req.user.id) <= 0) return res.status(402).json({ error: 'Ongeza salio la Wallet kutengeneza API key.' });
    const key = 'mlm_' + randomBytes(24).toString('hex');
    const name = String(req.body?.name || 'Ufunguo').slice(0, 40);
    const created = Date.now();
    const result = await db.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['api-keys:' + req.user.id]);
      const count = await tx.query('SELECT COUNT(*)::int AS count FROM api_keys WHERE user_id=$1 AND revoked=0', [req.user.id]);
      if (Number(count.rows[0]?.count || 0) >= 5) return false;
      await tx.query('INSERT INTO api_keys(user_id,name,prefix,hash,created) VALUES($1,$2,$3,$4,$5)', [req.user.id, name, key.slice(0, 10), hashKey(key), created]);
      return true;
    });
    if (!result) return res.status(403).json({ error: 'Una funguo 5 tayari. Futa moja kwanza.' });
    return res.json({ key }); // Display only once; the database stores only the hash.
  }));

  app.get('/api/keys', need, asyncRoute(async (req, res) => {
    const result = await db.query('SELECT id,name,prefix,created,last_used FROM api_keys WHERE user_id=$1 AND revoked=0 ORDER BY created DESC', [req.user.id]);
    return res.json(result.rows);
  }));

  app.delete('/api/keys/:id', need, asyncRoute(async (req, res) => {
    await db.query('UPDATE api_keys SET revoked=1 WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    return res.json({ ok: 1 });
  }));
  return app;
}

export { hashKey as hashPostgresApiKey };
