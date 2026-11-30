import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresAccountRoutes } from '../account-postgres-routes.js';

test('PostgreSQL account routes register user, wallet usage, bots and partner workflows', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); }, put(path, ...handlers) { this.routes.push(['PUT', path, handlers]); }, delete(path, ...handlers) { this.routes.push(['DELETE', path, handlers]); } };
  const db = { query: async () => ({ rows: [], rowCount: 0 }) };
  const wallet = { cashWalletBalance: async () => 0, walletAvailable: async () => 0 };
  registerPostgresAccountRoutes(app, { db, need: (_req,_res,next) => next(), wallet, plans: { free: { name: 'Bure', bots: 2 } } });
  for (const [method, path] of [
    ['GET','/api/me'], ['GET','/api/plans'], ['GET','/api/usage'], ['GET','/api/developer'],
    ['GET','/api/bots'], ['POST','/api/bots'], ['PUT','/api/bots/:id'], ['DELETE','/api/bots/:id'],
    ['POST','/api/partners/apply'],
  ]) assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
});
