import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerPostgresBillingRoutes, syncPostgresBillingPlans } from '../billing-postgres-routes.js';

test('PostgreSQL billing route registration exposes wallet, subscription and admin endpoints', () => {
  const app = { mounted: [], use(...args) { this.mounted.push(args); } };
  const db = { query: async () => ({ rows: [] }), transaction: async fn => fn({ query: async () => ({ rows: [] }) }) };
  const pass = (_req, _res, next) => next();
  const wallet = registerPostgresBillingRoutes(app, { db, need: pass, admin: pass, plans: {} });
  assert.equal(typeof wallet.cashWalletBalance, 'function');
  assert.equal(app.mounted.length, 1);
  const router = app.mounted[0][1];
  const routes = router.stack.filter(layer => layer.route).map(layer => ({
    path: layer.route.path,
    methods: Object.keys(layer.route.methods),
  }));
  for (const path of [
    '/wallet', '/wallet/ledger', '/subscription',
    '/admin/billing/overview', '/admin/billing/pricing',
    '/admin/billing/subscriptions', '/admin/billing/plans', '/admin/billing/adjust',
  ]) assert.ok(routes.some(route => route.path === path), 'missing route ' + path);
});

test('syncPostgresBillingPlans maps PostgreSQL numeric values into runtime plans', async () => {
  const db = { query: async () => ({ rows: [
    { plan_key: 'kawaida', name: 'Kawaida Plus', monthly_price_tzs: '15000', bots: '2' },
    { plan_key: 'custom', name: 'Custom', monthly_price_tzs: '7000', bots: '3' },
  ] }) };
  const plans = { kawaida: { name: 'old', price: 0, bots: 0 } };
  await syncPostgresBillingPlans(db, plans);
  assert.deepEqual(plans.kawaida, { name: 'Kawaida Plus', price: 15000, bots: 2 });
  assert.equal(plans.custom, undefined);
});
