import { randomUUID } from 'node:crypto';


const DEFAULT_PLANS = [
  ['free','Bure',0,0,30,0,0,0,0,0,'active'],
  ['kawaida','Kawaida',10000,10000,30,1,10000,0,0,0,'active'],
  ['biashara','Biashara',30000,30000,30,10,30000,0,0,0,'active'],
  ['kampuni','Kampuni',100000,100000,30,50,100000,0,0,0,'active'],
];
const DEFAULT_PRICING = [
  ['chat','Chat','chat','per_1000_tokens',0,0,'TZS','Gharama na bei bado hazijathibitishwa'],
  ['video','Video','video','per_video_5s',0,0,'TZS','Gharama na bei bado hazijathibitishwa'],
  ['live_talk','Live Talk','live_talk','per_minute',0,0,'TZS','Gharama na bei bado hazijathibitishwa'],
  ['advertisement_15','Advertisement 15s','advertisement','per_ad',0,150,'credits','Bei ya majaribio; si bei rasmi'],
  ['advertisement_30','Advertisement 30s','advertisement','per_ad',0,250,'credits','Bei ya majaribio; si bei rasmi'],
  ['image','Image','image','per_image',0,0,'TZS','Gharama na bei bado hazijathibitishwa'],
  ['markup_multiplier','Supplier markup multiplier','billing','multiplier',0,4,'x','Bei ya matumizi = gharama ya mtoa huduma ×4; Admin anaweza kuongeza'],
  ['usd_tzs','USD/TZS exchange rate','billing','exchange_rate',0,2600,'TZS/USD','Weka kiwango cha sasa cha kubadilisha USD kwenda TZS'],
  ['video_5s_tzs','Video ya sekunde 5','video','per_5_seconds',0,0,'TZS','Bei ya mteja kwa kila sekunde 5; weka baada ya kuthibitisha gharama.'],
  ['video_realistic_5s_tzs','AI Video – Avatar halisi (sekunde 5)','studio_video','per_5_seconds',0,0,'TZS','Bei ya juu kwa avatar ya mtu halisi; weka baada ya kuthibitisha gharama za provider.'],
  ['video_stylized_5s_tzs','AI Video – Avatar ya mtindo (sekunde 5)','studio_video','per_5_seconds',0,0,'TZS','Bei ya kati kwa avatar ya kisanii/isiyo halisi kabisa; weka baada ya kuthibitisha gharama.'],
  ['video_cartoon_5s_tzs','AI Video – Katuni (sekunde 5)','studio_video','per_5_seconds',0,0,'TZS','Bei ya chini kwa avatar ya katuni; weka baada ya kuthibitisha gharama.'],
  ['live_talk_minute_tzs','Live Talk kwa dakika','live_talk','per_minute',0,0,'TZS','Bei ya mteja kwa dakika moja; weka baada ya kuthibitisha gharama.'],
  ['advertisement_15_tzs','Tangazo la sekunde 15','advertisement','per_ad',0,0,'TZS','Bei ya mteja kwa tangazo la sekunde 15; weka baada ya kuthibitisha gharama.'],
  ['studio_music_minute_tzs','Mlimani Studio Music kwa dakika','studio_music','per_minute',0,0,'TZS','Bei ya mteja kwa dakika ya muziki; weka baada ya kuthibitisha gharama za provider na leseni.'],
  ['studio_voice_minute_tzs','Mlimani Studio Voice-over kwa dakika','studio_voice','per_minute',0,0,'TZS','Bei ya mteja kwa dakika ya sauti; weka baada ya kuthibitisha gharama za provider.'],
  ['studio_video_second_tzs','Mlimani Studio AI Video kwa sekunde','studio_video','per_second',0,0,'TZS','Bei ya mteja kwa sekunde; bei ya AI video haijawashwa mpaka Admin athibitishe gharama.'],
  ['studio_film_minute_tzs','Legacy · Studio Film kwa dakika (haitumiki)','studio_film','legacy_per_minute',0,0,'TZS','Mpangilio wa zamani; Long Video Creator sasa hutumia bei kwa sekunde.'],
  ['studio_film_second_tzs','Long Video Creator kwa sekunde','studio_film','per_second',0,0,'TZS','Bei ya kila sekunde ya video iliyozalishwa; weka baada ya kuthibitisha gharama za provider na rendering. Huduma hubaki imezimwa bei ikiwa 0.'],
  ['studio_motion_second_tzs','Mlimani Motion Studio kwa sekunde','studio_motion','per_second',0,0,'TZS','Bei ya mteja kwa sekunde; weka baada ya kuthibitisha gharama za Runway/Luma.'],
  ['studio_avatar_video_second_tzs','Mlimani Avatar Video kwa sekunde','studio_avatar_video','per_second',0,0,'TZS','Bei ya mteja kwa sekunde; weka baada ya kuthibitisha gharama za HeyGen.'],
  ['studio_animation_tzs','Mlimani Animation Studio kwa kazi','studio_animation','per_animation',0,0,'TZS','Bei ya mteja kwa animation moja; weka baada ya kuchagua model na kuthibitisha gharama za Replicate.'],
  ['fal_image_tzs','fal.ai Image','studio_fal','per_image',0,0,'TZS','Bei ya mteja kwa picha; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_video_second_tzs','fal.ai Video','studio_fal','per_second',0,0,'TZS','Bei ya mteja kwa sekunde ya video; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_music_minute_tzs','fal.ai Music','studio_fal','per_minute',0,0,'TZS','Bei ya mteja kwa dakika ya muziki; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_voice_1000_chars_tzs','fal.ai Voice','studio_fal','per_1000_chars',0,0,'TZS','Bei ya mteja kwa herufi 1,000; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_speech_minute_tzs','fal.ai Speech','studio_fal','per_minute',0,0,'TZS','Bei ya mteja kwa dakika ya speech recognition; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_animation_tzs','fal.ai Animation','studio_fal','per_job',0,0,'TZS','Bei ya mteja kwa animation moja; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_motion_second_tzs','fal.ai Motion','studio_fal','per_second',0,0,'TZS','Bei ya mteja kwa sekunde ya motion; weka baada ya kuthibitisha bei ya supplier.'],
  ['fal_avatar_video_second_tzs','fal.ai Avatar Video','studio_fal','per_second',0,0,'TZS','Bei ya mteja kwa sekunde ya avatar video; weka baada ya kuthibitisha bei ya supplier.'],
];

