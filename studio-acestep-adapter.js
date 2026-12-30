import { GoogleAuth } from 'google-auth-library';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function buildAcestepPayload({
  prompt,
  lyrics,
  durationSeconds = 240,
  bpm = 135,
  vocalLanguage = 'sw',
  instrumental = false,
}, env = process.env) {
  const cleanPrompt = String(prompt || '').trim().slice(0, 4000);
  const cleanLyrics = instrumental ? '' : String(lyrics || '').trim().slice(0, 5000);
  return {
    prompt: cleanPrompt + (instrumental ? ' Instrumental only: no singing, no spoken voice, no vocals.' : ''),
    lyrics: cleanLyrics,
    thinking: true,
    model: env.ACESTEP_MODEL || 'acestep-v15-turbo',
    lm_model_path: env.ACESTEP_LM_MODEL || 'acestep-5Hz-lm-0.6B',
    vocal_language: vocalLanguage,
    audio_duration: durationSeconds,
    bpm,
    time_signature: '4/4',
    inference_steps: 8,
    guidance_scale: 7.0,
    audio_format: 'mp3',
    task_type: 'text2music',
    batch_size: 1,
  };
}

function parseTaskResult(item) {
  if (!item) return null;
  let value = item.result;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return Array.isArray(value) ? (value[0] || null) : value;
}

