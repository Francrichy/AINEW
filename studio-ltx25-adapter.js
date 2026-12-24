import { cashWalletBalance, consumeWalletCredits, creditCashWallet } from './wallet-postgres.js';
import { randomInt, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { readFile } from 'node:fs/promises';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { cloudRunLtx25Config, runLtx25CloudJob, getLtx25CloudOperation, verifyLtx25Callback } from './ltx25-cloud-run.js';

const PRICE_KEYS = { '720p': 'studio_ltx25_720p_second_tzs', '1080p': 'studio_ltx25_1080p_second_tzs' };
const ALLOWED_DURATIONS = new Set([6, 8, 10]);
const ALLOWED_RATIOS = new Set(['16:9', '9:16', '1:1']);
const AVATAR_FILES = { ngina: 'ngina-full.jpg', ethan: 'ethan-full.jpg' };

export function validateLtx25Request(body = {}) {
  const prompt = String(body.prompt || '').trim();
  if (!prompt || prompt.length > 4000) throw Object.assign(new Error('Andika maelezo ya video (herufi 1 hadi 4,000).'), { status: 400 });
  const durationSeconds = Number(body.durationSeconds ?? body.duration_seconds ?? 6);
  if (!Number.isInteger(durationSeconds) || !ALLOWED_DURATIONS.has(durationSeconds)) {
    throw Object.assign(new Error('Kwa majaribio ya sasa chagua sekunde 6, 8 au 10.'), { status: 400 });
  }
  const aspectRatio = ALLOWED_RATIOS.has(body.aspectRatio || body.aspect_ratio) ? (body.aspectRatio || body.aspect_ratio) : '16:9';
  const seed = body.seed === undefined ? randomInt(0, 2147483648) : Number(body.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647) throw Object.assign(new Error('Seed si sahihi.'), { status: 400 });
  const resolution = body.resolution === undefined ? '720p' : String(body.resolution);
  if (!['720p', '1080p'].includes(resolution)) throw Object.assign(new Error('Chagua 720p au 1080p.'), { status: 400 });
  const avatar = body.avatar === undefined || body.avatar === '' ? null : String(body.avatar);
  if (avatar && !Object.hasOwn(AVATAR_FILES, avatar)) throw Object.assign(new Error('Chagua Ngina au Ethan, au pakia picha yako.'), { status: 400 });
  const imageDataUrl = body.imageDataUrl === undefined || body.imageDataUrl === '' ? null : body.imageDataUrl;
  if (avatar && imageDataUrl) throw Object.assign(new Error('Chagua avatar au pakia picha yako; usichague vyote kwa pamoja.'), { status: 400 });
  if (imageDataUrl !== null) {
    if (typeof imageDataUrl !== 'string' || imageDataUrl.length > 7_000_000) throw Object.assign(new Error('Picha imezidi ukubwa unaoruhusiwa wa MB 5.'), { status: 413 });
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl)) throw Object.assign(new Error('Pakia picha ya JPEG, PNG au WebP.'), { status: 400 });
  }
  return { prompt, durationSeconds, aspectRatio, resolution, seed, quality: 'standard', avatar, imageDataUrl };
}

export function calculateLtx25Charge(durationSeconds, pricePerSecond) {
  const seconds = Number(durationSeconds), rate = Number(pricePerSecond);
  if (!Number.isInteger(seconds) || seconds < 1 || !Number.isFinite(rate) || rate < 0) throw new Error('Muda au bei ya LTX si sahihi.');
  return Math.round(seconds * rate);
}

async function createConditioningImage({ input, userId, jobId, studioS3, bucket }) {
  if (!input.avatar && !input.imageDataUrl) return null;
  let body, contentType, extension;
  if (input.avatar) {
    const fileName = AVATAR_FILES[input.avatar];
    body = await readFile(new URL('./public/pichaa/avatars/' + fileName, import.meta.url));
    contentType = 'image/jpeg';
    extension = 'jpg';
  } else {
    const match = input.imageDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw Object.assign(new Error('Muundo wa picha si sahihi.'), { status: 400 });
    contentType = match[1];
    body = Buffer.from(match[2], 'base64');
    if (!body.length || body.length > 5 * 1024 * 1024) throw Object.assign(new Error('Picha lazima iwe chini ya MB 5.'), { status: 413 });
    const valid = (contentType === 'image/jpeg' && body.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))
      || (contentType === 'image/png' && body.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])))
      || (contentType === 'image/webp' && body.subarray(0,4).toString() === 'RIFF' && body.subarray(8,12).toString() === 'WEBP');
    if (!valid) throw Object.assign(new Error('Faili si picha halali ya JPEG, PNG au WebP.'), { status: 400 });
    extension = contentType.split('/')[1].replace('jpeg','jpg');
  }
  const key = 'studio/ltx25-input/' + String(userId) + '/' + jobId + '/' + randomUUID() + '.' + extension;
  await studioS3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
  try {
    const url = await getSignedUrl(studioS3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: 3600 });
    return { image_url: url, image_object_key: key };
  } catch (error) {
    await studioS3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
    throw error;
  }
}