export async function initializePostgresBilling(db) {
  const now = Date.now();
  await db.transaction(async tx => {
    for (const plan of DEFAULT_PLANS) {
      await tx.query(
        `INSERT INTO subscription_plans
         (plan_key,name,monthly_price_tzs,monthly_credits,duration_days,bots,chat_credits,video_credits,live_talk_credits,advertisement_credits,status,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(plan_key) DO NOTHING`,
        [...plan, now],
      );
    }
    for (const price of DEFAULT_PRICING) {
      await tx.query(
        `INSERT INTO admin_pricing
         (config_key,label,service,unit,provider_cost,customer_price,currency,notes,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(config_key) DO NOTHING`,
        [...price, now],
      );
    }
  });
}

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}


export async function creditCashWalletInTransaction(tx, userId, amount, reference, description = 'Kuongeza salio la Wallet') {
  const value = number(amount), ref = String(reference || '').trim();
  if (value <= 0 || !ref) throw new Error('Kiasi au kumbukumbu ya malipo si sahihi.');
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ref]);
  const existing = await tx.query('SELECT id FROM credits_ledger WHERE reference=$1 LIMIT 1', [ref]);
  if (existing.rows[0]) {
    const balance = await tx.query(
      "SELECT COALESCE(SUM(balance),0) AS balance FROM wallet_balances WHERE user_id=$1 AND service='cash' AND (expires_at IS NULL OR expires_at>$2)",
      [userId, Date.now()],
    );
    return { credited: false, balance: number(balance.rows[0]?.balance), ledgerId: existing.rows[0].id };
  }
  const now = Date.now();
  const updated = await tx.query(
    `INSERT INTO wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
     VALUES($1,'cash','purchased',$2,NULL,$3)
     ON CONFLICT(user_id,service,bucket)
     DO UPDATE SET balance=wallet_balances.balance+EXCLUDED.balance,expires_at=NULL,updated_at=EXCLUDED.updated_at
     RETURNING balance`,
    [userId, value, now],
  );
  const balance = number(updated.rows[0]?.balance);
  const ledger = await tx.query(
    `INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
     VALUES($1,'cash','purchased','cash_topup',$2,$3,$4,$5,$6) RETURNING id`,
    [userId, value, balance, ref, String(description).slice(0, 300), now],
  );
  return { credited: true, balance, ledgerId: ledger.rows[0]?.id ?? null };
}


