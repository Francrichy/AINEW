import { GoogleAuth } from 'google-auth-library';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function buildAcestepPayload({
  prompt,
  lyrics,
  durationSeconds = 60,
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


  const MUSIC_PACKAGE_PRICE_TZS = 5000;
  const MUSIC_PACKAGE_SONGS = 30;
  const MUSIC_PACKAGE_DAYS = 30;
  const FREE_MUSIC_SONGS = 2;
  const eatPeriod = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
  let quotaSchemaPromise;
  const ensureQuotaSchema = () => {
    if (!quotaSchemaPromise) quotaSchemaPromise = walletPool.query(`
      CREATE TABLE IF NOT EXISTS ainew_studio_music_subscriptions (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        starts_at BIGINT NOT NULL,
        ends_at BIGINT NOT NULL,
        song_limit INTEGER NOT NULL DEFAULT 30 CHECK (song_limit > 0),
        used_songs INTEGER NOT NULL DEFAULT 0 CHECK (used_songs >= 0),
        payment_reference TEXT NOT NULL UNIQUE,
        created_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ainew_studio_music_subscriptions_user
        ON ainew_studio_music_subscriptions(user_id, ends_at DESC);
      CREATE TABLE IF NOT EXISTS ainew_studio_music_free_usage (
        user_id BIGINT NOT NULL,
        period_key TEXT NOT NULL,
        used_songs INTEGER NOT NULL DEFAULT 0 CHECK (used_songs >= 0),
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(user_id, period_key)
      );
      CREATE TABLE IF NOT EXISTS ainew_studio_music_usage (
        reservation_id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        plan_type TEXT NOT NULL,
        subscription_id BIGINT,
        period_key TEXT,
        status TEXT NOT NULL DEFAULT 'reserved',
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ainew_studio_music_usage_user
        ON ainew_studio_music_usage(user_id, created_at DESC);
    `);
    return quotaSchemaPromise;
  };

  async function getMusicQuota(userId) {
    await ensureQuotaSchema();
    const now = Date.now();
    const paid = await walletPool.query(
      "SELECT id,starts_at,ends_at,song_limit,used_songs FROM ainew_studio_music_subscriptions WHERE user_id=$1 AND status='active' AND starts_at<=$2 AND ends_at>$2 ORDER BY ends_at DESC,id DESC LIMIT 1",
      [userId, now],
    );
    if (paid.rowCount) {
      const row = paid.rows[0];
      return {
        plan: 'paid', planName: 'Mlimani Music · Nyimbo 30',
        songLimit: Number(row.song_limit), usedSongs: Number(row.used_songs),
        remainingSongs: Math.max(0, Number(row.song_limit) - Number(row.used_songs)),
        startsAt: Number(row.starts_at), endsAt: Number(row.ends_at),
        packagePriceTzs: MUSIC_PACKAGE_PRICE_TZS,
      };
    }
    const periodKey = eatPeriod();
    const free = await walletPool.query(
      'SELECT used_songs FROM ainew_studio_music_free_usage WHERE user_id=$1 AND period_key=$2',
      [userId, periodKey],
    );
    const usedSongs = Number(free.rows[0]?.used_songs || 0);
    return {
      plan: 'free', planName: 'Bure',
      songLimit: FREE_MUSIC_SONGS, usedSongs,
      remainingSongs: Math.max(0, FREE_MUSIC_SONGS - usedSongs),
      periodKey, packagePriceTzs: MUSIC_PACKAGE_PRICE_TZS,
    };
  }

  async function reserveMusicSong(userId) {
    await ensureQuotaSchema();
    const client = await walletPool.connect();
    const reservationId = randomUUID();
    const now = Date.now();
    const periodKey = eatPeriod();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('studio-music-user:' || $1::text))", [userId]);
      const paid = await client.query(
        "SELECT id,song_limit,used_songs FROM ainew_studio_music_subscriptions WHERE user_id=$1 AND status='active' AND starts_at<=$2 AND ends_at>$2 ORDER BY ends_at DESC,id DESC LIMIT 1 FOR UPDATE",
        [userId, now],
      );
      if (paid.rowCount) {
        const row = paid.rows[0];
        if (Number(row.used_songs) >= Number(row.song_limit)) {
          const error = new Error('Umetumia nyimbo zote za kifurushi chako cha mwezi.');
          error.status = 429; throw error;
        }
        await client.query('UPDATE ainew_studio_music_subscriptions SET used_songs=used_songs+1 WHERE id=$1', [row.id]);
        await client.query(
          "INSERT INTO ainew_studio_music_usage(reservation_id,user_id,plan_type,subscription_id,status,created_at,updated_at) VALUES($1,$2,'paid',$3,'reserved',$4,$4)",
          [reservationId, userId, row.id, now],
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
          const error = new Error('Umetumia nyimbo 2 za bure za mwezi huu. Nunua kifurushi cha TZS 5,000 kupata nyimbo 30.');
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

  async function finishMusicReservation(reservationId, refund = false) {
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
        'UPDATE ainew_studio_music_usage SET status=$2,updated_at=$3 WHERE reservation_id=$1',
        [reservationId, refund ? 'refunded' : 'completed', now],
      );
      if (refund && row.plan_type === 'paid') {
        await client.query('UPDATE ainew_studio_music_subscriptions SET used_songs=GREATEST(0,used_songs-1) WHERE id=$1', [row.subscription_id]);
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

  async function purchaseMusicPackage(userId) {
    await ensureQuotaSchema();
    const client = await walletPool.connect();
    const reference = 'mlimani-music-package:' + randomUUID();
    const now = Date.now();
    try {
      await client.query("SELECT pg_advisory_lock(hashtext('studio-music-purchase:' || $1::text))", [userId]);
      const active = await client.query(
        "SELECT id,ends_at FROM ainew_studio_music_subscriptions WHERE user_id=$1 AND status='active' AND ends_at>$2 ORDER BY ends_at DESC LIMIT 1",
        [userId, now],
      );
      if (active.rowCount) {
        const error = new Error('Tayari una kifurushi cha Music kinachoendelea. Tumia nyimbo zako zilizobaki kwanza.');
        error.status = 409; throw error;
      }
      await pgConsumeWalletCredits(walletPool, userId, 'cash', MUSIC_PACKAGE_PRICE_TZS,
        'Mlimani Music: kifurushi cha nyimbo 30 kwa siku 30', reference);
      const startsAt = now, endsAt = now + MUSIC_PACKAGE_DAYS * 24 * 3600 * 1000;
      await client.query(
        "INSERT INTO ainew_studio_music_subscriptions(user_id,status,starts_at,ends_at,song_limit,used_songs,payment_reference,created_at) VALUES($1,'active',$2,$3,$4,0,$5,$2)",
        [userId, startsAt, endsAt, MUSIC_PACKAGE_SONGS, reference],
      );
      return { purchased: true, priceTzs: MUSIC_PACKAGE_PRICE_TZS, songLimit: MUSIC_PACKAGE_SONGS, endsAt };
    } catch (error) {
      if (error.code !== 'INSUFFICIENT_WALLET' && error.status !== 409) {
        try { await pgCreditCashWallet(walletPool, userId, MUSIC_PACKAGE_PRICE_TZS, reference + ':refund', 'Refund ya kifurushi cha Mlimani Music kilichoshindwa kuanzishwa'); }
        catch (refundError) { console.error('Mlimani Music package refund failed:', refundError.message); }
      }
      throw error;
    } finally {
      try { await client.query("SELECT pg_advisory_unlock(hashtext('studio-music-purchase:' || $1::text))", [userId]); } catch {}
      client.release();
    }
  }

  const selected = () => String(env.STUDIO_MUSIC_PROVIDER || 'acestep').toLowerCase() === 'acestep';
  const configured = () => Boolean(
    env.ACESTEP_API_URL &&
    env.GOOGLE_SERVICE_ACCOUNT_JSON &&
    String(env.ACESTEP_CUSTOMER_ENABLED || '').toLowerCase() === 'true'
  );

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
    const health = await request(client, '/health', { timeout: 60000 });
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
      const quota = await getMusicQuota(req.user.id);
      res.set('Cache-Control', 'no-store');
      res.json({ ...quota, packageAvailable: !configured() ? false : quota.plan !== 'paid', serviceReady: configured() });
    } catch (error) {
      res.status(503).json({ error: 'Imeshindikana kusoma kifurushi cha Music kwa sasa.' });
    }
  });

  app.post('/api/studio/music/purchase', need, async (req, res) => {
    if (!selected()) return res.status(503).json({ error: 'Kifurushi cha Music hakipatikani kwa sasa.' });
    if (!configured()) return res.status(503).json({ error: 'Mlimani Music bado haijawashwa kwa wateja.' });
    try {
      const result = await purchaseMusicPackage(req.user.id);
      res.set('Cache-Control', 'no-store');
      return res.json({ ...result, message: 'Kifurushi kimewashwa. Una nyimbo 30 kwa siku 30.' });
    } catch (error) {
      return res.status(error.status || (error.code === 'INSUFFICIENT_WALLET' ? 402 : 503)).json({
        error: error.code === 'INSUFFICIENT_WALLET' ? 'Salio la Wallet halitoshi. Unahitaji TZS 5,000.' : error.message || 'Imeshindikana kununua kifurushi.',
      });
    }
  });

  app.get('/api/studio/music/estimate', need, async (req, res, next) => {
    if (!selected()) return next();
    try {
      const durationSeconds = Math.max(15, Math.min(60, Math.round(Number(req.query.durationSeconds) || 60)));
      const quota = await getMusicQuota(req.user.id);
      res.set('Cache-Control', 'no-store');
      res.json({
        durationSeconds,
        billedMinutes: Math.ceil(durationSeconds / 60),
        customerPricePerMinuteTzs: 0,
        customerPricePerSecondTzs: 0,
        estimatedChargeTzs: 0,
        walletBalanceTzs: await pgCashWalletBalance(walletPool, req.user.id),
        enabled: configured() && quota.remainingSongs > 0,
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
    const durationSeconds = Math.max(15, Math.min(60, Math.round(Number(req.body?.durationSeconds) || 60)));
    const bpm = Math.round(Number(req.body?.bpm) || 135);
    const instrumental = req.body?.instrumental === true;
    const vocalLanguage = String(req.body?.vocalLanguage || 'sw').toLowerCase() === 'en' ? 'en' : 'sw';

    if (prompt.length < 10) return res.status(400).json({ error: 'Eleza aina na mtindo wa muziki unaotaka.' });
    if (!instrumental && lyrics.length < 10) return res.status(400).json({ error: 'Weka lyrics za wimbo kabla ya kuendelea.' });
    if (BAD?.test(prompt) || BAD?.test(lyrics)) return res.status(400).json({ error: 'Maudhui haya hayaruhusiwi.' });
    if (bpm < 60 || bpm > 200) return res.status(400).json({ error: 'BPM iwe kati ya 60 na 200.' });
    if (!configured()) return res.status(503).json({ error: 'Mlimani Music bado haijawashwa kwa wateja. Admin anakamilisha usanidi.' });

    if (!configured()) return res.status(503).json({ error: 'Mlimani Music bado haijawashwa kwa wateja.' });
    let reservationId;
    try { reservationId = await reserveMusicSong(req.user.id); }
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
      await finishMusicReservation(reservationId, false);
      reserved = false;
      const quotaAfter = await getMusicQuota(req.user.id);
      res.set({
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(audio.length),
        'Content-Disposition': 'attachment; filename="mlimani-music.mp3"',
        'Cache-Control': 'private, no-store',
        'X-Studio-Charged-Tzs': '0',
        'X-Studio-Music-Remaining': String(quotaAfter.remainingSongs),
      });
      return res.send(audio);
    } catch (error) {
      if (reserved) {
        try { await finishMusicReservation(reservationId, true); }
        catch (refundError) { console.error('Mlimani Music quota refund FAILED:', refundError.message); }
      }
      console.error('Mlimani ACE-Step Music:', error.message);
      return res.status(502).json({ error: 'Imeshindikana kutengeneza muziki kwa sasa. Salio limerudishwa ikiwa provider ameshindwa.' });
    }
  });
}
