import { randomUUID } from 'node:crypto';

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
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
