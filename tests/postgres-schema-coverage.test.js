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

function extractCreateTables(source) {
  const tables = new Map();
  const declaration = /CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+[`"]?([a-zA-Z_][a-zA-Z0-9_]*)[`"]?\\s*\\(/gi;
  let match;
  while ((match = declaration.exec(source))) {
    let depth = 1;
    let quote = null;
    let end = declaration.lastIndex;
    for (; end < source.length && depth > 0; end++) {
      const char = source[end];
      if (quote) {
        if (char === quote && source[end - 1] !== '\\\\') quote = null;
        continue;
      }
      if (char === "'" || char === '"' || char === '`') quote = char;
      else if (char === '(') depth++;
      else if (char === ')') depth--;
    }
    const body = source.slice(declaration.lastIndex, end - 1);
    const definitions = [];
    let part = '';
    let nested = 0;
    quote = null;
    for (const char of body) {
      if (quote) {
        part += char;
        if (char === quote) quote = null;
        continue;
      }
      if (char === "'" || char === '"' || char === '`') {
        quote = char;
        part += char;
      } else if (char === '(') {
        nested++;
        part += char;
      } else if (char === ')') {
        nested--;
        part += char;
      } else if (char === ',' && nested === 0) {
        definitions.push(part.trim());
        part = '';
      } else part += char;
    }
    if (part.trim()) definitions.push(part.trim());
    const columns = definitions
      .map((definition) => definition.match(/^[`"]?([a-zA-Z_][a-zA-Z0-9_]*)/))
      .filter(Boolean)
      .map((column) => column[1].toLowerCase())
      .filter((column) => !['primary', 'unique', 'check', 'foreign', 'constraint'].includes(column));
    tables.set(match[1].toLowerCase(), new Set(columns));
    declaration.lastIndex = end;
  }
  return tables;
}

async function loadRuntimeTables() {
  const tables = new Map();
  for (const file of runtimeSchemaFiles) {
    const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    for (const [name, columns] of extractCreateTables(source)) {
      if (!tables.has(name)) tables.set(name, new Set());
      for (const column of columns) tables.get(name).add(column);
    }
  }
  return tables;
}

test('PostgreSQL baseline includes every table created by AINEW runtime modules', async () => {
  const migration = await readFile(new URL('../migrations/0001_ainew_baseline.sql', import.meta.url), 'utf8');
  const migrationTables = extractCreateTables(migration);
  const runtimeTables = await loadRuntimeTables();
  const missing = [...runtimeTables.keys()].filter((table) => !migrationTables.has(table));
  assert.deepEqual(missing, [], `PostgreSQL migration is missing runtime tables: ${missing.join(', ')}`);
});

test('PostgreSQL baseline includes every column created by AINEW runtime modules', async () => {
  const migration = await readFile(new URL('../migrations/0001_ainew_baseline.sql', import.meta.url), 'utf8');
  const migrationTables = extractCreateTables(migration);
  const runtimeTables = await loadRuntimeTables();
  const missing = [];
  for (const [table, columns] of runtimeTables) {
    const pgColumns = migrationTables.get(table) || new Set();
    for (const column of columns) {
      if (!pgColumns.has(column)) missing.push(table + '.' + column);
    }
  }
  assert.deepEqual(missing, [], `PostgreSQL migration is missing runtime columns: ${missing.join(', ')}`);
});

test('AINEW PostgreSQL migration does not reference MlimaniFleet storage in executable SQL', async () => {
  const migration = await readFile(new URL('../migrations/0001_ainew_baseline.sql', import.meta.url), 'utf8');
  const executableSql = migration.replace(/^\\s*--.*$/gm, '');
  assert.doesNotMatch(executableSql, /\\bapp_kv\\b/i);
  assert.doesNotMatch(executableSql, /\\bmlimanifleet\\b/i);
});
