import { randomUUID } from 'node:crypto';
import { createPostgresBilling, consumeWalletCreditsInTransaction, creditCashWalletInTransaction } from './db/billing-postgres.js';

const DEFAULT_REPLICATE_MODEL = 'minimax/video-01-live';
const DEFAULT_REPLICATE_TEMPLATE = JSON.stringify({ prompt: '{{prompt}}', first_frame_image: '{{imageUrl}}', prompt_optimizer: true });
const amount = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export function buildReplicateInput(templateText, variables) {
  if (typeof templateText !== 'string' || templateText.length < 2 || templateText.length > 12000) throw new Error('REPLICATE_ANIMATION_INPUT_TEMPLATE haijawekwa vizuri.');
  const template = JSON.parse(templateText);
  if (!template || typeof template !== 'object' || Array.isArray(template)) throw new Error('Replicate input template lazima iwe JSON object.');
  if (!JSON.stringify(template).includes('{{prompt}}')) throw new Error('Replicate input template lazima iwe na {{prompt}} placeholder.');
  const apply = value => {
    if (Array.isArray(value)) return value.map(apply);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, apply(item)]));
    if (typeof value !== 'string') return value;
    const exact = value.match(/^\{\{(prompt|imageUrl|durationSeconds|aspectRatio)\}\}$/);
    if (exact) return variables[exact[1]] ?? '';
    return value.replace(/\{\{(prompt|imageUrl|durationSeconds|aspectRatio)\}\}/g, (_m, key) => String(variables[key] ?? ''));
  };
  return apply(template);
}

async function parseBody(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(String(body.message || body.error || body.error_message || body.detail || 'HTTP ' + response.status).slice(0, 500)), { status: response.status });
  return body;
}
export const estimateHeyGenDurationSeconds = script => Math.max(5, Math.min(600, Math.ceil(String(script || '').trim().split(/\s+/).filter(Boolean).length / 2.5)));

export function normalizeStudioAsyncJob(provider, data) {
  if (provider === 'runway') {
    const status = String(data.status || 'PENDING').toLowerCase();
    const output = Array.isArray(data.output) ? data.output[0] : data.output;
    return { status: ['succeeded', 'completed'].includes(status) ? 'completed' : ['failed', 'canceled', 'cancelled'].includes(status) ? 'failed' : 'processing', outputUrl: typeof output === 'string' ? output : output?.url || data.video_url || null, error: data.failure || data.error || null };
  }
  if (provider === 'replicate') {
    const status = String(data.status || 'starting').toLowerCase();
    const output = Array.isArray(data.output) ? data.output[0] : data.output;
    return { status: ['succeeded', 'successful', 'completed'].includes(status) ? 'completed' : ['failed', 'canceled', 'cancelled'].includes(status) ? 'failed' : 'processing', outputUrl: typeof output === 'string' ? output : output?.url || null, error: data.error || null };
  }
  if (provider === 'luma') {
    const status = String(data.state || 'queued').toLowerCase();
    const output = Array.isArray(data.output) ? data.output.find(item => item.type === 'video') || data.output[0] : null;
    return { status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'processing', outputUrl: output?.url || null, error: data.failure_reason || data.failure_code || null };
  }
  const video = data.data?.video || data.data || data;
  const status = String(video.status || 'pending').toLowerCase();
  return { status: ['completed', 'success', 'succeeded'].includes(status) ? 'completed' : ['failed', 'error', 'cancelled', 'canceled'].includes(status) ? 'failed' : 'processing', outputUrl: video.video_url || video.url || video.download_url || null, error: video.error || video.error_message || null };
}

