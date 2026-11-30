import { createPostgresBilling } from './db/billing-postgres.js';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export function registerPostgresAccountRoutes(app, { db, need, plans = {}, env = process.env, wallet = createPostgresBilling(db), today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), notify = async () => {}, apiMax = 4000, apiRpm = 30 }) {
  if (!db?.query || typeof need !== 'function') throw new TypeError('PostgreSQL db and authentication middleware are required.');

  app.get('/api/me', asyncRoute(async (req, res) => {
    const user = req.user || null;
    const day = today();
    const key = user ? 'u' + user.id : 'ip' + String(req.ip || 'unknown');
    const [daily, images, cash, video, chat, liveTalk, ads, videoWalletMode, pending] = await Promise.all([
      db.query('SELECT n FROM daily WHERE k=$1 AND d=$2', [key, day]),
      db.query('SELECT n FROM daily WHERE k=$1 AND d=$2', ['img:' + key, day]),
      user ? wallet.cashWalletBalance(user.id) : 0,
      user ? wallet.walletAvailable(user.id, 'video') : 0,
      user ? wallet.walletAvailable(user.id, 'chat') : 0,
      user ? wallet.walletAvailable(user.id, 'live_talk') : 0,
      user ? wallet.walletAvailable(user.id, 'advertisement') : 0,
      user && typeof wallet.walletModeEnabled === 'function' ? wallet.walletModeEnabled(user.id, 'video') : false,
      user ? db.query("SELECT plan,ref,created,amount_tzs FROM payments WHERE user_id=$1 AND status='pending'", [user.id]) : Promise.resolve({ rows: [] }),
    ]);
    const limit = user ? (user.plan === 'free' && cash <= 0 ? number(env.FREE_DAILY ?? 6) : null) : number(env.ANON_DAILY ?? 3);
    const imageLimit = user ? number(user.plan === 'free' ? env.IMG_FREE_DAILY ?? 2 : env.IMG_PAID_DAILY ?? 20) : number(env.IMG_ANON_DAILY ?? 1);
    if (!user) return res.json({
      loggedIn: false, plan: 'free', planName: plans.free?.name || 'Pay As You Go',
      dailyLeft: limit === null ? null : Math.max(0, limit - number(daily.rows[0]?.n)), dailyLimit: limit,
      imgLeft: Math.max(0, imageLimit - number(images.rows[0]?.n)), creditLeft: null, cashBalanceTzs: 0,
      botsMax: 0, expires: null, phone: null, videoCredits: 0, videoExpires: null, walletCredits: {}, pending: [],
    });
    const plan = plans[user.plan] || plans.free || { name: user.plan || 'Bure', bots: 0 };
    const legacyVideo = number(user.video_expires) > Date.now() ? number(user.video_credits) : 0;
    return res.json({
      loggedIn: true, email: user.email, name: user.name, plan: user.plan || 'free', planName: plan.name,
      dailyLeft: limit === null ? null : Math.max(0, limit - number(daily.rows[0]?.n)), dailyLimit: limit,
      imgLeft: Math.max(0, imageLimit - number(images.rows[0]?.n)),
      creditLeft: Math.max(0, Math.round(cash)), cashBalanceTzs: Math.round(cash * 100) / 100,
      botsMax: number(plan.bots), expires: user.expires || null, phone: user.phone || null,
      videoCredits: videoWalletMode ? video : legacyVideo, videoExpires: number(user.video_expires) > Date.now() ? user.video_expires : null,
      walletCredits: { cash, chat, video, live_talk: liveTalk, advertisement: ads }, pending: pending.rows,
    });
  }));

  app.get('/api/plans', asyncRoute(async (_req, res) => {
    const result = await db.query('SELECT config_key,customer_price FROM admin_pricing WHERE config_key = ANY($1::text[])', [['video_5s_tzs','advertisement_15_tzs','live_talk_minute_tzs']]);
    const prices = Object.fromEntries(result.rows.map(row => [row.config_key, number(row.customer_price)]));
    const video5sTzs = prices.video_5s_tzs || 0;
    const ad15sTzs = prices.advertisement_15_tzs || video5sTzs * 3;
    return res.json({
      payAsYouGo: true, minTopupTzs: 1000, maxTopupTzs: 2000000,
      rates: { chat: 'Gharama hutegemea tokens zilizotumika; salio hukatwa baada ya kila jibu.', video5sTzs, video15sTzs: video5sTzs * 3, advertisement15sTzs: ad15sTzs, liveTalkMinuteTzs: prices.live_talk_minute_tzs || 0 },
      paymentProvider: 'PawaPay', paymentEnvironment: env.PAWAPAY_ENV === 'sandbox' ? 'sandbox' : 'live',
    });
  }));

  app.get('/api/usage', need, asyncRoute(async (req, res) => {
    const balance = await wallet.cashWalletBalance(req.user.id);
    return res.json({ plan: 'pay_as_you_go', monthlyLimitTzs: 0, usedTzs: 0, remainingTzs: balance, cashBalanceTzs: balance, expires: null, currency: 'TZS', wallet: true });
  }));

  app.get('/api/developer', need, asyncRoute(async (req, res) => {
    const balance = await wallet.cashWalletBalance(req.user.id);
    if (req.user.plan === 'free' && balance <= 0) return res.status(402).json({ error: 'Ongeza salio la Wallet kutumia API.' });
    return res.json({
      baseUrl: (env.SITE_URL || '').replace(/\/$/, ''), endpoint: '/v1/chat',
      authentication: 'Bearer mlm_...', pricing: 'Matumizi halisi ya tokens hukatwa kwenye Cash Wallet kwa TZS.',
      limits: { walletBalanceTzs: balance, maxTokens: apiMax, requestsPerMinute: apiRpm },
      example: { method: 'POST', path: '/v1/chat', headers: { Authorization: 'Bearer YOUR_MLIMANI_API_KEY', 'Content-Type': 'application/json' }, body: { messages: [{ role: 'user', content: 'Habari Mlimani' }] } },
    });
  }));

  app.get('/api/bots', need, asyncRoute(async (req, res) => {
    const result = await db.query('SELECT id,name,prompt FROM bots WHERE user_id=$1 ORDER BY id', [req.user.id]);
    return res.json(result.rows);
  }));

  app.post('/api/bots', need, asyncRoute(async (req, res) => {
    const plan = plans[req.user.plan] || plans.free || { bots: 0 };
    const maximum = number(plan.bots);
    const count = await db.query('SELECT COUNT(*)::int AS count FROM bots WHERE user_id=$1', [req.user.id]);
    if (number(count.rows[0]?.count) >= maximum) return res.status(403).json({ error: maximum ? `Mpango wako unaruhusu boti ${maximum} tu.` : 'Kuunda boti kunahitaji mpango wa kulipia.' });
    const name = String(req.body?.name || '').slice(0, 60).trim(), prompt = String(req.body?.prompt || '').slice(0, 2000).trim();
    if (!name || !prompt) return res.status(400).json({ error: 'Weka jina na maelekezo ya boti.' });
    const result = await db.query('INSERT INTO bots(user_id,name,prompt) VALUES($1,$2,$3) RETURNING id', [req.user.id, name, prompt]);
    return res.json({ id: result.rows[0].id });
  }));

  app.put('/api/bots/:id', need, asyncRoute(async (req, res) => {
    const name = String(req.body?.name || '').slice(0, 60).trim(), prompt = String(req.body?.prompt || '').slice(0, 2000).trim();
    if (!name || !prompt) return res.status(400).json({ error: 'Weka jina na maelekezo ya boti.' });
    const result = await db.query('UPDATE bots SET name=$1,prompt=$2 WHERE id=$3 AND user_id=$4', [name, prompt, req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Boti haipatikani.' });
    return res.json({ ok: 1 });
  }));

  app.delete('/api/bots/:id', need, asyncRoute(async (req, res) => {
    await db.query('DELETE FROM bots WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    return res.json({ ok: 1 });
  }));

  app.post('/api/partners/apply', asyncRoute(async (req, res) => {
    const body = req.body || {};
    const company = String(body.company || '').trim().slice(0, 120), contact = String(body.contact || '').trim().slice(0, 100);
    const email = String(body.email || '').trim().slice(0, 160), website = String(body.website || '').trim().slice(0, 250);
    const apiUrl = String(body.apiUrl || '').trim().slice(0, 500), description = String(body.description || '').trim().slice(0, 2000);
    if (!company || !contact || !email || !description) return res.status(400).json({ error: 'Jaza jina la kampuni, mtu wa mawasiliano, barua pepe na maelezo ya mfumo.' });
    const result = await db.query(
      'INSERT INTO partner_applications(company,contact,email,website,api_url,description,created) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [company, contact, email, website, apiUrl, description, Date.now()],
    );
    await notify('Ombi jipya la Mlimani Plugin Partner: ' + company + ' / ' + email);
    return res.json({ ok: 1, id: result.rows[0].id, message: 'Ombi limepokelewa. Timu ya Mlimani italipitia kabla ya kuorodhesha plugin.' });
  }));

  return app;
}