export async function consumeWalletCreditsInTransaction(tx, userId, service, amount, description = 'Matumizi ya huduma') {
  const charge = number(amount);
  if (charge <= 0) return { consumed: 0, remaining: 0, touched: [] };
  const now = Date.now();
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(userId) + ':' + String(service)]);
  const locked = await tx.query(
    `SELECT bucket,balance,expires_at FROM wallet_balances
     WHERE user_id=$1 AND service=$2
     ORDER BY CASE bucket WHEN 'subscription' THEN 0 ELSE 1 END FOR UPDATE`,
    [userId, service],
  );
  let remaining = charge;
  const touched = [];
  for (const row of locked.rows) {
    if (row.expires_at != null && number(row.expires_at) <= now) continue;
    const before = Math.max(0, number(row.balance));
    const take = Math.min(before, remaining);
    if (take <= 0) continue;
    const after = Math.max(0, before - take);
    await tx.query(
      'UPDATE wallet_balances SET balance=$1,updated_at=$2 WHERE user_id=$3 AND service=$4 AND bucket=$5',
      [after, now, userId, service, row.bucket],
    );
    await tx.query(
      `INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
       VALUES($1,$2,$3,'usage_debit',$4,$5,$6,$7,$8)`,
      [userId, service, row.bucket, -take, after, 'usage:' + randomUUID(), String(description).slice(0, 300), now],
    );
    touched.push({ bucket: row.bucket, amount: take, balance: after });
    remaining = Math.max(0, remaining - take);
  }
  if (remaining > 0.000001) {
    throw Object.assign(new Error('Salio la Wallet halitoshi. Tafadhali ongeza credits au chagua mpango mwingine.'), { code: 'INSUFFICIENT_WALLET' });
  }
  const result = await tx.query(
    'SELECT COALESCE(SUM(balance),0) AS balance FROM wallet_balances WHERE user_id=$1 AND service=$2 AND (expires_at IS NULL OR expires_at>$3)',
    [userId, service, now],
  );
  return { consumed: charge, remaining: number(result.rows[0]?.balance), touched };
}

