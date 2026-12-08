import { cashWalletBalance, consumeWalletCredits, creditCashWallet } from './wallet-postgres.js';
import { randomUUID } from 'node:crypto';

const DEFAULT_REPLICATE_ANIMATION_MODEL = 'minimax/video-01-live';
const DEFAULT_REPLICATE_ANIMATION_TEMPLATE = JSON.stringify({ prompt: '{{prompt}}', first_frame_image: '{{imageUrl}}', prompt_optimizer: true });

export function buildReplicateInput(templateText, variables) {
  if (typeof templateText !== 'string' || templateText.length < 2 || templateText.length > 12000) {
    throw new Error('REPLICATE_ANIMATION_INPUT_TEMPLATE haijawekwa vizuri.');
  }
  const template = JSON.parse(templateText);
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    throw new Error('Replicate input template lazima iwe JSON object.');
  }
  if (!JSON.stringify(template).includes('{{prompt}}')) {
    throw new Error('Replicate input template lazima iwe na {{prompt}} placeholder.');
  }
  const apply = value => {
    if (Array.isArray(value)) return value.map(apply);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, apply(item)]));
    if (typeof value !== 'string') return value;
    const exact = value.match(/^\{\{(prompt|imageUrl|durationSeconds|aspectRatio)\}\}$/);
    if (exact) return variables[exact[1]] ?? '';
    return value.replace(/\{\{(prompt|imageUrl|durationSeconds|aspectRatio)\}\}/g, (_match, key) => String(variables[key] ?? ''));
  };
  return apply(template);
}

const parseBody = async response => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = body.message || body.error || body.error_message || body.detail || 'HTTP ' + response.status;
    throw Object.assign(new Error(String(detail).slice(0, 500)), { status: response.status });
  }
  return body;
};

