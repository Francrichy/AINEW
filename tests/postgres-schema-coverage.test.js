import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const runtimeSchemaFiles = [
  'server.js',
  'billing.js',
  'film-jobs.js',
  'studio-async-provider-adapters.js',
  'studio-fal-adapter.js',
];

test('PostgreSQL baseline includes every table created by AINEW runtime modules', async () => {
  const migration = await readFile(new URL('../migrations/0001_ainew_baseline.sql', import.meta.url), 'utf8');
  const migrationTables = new Set(
    [...migration.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi)]
      .map((match) => match[1].toLowerCase()),
  );

  const runtimeTables = new Set();
  for (const file of runtimeSchemaFiles) {
    const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    for (const match of source.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"]?([a-zA-Z_][a-zA-Z0-9_]*)/gi)) {
      runtimeTables.add(match[1].toLowerCase());
    }
  }

  const missing = [...runtimeTables].filter((table) => !migrationTables.has(table));
  assert.deepEqual(missing, [], `PostgreSQL migration is missing runtime tables: ${missing.join(', ')}`);
});

test('AINEW PostgreSQL migration does not reference MlimaniFleet storage', async () => {
  const migration = await readFile(new URL('../migrations/0001_ainew_baseline.sql', import.meta.url), 'utf8');
  const executableSql = migration.replace(/^\\s*--.*$/gm, '');
  assert.doesNotMatch(executableSql, /\\bapp_kv\\b/i);
  assert.doesNotMatch(executableSql, /\\bmlimanifleet\\b/i);
});
