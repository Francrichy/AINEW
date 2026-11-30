import fs from 'node:fs';

// Keep this list limited to application runtime modules. Test fixtures and
// migration SQL are intentionally excluded from the legacy-runtime audit.
const runtimeFiles = [
  'server.js',
  'billing.js',
  'film-jobs.js',
  'studio-async-provider-adapters.js',
  'studio-fal-adapter.js',
  'pawapay.js',
  'studio-provider-adapters.js'
];
const patterns = [
  /\bdb\s*\.\s*prepare\s*\(/g,
  /\bdb\s*\.\s*exec\s*\(/g,
  /\bdb\s*\.\s*transaction\s*\(/g
];
const report = [];
for (const file of runtimeFiles) {
  if (!fs.existsSync(file)) continue;
  const source = fs.readFileSync(file, 'utf8');
  const counts = patterns.map(pattern => [...source.matchAll(pattern)].length);
  report.push({ file, callSites: counts.reduce((sum, count) => sum + count, 0), prepare: counts[0], exec: counts[1], transaction: counts[2] });
}
const total = report.reduce((sum, row) => sum + row.callSites, 0);
console.log(JSON.stringify({ audit: 'legacy-sqlite-runtime', totalCallSites: total, files: report }, null, 2));

const strict = process.argv.includes('--strict');
const liveReady = process.env.AINEW_POSTGRES_RUNTIME_READY === 'true';
if ((strict || liveReady) && total > 0) {
  console.error('PostgreSQL runtime readiness denied: synchronous SQLite call sites remain.');
  process.exitCode = 1;
}
