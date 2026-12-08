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
