import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFilmCharge, registerPostgresFilmJobRoutes } from '../film-jobs-postgres.js';

test('PostgreSQL Film Jobs charge uses seconds times the approved rate', () => {
  assert.equal(calculateFilmCharge(90, 12.5), 1125);
  assert.throws(() => calculateFilmCharge(0, 10));
  assert.throws(() => calculateFilmCharge(60, -1));
});

test('PostgreSQL Film Jobs routes register without a synchronous SQLite API', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); } };
  const db = { query: async () => ({ rows: [] }) };
  const wallet = {
    cashWalletBalance: async () => 0,
    consumeWalletCredits: async () => ({}),
    creditCashWallet: async () => ({}),
  };
  const need = (_req, _res, next) => next();
  registerPostgresFilmJobRoutes(app, { db, need, env: {}, wallet });
  assert.deepEqual(app.routes.map(route => route[1]), [
    '/api/studio/film/estimate', '/api/studio/film/jobs',
    '/api/studio/film/jobs/:id', '/api/studio/film/jobs/:id/download',
    '/api/internal/film-job-update', '/api/studio/film/jobs/:id/file',
  ]);
  assert.ok(app.routes.every(route => route[2].at(-1) instanceof Function));
});
