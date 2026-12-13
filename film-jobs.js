import { cashWalletBalance, consumeWalletCredits, creditCashWallet } from './wallet-postgres.js';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const json = (res, status, body) => res.status(status).json(body);
const priceForSecond = db => Number(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='studio_film_second_tzs'").get()?.customer_price || 0);

export function calculateFilmCharge(totalSeconds, pricePerSecond) {
  const seconds = Number(totalSeconds);
  const rate = Number(pricePerSecond);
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
    headers: { Authorization: 'Bearer ' + config.token, ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Huduma ya Film Worker haipatikani.'), { status: response.status });
  return data;
}

export function registerFilmJobRoutes(app, { db, pool, need, env }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_film_jobs (
      id TEXT PRIMARY KEY,
      worker_job_id TEXT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      total_duration_seconds INTEGER NOT NULL,
      scene_count INTEGER NOT NULL,
      charge_tzs REAL NOT NULL DEFAULT 0,
      billing_status TEXT NOT NULL DEFAULT 'pending',
      status TEXT NOT NULL DEFAULT 'submitting',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_film_jobs_user_created ON studio_film_jobs(user_id, created_at DESC);
  `);

  app.get('/api/studio/film/estimate', need, async (req, res) => {
    const totalSeconds = Math.round(Number(req.query.durationSeconds));
    if (!Number.isInteger(totalSeconds) || totalSeconds < 60 || totalSeconds > 1800) {
      return json(res, 400, { error: 'Muda wa filamu uwe kati ya dakika 1 na 30.' });
    }
    const secondRateTzs = priceForSecond(db);
    const estimatedChargeTzs = calculateFilmCharge(totalSeconds, secondRateTzs);
    const walletBalanceTzs = await cashWalletBalance(pool, req.user.id);
    const config = workerConfig(env);
    const shortfallTzs = Math.max(0, estimatedChargeTzs - walletBalanceTzs);
    return res.json({
      enabled: Boolean(config && secondRateTzs > 0 && shortfallTzs === 0),
      canStart: Boolean(config && secondRateTzs > 0 && shortfallTzs === 0),
      workerConfigured: Boolean(config),
      priceConfigured: secondRateTzs > 0,
      totalSeconds, requiredTokens: totalSeconds, tokenDefinition: 'Token 1 = sekunde 1 ya video iliyopangwa',
      customerPricePerSecondTzs: secondRateTzs,
      estimatedChargeTzs, walletBalanceTzs, shortfallTzs, paymentRequiredBeforeGeneration: true, maxScenes: 360,
      note: !config ? 'Uzalishaji bado haujaunganishwa na Film Worker. Hakuna tokeni zilizotumika wala malipo yaliyofanyika.' : secondRateTzs <= 0 ? 'Bei ya filamu kwa sekunde bado haijaidhinishwa na Admin. Hakuna tokeni zilizotumika wala malipo yaliyofanyika.' : shortfallTzs > 0 ? 'Salio halitoshi. Ongeza salio la Wallet na subiri Admin athibitishe malipo kabla ya kuanza kutengeneza video.' : ''
    });
  });

  app.post('/api/studio/film/jobs', need, async (req, res) => {
    const config = workerConfig(env);
    if (!config) return json(res, 503, { error: 'Film Worker haijaunganishwa. Hakuna malipo yaliyofanyika.' });
    const title = String(req.body?.title || 'Mlimani Film').trim().slice(0, 120);
    const language = ['sw', 'en', 'sw-en'].includes(String(req.body?.language || 'sw')) ? String(req.body?.language || 'sw') : 'sw';
    const scenes = req.body?.scenes;
    if (!Array.isArray(scenes) || scenes.length < 1 || scenes.length > 360) {
      return json(res, 400, { error: 'Filamu inahitaji scenes 1 hadi 360.' });
    }
    const referenceImage = req.body?.referenceImage == null ? '' : String(req.body.referenceImage);
    if (referenceImage && (referenceImage.length > 7 * 1024 * 1024 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(referenceImage))) {
      return json(res, 400, { error: 'Picha ya rejea si sahihi au imezidi MB 5.' });
    }
    const normalized = [];
    let totalSeconds = 0;
    for (let i = 0; i < scenes.length; i++) {
      const prompt = String(scenes[i]?.prompt || '').trim();
      const duration = Number(scenes[i]?.duration || 15);
      const aspectRatio = ['9:16', '16:9', '1:1'].includes(scenes[i]?.aspectRatio) ? scenes[i].aspectRatio : '16:9';
      if (prompt.length < 3 || prompt.length > 8000 || ![5, 10, 15].includes(duration)) {
        return json(res, 400, { error: 'Scene ' + (i + 1) + ' ina maelezo (herufi 3 hadi 8,000) au muda usioruhusiwa.' });
      }
      normalized.push({ prompt, duration, aspectRatio });
      totalSeconds += duration;
    }
    if (totalSeconds < 60 || totalSeconds > 1800) return json(res, 400, { error: 'Jumla ya muda wa scenes iwe kati ya dakika 1 na 30.' });
    const secondRateTzs = priceForSecond(db);
    if (!Number.isFinite(secondRateTzs) || secondRateTzs <= 0) {
      return json(res, 503, { error: 'Bei ya filamu kwa sekunde bado haijaidhinishwa na Admin. Hakuna salio lililokatwa.' });
    }
    const chargeTzs = calculateFilmCharge(totalSeconds, secondRateTzs);
    if (await cashWalletBalance(pool, req.user.id) < chargeTzs) {
      return json(res, 402, { error: 'Salio la Wallet halitoshi. Unahitaji TZS ' + chargeTzs.toLocaleString('en-US') + ' kwa filamu hii.' });
    }

    const id = randomUUID();
    const now = Date.now();
    db.prepare(`INSERT INTO studio_film_jobs
      (id,user_id,title,total_duration_seconds,scene_count,charge_tzs,billing_status,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'pending','submitting',?,?)`)
      .run(id, req.user.id, title, totalSeconds, normalized.length, chargeTzs, now, now);

    try {
      await consumeWalletCredits(pool, req.user.id, 'cash', chargeTzs, 'Mlimani Studio Film reservation ' + id);
      db.prepare("UPDATE studio_film_jobs SET billing_status='charged',updated_at=? WHERE id=?").run(Date.now(), id);
      const submitOptions = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerId: String(req.user.id), externalJobId: id, title, language, scenes: normalized, ...(referenceImage ? { referenceImage } : {}) })
      };
      const reconcilePath = '/jobs/external/' + encodeURIComponent(id) + '?ownerId=' + encodeURIComponent(String(req.user.id));
      let created;
      try {
        created = await workerFetch(config, '/jobs', submitOptions);
      } catch (submitError) {
        // A network/5xx response can be lost after the private worker has accepted the job.
        // Reconcile by AINEW's stable external job ID before deciding whether to refund.
        if (submitError.status && submitError.status < 500) throw submitError;
        try {
          created = await workerFetch(config, reconcilePath);
        } catch (lookupError) {
          if (lookupError.status === 404) throw submitError;
          db.prepare("UPDATE studio_film_jobs SET status='refund_review',updated_at=? WHERE id=?").run(Date.now(), id);
          return res.status(202).json({
            jobId: id, status: 'refund_review', billingStatus: 'inakaguliwa',
            error: 'Tumetuma ombi lakini bado hatujathibitisha kama Film Worker amelipokea. Usianzishe malipo mengine; Admin anakagua hali ya kazi.',
            chargedTzs: chargeTzs
          });
        }
      }
      if (!created.jobId) {
        try {
          created = await workerFetch(config, reconcilePath);
        } catch (lookupError) {
          if (lookupError.status === 404) throw new Error('Film Worker haikurudisha namba ya kazi.');
          db.prepare("UPDATE studio_film_jobs SET status='refund_review',updated_at=? WHERE id=?").run(Date.now(), id);
          return res.status(202).json({
            jobId: id, status: 'refund_review', billingStatus: 'inakaguliwa',
            error: 'Hali ya kuanzisha kazi haijathibitishwa. Usirudie malipo; Admin anakagua.',
            chargedTzs: chargeTzs
          });
        }
      }
      db.prepare("UPDATE studio_film_jobs SET worker_job_id=?,status=CASE WHEN status IN ('completed','failed','refund_review') THEN status ELSE ? END,updated_at=? WHERE id=?")
        .run(created.jobId, created.status || 'queued', Date.now(), id);
      return res.status(202).json({
        jobId: id, status: created.status || 'queued', totalScenes: normalized.length,
        totalDurationSeconds: totalSeconds, requiredTokens: totalSeconds, tokenDefinition: 'Token 1 = sekunde 1 ya video iliyopangwa',
        chargedTzs: chargeTzs, paymentConfirmedBeforeGeneration: true,
        walletBalanceTzs: await cashWalletBalance(pool, req.user.id)
      });
    } catch (error) {
      try {
        await creditCashWallet(pool, req.user.id, chargeTzs, 'studio-film-refund:' + id, 'Refund ya filamu iliyoshindwa kuanzishwa');
        db.prepare("UPDATE studio_film_jobs SET billing_status='refunded',status='failed_to_start',updated_at=? WHERE id=?").run(Date.now(), id);
      } catch (refundError) {
        console.error('Studio film refund FAILED:', id, refundError.message);
        db.prepare("UPDATE studio_film_jobs SET status='refund_review',updated_at=? WHERE id=?").run(Date.now(), id);
      }
      console.error('Studio film submit:', error.message);
      return json(res, 502, { error: 'Imeshindikana kuanzisha filamu. Ikiwa salio lilikatwa, mfumo umejaribu kulirudisha; wasiliana na Admin ikiwa halijaonekana.' });
    }
  });

  app.get('/api/studio/film/jobs/:id', need, async (req, res) => {
    const job = db.prepare('SELECT * FROM studio_film_jobs WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!job) return json(res, 404, { error: 'Kazi haipatikani.' });
    if (!job.worker_job_id) return res.json({ jobId: job.id, status: job.status, billingStatus: job.billing_status });
    try {
      const config = workerConfig(env);
      if (!config) return json(res, 503, { error: 'Muunganisho wa Film Worker haupo.' });
      const manifest = await workerFetch(config, '/jobs/' + encodeURIComponent(job.worker_job_id) + '?ownerId=' + encodeURIComponent(String(req.user.id)));
      const status = String(manifest.status || 'working');
      if (status === 'completed' && job.status !== 'completed') {
        db.prepare("UPDATE studio_film_jobs SET status='completed',updated_at=? WHERE id=?").run(Date.now(), job.id);
      } else if (['failed', 'failed_to_start', 'cancelled'].includes(status) && job.billing_status === 'charged') {
        try {
          await creditCashWallet(pool, req.user.id, Number(job.charge_tzs), 'studio-film-refund:' + job.id, 'Refund ya filamu iliyoshindwa ' + job.id);
          db.prepare("UPDATE studio_film_jobs SET billing_status='refunded',status='failed',updated_at=? WHERE id=?").run(Date.now(), job.id);
        } catch (error) {
          console.error('Studio film refund FAILED:', job.id, error.message);
          db.prepare("UPDATE studio_film_jobs SET status='refund_review',updated_at=? WHERE id=?").run(Date.now(), job.id);
        }
      } else if (job.status !== status && job.status !== 'completed') {
        db.prepare('UPDATE studio_film_jobs SET status=?,updated_at=? WHERE id=?').run(status, Date.now(), job.id);
      }
      return res.json({
        jobId: job.id, status: manifest.status, progressPercent: manifest.progressPercent || 0,
        totalScenes: manifest.totalScenes || job.scene_count,
        completedScenes: manifest.completedScenes || 0,
        title: manifest.title || job.title, error: status === 'refund_review' ? 'Hali ya RunPod haijathibitishwa. Malipo yanakaguliwa kabla ya refund; usianzishe kazi nyingine.' : status === 'failed' ? 'Uzalishaji haujakamilika. Hali ya salio lako inakaguliwa; angalia Wallet kwa taarifa ya kurejeshwa.' : null,
        output: manifest.status === 'completed' ? manifest.output : null,
        billingStatus: status === 'refund_review' ? 'inakaguliwa' : ['failed', 'failed_to_start', 'cancelled'].includes(status) ? 'refunded' : job.billing_status
      });
    } catch (error) {
      return json(res, error.status || 502, { error: 'Imeshindikana kupata maendeleo ya filamu kwa sasa.' });
    }
  });

  app.get('/api/studio/film/jobs/:id/download', need, async (req, res) => {
    const job = db.prepare("SELECT * FROM studio_film_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job?.worker_job_id) return json(res, 404, { error: 'Filamu bado haijakamilika.' });
    try {
      const config = workerConfig(env);
      const result = await workerFetch(config, '/jobs/' + encodeURIComponent(job.worker_job_id) + '/download?ownerId=' + encodeURIComponent(String(req.user.id)));
      if (result.localFile) return res.json({ url: '/api/studio/film/jobs/' + encodeURIComponent(job.id) + '/file', expiresIn: result.expiresIn || 600 });
      return res.json({ url: result.url, expiresIn: result.expiresIn || 600 });
    } catch (error) {
      return json(res, error.status || 502, { error: 'Imeshindikana kuandaa kiungo cha kupakua filamu.' });
    }
  });


  app.post('/api/internal/film-job-update', async (req, res) => {
    if (!env.MLIMANI_INTERNAL_TOKEN || req.headers.authorization !== 'Bearer ' + env.MLIMANI_INTERNAL_TOKEN) return json(res, 403, { error: 'Hapana.' });
    const appJobId = String(req.body?.appJobId || '');
    const status = String(req.body?.status || '');
    const job = db.prepare('SELECT * FROM studio_film_jobs WHERE id=?').get(appJobId);
    if (!job) return json(res, 404, { error: 'Kazi haipatikani.' });
    if (status === 'completed') {
      db.prepare("UPDATE studio_film_jobs SET status='completed',updated_at=? WHERE id=?").run(Date.now(), appJobId);
      return res.json({ ok: 1 });
    }
    if (status === 'failed' && job.billing_status === 'charged') {
      try {
        await creditCashWallet(pool, job.user_id, Number(job.charge_tzs), 'studio-film-refund:' + job.id, 'Refund ya filamu iliyoshindwa ' + job.id);
        db.prepare("UPDATE studio_film_jobs SET billing_status='refunded',status='failed',updated_at=? WHERE id=?").run(Date.now(), appJobId);
      } catch (error) {
        console.error('Studio film callback refund FAILED:', job.id, error.message);
        db.prepare("UPDATE studio_film_jobs SET status='refund_review',updated_at=? WHERE id=?").run(Date.now(), appJobId);
        return json(res, 500, { error: 'Refund inahitaji ukaguzi wa Admin.' });
      }
    }
    return res.json({ ok: 1 });
  });

  app.get('/api/studio/film/jobs/:id/file', need, async (req, res) => {
    const job = db.prepare("SELECT * FROM studio_film_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job?.worker_job_id) return json(res, 404, { error: 'Filamu bado haijakamilika.' });
    try {
      const config = workerConfig(env);
      if (!config) return json(res, 503, { error: 'Film Worker haijaunganishwa.' });
      const response = await fetch(config.base + '/jobs/' + encodeURIComponent(job.worker_job_id) + '/file?ownerId=' + encodeURIComponent(String(req.user.id)), {
        headers: { Authorization: 'Bearer ' + config.token }, signal: AbortSignal.timeout(30 * 60 * 1000)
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
      return;
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      return json(res, error.status || 502, { error: 'Imeshindikana kupakua filamu kwa sasa.' });
    }
  });
}
