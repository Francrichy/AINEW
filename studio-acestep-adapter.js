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

  app.get('/api/studio/music/estimate', need, async (req, res, next) => {
    if (!selected()) return next();
    try {
      const durationSeconds = Math.max(15, Math.min(60, Math.round(Number(req.query.durationSeconds) || 60)));
      const rate = Number(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='studio_music_minute_tzs'").get()?.customer_price || 0);
      const charge = Math.ceil(durationSeconds / 60) * rate;
      const walletBalanceTzs = await pgCashWalletBalance(walletPool, req.user.id);
      res.json({
        durationSeconds,
        billedMinutes: Math.ceil(durationSeconds / 60),
        customerPricePerMinuteTzs: rate,
        customerPricePerSecondTzs: rate / 60,
        estimatedChargeTzs: charge,
        walletBalanceTzs,
        enabled: configured() && rate > 0 && walletBalanceTzs >= charge,
      });
    } catch (error) {
      res.status(503).json({ error: error.message || 'Imeshindikana kukagua huduma ya Music.' });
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

    const rate = Number(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='studio_music_minute_tzs'").get()?.customer_price || 0);
    if (!Number.isFinite(rate) || rate <= 0) return res.status(503).json({ error: 'Bei ya Music bado haijaidhinishwa na Admin.' });
    const charge = Math.ceil(durationSeconds / 60) * rate;
    if (Number(req.body?.expectedChargeTzs) !== charge) {
      return res.status(409).json({ error: 'Bei imebadilika. Tafadhali angalia makadirio mapya.', estimatedChargeTzs: charge });
    }
    if (await pgCashWalletBalance(walletPool, req.user.id) < charge) {
      return res.status(402).json({ error: 'Salio la Wallet halitoshi. Unahitaji TZS ' + charge.toLocaleString('en-US') + '.' });
    }
    const dailyKey = 'studio_music:u' + req.user.id;
    if (used(dailyKey) >= Math.max(1, Number(env.STUDIO_MUSIC_DAILY || 5))) {
      return res.status(429).json({ error: 'Umefikia kikomo cha Music Generator cha leo. Jaribu kesho.' });
    }

    try {
      await pgConsumeWalletCredits(walletPool, req.user.id, 'cash', charge, 'Mlimani Music reservation (' + durationSeconds + ' sekunde)');
    } catch {
      return res.status(402).json({ error: 'Salio limebadilika. Tafadhali angalia Wallet yako tena.' });
    }

    bump(dailyKey);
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
      reserved = false;
      res.set({
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(audio.length),
        'Content-Disposition': 'attachment; filename="mlimani-music.mp3"',
        'Cache-Control': 'private, no-store',
        'X-Studio-Charged-Tzs': String(charge),
      });
      return res.send(audio);
    } catch (error) {
      if (reserved) {
        try {
          await pgCreditCashWallet(walletPool, req.user.id, charge, 'studio-music-refund:' + randomUUID(), 'Refund ya Mlimani Music iliyoshindwa');
        } catch (refundError) {
          console.error('Mlimani Music refund FAILED:', refundError.message);
        }
      }
      bump(dailyKey, -1);
      console.error('Mlimani ACE-Step Music:', error.message);
      return res.status(502).json({ error: 'Imeshindikana kutengeneza muziki kwa sasa. Salio limerudishwa ikiwa provider ameshindwa.' });
    }
  });
}
