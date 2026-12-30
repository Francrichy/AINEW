import { cashWalletBalance, consumeWalletCredits, creditCashWallet, walletAvailable, adjustWalletBalance } from './wallet-postgres.js';
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { readFile } from 'node:fs/promises';

const AVATAR_FILES = { ngina: 'ngina-full.jpg', ethan: 'ethan-full.jpg' };

const PIKA_API = 'https://api.dev.pika.art';
const MODEL_PATH = '/v1/media/pika/pika-h3-flex';
const RESOLUTION_USD_PER_SECOND = Object.freeze({ '480p': 0.01, '768p': 0.02, '1080p': 0.035, '2k': 0.04, '4k': 0.08 });
const CUSTOMER_PRICE_KEYS = Object.freeze({ '480p': 'studio_pika_480p_second_tzs', '768p': 'studio_pika_768p_second_tzs', '1080p': 'studio_pika_1080p_second_tzs', '2k': 'studio_pika_2k_second_tzs', '4k': 'studio_pika_4k_second_tzs' });
const CUSTOMER_PRICE_TZS_PER_SECOND = Object.freeze({ '480p': 180, '768p': 360, '1080p': 495, '2k': 300, '4k': 500 });
// Monthly credits: 2K/4K use PAYG TZS/sec × 100 credits per TZS.
const SUBSCRIPTION_CREDITS_PER_SECOND = Object.freeze({ '480p': 80, '768p': 150, '1080p': 200, '2k': 30000, '4k': 50000 });
const SUBSCRIPTION_RESOLUTIONS = Object.freeze({ starter: new Set(['480p']), standard: new Set(['480p','768p']), pro: new Set(['480p','768p','1080p']), enterprise: new Set(['480p','768p','1080p','2k','4k']) });
const ALLOWED_DURATIONS = new Set([5, 10, 15]);
const ALLOWED_RATIOS = new Set(['21:9','16:9','3:2','4:3','5:4','1:1','4:5','3:4','2:3','9:16','9:21']);

export function calculatePikaSubscriptionCredits(durationSeconds, resolution) {
  const seconds = Number(durationSeconds), rate = SUBSCRIPTION_CREDITS_PER_SECOND[resolution];
  if (!Number.isInteger(seconds) || !ALLOWED_DURATIONS.has(seconds) || !Number.isFinite(rate)) throw new Error('Muda au ubora wa video si sahihi kwa credits.');
  return seconds * rate;
}

export function calculatePikaPrice(durationSeconds, resolution, usdTzs, markup = 4, customerPriceOverride = null) {
  const seconds = Number(durationSeconds);
  const rateUsd = RESOLUTION_USD_PER_SECOND[resolution];
  const fx = Number(usdTzs);
  const multiplier = Number(markup);
  if (!Number.isInteger(seconds) || !ALLOWED_DURATIONS.has(seconds) || !rateUsd ||
      !Number.isFinite(fx) || fx <= 0 || !Number.isFinite(multiplier) || multiplier < 1) {
    throw new Error('Muda, ubora au viwango vya bei vya Mlimani Lab 2.0 si sahihi.');
  }
  const providerCostTzs = rateUsd * fx;
  const customerPricePerSecondTzs = Number.isFinite(Number(customerPriceOverride)) && customerPriceOverride !== null
    ? Number(customerPriceOverride)
    : (CUSTOMER_PRICE_TZS_PER_SECOND[resolution] ?? Math.ceil(providerCostTzs * multiplier - 1e-9));
  const videoChargeTzs = customerPricePerSecondTzs * seconds;
  return {
    providerCostUsdPerSecond: rateUsd,
    providerCostTzsPerSecond: providerCostTzs,
    customerPricePerSecondTzs,
    speechChargeTzs: 0,
    videoChargeTzs,
    estimatedChargeTzs: videoChargeTzs
  };
}

export function validatePikaRequest(body = {}) {
  const prompt = String(body.prompt || '').trim();
  if (!prompt || prompt.length > 8000) throw Object.assign(new Error('Andika maelezo ya video (herufi 1 hadi 8,000).'), { status: 400 });
  const durationSeconds = Number(body.durationSeconds ?? body.duration_seconds ?? 5);
  if (!ALLOWED_DURATIONS.has(durationSeconds)) throw Object.assign(new Error('Mlimani Lab 2.0 inahitaji clip ya sekunde 5, 10 au 15.'), { status: 400 });
  const resolution = String(body.resolution || '768p');
  if (!['480p','768p','1080p'].includes(resolution)) throw Object.assign(new Error('Chagua ubora wa 480p, 720p au 1080p.'), { status: 400 });
  const aspectRatio = ALLOWED_RATIOS.has(body.aspectRatio || body.aspect_ratio) ? (body.aspectRatio || body.aspect_ratio) : '16:9';
  const avatar = body.avatar == null || body.avatar === '' ? null : String(body.avatar);
  if (avatar && !Object.hasOwn(AVATAR_FILES, avatar)) throw Object.assign(new Error('Chagua Ngina au Ethan, au pakia picha yako.'), { status: 400 });
  const voice = String(body.voice || 'rehema').toLowerCase();
  if (!['rehema','daudi'].includes(voice)) throw Object.assign(new Error('Chagua sauti ya kike (Rehema) au ya kiume (Daudi).'), { status: 400 });
  const voiceText = String(body.voiceText || '').trim();
  const maxVoiceChars = durationSeconds * 18;
  if (voiceText.length > maxVoiceChars) throw Object.assign(new Error('Mazungumzo ni marefu kwa video hii. Punguza hadi herufi ' + maxVoiceChars + ' ili sauti isikatike.'), { status: 400 });
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(voiceText)) throw Object.assign(new Error('Ondoa alama zisizokubalika kwenye maandishi ya sauti.'), { status: 400 });
  const voiceId = voice;
  const imageDataUrl = body.imageDataUrl == null || body.imageDataUrl === '' ? null : body.imageDataUrl;
  if (avatar && imageDataUrl) throw Object.assign(new Error('Chagua avatar au pakia picha yako; usichague vyote kwa pamoja.'), { status: 400 });
  if (imageDataUrl !== null && (typeof imageDataUrl !== 'string' || imageDataUrl.length > 7_000_000 ||
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl))) {
    throw Object.assign(new Error('Pakia picha halali ya JPEG, PNG au WebP isiyozidi MB 5.'), { status: 400 });
  }
  const pikaPrompt = buildPikaPrompt(prompt, voiceText, voice);
  return { prompt, pikaPrompt, durationSeconds, resolution, aspectRatio, imageDataUrl, avatar, voiceText, voice, voiceId };
}

