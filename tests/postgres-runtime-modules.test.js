import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const postgresModules = [
  'billing-postgres-routes.js',
  'film-jobs-postgres.js',
  'pawapay-postgres.js',
  'studio-provider-adapters-postgres.js',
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
