import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresAdminAccountRoutes } from '../admin-account-postgres.js';

test('PostgreSQL admin account routes expose statistics and controlled grants', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); } };
  const db = { query: async () => ({ rows: [] }), transaction: async fn => fn({ query: async () => ({ rows: [] }) }) };
  registerPostgresAdminAccountRoutes(app, { db, admin: (_req,_res,next) => next(), plans: { free: {} }, videoPackages: {} });
  for (const [method, path] of [['GET','/api/admin/stats'],['POST','/api/admin/grant'],['POST','/api/admin/video-grant']]) {
    assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
  }
});