export function buildPikaPrompt(prompt, voiceText = '', voice = 'rehema') {
  const dialogue = String(voiceText || '').trim();
  if (!dialogue) return String(prompt || '').trim();
  const voiceDirection = String(voice).toLowerCase() === 'daudi'
    ? 'a natural adult Tanzanian man speaking clear, conversational Kiswahili'
    : 'a natural adult Tanzanian woman speaking clear, conversational Kiswahili';
  const combined = String(prompt || '').trim() + '\n\nSpoken dialogue: "' + dialogue + '". The visible character must speak these exact Kiswahili words aloud, not display them as subtitles. Use ' + voiceDirection + '. Generate synchronized native stereo audio and natural mouth movements that match the spoken words. Do not add extra dialogue.';
  if (combined.length > 8000) throw Object.assign(new Error('Punguza maelezo ya video au maneno ya mazungumzo ili prompt isizidi herufi 8,000.'), { status: 400 });
  return combined;
}

function pikaConfig(env) {
  const apiKey = String(env.PIKA_API_KEY || '').trim();
  return apiKey ? { apiKey } : null;
}

async function pikaFetch(config, route, options = {}) {
  const response = await fetch(PIKA_API + route, {
    ...options,
    signal: options.signal || AbortSignal.timeout(45000),
    headers: { 'X-API-Key': config.apiKey, ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.message || data.error?.message || data.error || 'Huduma ya video haipatikani kwa sasa.';
    throw Object.assign(new Error(String(message).slice(0, 500)), { status: response.status, providerCode: data.error?.code || null });
  }
  return data;
}


const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

export function parsePikaUrl(value, { upload = false } = {}) {
  let url;
  try { url = new URL(String(value || '')); } catch { throw new Error('Huduma ya video imerudisha kiungo kisicho sahihi.'); }
  const host = url.hostname.toLowerCase();
  const validHost = upload ? host === 'upload.r2.pika.art' : (host === 'pika.art' || host.endsWith('.pika.art'));
  if (url.protocol !== 'https:' || !validHost || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('Kiungo cha faili hakijatoka kwenye seva salama ya huduma.');
  }
  return url;
}

async function readLimitedVideo(response) {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_VIDEO_BYTES) throw new Error('Video imezidi ukubwa unaoruhusiwa.');
  if (!response.body) throw new Error('Huduma haikurudisha faili la video.');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_VIDEO_BYTES) {
        await reader.cancel();
        throw new Error('Video imezidi ukubwa unaoruhusiwa.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, total);
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw new Error('Faili lililorudishwa si video halali ya MP4.');
  }
  return bytes;
}

async function uploadReferenceImage(config, dataUrl, avatar) {
  if (!dataUrl && !avatar) return null;
  if (avatar) {
    const bytes = await readFile(new URL('./public/pichaa/avatars/' + AVATAR_FILES[avatar], import.meta.url));
    dataUrl = 'data:image/jpeg;base64,' + bytes.toString('base64');
  }
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw Object.assign(new Error('Muundo wa picha si sahihi.'), { status: 400 });
  const contentType = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw Object.assign(new Error('Picha lazima iwe chini ya MB 5.'), { status: 413 });
  const valid = (contentType === 'image/jpeg' && bytes.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))
    || (contentType === 'image/png' && bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])))
    || (contentType === 'image/webp' && bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP');
  if (!valid) throw Object.assign(new Error('Faili si picha halali.'), { status: 400 });
  const upload = await pikaFetch(config, '/v1/media/uploads', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_type: contentType, size_bytes: bytes.length })
  });
  if (!upload.upload_url || !upload.url) throw new Error('Huduma haikurudisha kiungo cha kupakia picha.');
  const uploadUrl = parsePikaUrl(upload.upload_url, { upload: true });
  const permanentUrl = parsePikaUrl(upload.url);
  const response = await fetch(uploadUrl, {
    method: 'PUT', redirect: 'error', headers: { 'Content-Type': contentType }, body: bytes, signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw Object.assign(new Error('Picha haikuweza kupakiwa.'), { status: 502 });
  return permanentUrl.toString();
}

function exchangeRate(db, env) {
  const configured = Number(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='usd_tzs'").get()?.customer_price || env.USD_TZS || 2600);
  return Number.isFinite(configured) && configured > 0 ? configured : 2600;
}

function markupMultiplier(db) {
  const configured = Number(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='markup_multiplier'").get()?.customer_price || 4);
  return Number.isFinite(configured) && configured >= 1 ? configured : 4;
}

function customerPricePerSecond(db, resolution) {
  const key = CUSTOMER_PRICE_KEYS[resolution];
  if (!key) return 0;
  const row = db.prepare('SELECT customer_price FROM admin_pricing WHERE config_key=?').get(key);
  return row ? Number(row.customer_price) : 0;
}

export function registerStudioPikaRoutes(app, { db, pool, need, env, studioS3, R2_BUCKET, pluginTestAllowed = () => false, persistentStore = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_pika_jobs (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      provider_job_id TEXT,
      prompt TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      resolution TEXT NOT NULL,
      aspect_ratio TEXT NOT NULL,
      charge_tzs REAL NOT NULL,
      billing_service TEXT NOT NULL DEFAULT 'cash',
      billing_bucket TEXT NOT NULL DEFAULT 'purchased',
      subscription_expires_at INTEGER,
      billing_status TEXT NOT NULL DEFAULT 'pending',
      status TEXT NOT NULL DEFAULT 'submitting',
      storage_key TEXT,
      voice_id TEXT,
      voice_text TEXT,
      speech_storage_key TEXT,
      speech_charge_tzs REAL NOT NULL DEFAULT 0,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_pika_jobs_user_created ON studio_pika_jobs(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS studio_pika_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
  `);
  // Persist internal Labs job metadata in the existing Render Postgres database.
  // SQLite remains the fast local cache; R2 continues to hold the MP4 objects.
  const persistentLabsReady = (async () => {
    const pool = persistentStore?.pool;
    if (!pool) return false;
    await persistentStore.ready;
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ainew_studio_pika_jobs (
        id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        payload JSONB NOT NULL
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS ainew_studio_pika_jobs_user_created ON ainew_studio_pika_jobs(user_id, created_at DESC)');
    return true;
  })();

  async function persistLabsJob(jobId) {
    const pool = persistentStore?.pool;
    if (!pool || !(await persistentLabsReady)) return;
    const job = db.prepare('SELECT * FROM studio_pika_jobs WHERE id=?').get(jobId);
    if (!job || job.billing_status !== 'internal_test') return;
    await pool.query(`
      INSERT INTO ainew_studio_pika_jobs (id,user_id,created_at,updated_at,payload)
      VALUES ($1,$2,$3,$4,$5::jsonb)
      ON CONFLICT (id) DO UPDATE SET
        user_id=EXCLUDED.user_id, created_at=EXCLUDED.created_at,
        updated_at=EXCLUDED.updated_at, payload=EXCLUDED.payload
    `, [job.id, job.user_id, job.created_at, job.updated_at, JSON.stringify(job)]);
  }

  async function restoreLabsJob(jobId, userId) {
    const pool = persistentStore?.pool;
    if (!pool || !(await persistentLabsReady)) return null;
    const result = await pool.query(
      'SELECT payload FROM ainew_studio_pika_jobs WHERE id=$1 AND user_id=$2 LIMIT 1',
      [jobId, userId]
    );
    const job = result.rows[0]?.payload;
    if (!job) return null;
    db.prepare(`
      INSERT OR REPLACE INTO studio_pika_jobs
      (id,user_id,provider_job_id,prompt,duration_seconds,resolution,aspect_ratio,charge_tzs,
       billing_status,status,storage_key,voice_id,voice_text,speech_storage_key,
       speech_charge_tzs,error,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      job.id, job.user_id, job.provider_job_id, job.prompt, job.duration_seconds,
      job.resolution, job.aspect_ratio, job.charge_tzs, job.billing_status, job.status,
      job.storage_key, job.voice_id, job.voice_text, job.speech_storage_key,
      job.speech_charge_tzs, job.error, job.created_at, job.updated_at
    );
    return db.prepare('SELECT * FROM studio_pika_jobs WHERE id=? AND user_id=?').get(jobId, userId);
  }

  const existingColumns = new Set(db.prepare('PRAGMA table_info(studio_pika_jobs)').all().map(column => column.name));
  for (const [name, definition] of [['voice_id','TEXT'],['voice_text','TEXT'],['speech_storage_key','TEXT'],['speech_charge_tzs','REAL NOT NULL DEFAULT 0'],['billing_service',"TEXT NOT NULL DEFAULT 'cash'"],['billing_bucket',"TEXT NOT NULL DEFAULT 'purchased'"],['subscription_expires_at','INTEGER'],['billing_allocations','TEXT']]) {
    if (!existingColumns.has(name)) db.exec('ALTER TABLE studio_pika_jobs ADD COLUMN ' + name + ' ' + definition);
  }

  const failAndRefund = async (job, reason) => {
    if (job.billing_status === 'charged') {
      if (job.billing_service === 'video') { let allocations=[];try{allocations=JSON.parse(job.billing_allocations||'[]')}catch{} if(allocations.length){for(const item of allocations)await adjustWalletBalance(pool,{userId:job.user_id,service:'video',bucket:item.bucket,amount:Number(item.amount),expiresAt:item.bucket==='subscription'?(job.subscription_expires_at||null):null,reference:'studio-pika-refund:'+job.id+':'+item.bucket,description:'Refund ya credits za video iliyoshindwa '+job.id});}else{await adjustWalletBalance(pool,{userId:job.user_id,service:'video',bucket:job.billing_bucket||'subscription',amount:Number(job.charge_tzs),expiresAt:job.subscription_expires_at||null,reference:'studio-pika-refund:'+job.id,description:'Refund ya credits za video iliyoshindwa '+job.id});}} else { await creditCashWallet(pool, job.user_id, Number(job.charge_tzs), 'studio-pika-refund:' + job.id, 'Refund ya video iliyoshindwa ' + job.id); }
    }
    if (job.speech_storage_key && studioS3 && R2_BUCKET) {
      await studioS3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: job.speech_storage_key })).catch(() => {});
    }
    db.prepare("UPDATE studio_pika_jobs SET status='failed',billing_status=CASE WHEN billing_status='charged' THEN 'refunded' ELSE billing_status END,error=?,updated_at=? WHERE id=?")
      .run(String(reason || 'Video generation failed').slice(0, 500), Date.now(), job.id);
    if (job.billing_status === 'internal_test') {
      await persistLabsJob(job.id).catch(persistError => console.error('[Mlimani Labs] Could not persist failed test:', persistError.message));
    }
  };

  app.get('/api/studio/pika/labs/status', need, (req, res) => {
    if (!pluginTestAllowed(req.user)) return res.status(403).json({ error: 'Labs access is restricted.' });
    const providerConfigured = Boolean(pikaConfig(env));
    const storageConfigured = Boolean(studioS3 && R2_BUCKET);
    res.set('Cache-Control', 'no-store');
    return res.json({
      allowed: true, ready: providerConfigured && storageConfigured,
      providerConfigured, storageConfigured,
      durationSeconds: 15, resolution: '1080p', walletChargedTzs: 0
    });
  });

  // Return the latest internal test for the signed-in user so the Studio can resume after refresh.
  app.get('/api/studio/pika/labs/latest', need, async (req, res) => {
    if (!pluginTestAllowed(req.user)) return res.status(403).json({ error: 'Labs access is restricted.' });
    let job = null;
    try {
      if (persistentStore?.pool && await persistentLabsReady) {
        const saved = await persistentStore.pool.query(
          "SELECT payload FROM ainew_studio_pika_jobs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",
          [req.user.id]
        );
        const payload = saved.rows[0]?.payload;
        if (payload) job = await restoreLabsJob(payload.id, req.user.id);
      }
    } catch (error) {
      console.error('[Mlimani Labs] Persistent job lookup failed:', String(error.message || error).slice(0,300));
    }
    if (!job) job = db.prepare("SELECT id,status,error,updated_at FROM studio_pika_jobs WHERE user_id=? AND billing_status='internal_test' ORDER BY created_at DESC LIMIT 1").get(req.user.id);
    res.set('Cache-Control', 'no-store');
    if (!job) return res.json({ job: null });
    return res.json({ job: { jobId: job.id, status: job.status, error: job.error || null, updatedAt: job.updated_at } });
  });

  // Internal Labs test: fixed fifteen-second 480p request. It never reads or changes customer Wallet balances.
  app.post('/api/studio/pika/labs/test', need, async (req, res) => {
    if (!pluginTestAllowed(req.user)) return res.status(403).json({ error: 'Jaribio hili linaruhusiwa kwa akaunti ya ndani ya Mlimani pekee.' });
    const config = pikaConfig(env);
    if (!config || !studioS3 || !R2_BUCKET) return res.status(503).json({ error: 'Huduma ya video au hifadhi ya Cloudflare R2 haijaunganishwa.' });
    let input;
    try {
      input = validatePikaRequest({ ...(req.body || {}), durationSeconds: 15, resolution: '1080p', voiceText: '', voice: null });
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.message });
    }
    const id = randomUUID(), now = Date.now();
    db.prepare(`INSERT INTO studio_pika_jobs
      (id,user_id,prompt,duration_seconds,resolution,aspect_ratio,charge_tzs,voice_id,voice_text,speech_charge_tzs,billing_status,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,0,NULL,NULL,0,'internal_test','submitting',?,?)`)
      .run(id, req.user.id, input.prompt, 15, '1080p', input.aspectRatio, now, now);
    let submissionAttempted = false;
    try {
      await persistLabsJob(id);
      const imageUrl = await uploadReferenceImage(config, input.imageDataUrl, input.avatar);
      const payload = {
        prompt: input.prompt, duration: 15, resolution: '1080p',
        aspect_ratio: input.aspectRatio, rewrite: true, output_mode: 'video', channel_mode: 'stereo'
      };
      const route = imageUrl ? MODEL_PATH + '/image-to-video' : MODEL_PATH + '/text-to-video';
      if (imageUrl) payload.image = imageUrl;
      submissionAttempted = true;
      const submitted = await pikaFetch(config, route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
        body: JSON.stringify(payload)
      });
      if (!submitted.id) throw new Error('Huduma haikurudisha kitambulisho cha kazi.');
      db.prepare("UPDATE studio_pika_jobs SET provider_job_id=?,status='queued',updated_at=? WHERE id=?")
        .run(String(submitted.id), Date.now(), id);
      await persistLabsJob(id);
      return res.status(202).json({ jobId: id, status: 'queued', internalTest: true, walletChargedTzs: 0, durationSeconds: 15, resolution: '1080p', mode: imageUrl ? 'image-to-video' : 'text-to-video' });
    } catch (error) {
      const status = submissionAttempted && !(Number(error.status) >= 400 && Number(error.status) < 500) ? 'refund_review' : 'failed';
      db.prepare('UPDATE studio_pika_jobs SET status=?,error=?,updated_at=? WHERE id=?')
        .run(status, 'Internal Mlimani Lab 2.0 test failed: ' + String(error.message || 'unknown error').slice(0, 400), Date.now(), id);
      await persistLabsJob(id).catch(persistError => console.error('[Mlimani Labs] Could not persist failed test:', persistError.message));
      return res.status(status === 'refund_review' ? 202 : (error.status || 502)).json({ jobId: id, status, internalTest: true, walletChargedTzs: 0, error: status === 'refund_review' ? 'Hali ya kazi inahitaji ukaguzi wa kiutawala; hakuna Wallet iliyokatwa.' : 'Jaribio halikukubaliwa. Hakuna Wallet iliyokatwa.' });
    }
  });

  async function subscriptionQuote(userId, input) {
    const activeResult = await pool.query("SELECT plan_key,ends_at FROM ainew_studio_video_subscriptions WHERE user_id=$1 AND status='active' AND ends_at>$2 ORDER BY ends_at DESC LIMIT 1", [userId, Date.now()]);
    const activeRow = activeResult.rows[0] || null;
    const plan = String(activeRow?.plan_key || ''), expiresAt = Number(activeRow?.ends_at || 0);
    const active = Boolean(activeRow && SUBSCRIPTION_RESOLUTIONS[plan]);
    const balanceCredits = await walletAvailable(pool, userId, 'video');
    if (!active && balanceCredits <= 0) return null;
    if (active && !SUBSCRIPTION_RESOLUTIONS[plan].has(input.resolution)) throw Object.assign(new Error('Ubora huu haujajumuishwa kwenye kifurushi chako. Boresha kifurushi ili kutumia ' + input.resolution.toUpperCase() + '.'), { status: 403 });
    const requiredCredits = calculatePikaSubscriptionCredits(input.durationSeconds, input.resolution);
    return { plan: active ? plan : 'purchased_credits', billingBucket: active ? 'subscription' : 'purchased', expiresAt: active ? expiresAt : null, requiredCredits, balanceCredits, shortfallCredits: Math.max(0, requiredCredits - balanceCredits) };
  }
  app.get('/api/studio/pika/estimate', need, async (req, res) => {
    try {
      const input = validatePikaRequest({ prompt: req.query.prompt || 'estimate', durationSeconds: req.query.durationSeconds, resolution: req.query.resolution, aspectRatio: req.query.aspectRatio, voiceText: req.query.voiceText, voice: req.query.voice });
      const pricing = calculatePikaPrice(input.durationSeconds, input.resolution, exchangeRate(db, env), markupMultiplier(db), customerPricePerSecond(db, input.resolution));
      const internalTest = pluginTestAllowed(req.user);
      const subscription = internalTest ? null : await subscriptionQuote(req.user.id, input);
      const configured = Boolean(pikaConfig(env) && studioS3 && R2_BUCKET);
      res.set('Cache-Control', 'no-store');
      if (internalTest) {
        return res.json({ provider: 'Mlimani Lab 2.0', billingMode: 'internal_test', durationSeconds: input.durationSeconds, resolution: input.resolution, estimatedChargeTzs: 0, walletBalanceTzs: 0, shortfallTzs: 0, endpointConfigured: configured, priceConfigured: true, voice: input.voice, voiceConfigured: true, enabled: configured, note: configured ? 'Admin: uzalishaji huu ni bure.' : 'Huduma ya video haijaunganishwa kikamilifu.' });
      }
      if (subscription) {
        const enabled = String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() === 'true' && Boolean(configured && subscription.balanceCredits >= subscription.requiredCredits);
        return res.json({ provider: 'Mlimani Lab 2.0', billingMode: 'subscription', plan: subscription.plan, durationSeconds: input.durationSeconds, resolution: input.resolution, estimatedChargeCredits: subscription.requiredCredits, walletBalanceCredits: subscription.balanceCredits, shortfallCredits: subscription.shortfallCredits, subscriptionExpiresAt: subscription.expiresAt, endpointConfigured: configured, priceConfigured: true, voice: input.voice, voiceConfigured: true, enabled, note: String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() !== 'true' ? 'Uzalishaji wa video kwa wateja haujawezeshwa bado.' : !configured ? 'Huduma ya video haijaunganishwa kikamilifu.' : subscription.balanceCredits < subscription.requiredCredits ? 'Credits za usajili hazitoshi. Ongeza credits au chagua kifurushi kikubwa.' : '' });
      }
      const walletBalanceTzs = await cashWalletBalance(pool, req.user.id);
      res.json({
        provider: 'Mlimani Lab 2.0', billingMode: 'payg', durationSeconds: input.durationSeconds, resolution: input.resolution,
        customerPricePerSecondTzs: pricing.customerPricePerSecondTzs, providerCostUsdPerSecond: pricing.providerCostUsdPerSecond,
        estimatedChargeTzs: pricing.estimatedChargeTzs, videoChargeTzs: pricing.videoChargeTzs, speechChargeTzs: pricing.speechChargeTzs, walletBalanceTzs,
        shortfallTzs: Math.max(0, pricing.estimatedChargeTzs - walletBalanceTzs), endpointConfigured: configured, priceConfigured: pricing.customerPricePerSecondTzs > 0, voice: input.voice, voiceConfigured: true,
        enabled: String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() === 'true' && Boolean(configured && pricing.customerPricePerSecondTzs > 0 && pricing.estimatedChargeTzs > 0 && walletBalanceTzs >= pricing.estimatedChargeTzs),
        note: String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() !== 'true' ? 'Uzalishaji wa video kwa wateja haujawezeshwa bado.' : !configured ? 'Huduma ya video haijaunganishwa kikamilifu.' : pricing.customerPricePerSecondTzs <= 0 ? 'Bei ya ubora huu haijawekwa na Admin.' : walletBalanceTzs < pricing.estimatedChargeTzs ? 'Salio la Wallet halitoshi.' : ''
      });;
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.post('/api/studio/pika/jobs', need, async (req, res) => {
    if (!pluginTestAllowed(req.user) && String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() !== 'true') return res.status(503).json({ error: 'Uzalishaji wa video kwa wateja bado umezimwa. Jaribio la ndani la Mlimani Lab 2.0 pekee ndilo linaloruhusiwa.' });
    const config = pikaConfig(env);
    if (!config || !studioS3 || !R2_BUCKET) return res.status(503).json({ error: 'Huduma ya video au Cloudflare R2 haijaunganishwa. Hakuna malipo yaliyofanyika.' });
    let input, pricing;
    try {
      input = validatePikaRequest(req.body || {});
      pricing = calculatePikaPrice(input.durationSeconds, input.resolution, exchangeRate(db, env), markupMultiplier(db), customerPricePerSecond(db, input.resolution));
      const internalTest = pluginTestAllowed(req.user);
      const subscription = internalTest ? null : await subscriptionQuote(req.user.id, input);
      if (internalTest) {
        pricing = { ...pricing, billingMode: 'internal_test', chargeAmount: 0, billingService: 'cash', billingBucket: 'purchased', subscriptionExpiresAt: null };
      } else if (subscription) {
        if (Number(req.body?.expectedChargeCredits) !== subscription.requiredCredits) throw Object.assign(new Error('Idadi ya credits imebadilika. Kagua makadirio mapya kabla ya kuendelea.'), { status: 409 });
        if (subscription.balanceCredits < subscription.requiredCredits) throw Object.assign(new Error('Credits za usajili hazitoshi.'), { status: 402 });
        pricing = { ...pricing, billingMode: 'subscription', chargeAmount: subscription.requiredCredits, billingService: 'video', billingBucket: subscription.billingBucket, subscriptionExpiresAt: subscription.expiresAt };
      } else {
        if (pricing.customerPricePerSecondTzs <= 0) throw Object.assign(new Error('Bei ya ubora huu haijawekwa na Admin.'), { status: 503 });
        if (Number(req.body?.expectedChargeTzs) !== pricing.estimatedChargeTzs) throw Object.assign(new Error('Bei imebadilika. Kagua makadirio mapya kabla ya kuendelea.'), { status: 409 });
        if (await cashWalletBalance(pool, req.user.id) < pricing.estimatedChargeTzs) throw Object.assign(new Error('Salio la Wallet halitoshi.'), { status: 402 });
        pricing = { ...pricing, billingMode: 'payg', chargeAmount: pricing.estimatedChargeTzs, billingService: 'cash', billingBucket: 'purchased', subscriptionExpiresAt: null };
      }
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.message });
    }

    const id = randomUUID(), now = Date.now();
    db.prepare(`INSERT INTO studio_pika_jobs
      (id,user_id,prompt,duration_seconds,resolution,aspect_ratio,charge_tzs,billing_service,billing_bucket,subscription_expires_at,voice_id,voice_text,speech_charge_tzs,billing_status,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'submitting',?,?)`)
      .run(id, req.user.id, input.prompt, input.durationSeconds, input.resolution, input.aspectRatio, pricing.chargeAmount, pricing.billingService, pricing.billingBucket, pricing.subscriptionExpiresAt, input.voiceText ? input.voiceId : null, input.voiceText || null, pricing.speechChargeTzs, pricing.billingMode === 'internal_test' ? 'internal_test' : 'pending', now, now);

    let pikaSubmissionAttempted = false;
    try {
      if (pricing.billingMode === 'internal_test') await persistLabsJob(id);
      const imageUrl = await uploadReferenceImage(config, input.imageDataUrl, input.avatar);
      if (pricing.billingMode !== 'internal_test') {
        const chargeResult = await consumeWalletCredits(pool, req.user.id, pricing.billingService, pricing.chargeAmount, 'Mlimani Lab 2.0 reservation ' + id, 'studio-pika-charge:' + id); try { db.prepare("UPDATE studio_pika_jobs SET billing_allocations=?,billing_status='charged',updated_at=? WHERE id=?").run(JSON.stringify(chargeResult.touched || []), Date.now(), id); } catch (persistChargeError) { if (pricing.billingService === 'video') { for (const item of chargeResult.touched || []) await adjustWalletBalance(pool, { userId: req.user.id, service: 'video', bucket: item.bucket, amount: Number(item.amount), expiresAt: item.bucket === 'subscription' ? pricing.subscriptionExpiresAt : null, reference: 'studio-pika-persist-refund:' + id + ':' + item.bucket, description: 'Refund ya credits baada ya hitilafu ya kuhifadhi kazi ' + id }); } else { await creditCashWallet(pool, req.user.id, pricing.chargeAmount, 'studio-pika-persist-refund:' + id, 'Refund baada ya hitilafu ya kuhifadhi kazi ' + id); } throw persistChargeError; }
      }
      const payload = {
        prompt: input.pikaPrompt, duration: input.durationSeconds, resolution: input.resolution,
        aspect_ratio: input.aspectRatio, rewrite: !input.voiceText, output_mode: 'video', channel_mode: 'stereo'
      };
      const route = imageUrl ? MODEL_PATH + '/image-to-video' : MODEL_PATH + '/text-to-video';
      if (imageUrl) payload.image = imageUrl;
      pikaSubmissionAttempted = true;
      const submitted = await pikaFetch(config, route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
        body: JSON.stringify(payload)
      });
      if (!submitted.id) throw new Error('Huduma haikurudisha kitambulisho cha kazi.');
      db.prepare("UPDATE studio_pika_jobs SET provider_job_id=?,status='queued',updated_at=? WHERE id=?")
        .run(String(submitted.id), Date.now(), id);
      return res.status(202).json({
        jobId: id, status: 'queued', customerStatus: 'Ombi limepokelewa',
        durationSeconds: input.durationSeconds, resolution: input.resolution,
        billingMode: pricing.billingMode, chargedTzs: pricing.billingMode === 'payg' ? pricing.chargeAmount : undefined, chargedCredits: pricing.billingMode === 'subscription' ? pricing.chargeAmount : undefined, walletBalanceTzs: pricing.billingMode === 'payg' ? await cashWalletBalance(pool, req.user.id) : undefined, walletBalanceCredits: pricing.billingMode === 'subscription' ? await walletAvailable(pool, req.user.id, 'video') : undefined
      });
    } catch (error) {
      const job = db.prepare('SELECT * FROM studio_pika_jobs WHERE id=? AND user_id=?').get(id, req.user.id);
      if (job?.billing_status === 'charged' && !pikaSubmissionAttempted) {
        await failAndRefund(job, 'Maandalizi ya video yameshindwa: ' + error.message);
        return res.status(502).json({ error: 'Maandalizi ya video yameshindwa. Salio limerudishwa; hakuna video iliyotumwa.' });
      }
      if (job?.billing_status === 'charged' && Number(error.status) >= 400 && Number(error.status) < 500) {
        await failAndRefund(job, 'Huduma ya video imekataa ombi: ' + error.message);
        return res.status(error.status).json({ error: 'Huduma ya video imekataa kuanza. Salio limerudishwa.' });
      }
      if (job?.billing_status === 'charged') {
        db.prepare("UPDATE studio_pika_jobs SET status='refund_review',error=?,updated_at=? WHERE id=?")
          .run('Hali ya kuwasilisha kazi haijathibitishwa. Admin anahitaji kulinganisha kazi kabla ya refund.', Date.now(), id);
        return res.status(202).json({
          jobId: id, status: 'refund_review', customerStatus: 'Ombi linakaguliwa',
          message: 'Usirudie ombi hili kwa sasa. Mfumo unakagua hali ya kazi na salio.'
        });
      }
      if (job) db.prepare("UPDATE studio_pika_jobs SET status='failed',error=?,updated_at=? WHERE id=?")
        .run('Ombi halikukatwa kwenye Wallet: ' + error.message, Date.now(), id);
      return res.status(error.status || 502).json({ error: 'Imeshindikana kuanzisha video. Hakuna ombi jingine lililotumwa.' });
    }
  });

  app.get('/api/studio/pika/jobs/:id', need, async (req, res) => {
    let job = db.prepare('SELECT * FROM studio_pika_jobs WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!job) {
      try { job = await restoreLabsJob(req.params.id, req.user.id); }
      catch (restoreError) { console.error('[Mlimani Labs] Job restore failed:', restoreError.message); }
    }
    if (!job) return res.status(404).json({ error: 'Video haijapatikana.' });
    if (['completed','failed','refund_review'].includes(job.status)) {
      return res.json({ jobId: job.id, status: job.status, customerStatus: job.status === 'completed' ? 'Imekamilika' : job.status === 'refund_review' ? 'Ombi linakaguliwa' : 'Imeshindwa', error: job.error || null });
    }
    const config = pikaConfig(env);
    if (!config || !job.provider_job_id) return res.status(503).json({ error: 'Muunganisho wa huduma ya video haupatikani.' });
    try {
      const remote = await pikaFetch(config, '/v1/media/jobs/' + encodeURIComponent(job.provider_job_id));
      const status = String(remote.status || '').toLowerCase();
      if (status === 'queued') return res.json({ jobId: job.id, status: 'queued', customerStatus: 'Video inasubiri kuanza' });
      if (status === 'running') return res.json({ jobId: job.id, status: 'generating', customerStatus: 'Video inatengenezwa' });
      if (status === 'completed') {
        const mediaUrl = remote.output?.video?.url || remote.output?.media_url || remote.output?.url;
        if (!mediaUrl || !/^https:\/\//i.test(mediaUrl)) {
          await failAndRefund(job, 'Huduma haikurudisha kiungo salama cha video.');
          return res.json({ jobId: job.id, status: 'failed', customerStatus: 'Video imeshindwa', error: 'Matokeo ya video hayakupatikana.' });
        }
        const safeMediaUrl = parsePikaUrl(mediaUrl);
        // Provider metadata can label an MP4 as generic "video" or include codec parameters.
        // Verify the actual HTTP content-type and MP4 ftyp signature below instead of
        // rejecting a valid MP4 solely because the optional metadata string differs.
        const videoResponse = await fetch(safeMediaUrl, { redirect: 'error', signal: AbortSignal.timeout(90000) });
        if (!videoResponse.ok) throw new Error('Imeshindikana kupakua matokeo ya video.');
        const mediaType = String(videoResponse.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (mediaType && !['video/mp4','application/octet-stream','binary/octet-stream'].includes(mediaType)) throw new Error('Aina ya faili la video si MP4.');
        const bytes = await readLimitedVideo(videoResponse);
        const voiceResult = job.voice_id === 'rehema' || job.voice_id === 'sw-TZ-RehemaNeural' ? 'Rehema' : job.voice_id === 'daudi' || job.voice_id === 'sw-TZ-DaudiNeural' ? 'Daudi' : null;
        const expectedKey = 'studio/pika/' + String(req.user.id) + '/' + job.id + '.mp4';
        await studioS3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: expectedKey, Body: bytes, ContentType: 'video/mp4' }));
        if (job.speech_storage_key) await studioS3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: job.speech_storage_key })).catch(() => {});
        db.prepare("UPDATE studio_pika_jobs SET status='completed',billing_status=CASE WHEN billing_status='internal_test' THEN 'internal_test' ELSE 'captured' END,storage_key=?,updated_at=? WHERE id=? AND user_id=?")
          .run(expectedKey, Date.now(), job.id, req.user.id);
        if (job.billing_status === 'internal_test') await persistLabsJob(job.id);
        return res.json({ jobId: job.id, status: 'completed', customerStatus: 'Imekamilika', durationSeconds: job.duration_seconds, resolution: job.resolution, audio: 'included', speechVoice: voiceResult });
      }
      if (['failed','cancelled'].includes(status)) {
        await failAndRefund(job, remote.error?.message || remote.error || 'Video job ' + status);
        job = db.prepare('SELECT * FROM studio_pika_jobs WHERE id=?').get(job.id);
        return res.json({ jobId: job.id, status: 'failed', customerStatus: 'Video imeshindwa', error: job.error, billingStatus: job.billing_status });
      }
      return res.json({ jobId: job.id, status: 'preparing', customerStatus: 'Video inatayarishwa' });
    } catch (error) {
      // Keep provider details in server logs for diagnosis; never expose provider names or credentials to customers.
      console.error('[Mlimani Lab 2.0] Video status check failed', {
        jobId: job?.id || req.params.id,
        providerJobId: job?.provider_job_id || null,
        httpStatus: Number(error.status) || 502,
        message: String(error.message || 'Unknown status-check error').slice(0, 500)
      });
      return res.status(error.status || 502).json({
        error: 'Seva imeshindwa kuthibitisha maendeleo ya video. Jaribu tena baada ya muda mfupi.',
        retryable: !(Number(error.status) >= 400 && Number(error.status) < 500)
      });
    }
  });

  app.post('/api/studio/pika/jobs/:id/feedback', need, (req, res) => {
    const job = db.prepare("SELECT id FROM studio_pika_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job) return res.status(404).json({ error: 'Video iliyokamilika haijapatikana.' });
    const category = String(req.body?.category || '').trim();
    const allowed = new Set(['wrong_subject','wrong_action','camera_framing','audio_dialogue','visual_quality','other']);
    if (!allowed.has(category)) return res.status(400).json({ error: 'Chagua aina sahihi ya mrejesho.' });
    const comment = String(req.body?.comment || '').trim().slice(0, 500);
    try {
      db.prepare('INSERT INTO studio_pika_feedback(job_id,user_id,category,comment,created_at) VALUES(?,?,?,?,?)')
        .run(job.id, req.user.id, category, comment, Date.now());
      return res.status(201).json({ saved: true, message: 'Asante! Mrejesho wako utatusaidia kuboresha matokeo ya video.' });
    } catch (error) {
      if (String(error.message || '').includes('UNIQUE')) return res.status(409).json({ error: 'Tayari umetuma mrejesho kwa video hii.' });
      console.error('Video feedback save failed:', error.message);
      return res.status(500).json({ error: 'Imeshindikana kuhifadhi mrejesho kwa sasa.' });
    }
  });

  app.get('/api/studio/pika/jobs/:id/file', need, async (req, res) => {
    const job = db.prepare("SELECT * FROM studio_pika_jobs WHERE id=? AND user_id=? AND status='completed'").get(req.params.id, req.user.id);
    if (!job?.storage_key) return res.status(404).json({ error: 'Video bado haijakamilika.' });
    const expectedKey = 'studio/pika/' + String(req.user.id) + '/' + job.id + '.mp4';
    if (job.storage_key !== expectedKey) return res.status(403).json({ error: 'Huna ruhusa ya kufungua video hii.' });
    try {
      const object = await studioS3.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: expectedKey }));
      res.set('Content-Type', 'video/mp4');
      res.set('Content-Disposition', 'inline; filename="mlimani-lab-2-video.mp4"');
      res.set('Cache-Control', 'private, no-store');
      if (object.ContentLength) res.set('Content-Length', String(object.ContentLength));
      if (object.Body && typeof object.Body.pipe === 'function') return object.Body.pipe(res);
      if (object.Body && typeof object.Body.transformToByteArray === 'function') return res.end(Buffer.from(await object.Body.transformToByteArray()));
      return res.status(502).json({ error: 'Imeshindikana kusoma video kutoka R2.' });
    } catch (error) {
      return res.status(502).json({ error: 'Imeshindikana kufungua video kutoka R2.' });
    }
  });
}
