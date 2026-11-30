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

  return app;
}
