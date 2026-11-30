import { randomUUID } from 'node:crypto';

const numeric = value => {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
};

export async function activatePostgresSubscription(tx, userId, plan, days = 30, paymentId = null) {
  const now = Date.now();
  const duration = Number(days);
  if (!Number.isInteger(Number(userId)) || !Number.isInteger(duration) || duration < 1 || duration > 366) {
    throw new Error('Mtumiaji au muda wa subscription si sahihi.');
  }
  const lockedUser = await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
  if (!lockedUser.rows[0]) throw new Error('Mtumiaji hajapatikana.');
  const planResult = await tx.query(
    "SELECT chat_credits,video_credits,live_talk_credits,advertisement_credits FROM subscription_plans WHERE plan_key=$1 AND status='active'",
    [plan],
  );
  const configured = planResult.rows[0];
  if (!configured) throw new Error('Mpango haupo au haujawezeshwa.');
  const endsAt = now + duration * 86400e3;

  await tx.query('UPDATE users SET plan=$1,expires=$2,credit_used=0 WHERE id=$3', [plan, endsAt, userId]);
  await tx.query(
    "UPDATE user_subscriptions SET status='expired',updated_at=$1 WHERE user_id=$2 AND status='active'",
    [now, userId],
  );
  const subscription = await tx.query(
    `INSERT INTO user_subscriptions(user_id,plan_key,status,starts_at,ends_at,renews_at,auto_renew,payment_id,created_at,updated_at)
     VALUES($1,$2,'active',$3,$4,$4,0,$5,$3,$3) RETURNING id`,
    [userId, plan, now, endsAt, paymentId],
  );

  const previous = await tx.query(
    "SELECT service,balance FROM wallet_balances WHERE user_id=$1 AND bucket='subscription' FOR UPDATE",
    [userId],
  );
  for (const row of previous.rows) {
    const balance = numeric(row.balance);
    if (balance > 0) {
      await tx.query(
        'INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at) VALUES($1,$2,\'subscription\',\'subscription_replaced\',$3,0,$4,$5,$6)',
        [userId, row.service, -balance, 'sub-replace:' + randomUUID(), 'Salio la zamani limebadilishwa wakati wa kuanzisha mpango mpya.', now],
      );
    }
    await tx.query(
      "UPDATE wallet_balances SET balance=0,expires_at=NULL,updated_at=$1 WHERE user_id=$2 AND service=$3 AND bucket='subscription'",
      [now, userId, row.service],
    );
  }

  const grants = [
    ['chat', numeric(configured.chat_credits)],
    ['video', numeric(configured.video_credits)],
    ['live_talk', numeric(configured.live_talk_credits)],
    ['advertisement', numeric(configured.advertisement_credits)],
  ];
  for (const [service, amount] of grants) {
    if (amount <= 0) continue;
    await tx.query(
      `INSERT INTO wallet_balances(user_id,service,bucket,balance,expires_at,updated_at)
       VALUES($1,$2,'subscription',$3,$4,$5)
       ON CONFLICT(user_id,service,bucket) DO UPDATE SET balance=EXCLUDED.balance,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at`,
      [userId, service, amount, endsAt, now],
    );
    await tx.query(
      'INSERT INTO credits_ledger(user_id,service,bucket,entry_type,amount,balance_after,reference,description,created_at) VALUES($1,$2,\'subscription\',\'subscription_credit\',$3,$3,$4,$5,$6)',
      [userId, service, amount, 'sub-grant:' + randomUUID(), 'Credits za mpango ' + plan + ' zimeongezwa.', now],
    );
  }
  return { subscriptionId: subscription.rows[0]?.id ?? null, plan, startsAt: now, endsAt, grants: grants.filter(([, amount]) => amount > 0) };
}

export async function activatePostgresVideoPackage(tx, userId, pack) {
  const credits = Number(pack?.credits), days = Number(pack?.days);
  if (!Number.isInteger(credits) || credits < 1 || !Number.isInteger(days) || days < 1) throw new Error('Video package si sahihi.');
  const result = await tx.query(
    'UPDATE users SET video_credits=$1,video_expires=$2 WHERE id=$3 RETURNING id',
    [credits, Date.now() + days * 86400e3, userId],
  );
  if (!result.rows[0]) throw new Error('Mtumiaji hajapatikana.');
  return { credits, expiresAt: Date.now() + days * 86400e3 };
}
