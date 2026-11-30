import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const postgresModules = [
  'billing-postgres-routes.js',
  'film-jobs-postgres.js',
  'pawapay-postgres.js',
  'studio-provider-adapters-postgres.js',
  'studio-fal-postgres.js',
  'studio-async-postgres.js',
  'auth-postgres.js',
  'account-postgres-routes.js',
  'developer-postgres-routes.js',
  'admin-account-postgres.js',
  'api-keys-postgres.js',
  'api-chat-postgres.js',
  'connections-postgres.js',
  'plugin-preferences-postgres.js',
  'liveavatar-postgres.js',
  'db/daily-usage-postgres.js',
  'bots-partners-postgres.js',
  'fleet-connector-postgres.js',
  'composio-postgres.js',
  'chat-postgres.js',
  'plugin-agent-postgres.js',
  'builtin-plugins-postgres.js',
  'plugin-runtime-postgres.js',
  'admin-auth-postgres.js',
  'image-postgres.js',
  'runtime-postgres-core.js',
  'runtime-postgres-ai.js',
  'runtime-postgres-app.js',
  'video-postgres.js',
  'db/billing-postgres.js',
  'db/subscriptions-postgres.js',
];

test('new PostgreSQL runtime modules do not use synchronous SQLite APIs', async () => {
  for (const path of postgresModules) {
    const source = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /better-sqlite3|db\.prepare\(|db\.exec\(/, path + ' contains synchronous SQLite access');
    assert.doesNotMatch(source, /INSERT OR IGNORE|INSERT OR REPLACE/i, path + ' contains SQLite-only insert syntax');
  }
});

test('fal.ai PostgreSQL price keys are seeded before Studio is enabled', async () => {
  const source = await readFile(new URL('../db/billing-postgres.js', import.meta.url), 'utf8');
  for (const key of [
    'fal_image_tzs', 'fal_video_second_tzs', 'fal_music_minute_tzs', 'fal_voice_1000_chars_tzs',
    'fal_speech_minute_tzs', 'fal_animation_tzs', 'fal_motion_second_tzs', 'fal_avatar_video_second_tzs',
  ]) assert.ok(source.includes("['" + key + "'"), key + ' missing from PostgreSQL billing defaults');
});
