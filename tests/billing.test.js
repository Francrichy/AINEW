import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initializeBilling } from '../billing.js';

function setup() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT,created INTEGER)');
  initializeBilling(db);
  db.prepare("INSERT INTO users(id,email,created) VALUES(1,'wallet@example.test',?)").run(Date.now());
  return db;
}

test('billing seeds runtime Chat markup and USD/TZS settings', () => {
  const db = setup();
  assert.equal(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='markup_multiplier'").get().customer_price, 4);
  assert.equal(db.prepare("SELECT customer_price FROM admin_pricing WHERE config_key='usd_tzs'").get().customer_price, 2600);
  db.close();
});

test('legacy SQLite Wallet tables remain available only for one-time PostgreSQL migration', () => {
  const db = setup();
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  assert.equal(tables.has('wallet_balances'), true);
  assert.equal(tables.has('credits_ledger'), true);
  assert.equal(tables.has('billing_migrations'), true);
  db.close();
});


test('Pika launch rates migrate existing Admin rows once and preserve later Admin edits', () => {
  const db = setup();
  db.prepare("DELETE FROM billing_migrations WHERE migration_key='pika_customer_rates_2026_12_10'").run();
  db.prepare("UPDATE admin_pricing SET customer_price=160 WHERE config_key='studio_pika_480p_second_tzs'").run();
  db.prepare("UPDATE admin_pricing SET customer_price=345 WHERE config_key='studio_pika_768p_second_tzs'").run();
  db.prepare("UPDATE admin_pricing SET customer_price=480 WHERE config_key='studio_pika_1080p_second_tzs'").run();
  initializeBilling(db);
  const read = key => db.prepare('SELECT customer_price FROM admin_pricing WHERE config_key=?').get(key).customer_price;
  assert.equal(read('studio_pika_480p_second_tzs'), 180);
  assert.equal(read('studio_pika_768p_second_tzs'), 360);
  assert.equal(read('studio_pika_1080p_second_tzs'), 495);
  db.prepare("UPDATE admin_pricing SET customer_price=200 WHERE config_key='studio_pika_480p_second_tzs'").run();
  initializeBilling(db);
  assert.equal(read('studio_pika_480p_second_tzs'), 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM billing_migrations WHERE migration_key='pika_customer_rates_2026_12_10'").get().n, 1);
  db.close();
});


test('Mlimani Studio monthly plans seed the agreed prices and video credits', () => {
  const db = setup();
  const plans = db.prepare("SELECT plan_key,monthly_price_tzs,video_credits,duration_days,status FROM subscription_plans WHERE plan_key IN ('starter','standard','pro','enterprise') ORDER BY monthly_price_tzs").all();
  assert.deepEqual(plans.map(p => [p.plan_key,p.monthly_price_tzs,p.video_credits,p.duration_days,p.status]), [
    ['starter',3000,300000,30,'active'],
    ['standard',9000,900000,30,'active'],
    ['pro',30000,3000000,30,'active'],
    ['enterprise',100000,10000000,30,'active'],
  ]);
  db.close();
});