export function createPostgresBilling(db) {
  if (!db || typeof db.query !== 'function' || typeof db.transaction !== 'function') {
    throw new TypeError('PostgreSQL database adapter is required.');
  }

  async function walletAvailable(userId, service, executor = db) {
    const now = Date.now();
    const result = await executor.query(
      'SELECT COALESCE(SUM(balance), 0) AS balance FROM wallet_balances WHERE user_id=$1 AND service=$2 AND (expires_at IS NULL OR expires_at>$3)',
      [userId, service, now],
    );
    return Math.max(0, number(result.rows[0]?.balance));
  }

  async function cashWalletBalance(userId, executor = db) {
    return walletAvailable(userId, 'cash', executor);
  }

  async function walletModeEnabled(userId, service) {
    const result = await db.query(
      "SELECT 1 FROM credits_ledger WHERE user_id=$1 AND service=$2 AND entry_type='subscription_credit' LIMIT 1",
      [userId, service],
    );
    return result.rows.length > 0;
  }

  async function creditCashWallet(userId, amount, reference, description = 'Kuongeza salio la Wallet') {
    const value = number(amount);
    const ref = String(reference || '').trim();
    if (value <= 0 || !ref) throw new Error('Kiasi au kumbukumbu ya malipo si sahihi.');

    try {
      return await db.transaction(async tx => {
        // Serialize duplicate callbacks for the same provider reference, including
        // the case where two callbacks arrive before a ledger row exists.
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ref]);
        const existing = await tx.query(
          'SELECT id FROM credits_ledger WHERE reference=$1 LIMIT 1',
          [ref],
        );
        if (existing.rows[0]) {
          return { credited: false, balance: await cashWalletBalance(userId, tx), ledgerId: existing.rows[0].id };
        }

        const now = Date.now();
        const updated = await tx.query(
          `INSERT INTO wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
           VALUES($1,'cash','purchased',$2,NULL,$3)
           ON CONFLICT(user_id,service,bucket)
           DO UPDATE SET balance=wallet_balances.balance+EXCLUDED.balance,expires_at=NULL,updated_at=EXCLUDED.updated_at
           RETURNING balance`,
          [userId, value, now],
        );
        const balance = number(updated.rows[0]?.balance);
        const ledger = await tx.query(
          `INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
           VALUES($1,'cash','purchased','cash_topup',$2,$3,$4,$5,$6)
           RETURNING id`,
          [userId, value, balance, ref, String(description).slice(0, 300), now],
        );
        return { credited: true, balance, ledgerId: ledger.rows[0]?.id ?? null };
      });
    } catch (error) {
      // The unique reference remains the final guard if a caller bypasses the
      // advisory-lock convention or a legacy writer races this transaction.
      if (error.code === '23505') {
        const existing = await db.query('SELECT id FROM credits_ledger WHERE reference=$1 LIMIT 1', [ref]);
        if (existing.rows[0]) {
          return { credited: false, balance: await cashWalletBalance(userId), ledgerId: existing.rows[0].id };
        }
      }
      throw error;
    }
  }

  async function consumeWalletCredits(userId, service, amount, description = 'Matumizi ya huduma') {
    const charge = number(amount);
    if (charge <= 0) return { consumed: 0, remaining: await walletAvailable(userId, service), touched: [] };

    return db.transaction(async tx => {
      const now = Date.now();
      const locked = await tx.query(
        `SELECT bucket,balance,expires_at FROM wallet_balances
         WHERE user_id=$1 AND service=$2
         ORDER BY CASE bucket WHEN 'subscription' THEN 0 ELSE 1 END
         FOR UPDATE`,
        [userId, service],
      );
      let remaining = charge;
      const touched = [];
      for (const row of locked.rows) {
        if (row.expires_at != null && number(row.expires_at) <= now) continue;
        const before = Math.max(0, number(row.balance));
        const take = Math.min(before, remaining);
        if (take <= 0) continue;
        const after = Math.max(0, before - take);
        await tx.query(
          'UPDATE wallet_balances SET balance=$1,updated_at=$2 WHERE user_id=$3 AND service=$4 AND bucket=$5',
          [after, now, userId, service, row.bucket],
        );
        await tx.query(
          `INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
           VALUES($1,$2,$3,'usage_debit',$4,$5,$6,$7,$8)`,
          [userId, service, row.bucket, -take, after, 'usage:' + randomUUID(), String(description).slice(0, 300), now],
        );
        touched.push({ bucket: row.bucket, amount: take, balance: after });
        remaining = Math.max(0, remaining - take);
      }
      if (remaining > 0.000001) {
        throw Object.assign(
          new Error('Salio la Wallet halitoshi. Tafadhali ongeza credits au chagua mpango mwingine.'),
          { code: 'INSUFFICIENT_WALLET' },
        );
      }
      return { consumed: charge, remaining: await walletAvailable(userId, service, tx), touched };
    });
  }

  return { walletAvailable, cashWalletBalance, walletModeEnabled, creditCashWallet, consumeWalletCredits };
}
