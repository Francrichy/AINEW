import { createHash, randomBytes } from 'node:crypto';

export const hashPostgresApiKey = key => createHash('sha256').update(String(key)).digest('hex');

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

export function registerPostgresApiKeyRoutes(app, { db, need, wallet, now = () => Date.now(), makeKey = () => 'mlm_' + randomBytes(24).toString('hex') }) {
  if (!db?.query || !db?.transaction || typeof need !== 'function' || typeof wallet?.cashWalletBalance !== 'function') {
    throw new TypeError('PostgreSQL database, authentication middleware and wallet are required.');
  }
  const digest = hashPostgresApiKey;

  app.post('/api/keys', need, asyncRoute(async (req, res) => {
    if (req.user.plan === 'free' && await wallet.cashWalletBalance(req.user.id) <= 0) {
      return res.status(402).json({ error: 'Ongeza salio la Wallet kutengeneza API key.' });
    }
    const key = makeKey();
    if (!/^mlm_[a-f0-9]{48}$/.test(key)) throw new Error('API key generator returned an invalid key.');
    const created = await db.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['api-keys:' + req.user.id]);
      const count = await tx.query('SELECT COUNT(*)::int AS count FROM api_keys WHERE user_id=$1 AND revoked=0', [req.user.id]);
      if (Number(count.rows[0]?.count || 0) >= 5) return false;
      await tx.query(
        'INSERT INTO api_keys(user_id,name,prefix,hash,created) VALUES($1,$2,$3,$4,$5)',
        [req.user.id, String(req.body?.name || 'Ufunguo').slice(0, 40), key.slice(0, 10), digest(key), now()],
      );
      return true;
    });
    if (!created) return res.status(403).json({ error: 'Una funguo 5 tayari. Futa moja kwanza.' });
    return res.json({ key });
  }));

  app.get('/api/keys', need, asyncRoute(async (req, res) => {
    const result = await db.query(
      'SELECT id,name,prefix,created,last_used FROM api_keys WHERE user_id=$1 AND revoked=0 ORDER BY created DESC',
      [req.user.id],
    );
    return res.json(result.rows);
  }));

  app.delete('/api/keys/:id', need, asyncRoute(async (req, res) => {
    await db.query('UPDATE api_keys SET revoked=1 WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    return res.json({ ok: 1 });
  }));
  return app;
}

export const hashPostgresApiKey = key => createHash('sha256').update(String(key)).digest('hex');
