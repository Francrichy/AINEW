import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { consumeWalletCreditsInTransaction } from './db/billing-postgres.js';

const json = (res, status, body) => res.status(status).json(body);
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export function calculateFilmCharge(totalSeconds, pricePerSecond) {
  const seconds = Number(totalSeconds), rate = Number(pricePerSecond);
  if (!Number.isInteger(seconds) || seconds < 1 || !Number.isFinite(rate) || rate < 0) {
    throw new Error('Muda wa filamu au bei kwa sekunde si sahihi.');
  }
  return Math.round(seconds * rate);
}

function workerConfig(env) {
  const base = String(env.MLIMANI_FILM_WORKER_URL || '').replace(/\/+$/, '');
  const token = String(env.MLIMANI_INTERNAL_TOKEN || '');
  return base && token ? { base, token } : null;
}

async function workerFetch(config, path, options = {}) {
  const response = await fetch(config.base + path, {
    ...options,
    signal: options.signal || AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + config.token, ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Huduma ya Film Worker haipatikani.'), { status: response.status });
  return data;
}

async function priceForSecond(db) {
  const result = await db.query("SELECT customer_price FROM admin_pricing WHERE config_key='studio_film_second_tzs'");
  return number(result.rows[0]?.customer_price);
}

export function registerPostgresFilmJobRoutes(app, { db, need, env, wallet }) {
  const cashWalletBalance = wallet.cashWalletBalance;
  const creditCashWallet = wallet.creditCashWallet;

  app.get('/api/studio/film/estimate', need, async (req, res) => {
    try {
      const totalSeconds = Math.round(Number(req.query.durationSeconds));
      if (!Number.isInteger(totalSeconds) || totalSeconds < 60 || totalSeconds > 1800) return json(res, 400, { error: 'Muda wa filamu uwe kati ya dakika 1 na 30.' });
      const secondRateTzs = await priceForSecond(db);
      const estimatedChargeTzs = calculateFilmCharge(totalSeconds, secondRateTzs);
      const walletBalanceTzs = await cashWalletBalance(req.user.id);
      const config = workerConfig(env);
      const shortfallTzs = Math.max(0, estimatedChargeTzs - walletBalanceTzs);
      return res.json({
        enabled: Boolean(config && secondRateTzs > 0 && shortfallTzs === 0),
        canStart: Boolean(config && secondRateTzs > 0 && shortfallTzs === 0),
        workerConfigured: Boolean(config), priceConfigured: secondRateTzs > 0,
        totalSeconds, requiredTokens: totalSeconds, tokenDefinition: 'Token 1 = sekunde 1 ya video iliyopangwa',
        customerPricePerSecondTzs: secondRateTzs, estimatedChargeTzs, walletBalanceTzs, shortfallTzs,
        paymentRequiredBeforeGeneration: true, maxScenes: 120,
        note: !config ? 'Uzalishaji bado haujaunganishwa na Film Worker. Hakuna tokeni zilizotumika wala malipo yaliyofanyika.' : secondRateTzs <= 0 ? 'Bei ya filamu kwa sekunde bado haijaidhinishwa na Admin. Hakuna tokeni zilizotumika wala malipo yaliyofanyika.' : shortfallTzs > 0 ? 'Salio halitoshi. Ongeza salio la Wallet na subiri Admin athibitishe malipo kabla ya kuanza kutengeneza video.' : '',
      });
    } catch (error) { return json(res, 500, { error: 'Imeshindikana kupata makadirio ya filamu.' }); }
  });

  app.post('/api/studio/film/jobs', need, async (req, res) => {
    const config = workerConfig(env);
    if (!config) return json(res, 503, { error: 'Film Worker haijaunganishwa. Hakuna malipo yaliyofanyika.' });
    const title = String(req.body?.title || 'Mlimani Film').trim().slice(0, 120);
    const language = ['sw', 'en', 'sw-en'].includes(String(req.body?.language || 'sw')) ? String(req.body?.language || 'sw') : 'sw';
    const scenes = req.body?.scenes;
    if (!Array.isArray(scenes) || scenes.length < 1 || scenes.length > 120) return json(res, 400, { error: 'Filamu inahitaji scenes 1 hadi 120.' });
    const normalized = [];
    let totalSeconds = 0;
    for (let i = 0; i < scenes.length; i++) {
      const prompt = String(scenes[i]?.prompt || '').trim();
      const duration = Number(scenes[i]?.duration || 15);
      const aspectRatio = ['9:16', '16:9', '1:1'].includes(scenes[i]?.aspectRatio) ? scenes[i].aspectRatio : '16:9';
      if (prompt.length < 3 || prompt.length > 1600 || ![5, 15].includes(duration)) return json(res, 400, { error: 'Scene ' + (i + 1) + ' ina maelezo au muda usioruhusiwa.' });
      normalized.push({ prompt, duration, aspectRatio });
      totalSeconds += duration;
    }
    if (totalSeconds < 60 || totalSeconds > 1800) return json(res, 400, { error: 'Jumla ya muda wa scenes iwe kati ya dakika 1 na 30.' });
    const secondRateTzs = await priceForSecond(db);
    if (secondRateTzs <= 0) return json(res, 503, { error: 'Bei ya filamu kwa sekunde bado haijaidhinishwa na Admin. Hakuna salio lililokatwa.' });
    const chargeTzs = calculateFilmCharge(totalSeconds, secondRateTzs);
    if (await cashWalletBalance(req.user.id) < chargeTzs) return json(res, 402, { error: 'Salio la Wallet halitoshi. Unahitaji TZS ' + chargeTzs.toLocaleString('en-US') + ' kwa filamu hii.' });

    const id = randomUUID(), now = Date.now();
    try {
      await db.transaction(async tx => {
        await tx.query(
          `INSERT INTO studio_film_jobs(id,user_id,title,total_duration_seconds,scene_count,charge_tzs,billing_status,status,created_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,'pending','submitting',$7,$8)`,
          [id, req.user.id, title, totalSeconds, normalized.length, chargeTzs, now, now],
        );
        await consumeWalletCreditsInTransaction(tx, req.user.id, 'cash', chargeTzs, 'Mlimani Studio Film reservation ' + id);
        await tx.query("UPDATE studio_film_jobs SET billing_status='charged',updated_at=$1 WHERE id=$2", [Date.now(), id]);
      });
      const created = await workerFetch(config, '/jobs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerId: String(req.user.id), externalJobId: id, title, language, scenes: normalized }),
      });
      if (!created.jobId) throw new Error('Cloudflare haikurudisha namba ya kazi.');
      await db.query(
        "UPDATE studio_film_jobs SET worker_job_id=$1,status=CASE WHEN status IN ('completed','failed','refund_review') THEN status ELSE $2 END,updated_at=$3 WHERE id=$4",
        [created.jobId, created.status || 'queued', Date.now(), id],
      );
      return res.status(202).json({
        jobId: id, status: created.status || 'queued', totalScenes: normalized.length,
        totalDurationSeconds: totalSeconds, requiredTokens: totalSeconds,
        tokenDefinition: 'Token 1 = sekunde 1 ya video iliyopangwa',
        chargedTzs: chargeTzs, paymentConfirmedBeforeGeneration: true,
        walletBalanceTzs: await cashWalletBalance(req.user.id),
      });
    } catch (error) {
      try {
        const charged = await db.query("SELECT billing_status FROM studio_film_jobs WHERE id=$1", [id]);
        if (charged.rows[0]?.billing_status === 'charged') {
          await creditCashWallet(req.user.id, chargeTzs, 'studio-film-refund:' + id, 'Refund ya filamu iliyoshindwa kuanzishwa');
        }
        await db.query("UPDATE studio_film_jobs SET billing_status=CASE WHEN billing_status='charged' THEN 'refunded' ELSE billing_status END,status='failed_to_start',updated_at=$1 WHERE id=$2", [Date.now(), id]);
      } catch (refundError) {
        console.error('Studio film refund FAILED:', id, refundError.message);
        await db.query("UPDATE studio_film_jobs SET status='refund_review',updated_at=$1 WHERE id=$2", [Date.now(), id]).catch(() => {});
      }
      console.error('Studio film submit:', error.message);
      return json(res, 502, { error: 'Imeshindikana kuanzisha filamu. Ikiwa salio lilikatwa, mfumo umejaribu kulirudisha; wasiliana na Admin ikiwa halijaonekana.' });
    }
  });

  app.get('/api/studio/film/jobs/:id', need, async (req, res) => {
    const found = await db.query('SELECT * FROM studio_film_jobs WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    const job = found.rows[0];
    if (!job) return json(res, 404, { error: 'Kazi haipatikani.' });
    if (!job.worker_job_id) return res.json({ jobId: job.id, status: job.status, billingStatus: job.billing_status });
    try {
      const config = workerConfig(env);
      if (!config) return json(res, 503, { error: 'Muunganisho wa Film Worker haupo.' });
      const manifest = await workerFetch(config, '/jobs/' + encodeURIComponent(job.worker_job_id) + '?ownerId=' + encodeURIComponent(String(req.user.id)));
      const status = String(manifest.status || 'working');
      if (status === 'completed' && job.status !== 'completed') {
        await db.query("UPDATE studio_film_jobs SET status='completed',updated_at=$1 WHERE id=$2", [Date.now(), job.id]);
      } else if (['failed', 'failed_to_start', 'cancelled'].includes(status) && job.billing_status === 'charged') {
        try {
          await creditCashWallet(req.user.id, number(job.charge_tzs), 'studio-film-refund:' + job.id, 'Refund ya filamu iliyoshindwa ' + job.id);
          await db.query("UPDATE studio_film_jobs SET billing_status='refunded',status='failed',updated_at=$1 WHERE id=$2", [Date.now(), job.id]);
        } catch (error) {
          console.error('Studio film refund FAILED:', job.id, error.message);
          await db.query("UPDATE studio_film_jobs SET status='refund_review',updated_at=$1 WHERE id=$2", [Date.now(), job.id]);
        }
      } else if (job.status !== status && job.status !== 'completed') {
        await db.query('UPDATE studio_film_jobs SET status=$1,updated_at=$2 WHERE id=$3', [status, Date.now(), job.id]);
      }
      return res.json({
        jobId: job.id, status: manifest.status, progressPercent: manifest.progressPercent || 0,
        totalScenes: manifest.totalScenes || job.scene_count,
        completedScenes: manifest.completedScenes || 0,
        title: manifest.title || job.title, error: manifest.error || null,
        output: manifest.status === 'completed' ? manifest.output : null,
        billingStatus: ['failed', 'failed_to_start', 'cancelled'].includes(status) ? 'refunded' : job.billing_status,
      });
    } catch (error) { return json(res, error.status || 502, { error: 'Imeshindikana kupata maendeleo ya filamu kwa sasa.' }); }
  });

  app.get('/api/studio/film/jobs/:id/download', need, async (req, res) => {
    const found = await db.query("SELECT * FROM studio_film_jobs WHERE id=$1 AND user_id=$2 AND status='completed'", [req.params.id, req.user.id]);
    const job = found.rows[0];
    if (!job?.worker_job_id) return json(res, 404, { error: 'Filamu bado haijakamilika.' });
    try {
      const config = workerConfig(env);
      if (!config) return json(res, 503, { error: 'Film Worker haijaunganishwa.' });
      const result = await workerFetch(config, '/jobs/' + encodeURIComponent(job.worker_job_id) + '/download?ownerId=' + encodeURIComponent(String(req.user.id)));
      if (result.localFile) return res.json({ url: '/api/studio/film/jobs/' + encodeURIComponent(job.id) + '/file', expiresIn: result.expiresIn || 600 });
      return res.json({ url: result.url, expiresIn: result.expiresIn || 600 });
    } catch (error) { return json(res, error.status || 502, { error: 'Imeshindikana kuandaa kiungo cha kupakua filamu.' }); }
  });

  app.post('/api/internal/film-job-update', async (req, res) => {
    if (!env.MLIMANI_INTERNAL_TOKEN || req.headers.authorization !== 'Bearer ' + env.MLIMANI_INTERNAL_TOKEN) return json(res, 403, { error: 'Hapana.' });
    const appJobId = String(req.body?.appJobId || ''), status = String(req.body?.status || '');
    const found = await db.query('SELECT * FROM studio_film_jobs WHERE id=$1', [appJobId]);
    const job = found.rows[0];
    if (!job) return json(res, 404, { error: 'Kazi haipatikani.' });
    if (status === 'completed') {
      await db.query("UPDATE studio_film_jobs SET status='completed',updated_at=$1 WHERE id=$2", [Date.now(), appJobId]);
      return res.json({ ok: 1 });
    }
    if (status === 'failed' && job.billing_status === 'charged') {
      try {
        await creditCashWallet(job.user_id, number(job.charge_tzs), 'studio-film-refund:' + job.id, 'Refund ya filamu iliyoshindwa ' + job.id);
        await db.query("UPDATE studio_film_jobs SET billing_status='refunded',status='failed',updated_at=$1 WHERE id=$2", [Date.now(), appJobId]);
      } catch (error) {
        console.error('Studio film callback refund FAILED:', job.id, error.message);
        await db.query("UPDATE studio_film_jobs SET status='refund_review',updated_at=$1 WHERE id=$2", [Date.now(), appJobId]);
        return json(res, 500, { error: 'Refund inahitaji ukaguzi wa Admin.' });
      }
    }
    return res.json({ ok: 1 });
  });

  app.get('/api/studio/film/jobs/:id/file', need, async (req, res) => {
    const found = await db.query("SELECT * FROM studio_film_jobs WHERE id=$1 AND user_id=$2 AND status='completed'", [req.params.id, req.user.id]);
    const job = found.rows[0];
    if (!job?.worker_job_id) return json(res, 404, { error: 'Filamu bado haijakamilika.' });
    try {
      const config = workerConfig(env);
      if (!config) return json(res, 503, { error: 'Film Worker haijaunganishwa.' });
      const response = await fetch(config.base + '/jobs/' + encodeURIComponent(job.worker_job_id) + '/file?ownerId=' + encodeURIComponent(String(req.user.id)), {
        headers: { Authorization: 'Bearer ' + config.token }, signal: AbortSignal.timeout(30 * 60 * 1000),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        return json(res, response.status, { error: body.error || 'Imeshindikana kupakua filamu.' });
      }
      if (!response.body) return json(res, 502, { error: 'Video haikurudishwa na Film Worker.' });
      res.set('Content-Type', response.headers.get('content-type') || 'video/mp4');
      res.set('Content-Disposition', 'attachment; filename="mlimani-film.mp4"');
      const contentLength = response.headers.get('content-length');
      if (contentLength) res.set('Content-Length', contentLength);
      await pipeline(Readable.fromWeb(response.body), res);
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      return json(res, error.status || 502, { error: 'Imeshindikana kupakua filamu kwa sasa.' });
    }
  });
}
