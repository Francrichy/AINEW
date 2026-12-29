import test from 'node:test';
import assert from 'node:assert/strict';
import { registerStoryStudioRoutes } from '../story-studio.js';

function makeRoutes() {
  const routes = [];
  const app = {
    get: (...args) => routes.push(['GET', ...args]),
    post: (...args) => routes.push(['POST', ...args]),
    put: (...args) => routes.push(['PUT', ...args]),
    delete: (...args) => routes.push(['DELETE', ...args]),
  };
  const need = (_req, _res, next) => next();
  registerStoryStudioRoutes(app, {
    need,
    env: {},
    studioS3: { send: async () => ({}) },
    R2_BUCKET: 'story-studio-test',
    randomUUID: () => '123e4567-e89b-42d3-a456-426614174000',
  });
  return routes;
}

function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    set() { return this; },
  };
}

test('registers authenticated Story Studio character and project endpoints', () => {
  const routes = makeRoutes();
  const expected = [
    ['GET', '/api/story-studio/characters'],
    ['GET', '/api/story-studio/characters/:id/reference/:index'],
    ['POST', '/api/story-studio/characters/upload'],
    ['POST', '/api/story-studio/characters'],
    ['DELETE', '/api/story-studio/characters/:id'],
    ['POST', '/api/story-studio/outline'],
    ['POST', '/api/story-studio/projects'],
    ['PUT', '/api/story-studio/projects/:id'],
    ['GET', '/api/story-studio/projects'],
    ['GET', '/api/story-studio/projects/:id'],
  ];
  for (const [method, path] of expected) {
    const route = routes.find(item => item[0] === method && item[1] === path);
    assert.ok(route, method + ' ' + path + ' is registered');
    assert.equal(typeof route[2], 'function', 'authentication middleware is present');
    assert.equal(typeof route[3], 'function', 'route handler is present');
  }
});

test('story outline rejects short story input before making an AI request', async () => {
  const routes = makeRoutes();
  const handler = routes.find(item => item[0] === 'POST' && item[1] === '/api/story-studio/outline')[3];
  const res = response();
  await handler({ body: { story: 'Hadithi fupi' }, user: { id: 7 } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /story/i);
});

test('reference upload rejects unsupported file types', async () => {
  const routes = makeRoutes();
  const handler = routes.find(item => item[0] === 'POST' && item[1] === '/api/story-studio/characters/upload')[3];
  const res = response();
  await handler({ body: { contentType: 'image/gif', sizeBytes: 1200 }, user: { id: 7 } }, res);
  assert.equal(res.code, 415);
});

test('character creation requires at least one owned reference image', async () => {
  const routes = makeRoutes();
  const handler = routes.find(item => item[0] === 'POST' && item[1] === '/api/story-studio/characters')[3];
  const res = response();
  await handler({ body: { name: 'Juma', description: 'Mwanaume mwenye shati jeupe', imageKeys: [] }, user: { id: 7 } }, res);
  assert.equal(res.code, 400);
});
