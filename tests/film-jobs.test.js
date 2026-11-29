import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFilmCharge, registerFilmJobRoutes } from '../film-jobs.js';
import { buildFilmClipPlan } from '../film-worker/film-plan.js';

test('Long Video Creator bills every generated second without rounding to minutes', () => {
  assert.equal(calculateFilmCharge(600, 2), 1200);
  assert.equal(calculateFilmCharge(1200, 2), 2400);
  assert.equal(calculateFilmCharge(605, 2), 1210);
  assert.equal(calculateFilmCharge(601, 1.5), 902);
});

test('rejects invalid film duration and negative per-second prices', () => {
  assert.throws(() => calculateFilmCharge(0, 10), /Muda wa filamu/);
  assert.throws(() => calculateFilmCharge(60, -1), /bei kwa sekunde/);
});

test('registers authenticated estimate, create, status and download routes', () => {
  const routes = [];
  const app = {
    get: (path, ...handlers) => routes.push(['GET', path, handlers.length]),
    post: (path, ...handlers) => routes.push(['POST', path, handlers.length])
  };
  const db = { exec: () => {}, prepare: () => ({ get: () => ({ customer_price: 0 }) }) };
  registerFilmJobRoutes(app, {
    db,
    need: (_req, _res, next) => next(),
    env: {},
    cashWalletBalance: () => 0,
    consumeWalletCredits: () => {},
    creditCashWallet: () => {}
  });
  assert.deepEqual(routes.map(([method, path]) => method + ' ' + path), [
    'GET /api/studio/film/estimate',
    'POST /api/studio/film/jobs',
    'GET /api/studio/film/jobs/:id',
    'GET /api/studio/film/jobs/:id/download',
    'POST /api/internal/film-job-update',
    'GET /api/studio/film/jobs/:id/file'
  ]);
});

test('film estimate states prepaid token requirement and wallet shortfall before generation', () => {
  const routes = [];
  const app = {
    get: (path, ...handlers) => routes.push(['GET', path, handlers]),
    post: (path, ...handlers) => routes.push(['POST', path, handlers])
  };
  const db = { exec: () => {}, prepare: () => ({ get: () => ({ customer_price: 5 }) }) };
  registerFilmJobRoutes(app, {
    db,
    need: (_req, _res, next) => next(),
    env: {},
    cashWalletBalance: () => 1000,
    consumeWalletCredits: () => {},
    creditCashWallet: () => {}
  });
  const route = routes.find(([method, path]) => method === 'GET' && path === '/api/studio/film/estimate');
  let payload;
  const res = { status() { return this; }, json(value) { payload = value; return this; } };
  route[1][1]({ query: { durationSeconds: '600' }, user: { id: 7 } }, res);
  assert.equal(payload.requiredTokens, 600);
  assert.equal(payload.tokenDefinition, 'Token 1 = sekunde 1 ya video iliyopangwa');
  assert.equal(payload.estimatedChargeTzs, 3000);
  assert.equal(payload.shortfallTzs, 2000);
  assert.equal(payload.paymentRequiredBeforeGeneration, true);
  assert.equal(payload.enabled, false);
});

import { buildFilmClipPlan } from '../film-worker/film-plan.js';

test('15-minute film maps to 60 scenes and 120 provider clips without losing seconds', () => {
  const scenes = Array.from({ length: 60 }, (_, i) => ({
    prompt: 'Cinematic shot ' + (i + 1),
    duration: 15,
    aspectRatio: '16:9'
  }));
  const plan = buildFilmClipPlan(scenes);
  assert.equal(plan.totalSeconds, 900);
  assert.equal(plan.totalScenes, 60);
  assert.equal(plan.clips.length, 120);
  assert.equal(plan.clips.reduce((sum, clip) => sum + clip.seconds, 0), 900);
  assert.deepEqual(plan.clips.slice(0, 2).map(clip => clip.seconds), [7, 8]);
  assert.ok(plan.clips.every(clip => clip.seconds >= 4 && clip.seconds <= 12));
});

test('30-minute ceiling remains 120 scenes and 240 provider clips', () => {
  const scenes = Array.from({ length: 120 }, (_, i) => ({
    prompt: 'Scene ' + (i + 1), duration: 15
  }));
  const plan = buildFilmClipPlan(scenes);
  assert.equal(plan.totalSeconds, 1800);
  assert.equal(plan.clips.length, 240);
});

test('film clip plan rejects invalid durations, empty prompts and over-limit projects', () => {
  assert.throws(() => buildFilmClipPlan([{ prompt: 'x', duration: 10 }]), /Scene 1/);
  assert.throws(() => buildFilmClipPlan([{ prompt: '', duration: 15 }]), /Scene 1/);
  assert.throws(() => buildFilmClipPlan(Array.from({ length: 121 }, () => ({ prompt: 'x', duration: 15 }))), /1 hadi 120/);
});
