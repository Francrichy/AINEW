import { activatePostgresSubscription, activatePostgresVideoPackage } from './db/subscriptions-postgres.js';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

export function registerPostgresAdminAccountRoutes(app, { db, admin, plans = {}, videoPackages = {}, notify = async () => {} }) {
  if (!db?.query || typeof admin !== 'function') throw new TypeError('PostgreSQL db and admin middleware are required.');
  app.get('/api/admin/stats', admin, asyncRoute(async (_req, res) => {
    const [users, paid, pending] = await Promise.all([
      db.query('SELECT COUNT(*)::int AS count FROM users'),
      db.query("SELECT COUNT(*)::int AS count FROM users WHERE plan<>'free' AND expires>$1", [Date.now()]),
      db.query("SELECT COUNT(*)::int AS count FROM payments WHERE status='pending'"),
    ]);
    return res.json({ users: Number(users.rows[0]?.count || 0), paid: Number(paid.rows[0]?.count || 0), pending: Number(pending.rows[0]?.count || 0) });
  }));

  app.post('/api/admin/grant', admin, asyncRoute(async (req, res) => {
    const login = String(req.body?.login || '').trim(), plan = String(req.body?.plan || '');
    if (!plans[plan]) return res.status(404).json({ error: 'Mtumiaji au mpango haupatikani.' });
    const result = login.includes('@')
      ? await db.query('SELECT id FROM users WHERE email=$1', [login.toLowerCase()])
      : await db.query('SELECT id FROM users WHERE phone=$1', [normalizePhone(login)]);
    const user = result.rows[0];
    if (!user) return res.status(404).json({ error: 'Mtumiaji au mpango haupatikani.' });
    const days = Math.max(1, Math.min(3650, Math.round(Number(req.body?.days) || 30)));
    await db.transaction(tx => activatePostgresSubscription(tx, user.id, plan, days, null));
    return res.json({ ok: 1 });
  }));

  app.post('/api/admin/video-grant', admin, asyncRoute(async (req, res) => {
    const login = String(req.body?.login || '').trim(), packageKey = String(req.body?.package || '');
    const pack = videoPackages[packageKey];
    if (!pack) return res.status(404).json({ error: 'Mtumiaji au kifurushi cha video hakipatikani.' });
    const result = login.includes('@')
      ? await db.query('SELECT id FROM users WHERE email=$1', [login.toLowerCase()])
      : await db.query('SELECT id FROM users WHERE phone=$1', [normalizePhone(login)]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Mtumiaji au kifurushi cha video hakipatikani.' });
    await db.transaction(tx => activatePostgresVideoPackage(tx, result.rows[0].id, pack));
    await notify('Admin ametoa kifurushi cha video kwa akaunti ' + login);
    return res.json({ ok: 1 });
  }));
  return app;
}

function normalizePhone(value) {
  let digits = String(value || '').replace(/[\\s\\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (/^0[67]\\d{8}$/.test(digits)) digits = '255' + digits.slice(1);
  else if (/^[67]\\d{8}$/.test(digits)) digits = '255' + digits;
  return /^255[67]\\d{8}$/.test(digits) ? digits : null;
}
