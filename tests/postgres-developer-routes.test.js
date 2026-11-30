import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPostgresApiKey, registerPostgresDeveloperRoutes } from '../developer-postgres-routes.js';

test('API key hashes are one-way SHA-256 digests', () => {
  const hash = hashPostgresApiKey('mlm_' + 'a'.repeat(48));
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, 'mlm_' + 'a'.repeat(48));
});

test('PostgreSQL developer routes register API key lifecycle endpoints', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); }, delete(path, ...handlers) { this.routes.push(['DELETE', path, handlers]); } };
  const db = { query: async () => ({ rows: [], rowCount: 0 }), transaction: async fn => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) };
  const wallet = { cashWalletBalance: async () => 0 };
  registerPostgresDeveloperRoutes(app, { db, need: (_req,_res,next) => next(), wallet, env: {} });
  for (const [method, path] of [['GET','/api/developer'],['POST','/api/keys'],['GET','/api/keys'],['DELETE','/api/keys/:id']]) {
    assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
  }
});