export function registerStudioAsyncProviderRoutes(app, { db, pool, need, env }) {
  const now = () => Date.now();
  const getPrice = key => Number(db.prepare('SELECT customer_price FROM admin_pricing WHERE config_key=?').get(key)?.customer_price || 0);
  const ensurePrice = (key, label, service, unit, notes) => db.prepare(`INSERT OR IGNORE INTO admin_pricing
    (config_key,label,service,unit,provider_cost,customer_price,currency,notes,updated_at)
    VALUES(?,?,?,?,0,0,'TZS',?,?)`).run(key, label, service, unit, notes, now());
  ensurePrice('studio_animation_tzs', 'Mlimani Animation Studio kwa kazi', 'studio_animation', 'per_animation', 'Bei ya mteja kwa animation moja; default model minimax/video-01-live ina gharama ya provider kwa kila video.');

  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_async_jobs (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      job_type TEXT NOT NULL,
      provider_job_id TEXT,
      prompt TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      charge_tzs REAL NOT NULL DEFAULT 0,
      billing_status TEXT NOT NULL DEFAULT 'reserved',
      status TEXT NOT NULL DEFAULT 'submitting',
      output_url TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_async_jobs_user_created ON studio_async_jobs(user_id, created_at DESC);
  `);

  const reserve = async (userId, amount, label) => {
    if (!(amount > 0)) throw Object.assign(new Error('Bei ya huduma haijaidhinishwa na Admin.'), { status: 503 });
    if (await cashWalletBalance(pool, userId) < amount) throw Object.assign(new Error('Salio la Wallet halitoshi. Unahitaji TZS ' + amount.toLocaleString('en-US') + '.'), { status: 402 });
    await consumeWalletCredits(pool, userId, 'cash', amount, label);
  };
  const refund = async (job, reason) => {
    await creditCashWallet(pool, job.user_id, Number(job.charge_tzs), 'studio-async-refund:' + job.id, reason);
    db.prepare("UPDATE studio_async_jobs SET billing_status='refunded',status='failed',error=?,updated_at=? WHERE id=?")
      .run(String(reason).slice(0, 500), now(), job.id);
  };
  const jsonError = (res, error, fallback = 'Huduma haikufanya kazi kwa sasa.') =>
    res.status(error.status || 502).json({ error: (error.message || fallback).slice(0, 500) });

  async function createReplicate(input) {
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_ANIMATION_MODEL).trim();
    const version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    const useVersion = Boolean(version && !env.REPLICATE_ANIMATION_MODEL);
    const endpoint = useVersion ? 'https://api.replicate.com/v1/predictions' : 'https://api.replicate.com/v1/models/' + model + '/predictions';
    const body = useVersion ? { version, input } : { input };
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.REPLICATE_API_TOKEN, 'Content-Type': 'application/json', Prefer: 'wait=1', 'Cancel-After': '10m' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000)
    });
    return parseBody(response);
  }

  async function getReplicate(predictionId) {
    const response = await fetch('https://api.replicate.com/v1/predictions/' + encodeURIComponent(predictionId), {
      headers: { Authorization: 'Bearer ' + env.REPLICATE_API_TOKEN },
      signal: AbortSignal.timeout(30000)
    });
    return parseBody(response);
  }

  function normalizeJob(data) {
    const status = String(data.status || 'starting').toLowerCase();
    const output = Array.isArray(data.output) ? data.output[0] : data.output;
    return {
      status: ['succeeded', 'successful', 'completed'].includes(status) ? 'completed' : ['failed', 'canceled', 'cancelled'].includes(status) ? 'failed' : 'processing',
      outputUrl: typeof output === 'string' ? output : output?.url || null,
      error: data.error || null
    };
  }

  app.get('/api/studio/animation/estimate', need, async (req, res) => {
    const rate = getPrice('studio_animation_tzs');
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_ANIMATION_MODEL).trim();
    const version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    const modelConfigured = /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(model) || /^[a-f0-9]{64}$/i.test(version);
    const configured = Boolean(env.REPLICATE_API_TOKEN && modelConfigured);
    res.json({ provider: 'Replicate', customerPricePerAnimationTzs: rate, estimatedChargeTzs: rate, walletBalanceTzs: await cashWalletBalance(pool, req.user.id), configured, enabled: Boolean(configured && rate > 0 && await cashWalletBalance(pool, req.user.id) >= rate) });
  });

  app.post('/api/studio/animation/jobs', need, async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim().slice(0, 1200);
    const imageUrl = String(req.body?.imageUrl || '').trim().slice(0, 2000);
    const duration = [5, 10].includes(Number(req.body?.durationSeconds)) ? Number(req.body.durationSeconds) : 5;
    const aspectRatio = ['16:9', '9:16', '1:1'].includes(req.body?.aspectRatio) ? req.body.aspectRatio : '1:1';
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_ANIMATION_MODEL).trim();
    const version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    const modelConfigured = /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(model) || /^[a-f0-9]{64}$/i.test(version);
    if (!env.REPLICATE_API_TOKEN || !modelConfigured) return res.status(503).json({ error: 'Replicate animation bado haijasanidiwa. Admin aweke API token na model sahihi.' });
    if (prompt.length < 8) return res.status(400).json({ error: 'Andika maelezo ya animation angalau herufi 8.' });
    if (model === DEFAULT_REPLICATE_ANIMATION_MODEL && !imageUrl) return res.status(400).json({ error: 'Default model ya animation inahitaji picha ya kuanzia yenye HTTPS link.' });
    if (imageUrl) {
      if (req.body?.consentConfirmed !== true) return res.status(400).json({ error: 'Thibitisha kuwa una ruhusa ya kutumia picha hii na mtu aliye kwenye picha ameridhia.' });
      try { const url = new URL(imageUrl); if (url.protocol !== 'https:') throw new Error('bad protocol'); } catch { return res.status(400).json({ error: 'Picha lazima iwe na kiungo salama cha HTTPS.' }); }
    }
    const charge = getPrice('studio_animation_tzs');
    if (Number(req.body?.expectedChargeTzs) !== charge || charge <= 0) return res.status(409).json({ error: 'Bei haijaidhinishwa au imebadilika. Kagua makadirio mapya.' });
    let input;
    try { input = buildReplicateInput(env.REPLICATE_ANIMATION_INPUT_TEMPLATE || DEFAULT_REPLICATE_ANIMATION_TEMPLATE, { prompt, imageUrl, durationSeconds: duration, aspectRatio }); }
    catch (error) { return res.status(503).json({ error: error.message }); }
    const id = randomUUID();
    try { await reserve(req.user.id, charge, 'Mlimani Animation Studio reservation ' + id); }
    catch (error) { return jsonError(res, error); }
    const stamp = now();
    try {
      db.prepare("INSERT INTO studio_async_jobs (id,user_id,provider,job_type,prompt,duration_seconds,charge_tzs,billing_status,status,created_at,updated_at) VALUES(?,?,?,'animation',?,?,?,'reserved','submitting',?,?)")
        .run(id, req.user.id, 'replicate', prompt, duration, charge, stamp, stamp);
      const created = await createReplicate(input);
      if (!created.id) throw new Error('Replicate hakurudisha Prediction ID.');
      db.prepare('UPDATE studio_async_jobs SET provider_job_id=?,status=?,updated_at=? WHERE id=?').run(String(created.id), 'processing', now(), id);
      return res.status(202).json({ jobId: id, provider: 'replicate', status: 'processing', durationSeconds: duration, chargedTzs: charge });
    } catch (error) {
      const job = db.prepare('SELECT * FROM studio_async_jobs WHERE id=?').get(id);
      if (job) {
        try { await refund(job, 'Refund ya Replicate Animation: ' + error.message); }
        catch (refundError) {
          console.error('Replicate refund failed:', id, refundError.message);
          db.prepare("UPDATE studio_async_jobs SET billing_status='refund_review',status='failed',error=?,updated_at=? WHERE id=?").run('Refund review required', now(), id);
        }
      } else {
        try { await creditCashWallet(pool, req.user.id, charge, 'studio-async-refund:' + id, 'Refund ya Replicate Animation iliyoshindwa kuanzishwa'); }
        catch (refundError) { console.error('Replicate reservation refund failed:', id, refundError.message); }
      }
      return jsonError(res, error, 'Imeshindikana kuanzisha Animation Studio.');
    }
  });

  app.get('/api/studio/async-jobs/:id', need, async (req, res) => {
    const job = db.prepare('SELECT * FROM studio_async_jobs WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!job) return res.status(404).json({ error: 'Kazi haipatikani.' });
    if (['completed', 'failed'].includes(job.status) || !job.provider_job_id) {
      return res.json({ jobId: job.id, provider: job.provider, jobType: job.job_type, status: job.status, outputUrl: job.output_url, error: job.error, billingStatus: job.billing_status, chargedTzs: job.charge_tzs });
    }
    if (job.provider !== 'replicate') {
      try { await refund(job, 'Huduma ya zamani ya Motion/Talking Avatar imeondolewa; salio limerudishwa.'); }
      catch (error) {
        console.error('Retired Studio provider refund failed:', job.id, error.message);
        db.prepare("UPDATE studio_async_jobs SET billing_status='refund_review',status='failed',error=?,updated_at=? WHERE id=?")
          .run('Huduma ya zamani imeondolewa; refund inahitaji ukaguzi wa Admin.', now(), job.id);
      }
      const updated = db.prepare('SELECT billing_status,error FROM studio_async_jobs WHERE id=?').get(job.id);
      return res.json({ jobId: job.id, provider: job.provider, status: 'failed', error: updated.error, billingStatus: updated.billing_status, chargedTzs: job.charge_tzs });
    }
    try {
      const data = await getReplicate(job.provider_job_id);
      const normalized = normalizeJob(data);
      if (normalized.status === 'failed') {
        try { await refund(job, normalized.error || 'Mtoa huduma ameshindwa kutengeneza video.'); }
        catch (error) {
          console.error('Studio async refund failed:', job.id, error.message);
          db.prepare("UPDATE studio_async_jobs SET billing_status='refund_review',status='failed',error=?,updated_at=? WHERE id=?").run('Refund review required', now(), job.id);
        }
        return res.json({ jobId: job.id, provider: job.provider, status: 'failed', error: normalized.error || 'Generation failed', billingStatus: db.prepare('SELECT billing_status FROM studio_async_jobs WHERE id=?').get(job.id)?.billing_status || 'refund_review' });
      }
      if (normalized.status === 'completed') {
        db.prepare("UPDATE studio_async_jobs SET status='completed',output_url=?,updated_at=? WHERE id=?")
          .run(normalized.outputUrl, now(), job.id);
        return res.json({ jobId: job.id, provider: job.provider, jobType: job.job_type, status: 'completed', outputUrl: normalized.outputUrl, billingStatus: job.billing_status, chargedTzs: job.charge_tzs });
      }
      db.prepare("UPDATE studio_async_jobs SET status='processing',updated_at=? WHERE id=?").run(now(), job.id);
      return res.json({ jobId: job.id, provider: job.provider, status: 'processing', billingStatus: job.billing_status, chargedTzs: job.charge_tzs });
    } catch (error) {
      console.error('Studio async job poll:', job.id, error.message);
      return jsonError(res, error, 'Imeshindikana kuangalia maendeleo ya kazi.');
    }
  });
}
