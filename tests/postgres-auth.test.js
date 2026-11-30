import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresAuth, registerPostgresAuthRoutes } from '../auth-postgres.js';

const env = { JWT_SECRET: 'a'.repeat(48) };

test('PostgreSQL auth middleware loads the authenticated user asynchronously', async () => {
  const db = { query: async (sql, values) => {
    assert.match(sql, /SELECT \\* FROM users WHERE id=\\$1/);
    assert.deepEqual(values, [9]);
    return { rows: [{ id: 9, email: 'test@example.com', plan: 'free', expires: 0 }] };
  } };
  const auth = createPostgresAuth({ db, env });
  const req = { headers: { authorization: 'Bearer ' + auth.sign({ id: 9 }) } };
  let nextCalled = false;
  await auth.authenticate(req, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.user.id, 9);
});

test('PostgreSQL auth clears expired paid plans before exposing the user', async () => {
  const calls = [];
  const db = { query: async (sql, values) => {
    calls.push({ sql, values });
    if (/SELECT \\* FROM users/.test(sql)) return { rows: [{ id: 10, plan: 'biashara', expires: 1 }] };
    return { rows: [] };
  } };
  const auth = createPostgresAuth({ db, env });
  const req = { headers: { authorization: 'Bearer ' + auth.sign({ id: 10 }) } };
  await auth.authenticate(req, {}, () => {});
  assert.equal(req.user.plan, 'free');
  assert.ok(calls.some(call => /UPDATE users SET plan='free'/.test(call.sql)));
});

test('PostgreSQL auth refuses the legacy default or weak JWT secret', () => {
  assert.throws(() => createPostgresAuth({ db: { query: async () => ({ rows: [] }) }, env: { JWT_SECRET: 'badilisha-hii' } }), /JWT_SECRET/);
  assert.throws(() => createPostgresAuth({ db: { query: async () => ({ rows: [] }) }, env: { JWT_SECRET: 'short' } }), /JWT_SECRET/);
});

test('PostgreSQL auth routes register account creation and login endpoints', () => {
  const app = { routes: [], post(path, handler) { this.routes.push([path, handler]); } };
  const db = { query: async () => ({ rows: [] }) };
  registerPostgresAuthRoutes(app, { db, env });
  assert.deepEqual(app.routes.map(route => route[0]), ['/api/register', '/api/login']);
});