export function registerStudioLtx25Routes(app, { db, pool, need, env, studioS3, R2_BUCKET }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_ltx25_jobs (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      runpod_job_id TEXT,
      cloud_run_operation TEXT,
      prompt TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      aspect_ratio TEXT NOT NULL,
      seed INTEGER NOT NULL,
      charge_tzs REAL NOT NULL,
      billing_status TEXT NOT NULL DEFAULT 'pending',
      status TEXT NOT NULL DEFAULT 'submitting',
      storage_key TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_ltx25_jobs_user_created ON studio_ltx25_jobs(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS studio_ltx25_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_ltx25_feedback_user_created ON studio_ltx25_feedback(user_id, created_at DESC);
  `);

  try { db.exec('ALTER TABLE studio_ltx25_jobs ADD COLUMN cloud_run_operation TEXT'); } catch {}

  const pricePerSecond = resolution => Number(db.prepare('SELECT customer_price FROM admin_pricing WHERE config_key=?').get(PRICE_KEYS[resolution])?.customer_price || 0);
  const failAndRefund = async (job, reason) => {
    if (job.billing_status === 'charged') {
      await creditCashWallet(pool, job.user_id, Number(job.charge_tzs), 'studio-ltx25-refund:' + job.id, 'Refund ya LTX-2.5 iliyoshindwa ' + job.id);
    }
    db.prepare("UPDATE studio_ltx25_jobs SET status='failed',billing_status=CASE WHEN billing_status='charged' THEN 'refunded' ELSE billing_status END,error=?,updated_at=? WHERE id=?")
      .run(String(reason || 'LTX generation failed').slice(0, 500), Date.now(), job.id);
  };

  app.post('/api/studio/ltx25/internal/callback', async (req, res) => {
    const config = cloudRunLtx25Config(env);
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    if (!config || !verifyLtx25Callback(config, rawBody, req.get('x-ltx-timestamp'), req.get('x-ltx-signature'))) {
      return res.status(401).json({ error: 'Callback ya LTX haijathibitishwa.' });
    }
    const event = req.body || {};
    if (typeof event.job_id !== 'string' || !['generating', 'completed', 'failed'].includes(event.phase)) {
      return res.status(400).json({ error: 'Callback ya LTX haina taarifa sahihi.' });
    }
    const job = db.prepare('SELECT * FROM studio_ltx25_jobs WHERE id=?').get(event.job_id);
    if (!job) return res.status(404).json({ error: 'Kazi ya LTX haijapatikana.' });
    if (job.status === 'completed' || job.status === 'failed') return res.json({ accepted: true, duplicate: true });
    if (event.phase === 'generating') {
      db.prepare("UPDATE studio_ltx25_jobs SET status='generating',updated_at=? WHERE id=? AND status NOT IN ('completed','failed','refund_review')")
        .run(Date.now(), job.id);
      return res.json({ accepted: true });
    }
    if (event.phase === 'completed') {
      const result = event.result || {};
      const output = result.output || {};
      const expectedKey = 'studio/ltx25/' + String(job.user_id) + '/' + job.id + '.mp4';
      if (result.status !== 'completed' || result.job_id !== job.id || output.storage_key !== expectedKey) {
        await failAndRefund(job, 'Matokeo ya Cloud Run LTX hayalingani na akaunti au kazi iliyoombwa.');
        return res.status(400).json({ error: 'Matokeo ya LTX hayakupita ukaguzi wa usalama.' });
      }
      db.prepare("UPDATE studio_ltx25_jobs SET status='completed',billing_status='captured',storage_key=?,error=NULL,updated_at=? WHERE id=?")
        .run(expectedKey, Date.now(), job.id);
      return res.json({ accepted: true });
    }
    const detail = String(event.result?.message || event.result?.error || event.result?.code || 'Cloud Run LTX job imeshindwa.').slice(0, 500);
    await failAndRefund(job, detail);
    return res.json({ accepted: true });
  });

  app.get('/api/studio/ltx25/estimate', need, async (req, res) => {
    try {
      const input = validateLtx25Request({ prompt: req.query.prompt || 'estimate', durationSeconds: req.query.durationSeconds, aspectRatio: req.query.aspectRatio, resolution: req.query.resolution });
      const rate = pricePerSecond(input.resolution);
      const charge = calculateLtx25Charge(input.durationSeconds, rate);
      const balance = await cashWalletBalance(pool, req.user.id);
      const configured = Boolean(cloudRunLtx25Config(env) && studioS3 && R2_BUCKET);
      res.set('Cache-Control', 'no-store');
      res.json({
        provider: 'LTX-2.5',
        durationSeconds: input.durationSeconds,
        quality: 'standard',
        resolution: input.resolution,
        aspectRatio: input.aspectRatio,
        customerPricePerSecondTzs: rate,
        estimatedChargeTzs: charge,
        walletBalanceTzs: balance,
        shortfallTzs: Math.max(0, charge - balance),
        endpointConfigured: configured,
        priceConfigured: rate > 0,
        enabled: Boolean(configured && rate > 0 && charge > 0 && balance >= charge),
        note: !configured ? 'LTX-2.5 bado haijawezeshwa kwa wateja.' : rate <= 0 ? 'Bei ya LTX-2.5 haijaidhinishwa na Admin.' : balance < charge ? 'Salio la Wallet halitoshi.' : ''
      });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.post('/api/studio/ltx25/jobs', need, async (req, res) => {
    const config = cloudRunLtx25Config(env);
    if (!config || !studioS3 || !R2_BUCKET) return res.status(503).json({ error: 'Huduma ya video haijaunganishwa kikamilifu. Hakuna malipo yaliyofanyika.' });
    let input, charge;
    try {
      input = validateLtx25Request(req.body || {});
      const rate = pricePerSecond(input.resolution);
      charge = calculateLtx25Charge(input.durationSeconds, rate);
      if (rate <= 0 || charge <= 0) throw Object.assign(new Error('Bei ya LTX-2.5 haijaidhinishwa na Admin.'), { status: 503 });
      if (Number(req.body?.expectedChargeTzs) !== charge) throw Object.assign(new Error('Bei imebadilika. Kagua makadirio mapya kabla ya kuendelea.'), { status: 409 });
      if (await cashWalletBalance(pool, req.user.id) < charge) throw Object.assign(new Error('Salio la Wallet halitoshi.'), { status: 402 });
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.message });
    }

    const id = randomUUID(), now = Date.now();
    db.prepare(`INSERT INTO studio_ltx25_jobs
      (id,user_id,prompt,duration_seconds,aspect_ratio,seed,charge_tzs,billing_status,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'pending','submitting',?,?)`)
      .run(id, req.user.id, input.prompt, input.durationSeconds, input.aspectRatio, input.seed, charge, now, now);

    try {
      const conditioningImage = await createConditioningImage({ input, userId: req.user.id, jobId: id, studioS3, bucket: R2_BUCKET });
      await consumeWalletCredits(pool, req.user.id, 'cash', charge, 'Mlimani Studio LTX-2.5 reservation ' + id);
      db.prepare("UPDATE studio_ltx25_jobs SET billing_status='charged',updated_at=? WHERE id=?").run(Date.now(), id);
      const payload = {
        prompt: input.prompt,
        duration_seconds: input.durationSeconds,
        aspect_ratio: input.aspectRatio,
        resolution: input.resolution,
        quality: input.quality,
        seed: input.seed,
        owner_id: String(req.user.id),
        job_id: id,
        ...(conditioningImage || {})
      };
      const submitted = await runLtx25CloudJob(config, payload);
      db.prepare("UPDATE studio_ltx25_jobs SET cloud_run_operation=?,status='preparing',updated_at=? WHERE id=?")
        .run(String(submitted.name), Date.now(), id);
      return res.status(202).json({
        jobId: id,
        status: 'preparing',
        customerStatus: 'Video inatayarishwa',
        durationSeconds: input.durationSeconds,
        resolution: input.resolution,
        chargedTzs: charge,
        walletBalanceTzs: await cashWalletBalance(pool, req.user.id)
      });
    } catch (error) {
      try {
        const job = db.prepare('SELECT * FROM studio_ltx25_jobs WHERE id=? AND user_id=?').get(id, req.user.id);
        if (job?.billing_status === 'charged' && Number(error.status) >= 400 && Number(error.status) < 500) {
          // A definitive Cloud Run 4xx means the job execution was rejected.
          await failAndRefund(job, 'Cloud Run imekataa ombi: ' + error.message);
          return res.status(error.status).json({ error: 'Imeshindikana kuanza video. Salio limerudishwa ikiwa lilikuwa limekatwa.' });
        }
        if (job?.billing_status === 'charged') {
          // Network/5xx/ambiguous responses may mean Cloud Run accepted the execution.
          // Do not refund automatically and risk a free render; flag for reconciliation.
          db.prepare("UPDATE studio_ltx25_jobs SET status='refund_review',error=?,updated_at=? WHERE id=?")
            .run('Hali ya kuwasilisha Cloud Run haijathibitishwa. Usirudie ombi; linahitaji ukaguzi wa Admin.', Date.now(), id);
          return res.status(202).json({
            jobId: id,
            status: 'refund_review',
            customerStatus: 'Ombi linakaguliwa',
            message: 'Usirudie ombi hili kwa sasa. Mfumo unakagua hali ya kazi na salio.'
          });
        }
        if (job) {
          db.prepare("UPDATE studio_ltx25_jobs SET status='failed',error=?,updated_at=? WHERE id=?")
            .run('Ombi halikukatwa kwenye Wallet: ' + error.message, Date.now(), id);
        }
      } catch (reviewError) {
        console.error('LTX-2.5 submit reconciliation failed:', id, reviewError.message);
        try {
          db.prepare("UPDATE studio_ltx25_jobs SET status='refund_review',error=?,updated_at=? WHERE id=?")
            .run('Hali ya malipo inahitaji ukaguzi wa Admin.', Date.now(), id);
        } catch {}
      }
      return res.status(error.status || 502).json({ error: 'Imeshindikana kuanzisha video ya LTX-2.5. Hakuna ombi jipya lililoanzishwa.' });
    }
  });

  app.get('/api/studio/ltx25/jobs/:id', need, async (req, res) => {
    let job = db.prepare('SELECT * FROM studio_ltx25_jobs WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!job) return res.status(404).json({ error: 'Video haijapatikana.' });
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'refund_review') {
      return res.json({
        jobId: job.id,
        status: job.status,
        customerStatus: job.status === 'completed' ? 'Imekamilika' : job.status === 'refund_review' ? 'Ombi linakaguliwa' : 'Imeshindwa',
        error: job.status === 'failed' ? 'Video imeshindwa kutengenezwa. Salio limerudishwa ikiwa lilikuwa limekatwa.' : job.status === 'refund_review' ? 'Ombi linakaguliwa na timu yetu. Tafadhali usirudie ombi hili kwa sasa.' : null
      });
    }
    const config = cloudRunLtx25Config(env);
    const operationName = job.cloud_run_operation;
    if (!config || !operationName) return res.status(503).json({ error: 'Muunganisho wa LTX-2.5 haupatikani.' });
    try {
      const remote = await getLtx25CloudOperation(config, operationName);
      if (remote.done && remote.error) {
        db.prepare("UPDATE studio_ltx25_jobs SET status='refund_review',error=?,updated_at=? WHERE id=? AND status NOT IN ('completed','failed')")
          .run('Cloud Run execution imeshindwa kabla callback ya mwisho haijathibitishwa: ' + String(remote.error.message || 'unknown error').slice(0, 350), Date.now(), job.id);
        job = db.prepare('SELECT * FROM studio_ltx25_jobs WHERE id=?').get(job.id);
        return res.json({ jobId: job.id, status: job.status, customerStatus: 'Ombi linakaguliwa', error: 'Video imeshindwa kutengenezwa. Salio limerudishwa ikiwa lilikuwa limekatwa.', billingStatus: job.billing_status });
      }
      if (remote.done && job.status !== 'completed' && job.status !== 'failed') {
        db.prepare("UPDATE studio_ltx25_jobs SET status='refund_review',error=?,updated_at=? WHERE id=?")
          .run('Cloud Run execution imekamilika lakini callback ya matokeo haijafika. Inahitaji ukaguzi wa Admin.', Date.now(), job.id);
        return res.json({ jobId: job.id, status: 'refund_review', customerStatus: 'Ombi linakaguliwa' });
      }
      const current = db.prepare('SELECT * FROM studio_ltx25_jobs WHERE id=?').get(job.id);
      return res.json({
        jobId: job.id,
        status: current.status,
        customerStatus: current.status === 'generating' ? 'Video inatengenezwa' : 'Video inatayarishwa'
      });
    } catch (error) {
      return res.status(error.status || 502).json({ error: 'Imeshindikana kupata hali ya video kwa sasa.' });
    }
  });

  app.post('/api/studio/ltx25/jobs/:id/feedback', need, (req, res) => {
    const job = db.prepare("SELECT id FROM studio_ltx25_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job) return res.status(404).json({ error: 'Video iliyokamilika haijapatikana.' });
    const category = String(req.body?.category || '').trim();
    const allowed = new Set(['wrong_subject','wrong_action','camera_framing','audio_dialogue','visual_quality','other']);
    if (!allowed.has(category)) return res.status(400).json({ error: 'Chagua aina sahihi ya mrejesho.' });
    const comment = String(req.body?.comment || '').trim().slice(0, 500);
    try {
      db.prepare('INSERT INTO studio_ltx25_feedback(job_id,user_id,category,comment,created_at) VALUES(?,?,?,?,?)')
        .run(job.id, req.user.id, category, comment, Date.now());
      return res.status(201).json({ saved: true, message: 'Asante! Mrejesho wako utatusaidia kuboresha matokeo ya video.' });
    } catch (error) {
      if (String(error.message || '').includes('UNIQUE')) return res.status(409).json({ error: 'Tayari umetuma mrejesho kwa video hii.' });
      console.error('LTX feedback save failed:', error.message);
      return res.status(500).json({ error: 'Imeshindikana kuhifadhi mrejesho kwa sasa.' });
    }
  });

  app.get('/api/studio/ltx25/jobs/:id/file', need, async (req, res) => {
    const job = db.prepare("SELECT * FROM studio_ltx25_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job?.storage_key) return res.status(404).json({ error: 'Video bado haijakamilika.' });
    const expectedKey = 'studio/ltx25/' + String(req.user.id) + '/' + job.id + '.mp4';
    if (job.storage_key !== expectedKey) return res.status(403).json({ error: 'Huna ruhusa ya kufungua video hii.' });
    if (!studioS3 || !R2_BUCKET) return res.status(503).json({ error: 'Huduma ya video haipatikani kwa sasa.' });
    try {
      const object = await studioS3.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: expectedKey }));
      res.set('Content-Type', 'video/mp4');
      res.set('Content-Disposition', 'inline; filename="mlimani-ltx25-video.mp4"');
      res.set('Cache-Control', 'private, no-store');
      if (object.ContentLength) res.set('Content-Length', String(object.ContentLength));
      if (object.Body && typeof object.Body.pipe === 'function') return object.Body.pipe(res);
      if (object.Body && typeof object.Body.transformToByteArray === 'function') {
        const bytes = await object.Body.transformToByteArray();
        return res.end(Buffer.from(bytes));
      }
      return res.status(502).end();
    } catch {
      if (!res.headersSent) return res.status(502).json({ error: 'Imeshindikana kufungua video kwa sasa.' });
      return res.end();
    }
  });

  app.get('/api/studio/ltx25/jobs/:id/download', need, async (req, res) => {
    const job = db.prepare("SELECT * FROM studio_ltx25_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job?.storage_key) return res.status(404).json({ error: 'Video bado haijakamilika.' });
    const expectedKey = 'studio/ltx25/' + String(req.user.id) + '/' + job.id + '.mp4';
    if (job.storage_key !== expectedKey) {
      return res.status(403).json({ error: 'Huna ruhusa ya kufungua video hii.' });
    }
    if (!studioS3 || !R2_BUCKET) return res.status(503).json({ error: 'Cloudflare R2 haijaunganishwa kwenye Mlimani.' });
    try {
      const url = await getSignedUrl(studioS3, new GetObjectCommand({ Bucket: R2_BUCKET, Key: job.storage_key }), { expiresIn: 3600 });
      return res.json({ url, expiresIn: 3600 });
    } catch {
      return res.status(502).json({ error: 'Imeshindikana kuandaa kiungo cha kupakua video.' });
    }
  });
}
