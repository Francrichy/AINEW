import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const node = process.execPath;
test('SQLite runtime audit reports remaining legacy call sites', () => {
  const result = spawnSync(node, ['scripts/audit-sqlite-runtime.js'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(report.totalCallSites > 0, 'runtime migration must not be declared complete prematurely');
  assert.ok(report.files.some(file => file.file === 'server.js'));
});

test('SQLite runtime audit blocks PostgreSQL readiness while legacy calls remain', () => {
  const result = spawnSync(node, ['scripts/audit-sqlite-runtime.js'], {
    encoding: 'utf8',
    env: { ...process.env, AINEW_POSTGRES_RUNTIME_READY: 'true' }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /readiness denied/i);
});
