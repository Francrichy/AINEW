import { randomUUID } from 'node:crypto';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS ainew_wallet_balances (
    user_id BIGINT NOT NULL,
    service TEXT NOT NULL,
    bucket TEXT NOT NULL CHECK (bucket IN ('subscription','purchased')),
    balance NUMERIC(18,6) NOT NULL DEFAULT 0 CHECK (balance >= 0),
    expires_at BIGINT,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, service, bucket)
  );
  CREATE TABLE IF NOT EXISTS ainew_wallet_ledger (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    service TEXT NOT NULL,
    bucket TEXT NOT NULL CHECK (bucket IN ('subscription','purchased')),
    entry_type TEXT NOT NULL,
    amount NUMERIC(18,6) NOT NULL,
    balance_after NUMERIC(18,6) NOT NULL,
    reference TEXT UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ainew_wallet_ledger_user_created
    ON ainew_wallet_ledger(user_id, created_at DESC, id DESC);
  CREATE TABLE IF NOT EXISTS ainew_wallet_payments (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    plan TEXT NOT NULL,
    phone TEXT,
    ref TEXT NOT NULL UNIQUE,
    created BIGINT NOT NULL,
    amount_tzs BIGINT NOT NULL CHECK (amount_tzs > 0),
    status TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'pawapay',
    provider_status TEXT,
    rejection_reason TEXT,
    updated_at BIGINT NOT NULL
  );
  ALTER TABLE ainew_wallet_payments ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
  CREATE INDEX IF NOT EXISTS ainew_wallet_payments_user_created
    ON ainew_wallet_payments(user_id, created DESC);
  CREATE TABLE IF NOT EXISTS ainew_wallet_migrations (
    migration_key TEXT PRIMARY KEY,
    applied_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ainew_studio_video_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    plan_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    starts_at BIGINT NOT NULL,
    ends_at BIGINT NOT NULL,
    payment_id BIGINT NOT NULL UNIQUE,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ainew_studio_video_subscriptions_user ON ainew_studio_video_subscriptions(user_id,ends_at DESC);
`;

const number = value => Number(value || 0);
const cleanDescription = value => String(value || '').slice(0, 300);

async function inTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

async function readBalance(client, userId, service) {
  const result = await client.query(
    `SELECT COALESCE(SUM(balance),0) AS balance
       FROM ainew_wallet_balances
      WHERE user_id=$1 AND service=$2
        AND (expires_at IS NULL OR expires_at>$3)`,
    [userId, service, Date.now()],
  );
  return number(result.rows[0]?.balance);
}

export async function initializePostgresWallet(pool) {
  if (!pool) throw new Error('PostgreSQL pool haijaunganishwa; Wallet ya kudumu haiwezi kuanzishwa.');
  await pool.query(SCHEMA);
}

export async function walletModeEnabled(pool, userId, service) {
  const result = await pool.query(
    `SELECT 1 FROM ainew_wallet_ledger
      WHERE user_id=$1 AND service=$2 AND entry_type='subscription_credit'
      LIMIT 1`,
    [userId, service],
  );
  return result.rowCount > 0;
}

export async function walletAvailable(pool, userId, service) {
  const result = await pool.query(
    `SELECT COALESCE(SUM(balance),0) AS balance
       FROM ainew_wallet_balances
      WHERE user_id=$1 AND service=$2
        AND (expires_at IS NULL OR expires_at>$3)`,
    [userId, service, Date.now()],
  );
  return number(result.rows[0]?.balance);
}

export async function cashWalletBalance(pool, userId) {
  return walletAvailable(pool, userId, 'cash');
}

export async function creditCashWallet(pool, userId, amount, reference, description = 'Kuongeza salio la Wallet') {
  const value = Number(amount);
  const ref = String(reference || '').trim();
  if (!Number.isFinite(value) || value <= 0 || !ref) throw new Error('Kiasi au kumbukumbu ya malipo si sahihi.');

  return inTransaction(pool, async client => {
    // Serialize requests sharing a payment reference before checking the ledger.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ref]);
    const duplicate = await client.query(
      'SELECT id,user_id,amount,balance_after FROM ainew_wallet_ledger WHERE reference=$1 FOR UPDATE',
      [ref],
    );
    if (duplicate.rowCount) {
      const row = duplicate.rows[0];
      if (String(row.user_id) !== String(userId) || Math.abs(number(row.amount) - value) > 0.000001) {
        throw new Error('Kumbukumbu ya muamala imetumika kwa malipo tofauti.');
      }
      return { credited: false, balance: await readBalance(client, userId, 'cash'), ledgerId: number(row.id) };
    }

    const now = Date.now();
    await client.query(
      `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
       VALUES($1,'cash','purchased',0,NULL,$2)
       ON CONFLICT(user_id,service,bucket) DO NOTHING`,
      [userId, now],
    );
    const locked = await client.query(
      `SELECT balance FROM ainew_wallet_balances
        WHERE user_id=$1 AND service='cash' AND bucket='purchased'
        FOR UPDATE`,
      [userId],
    );
    const balance = number(locked.rows[0]?.balance) + value;
    await client.query(
      `UPDATE ainew_wallet_balances SET balance=$1,expires_at=NULL,updated_at=$2
        WHERE user_id=$3 AND service='cash' AND bucket='purchased'`,
      [balance, now, userId],
    );
    const inserted = await client.query(
      `INSERT INTO ainew_wallet_ledger
       (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
       VALUES($1,'cash','purchased','cash_topup',$2,$3,$4,$5,$6)
       RETURNING id`,
      [userId, value, balance, ref, cleanDescription(description), now],
    );
    return { credited: true, balance, ledgerId: number(inserted.rows[0].id) };
  });
}

export async function consumeWalletCredits(pool, userId, service, amount, description = 'Matumizi ya huduma', idempotencyKey = null) {
  const charge = Number(amount);
  if (!Number.isFinite(charge) || charge <= 0) {
    return { consumed: 0, remaining: await walletAvailable(pool, userId, service), touched: [] };
  }

  const operationKey = String(idempotencyKey || 'usage:' + randomUUID()).trim();
  if (!operationKey) throw new Error('Kumbukumbu ya matumizi si sahihi.');
  return inTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [operationKey]);
    const prior = await client.query(
      'SELECT COALESCE(SUM(ABS(amount)),0) AS amount FROM ainew_wallet_ledger WHERE user_id=$1 AND service=$2 AND reference = ANY($3::text[])',
      [userId, service, [operationKey + ':subscription', operationKey + ':purchased']],
    );
    const priorAmount = number(prior.rows[0]?.amount);
    if (priorAmount > 0) {
      if (Math.abs(priorAmount - charge) > 0.000001) {
        throw new Error('Kumbukumbu ya matumizi imetumika kwa kiasi tofauti.');
      }
      return { consumed: charge, remaining: await readBalance(client, userId, service), touched: [], alreadyConsumed: true };
    }
    const now = Date.now();
    // Create both buckets before locking so concurrent first-use requests serialize.
    for (const bucket of ['subscription', 'purchased']) {
      await client.query(
        `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
         VALUES($1,$2,$3,0,NULL,$4) ON CONFLICT(user_id,service,bucket) DO NOTHING`,
        [userId, service, bucket, now],
      );
    }
    const rows = await client.query(
      `SELECT bucket,balance,expires_at FROM ainew_wallet_balances
        WHERE user_id=$1 AND service=$2
        ORDER BY CASE bucket WHEN 'subscription' THEN 0 ELSE 1 END
        FOR UPDATE`,
      [userId, service],
    );
    let remaining = charge;
    const touched = [];
    for (const row of rows.rows) {
      if (row.expires_at != null && number(row.expires_at) <= now) continue;
      const before = number(row.balance);
      const take = Math.min(before, remaining);
      if (take <= 0) continue;
      const after = Math.max(0, before - take);
      await client.query(
        `UPDATE ainew_wallet_balances SET balance=$1,updated_at=$2
          WHERE user_id=$3 AND service=$4 AND bucket=$5`,
        [after, now, userId, service, row.bucket],
      );
      await client.query(
        `INSERT INTO ainew_wallet_ledger
         (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
         VALUES($1,$2,$3,'usage_debit',$4,$5,$6,$7,$8)`,
        [userId, service, row.bucket, -take, after, operationKey + ':' + row.bucket, cleanDescription(description), now],
      );
      touched.push({ bucket: row.bucket, amount: take, balance: after });
      remaining = Math.max(0, remaining - take);
    }
    if (remaining > 0.000001) {
      const error = new Error('Salio la Wallet halitoshi. Tafadhali ongeza credits au chagua mpango mwingine.');
      error.code = 'INSUFFICIENT_WALLET';
      throw error;
    }
    return { consumed: charge, remaining: await readBalance(client, userId, service), touched };
  });
}

export async function listWalletLedger(pool, userId, limit = 30) {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 30)));
  const result = await pool.query(
    `SELECT id,service,bucket,entry_type,amount,balance_after,reference,description,created_at
       FROM ainew_wallet_ledger WHERE user_id=$1
      ORDER BY created_at DESC,id DESC LIMIT $2`,
    [userId, safeLimit],
  );
  return result.rows.map(row => ({
    ...row,
    id: number(row.id),
    amount: number(row.amount),
    balance_after: number(row.balance_after),
    created_at: number(row.created_at),
  }));
}

export async function withPostgresWalletTransaction(pool, callback) {
  return inTransaction(pool, callback);
}


/**
 * One-time, non-destructive import of recoverable SQLite Wallet rows.
 * Existing PostgreSQL balances are never overwritten and ledger references
 * remain unique so a restart cannot replay credits.
 */
export async function importLegacyWalletSnapshot(pool, snapshot, migrationKey = 'sqlite_wallet_to_postgres_v1') {
  if (!snapshot || !Array.isArray(snapshot.balances) || !Array.isArray(snapshot.ledger) || !Array.isArray(snapshot.payments)) {
    throw new Error('Legacy Wallet snapshot haijakamilika.');
  }
  return inTransaction(pool, async client => {
    const seen = await client.query(
      'SELECT 1 FROM ainew_wallet_migrations WHERE migration_key=$1',
      [migrationKey],
    );
    if (seen.rowCount) return { imported: false, reason: 'already_migrated' };

    for (const row of snapshot.balances) {
      await client.query(
        `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,service,bucket) DO NOTHING`,
        [row.user_id, row.service, row.bucket, number(row.balance), row.expires_at ?? null, number(row.updated_at) || Date.now()],
      );
    }
    for (const row of snapshot.ledger) {
      const reference = String(row.reference || 'legacy-ledger:' + row.id);
      await client.query(
        `INSERT INTO ainew_wallet_ledger
         (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT(reference) DO NOTHING`,
        [row.user_id, row.service, row.bucket, row.entry_type, number(row.amount),
          number(row.balance_after), reference, cleanDescription(row.description), number(row.created_at) || Date.now()],
      );
    }
    for (const row of snapshot.payments) {
      if (!row.ref || Math.round(number(row.amount_tzs)) <= 0 || !row.user_id) continue;
      await client.query(
        `INSERT INTO ainew_wallet_payments
         (user_id,plan,phone,ref,created,amount_tzs,status,provider,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'pawapay',$8)
         ON CONFLICT(ref) DO NOTHING`,
        [row.user_id, row.plan, row.phone || null, String(row.ref), number(row.created),
          Math.round(number(row.amount_tzs)), String(row.status || 'pending'), number(row.created) || Date.now()],
      );
    }
    await client.query(
      'INSERT INTO ainew_wallet_migrations(migration_key,applied_at) VALUES($1,$2)',
      [migrationKey, Date.now()],
    );
    return {
      imported: true,
      balances: snapshot.balances.length,
      ledger: snapshot.ledger.length,
      payments: snapshot.payments.length,
    };
  });
}


export async function listWalletHistory(pool, userId, limit = 30) {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 30)));
  const [ledger, payments] = await Promise.all([
    listWalletLedger(pool, userId, 100),
    pool.query(
      `SELECT id,phone,ref,status,created,amount_tzs,rejection_reason
         FROM ainew_wallet_payments
        WHERE user_id=$1 AND plan='wallet_topup'
        ORDER BY created DESC,id DESC LIMIT $2`,
      [userId, safeLimit],
    ),
  ]);
  const ledgerReferences = new Set(ledger.map(row => String(row.reference || '')));
  const paymentRows = payments.rows
    .filter(row => !(String(row.status).toLowerCase() === 'approved' && (ledgerReferences.has(String(row.ref || '')) || ledgerReferences.has('pawapay:' + String(row.ref || '')) || ledgerReferences.has('clickpesa_manual:' + String(row.ref || '')))))
    .map(row => {
      const status = String(row.status || '').toLowerCase();
      return {
        id: -number(row.id),
        service: 'cash',
        bucket: 'purchased',
        entry_type: status === 'approved' ? 'cash_topup' : status === 'rejected' ? 'cash_topup_rejected' : 'cash_topup_pending',
        amount: number(row.amount_tzs),
        balance_after: null,
        reference: row.ref,
        description: status === 'approved' ? 'Malipo ya kuongeza salio yamethibitishwa'
          : status === 'rejected' ? 'Ombi la kuongeza salio limekataliwa' + (row.rejection_reason ? ': ' + cleanDescription(row.rejection_reason) : '')
            : 'Ombi la kuongeza salio linasubiri uthibitisho',
        rejection_reason: row.rejection_reason ? cleanDescription(row.rejection_reason) : null,
        status: row.status,
        phone: row.phone || null,
        created_at: number(row.created),
        source: 'payment',
      };
    });
  return [...ledger.map(row => ({ ...row, source: 'ledger' })), ...paymentRows]
    .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0))
    .slice(0, safeLimit);
}


export async function createWalletPayment(pool, { userId, phone, depositId, amountTzs }) {
  const now = Date.now();
  const result = await pool.query(
    `INSERT INTO ainew_wallet_payments(user_id,plan,phone,ref,created,amount_tzs,status,provider,updated_at)
     VALUES($1,'wallet_topup',$2,$3,$4,$5,'pending','pawapay',$4)
     RETURNING id,user_id,plan,phone,ref,created,amount_tzs,status`,
    [userId, phone, depositId, now, Math.round(Number(amountTzs))],
  );
  return result.rows[0];
}

export async function getWalletPayment(pool, depositId, userId = null) {
  const result = await pool.query(
    `SELECT * FROM ainew_wallet_payments
      WHERE ref=$1 AND ($2::bigint IS NULL OR user_id=$2)
      LIMIT 1`,
    [depositId, userId],
  );
  return result.rows[0] || null;
}

export async function setWalletPaymentStatus(pool, depositId, status, providerStatus = null, rejectionReason = null) {
  const result = await pool.query(
    `UPDATE ainew_wallet_payments SET status=$1,provider_status=$2,rejection_reason=$3,updated_at=$4
      WHERE ref=$5 AND status='pending' RETURNING id`,
    [status, providerStatus, rejectionReason ? cleanDescription(rejectionReason) : null, Date.now(), depositId],
  );
  return result.rowCount === 1;
}

export async function applyVerifiedWalletTopup(pool, depositId, expectedAmount) {
  const amount = Math.round(Number(expectedAmount));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Kiasi cha top-up si sahihi.');
  return inTransaction(pool, async client => {
    const lockedPayment = await client.query(
      'SELECT * FROM ainew_wallet_payments WHERE ref=$1 FOR UPDATE',
      [depositId],
    );
    const payment = lockedPayment.rows[0];
    if (!payment || payment.plan !== 'wallet_topup') return { applied: false, reason: 'not_found' };
    if (String(payment.status).toLowerCase() === 'approved') {
      return { applied: false, alreadyApplied: true, userId: payment.user_id };
    }
    if (String(payment.status).toLowerCase() !== 'pending') {
      return { applied: false, reason: 'not_pending' };
    }
    if (number(payment.amount_tzs) !== amount) throw new Error('Kiasi cha malipo hakilingani na ombi la awali.');

    const reference = 'pawapay:' + depositId;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reference]);
    const existing = await client.query(
      'SELECT id,user_id,amount FROM ainew_wallet_ledger WHERE reference=$1',
      [reference],
    );
    if (existing.rowCount && (String(existing.rows[0].user_id) !== String(payment.user_id)
      || Math.abs(Math.abs(number(existing.rows[0].amount)) - amount) > 0.000001)) {
      throw new Error('PawaPay deposit reference tayari imetumika kwa Wallet entry tofauti.');
    }
    if (!existing.rowCount) {
      const now = Date.now();
      await client.query(
        `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
         VALUES($1,'cash','purchased',0,NULL,$2)
         ON CONFLICT(user_id,service,bucket) DO NOTHING`,
        [payment.user_id, now],
      );
      const lockedBalance = await client.query(
        `SELECT balance FROM ainew_wallet_balances
          WHERE user_id=$1 AND service='cash' AND bucket='purchased'
          FOR UPDATE`,
        [payment.user_id],
      );
      const balance = number(lockedBalance.rows[0]?.balance) + amount;
      await client.query(
        `UPDATE ainew_wallet_balances SET balance=$1,expires_at=NULL,updated_at=$2
          WHERE user_id=$3 AND service='cash' AND bucket='purchased'`,
        [balance, now, payment.user_id],
      );
      await client.query(
        `INSERT INTO ainew_wallet_ledger
         (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
         VALUES($1,'cash','purchased','cash_topup',$2,$3,$4,$5,$6)`,
        [payment.user_id, amount, balance, reference, 'Wallet top-up kupitia PawaPay', now],
      );
    }
    await client.query(
      `UPDATE ainew_wallet_payments SET status='approved',provider_status='COMPLETED',updated_at=$1
        WHERE id=$2`,
      [Date.now(), payment.id],
    );
    return { applied: true, userId: payment.user_id };
  });
}


export async function adjustWalletBalance(pool, { userId, service, bucket, amount, expiresAt = null, description = 'Marekebisho ya Admin', reference = 'admin:' + randomUUID() }) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value === 0) throw new Error('Kiasi cha marekebisho si sahihi.');
  if (!['subscription','purchased'].includes(bucket)) throw new Error('Wallet bucket si sahihi.');
  return inTransaction(pool, async client => {
    const now = Date.now();
    await client.query(
      `INSERT INTO ainew_wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
       VALUES($1,$2,$3,0,$4,$5) ON CONFLICT(user_id,service,bucket) DO NOTHING`,
      [userId, service, bucket, bucket === 'subscription' ? expiresAt : null, now],
    );
    const locked = await client.query(
      'SELECT balance FROM ainew_wallet_balances WHERE user_id=$1 AND service=$2 AND bucket=$3 FOR UPDATE',
      [userId, service, bucket],
    );
    const after = number(locked.rows[0]?.balance) + value;
    if (after < 0) throw new Error('Salio haliwezi kuwa chini ya sifuri.');
    await client.query(
      'UPDATE ainew_wallet_balances SET balance=$1,expires_at=$2,updated_at=$3 WHERE user_id=$4 AND service=$5 AND bucket=$6',
      [after, bucket === 'subscription' ? expiresAt : null, now, userId, service, bucket],
    );
    await client.query(
      `INSERT INTO ainew_wallet_ledger
       (user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [userId, service, bucket, value > 0 ? 'admin_credit' : 'admin_debit', value, after,
        reference, cleanDescription(description), now],
    );
    return { balance: after, reference };
  });
}
