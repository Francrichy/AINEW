import { createHash, randomUUID } from 'node:crypto';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export function registerPostgresApiChatRoute(app, {
  db, wallet, cheapest, plans, env = process.env, apiRpm = 30, apiMax = 4000,
  base = 'Wewe ni Mlimani AI, msaidizi wa akili bandia anayejibu kwa usahihi na kwa adabu.',
  refusal = 'Mimi ni Mlimani AI. Siwezi kushiriki maelezo ya kiufundi kuhusu jinsi nilivyotengenezwa.',
  askPattern = /(umetengenezwa|umeundwa|ulitengenezwa|uliundwa|who (made|built|created|trained|developed) you|what (model|llm|ai|api) (are you|do you use|is this|powers)|powered by|system prompt)/i,
  fetchImpl = globalThis.fetch, now = () => Date.now(), hits = new Map(),
}) {
  if (!db?.query || !wallet?.cashWalletBalance || !wallet?.consumeWalletCredits || !wallet?.walletAvailable || !wallet?.walletModeEnabled || typeof cheapest !== 'function') {
    throw new TypeError('PostgreSQL database, wallet and model selector are required.');
  }
  const apiError = (res, code, message) => res.status(code).json({ error: { message } });
  const digest = key => createHash('sha256').update(key).digest('hex');

  app.post('/v1/chat', asyncRoute(async (req, res) => {
    const match = String(req.headers.authorization || '').match(/^Bearer (mlm_[a-f0-9]{48})$/);
    if (!match) return apiError(res, 401, 'Ufunguo wa API si sahihi.');
    const keyResult = await db.query('SELECT * FROM api_keys WHERE hash=$1 AND revoked=0', [digest(match[1])]);
    const apiKey = keyResult.rows[0];
    if (!apiKey) return apiError(res, 401, 'Ufunguo wa API si sahihi.');
    const userResult = await db.query('SELECT * FROM users WHERE id=$1', [apiKey.user_id]);
    const user = userResult.rows[0];
    if (!user) return apiError(res, 401, 'Akaunti ya API haipatikani.');
    if (user.plan !== 'free' && number(user.expires) < now()) {
      await db.query("UPDATE users SET plan='free',credit_used=0 WHERE id=$1", [user.id]);
      user.plan = 'free'; user.credit_used = 0;
    }
    if (user.plan === 'free' && await wallet.cashWalletBalance(user.id) <= 0) return apiError(res, 402, 'Ongeza salio la Wallet kutumia API.');
    const windowStart = now() - 60000;
    const recent = (hits.get(apiKey.id) || []).filter(timestamp => timestamp > windowStart);
    if (recent.length >= apiRpm) return apiError(res, 429, `Maombi mengi mno. Kikomo ni ${apiRpm} kwa dakika.`);
    hits.set(apiKey.id, [...recent, now()]);
    const messages = (Array.isArray(req.body?.messages) ? req.body.messages : []).slice(-30)
      .filter(item => ['user','assistant','system'].includes(item?.role))
      .map(item => ({ role: item.role, content: String(item.content || '').slice(0, 8000) }))
      .filter(item => item.content);
    if (!messages.length || messages.at(-1).role !== 'user') return apiError(res, 400, 'messages lazima iishie na ujumbe wa user.');
    const plan = plans[user.plan] || plans.free;
    if (!plan) return apiError(res, 403, 'Mpango wa akaunti haupatikani.');
    const id = 'mlm-' + randomUUID(), created = Math.floor(now() / 1000);
    const shape = (content, usage) => ({ id, object: 'chat.completion', created, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage });
    if (askPattern.test(messages.at(-1).content)) return res.json(shape(refusal, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cost_tzs: 0 }));
    const cashBalance = await wallet.cashWalletBalance(user.id);
    const cashPayg = cashBalance > 0;
    const chatMode = await wallet.walletModeEnabled(user.id, 'chat');
    if (!cashPayg && (chatMode ? await wallet.walletAvailable(user.id, 'chat') <= 0 : user.plan === 'free' || number(user.credit_used) >= number(plan.price))) {
      return apiError(res, 402, 'Salio la Wallet halitoshi. Ongeza salio kuendelea.');
    }
    try {
      const models = await cheapest(plan.tier);
      if (!models?.length) throw new Error('Hakuna modeli inayopatikana.');
      const pricing = await db.query("SELECT config_key,customer_price FROM admin_pricing WHERE config_key = ANY($1::text[])", [['markup_multiplier','usd_tzs']]);
      const rates = Object.fromEntries(pricing.rows.map(row => [row.config_key, number(row.customer_price)]));
      const markup = Math.max(4, rates.markup_multiplier || number(env.MARKUP) || 4);
      const fx = rates.usd_tzs > 0 ? rates.usd_tzs : number(env.USD_TZS) || 2600;
      const response = await fetchImpl((env.OPENROUTER_URL || 'https://openrouter.ai/api/v1') + '/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { Authorization: 'Bearer ' + env.OPENROUTER_API_KEY, 'Content-Type': 'application/json', 'HTTP-Referer': env.SITE_URL || 'https://mlimani.net', 'X-Title': 'Mlimani API' },
        body: JSON.stringify({ model: models[0].id, models: models.map(model => model.id), max_tokens: Math.min(number(req.body?.max_tokens) || 1000, apiMax), usage: { include: true }, messages: [{ role: 'system', content: base }, ...messages] }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.choices?.[0]) throw new Error(data.error?.message || 'Mtoa huduma ameshindwa kujibu.');
      const usage = data.usage || {};
      const usd = number(usage.cost) || (number(usage.prompt_tokens) * number(models[0].p) + number(usage.completion_tokens) * number(models[0].c));
      const charge = usd * markup * fx;
      if (charge > 0 && cashPayg) await wallet.consumeWalletCredits(user.id, 'cash', charge, 'Matumizi ya Mlimani API');
      else if (charge > 0 && chatMode) await wallet.consumeWalletCredits(user.id, 'chat', charge, 'Matumizi ya Mlimani API');
      else if (charge > 0) await db.query('UPDATE users SET credit_used=credit_used+$1 WHERE id=$2', [charge, user.id]);
      await db.query('UPDATE api_keys SET last_used=$1 WHERE id=$2 AND user_id=$3', [now(), apiKey.id, user.id]);
      const promptTokens = number(usage.prompt_tokens), completionTokens = number(usage.completion_tokens);
      return res.json(shape(data.choices[0].message.content, { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens, cost_tzs: Math.round(charge * 100) / 100 }));
    } catch (error) {
      console.error('PostgreSQL API chat error:', error.message);
      return apiError(res, error.code === 'INSUFFICIENT_WALLET' ? 402 : 502, error.code === 'INSUFFICIENT_WALLET' ? 'Salio la Chat Wallet halitoshi.' : 'Huduma ina shida kwa sasa. Jaribu tena baadaye.');
    }
  }));
  return app;
}