export function registerPostgresStudioAsyncRoutes(app, { db, need, env = process.env, wallet = createPostgresBilling(db), fetchImpl = globalThis.fetch, clock = () => Date.now(), uuid = randomUUID }) {
  if (!db?.query || !db?.transaction || typeof need !== 'function') throw new TypeError('PostgreSQL db and authentication middleware are required.');
  const jsonError = (res, error, fallback = 'Huduma haikufanya kazi kwa sasa.') => res.status(error.status || (error.code === 'INSUFFICIENT_WALLET' ? 402 : 502)).json({ error: String(error.message || fallback).slice(0, 500) });
  const price = async key => {
    const result = await db.query('SELECT customer_price FROM admin_pricing WHERE config_key=$1', [key]);
    return amount(result.rows[0]?.customer_price);
  };
  const providerKey = provider => provider === 'runway' ? env.RUNWAY_API_KEY : provider === 'luma' ? env.LUMA_AGENTS_API_KEY : provider === 'heygen' ? env.HEYGEN_API_KEY : provider === 'replicate' ? env.REPLICATE_API_TOKEN : null;
  const request = async (url, options = {}, timeout = 30000) => parseBody(await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeout) }));
  const runwayCreate = (prompt, duration, ratio) => request('https://api.dev.runwayml.com/v1/text_to_video', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RUNWAY_API_KEY, 'X-Runway-Version': '2024-11-06', 'X-Runway-Tags': 'product:mlimani,service:motion', 'Content-Type': 'application/json' }, body: JSON.stringify({ model: env.RUNWAY_MODEL || 'seedance2_5', promptText: prompt, ratio, duration }) }, 60000);
  const lumaCreate = (prompt, duration, ratio, userId) => request('https://agents.lumalabs.ai/v1/generations', { method: 'POST', headers: { Authorization: 'Bearer ' + env.LUMA_AGENTS_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, model: env.LUMA_VIDEO_MODEL || 'ray-3.2', type: 'video', aspect_ratio: ratio, video: { duration: duration + 's', resolution: env.LUMA_VIDEO_RESOLUTION || '720p' }, user_id: String(userId) }) }, 60000);
  const replicateCreate = input => {
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_MODEL).trim();
    const version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    const useVersion = Boolean(version && !env.REPLICATE_ANIMATION_MODEL);
    return request(useVersion ? 'https://api.replicate.com/v1/predictions' : 'https://api.replicate.com/v1/models/' + model + '/predictions', { method: 'POST', headers: { Authorization: 'Bearer ' + env.REPLICATE_API_TOKEN, 'Content-Type': 'application/json', Prefer: 'wait=1', 'Cancel-After': '10m' }, body: JSON.stringify(useVersion ? { version, input } : { input }) }, 60000);
  };
  const heygenCreate = input => request('https://api.heygen.com/v3/videos', { method: 'POST', headers: { 'X-Api-Key': env.HEYGEN_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 60000);
  const pollProvider = (provider, id) => {
    const encoded = encodeURIComponent(id);
    if (provider === 'runway') return request('https://api.dev.runwayml.com/v1/tasks/' + encoded, { headers: { Authorization: 'Bearer ' + env.RUNWAY_API_KEY, 'X-Runway-Version': '2024-11-06' } });
    if (provider === 'luma') return request('https://agents.lumalabs.ai/v1/generations/' + encoded, { headers: { Authorization: 'Bearer ' + env.LUMA_AGENTS_API_KEY } });
    if (provider === 'replicate') return request('https://api.replicate.com/v1/predictions/' + encoded, { headers: { Authorization: 'Bearer ' + env.REPLICATE_API_TOKEN } });
    return request('https://api.heygen.com/v3/videos/' + encoded, { headers: { 'X-Api-Key': env.HEYGEN_API_KEY } });
  };

  async function reserveJob({ id, userId, provider, type, prompt, seconds, charge }) {
    if (!(charge > 0)) throw Object.assign(new Error('Bei ya huduma haijaidhinishwa na Admin.'), { status: 503 });
    await db.transaction(async tx => {
      await consumeWalletCreditsInTransaction(tx, userId, 'cash', charge, 'Mlimani Studio ' + type + ' reservation ' + id);
      await tx.query(`INSERT INTO studio_async_jobs
        (id,user_id,provider,job_type,prompt,duration_seconds,charge_tzs,billing_status,status,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'reserved','submitting',$8,$8)`,
      [id, userId, provider, type, prompt, seconds, charge, clock()]);
    });
  }
  async function refundJob(jobId, reason) {
    return db.transaction(async tx => {
      const found = await tx.query('SELECT * FROM studio_async_jobs WHERE id=$1 FOR UPDATE', [jobId]);
      const job = found.rows[0];
      if (!job || job.billing_status !== 'reserved') return false;
      await creditCashWalletInTransaction(tx, job.user_id, amount(job.charge_tzs), 'studio-async-refund:' + job.id, reason);
      await tx.query("UPDATE studio_async_jobs SET billing_status='refunded',status='failed',error=$1,updated_at=$2 WHERE id=$3 AND billing_status='reserved'", [String(reason).slice(0, 500), clock(), job.id]);
      return true;
    });
  }
  async function markRefundReview(id, reason) {
    await db.query("UPDATE studio_async_jobs SET billing_status='refund_review',status='failed',error=$1,updated_at=$2 WHERE id=$3 AND billing_status='reserved'", [String(reason).slice(0, 500), clock(), id]);
  }
  async function createAndSubmit(req, res, { provider, type, prompt, seconds, charge, submit, responseProvider = provider }) {
    const id = uuid();
    let providerAccepted = false, providerRequestStarted = false, providerId = null;
    try {
      await reserveJob({ id, userId: req.user.id, provider, type, prompt, seconds, charge });
      providerRequestStarted = true;
      const created = await submit();
      providerAccepted = true;
      const data = created.data?.video || created.data || created;
      providerId = data.id || data.task_id || data.generation_id || data.video_id;
      if (!providerId) throw new Error(provider + ' hakurudisha Job ID baada ya kupokea ombi.');
      await db.query("UPDATE studio_async_jobs SET provider_job_id=$1,status='processing',updated_at=$2 WHERE id=$3", [String(providerId), clock(), id]);
      return res.status(202).json({ jobId: id, provider: responseProvider, status: 'processing', durationSeconds: seconds, chargedTzs: charge });
    } catch (error) {
      const ambiguousProviderResult = providerAccepted || (providerRequestStarted && (['AbortError','TimeoutError'].includes(error.name) || ['ETIMEDOUT','ECONNRESET'].includes(error.code) || error instanceof TypeError));
      if (ambiguousProviderResult) {
        // A timeout/reset can happen after the provider accepted the request.
        // Keep the reservation and tell the client not to submit the same job again.
        try {
          await db.query("UPDATE studio_async_jobs SET provider_job_id=COALESCE($1,provider_job_id),billing_status='capture_review',status='processing',error=$2,updated_at=$3 WHERE id=$4 AND billing_status='reserved'", [providerId ? String(providerId) : null, String(error.message).slice(0, 500), clock(), id]);
        } catch (reviewError) {
          console.error('Studio provider submission requires manual review:', id, reviewError.message);
        }
        return res.status(202).json({ jobId: id, provider: responseProvider, status: 'submission_review', durationSeconds: seconds, chargedTzs: charge, message: 'Ombi linaweza kuwa limepokelewa na mtoa huduma. Tafadhali usitume kazi hii tena; tunahitaji kuthibitisha hali yake.' });
      } else {
        try { await refundJob(id, 'Refund ya ' + type + ': ' + error.message); }
        catch (refundError) { console.error('Studio async refund failed:', id, refundError.message); await markRefundReview(id, 'Refund review required'); }
      }
      return jsonError(res, error, 'Imeshindikana kuanzisha kazi ya Studio.');
    }
  }

  app.get('/api/studio/motion/estimate', need, async (req, res) => {
    const provider = String(req.query.provider || 'runway').toLowerCase();
    if (!['runway', 'luma'].includes(provider)) return res.status(400).json({ error: 'Chagua Runway au Luma.' });
    const duration = Math.round(Number(req.query.durationSeconds) || 5);
    if (![5, 10].includes(duration)) return res.status(400).json({ error: 'Muda unaoruhusiwa ni sekunde 5 au 10.' });
    const rate = await price('studio_motion_second_tzs'), balance = await wallet.cashWalletBalance(req.user.id), charge = duration * rate;
    return res.json({ provider, durationSeconds: duration, customerPricePerSecondTzs: rate, estimatedChargeTzs: charge, walletBalanceTzs: balance, enabled: Boolean(providerKey(provider) && rate > 0 && balance >= charge), model: provider === 'runway' ? (env.RUNWAY_MODEL || 'seedance2_5') : (env.LUMA_VIDEO_MODEL || 'ray-3.2') });
  });

  app.post('/api/studio/motion/jobs', need, async (req, res) => {
    const provider = String(req.body?.provider || '').toLowerCase(), prompt = String(req.body?.prompt || '').trim().slice(0, 1000);
    const duration = Math.round(Number(req.body?.durationSeconds) || 5), ratio = ['16:9', '9:16'].includes(req.body?.aspectRatio) ? req.body.aspectRatio : '16:9';
    if (!['runway', 'luma'].includes(provider)) return res.status(400).json({ error: 'Chagua Runway au Luma.' });
    if (prompt.length < 8) return res.status(400).json({ error: 'Andika maelezo ya motion angalau herufi 8.' });
    if (![5, 10].includes(duration)) return res.status(400).json({ error: 'Muda unaoruhusiwa ni sekunde 5 au 10.' });
    if (!providerKey(provider)) return res.status(503).json({ error: 'API key ya ' + provider + ' haijawekwa kwenye Render.' });
    const charge = duration * await price('studio_motion_second_tzs');
    if (Number(req.body?.expectedChargeTzs) !== charge || charge <= 0) return res.status(409).json({ error: 'Bei haijaidhinishwa au imebadilika. Kagua makadirio mapya.' });
    return createAndSubmit(req, res, { provider, type: 'motion', prompt, seconds: duration, charge, submit: () => provider === 'runway' ? runwayCreate(prompt, duration, ratio) : lumaCreate(prompt, duration, ratio, req.user.id) });
  });

  app.get('/api/studio/avatar-video/estimate', need, async (req, res) => {
    const seconds = Math.max(5, Math.min(600, Math.round(Number(req.query.durationSeconds) || 30)));
    const rate = await price('studio_avatar_video_second_tzs'), balance = await wallet.cashWalletBalance(req.user.id), charge = seconds * rate;
    return res.json({ provider: 'HeyGen', durationSeconds: seconds, customerPricePerSecondTzs: rate, estimatedChargeTzs: charge, walletBalanceTzs: balance, enabled: Boolean(env.HEYGEN_API_KEY && rate > 0 && balance >= charge) });
  });

  app.get('/api/studio/animation/estimate', need, async (req, res) => {
    const rate = await price('studio_animation_tzs'), balance = await wallet.cashWalletBalance(req.user.id);
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_MODEL).trim(), version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    const configured = Boolean(env.REPLICATE_API_TOKEN && (/^[a-z0-9-]+\/[a-z0-9-]+$/i.test(model) || /^[a-f0-9]{64}$/i.test(version)));
    return res.json({ provider: 'Replicate', customerPricePerAnimationTzs: rate, estimatedChargeTzs: rate, walletBalanceTzs: balance, configured, enabled: Boolean(configured && rate > 0 && balance >= rate) });
  });

  app.post('/api/studio/animation/jobs', need, async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim().slice(0, 1200), imageUrl = String(req.body?.imageUrl || '').trim().slice(0, 2000);
    const duration = [5, 10].includes(Number(req.body?.durationSeconds)) ? Number(req.body.durationSeconds) : 5;
    const aspectRatio = ['16:9', '9:16', '1:1'].includes(req.body?.aspectRatio) ? req.body.aspectRatio : '1:1';
    const model = String(env.REPLICATE_ANIMATION_MODEL || DEFAULT_REPLICATE_MODEL).trim(), version = String(env.REPLICATE_ANIMATION_VERSION || '').trim();
    if (!env.REPLICATE_API_TOKEN || !(/^[a-z0-9-]+\/[a-z0-9-]+$/i.test(model) || /^[a-f0-9]{64}$/i.test(version))) return res.status(503).json({ error: 'Replicate animation bado haijasanidiwa. Admin aweke API token na model sahihi.' });
    if (prompt.length < 8) return res.status(400).json({ error: 'Andika maelezo ya animation angalau herufi 8.' });
    if (model === DEFAULT_REPLICATE_MODEL && !imageUrl) return res.status(400).json({ error: 'Default model ya animation inahitaji picha ya kuanzia yenye HTTPS link.' });
    if (imageUrl) {
      if (req.body?.consentConfirmed !== true) return res.status(400).json({ error: 'Thibitisha kuwa una ruhusa ya kutumia picha hii na mtu aliye kwenye picha ameridhia.' });
      try { if (new URL(imageUrl).protocol !== 'https:') throw new Error('bad protocol'); } catch { return res.status(400).json({ error: 'Picha lazima iwe na kiungo salama cha HTTPS.' }); }
    }
    const charge = await price('studio_animation_tzs');
    if (Number(req.body?.expectedChargeTzs) !== charge || charge <= 0) return res.status(409).json({ error: 'Bei haijaidhinishwa au imebadilika. Kagua makadirio mapya.' });
    let input;
    try { input = buildReplicateInput(env.REPLICATE_ANIMATION_INPUT_TEMPLATE || DEFAULT_REPLICATE_TEMPLATE, { prompt, imageUrl, durationSeconds: duration, aspectRatio }); }
    catch (error) { return res.status(503).json({ error: error.message }); }
    return createAndSubmit(req, res, { provider: 'replicate', type: 'animation', prompt, seconds: duration, charge, submit: () => replicateCreate(input) });
  });

  app.get('/api/studio/heygen/catalog', need, async (_req, res) => {
    if (!env.HEYGEN_API_KEY) return res.status(503).json({ error: 'HEYGEN_API_KEY haijawekwa kwenye Render.' });
    try {
      const [avatarsData, voicesData] = await Promise.all([
        request('https://api.heygen.com/v3/avatars/looks', { headers: { 'X-Api-Key': env.HEYGEN_API_KEY } }),
        request('https://api.heygen.com/v3/voices', { headers: { 'X-Api-Key': env.HEYGEN_API_KEY } }),
      ]);
      const avatarRows = Array.isArray(avatarsData.data) ? avatarsData.data : avatarsData.data?.looks || avatarsData.data?.avatar_looks || avatarsData.data?.avatars || avatarsData.looks || avatarsData.avatar_looks || avatarsData.avatars || [];
      const voiceRows = Array.isArray(voicesData.data) ? voicesData.data : voicesData.data?.voices || voicesData.voices || [];
      const avatars = avatarRows.map(item => ({ id: item.id || item.avatar_id || item.look_id, name: item.name || item.avatar_name || 'HeyGen Avatar', previewImageUrl: item.preview_image_url || item.preview_image || null, defaultVoiceId: item.default_voice_id || null })).filter(item => item.id);
      const voices = voiceRows.map(item => ({ id: item.voice_id || item.id, name: item.name || 'HeyGen Voice', language: item.language || item.language_code || null })).filter(item => item.id);
      return res.json({ avatars, voices, avatarCount: avatars.length, voiceCount: voices.length });
    } catch (error) { return jsonError(res, error, 'Imeshindikana kupata orodha ya HeyGen.'); }
  });

  app.post('/api/studio/avatar-video/jobs', need, async (req, res) => {
    if (!env.HEYGEN_API_KEY) return res.status(503).json({ error: 'HEYGEN_API_KEY haijawekwa kwenye Render.' });
    const script = String(req.body?.script || '').trim().slice(0, 5000), avatarId = String(req.body?.avatarId || '').trim().slice(0, 200);
    const voiceId = String(req.body?.voiceId || '').trim().slice(0, 200), imageUrl = String(req.body?.imageUrl || '').trim().slice(0, 2000);
    const mode = imageUrl ? 'image' : 'avatar', title = String(req.body?.title || 'Mlimani Avatar Video').trim().slice(0, 120);
    const aspectRatio = ['16:9', '9:16'].includes(req.body?.aspectRatio) ? req.body.aspectRatio : '16:9';
    const resolution = ['720p', '1080p'].includes(req.body?.resolution) ? req.body.resolution : '720p';
    const motionPrompt = String(req.body?.motionPrompt || '').trim().slice(0, 300);
    const expressiveness = ['low', 'medium', 'high'].includes(req.body?.expressiveness) ? req.body.expressiveness : 'medium';
    if (script.length < 3) return res.status(400).json({ error: 'Andika script ya avatar angalau herufi 3.' });
    if (!voiceId) return res.status(400).json({ error: 'Chagua HeyGen Voice ID.' });
    if (mode === 'avatar' && !avatarId) return res.status(400).json({ error: 'Chagua HeyGen Avatar ID.' });
    if (mode === 'image') {
      if (req.body?.consentConfirmed !== true) return res.status(400).json({ error: 'Thibitisha kuwa una ruhusa ya kutumia picha hii na mtu aliye kwenye picha ameridhia.' });
      try { if (new URL(imageUrl).protocol !== 'https:') throw new Error('bad protocol'); } catch { return res.status(400).json({ error: 'Picha lazima iwe na kiungo salama cha HTTPS.' }); }
    }
    const seconds = estimateHeyGenDurationSeconds(script), charge = seconds * await price('studio_avatar_video_second_tzs');
    if (Number(req.body?.expectedChargeTzs) !== charge || charge <= 0) return res.status(409).json({ error: 'Bei haijaidhinishwa au imebadilika. Kagua makadirio mapya.' });
    const input = { type: mode, ...(mode === 'avatar' ? { avatar_id: avatarId } : { image: { type: 'url', url: imageUrl } }), script, voice_id: voiceId, title, resolution, aspect_ratio: aspectRatio };
    if (mode === 'image' && motionPrompt) { input.motion_prompt = motionPrompt; input.expressiveness = expressiveness; }
    return createAndSubmit(req, res, { provider: 'heygen', type: 'avatar_video', prompt: script, seconds, charge, submit: () => heygenCreate(input) });
  });

  app.get('/api/studio/async-jobs/:id', need, async (req, res) => {
    const found = await db.query('SELECT * FROM studio_async_jobs WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    const job = found.rows[0];
    if (!job) return res.status(404).json({ error: 'Kazi haipatikani.' });
    if (['completed', 'failed'].includes(job.status) || !job.provider_job_id) return res.json({ jobId: job.id, provider: job.provider, jobType: job.job_type, status: job.status, outputUrl: job.output_url, error: job.error, billingStatus: job.billing_status, chargedTzs: amount(job.charge_tzs) });
    try {
      const data = await pollProvider(job.provider, job.provider_job_id), normalized = normalizeStudioAsyncJob(job.provider, data);
      if (normalized.status === 'failed') {
        try { await refundJob(job.id, normalized.error || 'Mtoa huduma ameshindwa kutengeneza video.'); }
        catch (error) { console.error('Studio async refund failed:', job.id, error.message); await markRefundReview(job.id, 'Refund review required'); }
        const state = await db.query('SELECT billing_status FROM studio_async_jobs WHERE id=$1', [job.id]);
        return res.json({ jobId: job.id, provider: job.provider, status: 'failed', error: normalized.error || 'Generation failed', billingStatus: state.rows[0]?.billing_status || 'refund_review' });
      }
      if (normalized.status === 'completed') {
        await db.query("UPDATE studio_async_jobs SET status='completed',billing_status=CASE WHEN billing_status='reserved' THEN 'captured' ELSE billing_status END,output_url=$1,updated_at=$2 WHERE id=$3", [normalized.outputUrl, clock(), job.id]);
        const completed = await db.query('SELECT billing_status FROM studio_async_jobs WHERE id=$1 AND user_id=$2', [job.id, req.user.id]);
        return res.json({ jobId: job.id, provider: job.provider, jobType: job.job_type, status: 'completed', outputUrl: normalized.outputUrl, billingStatus: completed.rows[0]?.billing_status || 'captured', chargedTzs: amount(job.charge_tzs) });
      }
      await db.query("UPDATE studio_async_jobs SET status='processing',updated_at=$1 WHERE id=$2", [clock(), job.id]);
      return res.json({ jobId: job.id, provider: job.provider, status: 'processing', billingStatus: job.billing_status, chargedTzs: amount(job.charge_tzs) });
    } catch (error) { console.error('Studio async job poll:', job.id, error.message); return jsonError(res, error, 'Imeshindikana kuangalia maendeleo ya kazi.'); }
  });
}