export function registerStudioAcestepRoutes(app, deps) {
  const {
    need, env, db, walletPool, pgCashWalletBalance, pgConsumeWalletCredits,
    pgCreditCashWallet, used, bump, randomUUID, BAD,
  } = deps;


  const FREE_MUSIC_SONGS = 3;
  const MIN_MUSIC_DURATION_SECONDS = 240;
  const MAX_MUSIC_DURATION_SECONDS = 420;
  const isMusicAdmin = user => String(user?.email || '').trim().toLowerCase() === 'francrichy@gmail.com';
  const MUSIC_PLAN_LIMITS = { starter: 15, standard: 30, pro: 50, enterprise: 50 };
  const eatPeriod = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
  let quotaSchemaPromise;
  const ensureQuotaSchema = () => {
    if (!quotaSchemaPromise) quotaSchemaPromise = walletPool.query(`
      CREATE TABLE IF NOT EXISTS ainew_studio_music_free_usage (
        user_id BIGINT NOT NULL,
        period_key TEXT NOT NULL,
        used_songs INTEGER NOT NULL DEFAULT 0 CHECK (used_songs >= 0),
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(user_id, period_key)
      );
      CREATE TABLE IF NOT EXISTS ainew_studio_music_plan_usage (
        user_id BIGINT NOT NULL,
        subscription_id BIGINT NOT NULL,
        used_songs INTEGER NOT NULL DEFAULT 0 CHECK (used_songs >= 0),
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(user_id, subscription_id)
      );
      CREATE TABLE IF NOT EXISTS ainew_studio_music_usage (
        reservation_id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        plan_type TEXT NOT NULL,
        subscription_id BIGINT,
        period_key TEXT,
        status TEXT NOT NULL DEFAULT 'reserved',
        download_count INTEGER NOT NULL DEFAULT 0,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      );
      ALTER TABLE ainew_studio_music_usage ADD COLUMN IF NOT EXISTS download_count INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS ainew_studio_music_usage_user
        ON ainew_studio_music_usage(user_id, created_at DESC);
    `);
    return quotaSchemaPromise;
  };

  async function currentSubscription(userId, now = Date.now()) {
    const result = await walletPool.query(
      "SELECT id,plan_key,starts_at,ends_at FROM ainew_studio_video_subscriptions WHERE user_id=$1 AND status='active' AND starts_at<=$2 AND ends_at>$2 ORDER BY ends_at DESC,id DESC LIMIT 1",
      [userId, now],
    );
    const row = result.rows[0];
    if (!row) return null;
    const limit = MUSIC_PLAN_LIMITS[String(row.plan_key || '').toLowerCase()];
    if (!limit) return null;
    return { id: Number(row.id), planKey: String(row.plan_key), limit, startsAt: Number(row.starts_at), endsAt: Number(row.ends_at) };
  }

  async function getMusicQuota(userId, admin = false) {
    await ensureQuotaSchema();
    if (admin) return { plan: 'admin', planKey: 'admin', planName: 'Admin', songLimit: 1000000, usedSongs: 0, remainingSongs: 1000000, downloads: 'unlimited' };
    const now = Date.now();
    const subscription = await currentSubscription(userId, now);
    if (subscription) {
      const usage = await walletPool.query(
        'SELECT used_songs FROM ainew_studio_music_plan_usage WHERE user_id=$1 AND subscription_id=$2',
        [userId, subscription.id],
      );
      const usedSongs = Number(usage.rows[0]?.used_songs || 0);
      return {
        plan: 'paid', planKey: subscription.planKey, planName: subscription.planKey[0].toUpperCase() + subscription.planKey.slice(1),
        songLimit: subscription.limit, usedSongs,
        remainingSongs: Math.max(0, subscription.limit - usedSongs),
        startsAt: subscription.startsAt, endsAt: subscription.endsAt,
        downloads: 'unlimited',
      };
    }
    const periodKey = eatPeriod();
    const free = await walletPool.query(
      'SELECT used_songs FROM ainew_studio_music_free_usage WHERE user_id=$1 AND period_key=$2',
      [userId, periodKey],
    );
    const usedSongs = Number(free.rows[0]?.used_songs || 0);
    return {
      plan: 'free', planKey: 'free', planName: 'Bure',
      songLimit: FREE_MUSIC_SONGS, usedSongs,
      remainingSongs: Math.max(0, FREE_MUSIC_SONGS - usedSongs),
      periodKey, downloads: 'one-per-month',
    };
  }

  async function reserveMusicSong(userId, admin = false) {
    await ensureQuotaSchema();
    const now = Date.now();
    const periodKey = eatPeriod();
    const subscription = await currentSubscription(userId, now);
    const client = await walletPool.connect();
    const reservationId = randomUUID();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('studio-music-user:' || $1::text))", [userId]);
      if (admin) {
        await client.query(
          "INSERT INTO ainew_studio_music_usage(reservation_id,user_id,plan_type,status,created_at,updated_at) VALUES($1,$2,'admin','reserved',$3,$3)",
          [reservationId, userId, now],
        );
      } else if (subscription) {
        await client.query(
          'INSERT INTO ainew_studio_music_plan_usage(user_id,subscription_id,used_songs,updated_at) VALUES($1,$2,0,$3) ON CONFLICT(user_id,subscription_id) DO NOTHING',
          [userId, subscription.id, now],
        );
        const usage = await client.query(
          'SELECT used_songs FROM ainew_studio_music_plan_usage WHERE user_id=$1 AND subscription_id=$2 FOR UPDATE',
          [userId, subscription.id],
        );
        if (Number(usage.rows[0]?.used_songs || 0) >= subscription.limit) {
          const error = new Error('Umetumia nyimbo zote za mpango wako wa mwezi. Ongeza au fanya upya usajili wako ili kuendelea.');
          error.status = 429; throw error;
        }
        await client.query(
          'UPDATE ainew_studio_music_plan_usage SET used_songs=used_songs+1,updated_at=$3 WHERE user_id=$1 AND subscription_id=$2',
          [userId, subscription.id, now],
        );
        await client.query(
          "INSERT INTO ainew_studio_music_usage(reservation_id,user_id,plan_type,subscription_id,status,created_at,updated_at) VALUES($1,$2,'paid',$3,'reserved',$4,$4)",
          [reservationId, userId, subscription.id, now],
        );
      } else {
        await client.query(
          'INSERT INTO ainew_studio_music_free_usage(user_id,period_key,used_songs,updated_at) VALUES($1,$2,0,$3) ON CONFLICT(user_id,period_key) DO NOTHING',
          [userId, periodKey, now],
        );
        const free = await client.query(
          'SELECT used_songs FROM ainew_studio_music_free_usage WHERE user_id=$1 AND period_key=$2 FOR UPDATE',
          [userId, periodKey],
        );
        if (Number(free.rows[0]?.used_songs || 0) >= FREE_MUSIC_SONGS) {
          const error = new Error('Umetumia nyimbo zote 3 za bure za mwezi huu. Chagua mpango wa Starter, Standard au Pro ili kuendelea.');
          error.status = 429; throw error;
        }
        await client.query(
          'UPDATE ainew_studio_music_free_usage SET used_songs=used_songs+1,updated_at=$3 WHERE user_id=$1 AND period_key=$2',
          [userId, periodKey, now],
        );
        await client.query(
          "INSERT INTO ainew_studio_music_usage(reservation_id,user_id,plan_type,period_key,status,created_at,updated_at) VALUES($1,$2,'free',$3,'reserved',$4,$4)",
          [reservationId, userId, periodKey, now],
        );
      }
      await client.query('COMMIT');
      return reservationId;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function finishMusicReservation(reservationId, refund = false, initialDownloads = 0) {
    await ensureQuotaSchema();
    const client = await walletPool.connect();
    const now = Date.now();
    try {
      await client.query('BEGIN');
      const found = await client.query(
        "SELECT user_id,plan_type,subscription_id,period_key FROM ainew_studio_music_usage WHERE reservation_id=$1 AND status='reserved' FOR UPDATE",
        [reservationId],
      );
      if (!found.rowCount) { await client.query('COMMIT'); return; }
      const row = found.rows[0];
      await client.query(
        'UPDATE ainew_studio_music_usage SET status=$2,download_count=$3,updated_at=$4 WHERE reservation_id=$1',
        [reservationId, refund ? 'refunded' : 'completed', refund ? 0 : initialDownloads, now],
      );
      if (refund && row.plan_type === 'paid') {
        await client.query('UPDATE ainew_studio_music_plan_usage SET used_songs=GREATEST(0,used_songs-1),updated_at=$3 WHERE user_id=$1 AND subscription_id=$2', [row.user_id, row.subscription_id, now]);
      } else if (refund) {
        await client.query(
          'UPDATE ainew_studio_music_free_usage SET used_songs=GREATEST(0,used_songs-1),updated_at=$3 WHERE user_id=$1 AND period_key=$2',
          [row.user_id, row.period_key, now],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally { client.release(); }
  }

  const selected = () => String(env.STUDIO_MUSIC_PROVIDER || 'acestep').toLowerCase() === 'acestep';
  const serviceConfigured = () => Boolean(env.ACESTEP_API_URL && env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const customersEnabled = () => String(env.ACESTEP_CUSTOMER_ENABLED || '').toLowerCase() === 'true';
  const configuredForUser = user => serviceConfigured() && (customersEnabled() || isMusicAdmin(user));

  let clientPromise;
  async function getClient() {
    if (!env.ACESTEP_API_URL || !env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      throw new Error('ACE-Step bado haijaunganishwa kikamilifu. Admin anahitaji kusanidi huduma ya ndani.');
    }
    if (!clientPromise) {
      let credentials;
      try { credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON); }
      catch { throw new Error('Mipangilio salama ya huduma ya muziki si sahihi.'); }
      const auth = new GoogleAuth({ credentials });
      clientPromise = auth.getIdTokenClient(String(env.ACESTEP_API_URL).replace(/\/+$/, ''));
    }
    return clientPromise;
  }

  async function request(client, path, { method = 'GET', data, responseType = 'json', timeout = 120000 } = {}) {
    const base = String(env.ACESTEP_API_URL).replace(/\/+$/, '');
    const url = new URL(path, base + '/').toString();
    const response = await client.request({ url, method, data, responseType, timeout });
    return response.data;
  }

  async function generateAudio(payload) {
    const client = await getClient();
    const health = await request(client, '/health', { timeout: 300000 });
    const healthData = health?.data || {};
    if (!healthData.models_initialized || !healthData.llm_initialized) {
      const initialized = await request(client, '/v1/init', {
        method: 'POST',
        data: {
          model: payload.model,
          slot: 1,
          init_llm: true,
          lm_model_path: payload.lm_model_path,
        },
        timeout: 900000,
      });
      if (initialized?.code !== 200 || !initialized?.data?.llm_initialized) {
        throw new Error('ACE-Step imeshindwa kuanzisha model. Jaribu tena baadaye.');
      }
    }

    const queued = await request(client, '/release_task', {
      method: 'POST', data: payload, timeout: 120000,
    });
    const taskId = queued?.data?.task_id;
    if (!taskId) throw new Error('ACE-Step haikurudisha namba ya kazi.');

    const maxWaitMs = Math.max(60000, Math.min(900000, Number(env.ACESTEP_TASK_TIMEOUT_MS) || 600000));
    const deadline = Date.now() + maxWaitMs;
    let result = null;
    while (Date.now() < deadline) {
      const status = await request(client, '/query_result', {
        method: 'POST', data: { task_id_list: [taskId] }, timeout: 60000,
      });
      const item = status?.data?.[0];
      result = parseTaskResult(item);
      if (result?.stage === 'succeeded' && result?.file) break;
      if (result?.stage === 'failed' || item?.status === -1) {
        throw new Error('ACE-Step imeshindwa kutengeneza wimbo. Tafadhali jaribu tena.');
      }
      await sleep(2000);
    }
    if (result?.stage !== 'succeeded' || !result?.file) {
      throw new Error('Uzalishaji wa wimbo umechukua muda mrefu. Tafadhali jaribu tena.');
    }

    const base = new URL(String(env.ACESTEP_API_URL));
    const audioUrl = new URL(result.file, base);
    if (audioUrl.origin !== base.origin || !audioUrl.pathname.startsWith('/v1/audio')) {
      throw new Error('ACE-Step imerudisha anwani ya audio isiyoruhusiwa.');
    }
    const audioResponse = await client.request({
      url: audioUrl.toString(),
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: 120000,
    });
    const audio = Buffer.from(audioResponse.data);
    if (!audio.length || audio.length > 35 * 1024 * 1024) {
      throw new Error('Faili la audio si sahihi au ni kubwa mno.');
    }
    return audio;
  }


  app.get('/api/studio/music/quota', need, async (req, res) => {
    try {
      const quota = await getMusicQuota(req.user.id, isMusicAdmin(req.user));
      res.set('Cache-Control', 'no-store');
      res.json({ ...quota, serviceReady: serviceConfigured() });
    } catch (error) {
      res.status(503).json({ error: 'Imeshindikana kusoma kifurushi cha Music kwa sasa.' });
    }
  });

  app.post('/api/studio/music/purchase', need, async (_req, res) => {
    return res.status(410).json({ error: 'Music sasa inatumia mpango wako wa kawaida wa Mlimani Labs Studio. Chagua Starter, Standard au Pro kwenye ukurasa wa Bei.' });
  });

  app.get('/api/studio/music/estimate', need, async (req, res, next) => {
    if (!selected()) return next();
    try {
      const durationSeconds = Math.max(MIN_MUSIC_DURATION_SECONDS, Math.min(MAX_MUSIC_DURATION_SECONDS, Math.round(Number(req.query.durationSeconds) || MIN_MUSIC_DURATION_SECONDS)));
      const quota = await getMusicQuota(req.user.id, isMusicAdmin(req.user));
      res.set('Cache-Control', 'no-store');
      res.json({
        durationSeconds,
        billedMinutes: Math.ceil(durationSeconds / 60),
        customerPricePerMinuteTzs: 0,
        customerPricePerSecondTzs: 0,
        estimatedChargeTzs: 0,
        walletBalanceTzs: await pgCashWalletBalance(walletPool, req.user.id),
        enabled: configuredForUser(req.user) && quota.remainingSongs > 0,
        plan: quota.plan,
        remainingSongs: quota.remainingSongs,
        songLimit: quota.songLimit,
      });
    } catch (error) {
      res.status(503).json({ error: 'Imeshindikana kukagua kifurushi cha Music.' });
    }
  });

  app.post('/api/studio/music', need, async (req, res, next) => {
    if (!selected()) return next();

    const prompt = String(req.body?.prompt || '').trim().slice(0, 4000);
    const lyrics = String(req.body?.lyrics || '').trim().slice(0, 5000);
    const durationSeconds = Math.max(MIN_MUSIC_DURATION_SECONDS, Math.min(MAX_MUSIC_DURATION_SECONDS, Math.round(Number(req.body?.durationSeconds) || MIN_MUSIC_DURATION_SECONDS)));
    const bpm = Math.round(Number(req.body?.bpm) || 135);
    const instrumental = req.body?.instrumental === true;
    const vocalLanguage = String(req.body?.vocalLanguage || 'sw').toLowerCase() === 'en' ? 'en' : 'sw';

    if (prompt.length < 10) return res.status(400).json({ error: 'Eleza aina na mtindo wa muziki unaotaka.' });
    if (!instrumental && lyrics.length < 10) return res.status(400).json({ error: 'Weka lyrics za wimbo kabla ya kuendelea.' });
    if (BAD?.test(prompt) || BAD?.test(lyrics)) return res.status(400).json({ error: 'Maudhui haya hayaruhusiwi.' });
    if (bpm < 60 || bpm > 200) return res.status(400).json({ error: 'BPM iwe kati ya 60 na 200.' });
    if (!configuredForUser(req.user)) return res.status(503).json({ error: 'Mlimani Music bado haijawashwa kwa wateja.' });
    let reservationId;
    try { reservationId = await reserveMusicSong(req.user.id, isMusicAdmin(req.user)); }
    catch (error) { return res.status(error.status || 503).json({ error: error.message || 'Quota ya Music haipatikani.' }); }
    let reserved = true;
    try {
      const payload = buildAcestepPayload({
        prompt,
        lyrics,
        durationSeconds,
        bpm,
        vocalLanguage,
        instrumental,
      }, env);
      const audio = await generateAudio(payload);
      if (typeof deps.saveMusicProject !== 'function') throw new Error('Music library haijaunganishwa.');
      const project = await deps.saveMusicProject(req.user.id, audio, prompt, durationSeconds, reservationId);
      // Once both audio and project metadata are persisted, generation has succeeded.
      // Later quota bookkeeping must never turn a saved track into a false failure/refund.
      reserved = false;
      try {
        await finishMusicReservation(reservationId, false, 0);
      } catch (bookkeepingError) {
        console.error('Mlimani Music: project saved but reservation finalization failed:', bookkeepingError.message);
      }
      let remainingSongs = null;
      try {
        const quotaAfter = await getMusicQuota(req.user.id, isMusicAdmin(req.user));
        remainingSongs = quotaAfter.remainingSongs;
      } catch (quotaError) {
        console.error('Mlimani Music: project saved but remaining quota lookup failed:', quotaError.message);
      }
      res.set({
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(audio.length),
        'Content-Disposition': 'attachment; filename="' + String(project.filename || 'mlimani-music.mp3').replace(/["\\\\]/g, '') + '"',
        'Cache-Control': 'private, no-store',
        'X-Studio-Charged-Tzs': '0',
        'X-Studio-Project-Id': String(project.id),
      });
      if (remainingSongs !== null) res.set('X-Studio-Music-Remaining', String(remainingSongs));
      return res.send(audio);
    } catch (error) {
      if (reserved) {
        try { await finishMusicReservation(reservationId, true); }
        catch (refundError) { console.error('Mlimani Music quota refund FAILED:', refundError.message); }
      }
      console.error('Mlimani ACE-Step Music:', error.message);
      return res.status(502).json({ error: 'ACE-Step haijakamilisha uzalishaji wa wimbo kwa sasa. Angalia My Projects kuthibitisha kama wimbo umehifadhiwa kabla ya kujaribu tena. Nafasi ya wimbo imerudishwa ikiwa uzalishaji haukukamilika.' });
    }
  });
}
