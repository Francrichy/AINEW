import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

test('main customer pages include mobile viewport and responsive layout', () => {
  for (const page of ['index.html', 'guide.html', 'provider-admin.html', 'production-studio.html', 'fal-studio.html', 'sound-library.html']) {
    const html = readFileSync(path.join('public', page), 'utf8');
    assert.match(html, /<meta\s+name=["']viewport["']/i, page + ' must define a mobile viewport');
    if (/http-equiv=["']refresh["']|location\.replace\(/i.test(html)) {
      assert.match(html, /production-studio\.html/, page + ' must redirect to the active Studio');
    } else {
      assert.match(html, /@media\s*\(/i, page + ' must include responsive styles');
    }
  }
});

test('inline JavaScript in public HTML pages parses', () => {
  const dir = path.resolve('public');
  const pages = readdirSync(dir).filter(name => name.endsWith('.html'));
  for (const page of pages) {
    const html = readFileSync(path.join(dir, page), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    scripts.forEach((match, index) => {
      const attributes = match[1] || '';
      const source = (match[2] || '').trim();
      if (!source || /\bsrc\s*=|type\s*=\s*["']module["']/i.test(attributes)) return;
      assert.doesNotThrow(() => new vm.Script(source, { filename: page + '#script-' + index }), page + ' inline script ' + index);
    });
  }
});

test('Director Mode supports 5/10/15-second clips, editable storyboard and 30-minute films', () => {
  const html = readFileSync(path.join('public', 'production-studio.html'), 'utf8');
  const jobs = readFileSync('film-jobs.js', 'utf8');
  const billing = readFileSync('billing.js', 'utf8');
  const worker = readFileSync('film-worker/server.js', 'utf8');
  assert.match(html, /Director Mode/);
  assert.match(html, /id="directorModeButton"/);
  assert.match(html, /id="directorSelectionChips"/);
  assert.match(html, /selectedDirectorOptions/);
  assert.match(html, /Ondoa /);
  assert.match(html, /referenceImage:directorReferenceImage/);
  assert.match(html, /Itatumika kuongoza mwonekano wa mini-clip ya kwanza/);
  assert.match(jobs, /referenceImage \? \{ referenceImage \}/);
  assert.match(worker, /input\.image_url = await getSignedUrl/);
  assert.match(worker, /input\.image_object_key = imageKey/);
  assert.match(worker, /reference_image_path/);
  assert.match(worker, /RUNPOD_LTX25_ENDPOINT_ID/);
  assert.match(worker, /initFilmDatabase/);
  assert.match(worker, /mlimani_film_jobs/);
  assert.match(worker, /mlimani_film_clips/);
  assert.doesNotMatch(worker, /better-sqlite3|new Database/);
  const filmDb = readFileSync('film-worker/postgres.js', 'utf8');
  assert.match(filmDb, /AINEW_CONFIG_DATABASE_URL/);
  assert.match(filmDb, /CREATE TABLE IF NOT EXISTS mlimani_film_jobs/);
  assert.match(worker, /LTX-2\.5/);
  assert.doesNotMatch(worker, /AGNES_API_KEY|agnes-video/);
  assert.match(html, /filmSceneSelect/);
  assert.match(html, /filmSceneDuration/);
  assert.match(html, /prepareFilmScenes/);
  assert.match(html, /batchSize=20/);
  assert.match(html, /sekunde 5, 10 au 15/);
  assert.match(html, /hadi dakika 30/);
  assert.match(jobs, /scenes\.length > 360/);
  assert.match(jobs, /\[5, 10, 15\]/);
  assert.match(jobs, /studio_film_second_tzs/);
  assert.match(jobs, /calculateFilmCharge/);
  assert.match(billing, /Long Video Creator kwa sekunde/);
});

test('legacy studio route opens the authenticated production workspace', () => {
  const legacy = readFileSync(path.join('public', 'studio.html'), 'utf8');
  const studio = readFileSync(path.join('public', 'production-studio.html'), 'utf8');
  assert.ok(legacy.includes('content="0;url=/production-studio.html'));
  assert.match(legacy, /location\.replace\(['"]\/production-studio\.html\?mode=video#creator['"]\)/);
  assert.match(studio, /Mlimani Lab 2\.0/);
});

test('registration and login return users to their signed-in account', () => {
  const login = readFileSync(path.join('public', 'login.html'), 'utf8');
  const register = readFileSync(path.join('public', 'register.html'), 'utf8');
  const server = readFileSync('server.js', 'utf8');
  const store = readFileSync('auth-store.js', 'utf8');
  assert.ok(login.includes("location.href=(next&&next.startsWith('/')&&!next.startsWith('//'))?next:'/studio.html'"));
  assert.ok(register.includes("location.href='/studio.html'"));
  assert.match(server, /createPersistentUserStore/);
  assert.match(server, /await persistentUsers\.save\(user\)/);
  assert.match(server, /await persistentUsers\.ready/);
  assert.match(store, /CREATE TABLE IF NOT EXISTS ainew_users/);
  assert.match(store, /AINEW_CONFIG_DATABASE_URL/);
});

test('Video Creator uses provider-neutral Mlimani Lab 2.0 routes while retaining the LTX-2.5 adapter for later', () => {
  const html = readFileSync(path.join('public', 'production-studio.html'), 'utf8');
  const landing = readFileSync(path.join('public', 'index.html'), 'utf8');
  const server = readFileSync('server.js', 'utf8');
  const adapter = readFileSync('studio-ltx25-adapter.js', 'utf8');
  const pikaAdapter = readFileSync('studio-pika-adapter.js', 'utf8');
  const registry = readFileSync('ai-provider-registry.js', 'utf8');
  const billing = readFileSync('billing.js', 'utf8');
  assert.match(html, /id="aiResolution"/);
  assert.match(html, /value="480p"/);
  assert.match(html, /value="768p"/);
  assert.match(html, /value="1080p"/);
  assert.match(html, /720p · HD/);
  assert.match(html, /1080p · Full HD/);
  assert.doesNotMatch(html, /<option value="2k"|<option value="4k"/);
  assert.match(html, /Kiasi cha kuongeza salio \(TZS\)/);
  assert.match(html, /Hakuna kiwango cha chini au cha juu kilichowekwa na Mlimani/);
  assert.match(pikaAdapter, /billingMode: 'internal_test'/);
  assert.match(pikaAdapter, /pricing\.billingMode !== 'internal_test'/);
  assert.match(pikaAdapter, /pluginTestAllowed\(req\.user\)/);
  assert.match(html, /value="5"/);
  assert.match(html, /value="10"/);
  assert.match(html, /value="15"/);
  assert.match(html, /getVideoEstimate\(\)/);
  assert.match(html, /expectedChargeTzs:estimate\.estimatedChargeTzs/);
  assert.match(html, /\/api\/studio\/video\/estimate/);
  assert.match(html, /\/api\/studio\/video\/jobs/);
  assert.doesNotMatch(html, /\/api\/studio\/ltx25\//);
  assert.doesNotMatch(html, /videoAvatarQuality|adPurpose|fetch\('\/api\/video/);
  assert.match(server, /registerStudioLtx25Routes/);
  assert.match(server, /registerStudioPikaRoutes/);
  assert.match(server, /req\.url\.startsWith\('\/api\/studio\/video\/'\)/);
  assert.doesNotMatch(html, /Pika|pika|H3 Flex/);
  assert.match(html, /Mlimani Lab 2\.0/);
  assert.match(pikaAdapter, /PIKA_API_KEY/);
  assert.match(pikaAdapter, /pika-h3-flex/);
  assert.match(pikaAdapter, /studio_pika_jobs/);
  assert.match(pikaAdapter, /buildPikaPrompt/);
  assert.match(pikaAdapter, /synchronized native stereo audio/);
  assert.match(pikaAdapter, /prompt: input\.pikaPrompt/);
  assert.doesNotMatch(pikaAdapter, /Azure|azureSpeech|synthesizeSwahiliSpeech|mixVideoWithSpeech/);
  assert.match(html, /id="studioVoice"/);
  assert.match(html, /id="studioVoiceText"/);
  assert.match(html, /video-result-panel/);
  assert.match(html, /Hakuna malipo mengine yanayohitajika/);
  assert.match(html, /finally\{if\(!jobAccepted\)refreshVideoEstimate\(\)\}/);
  assert.match(html, /Rehema – Sauti ya kike/);
  assert.match(html, /Daudi – Sauti ya kiume/);
  assert.match(html, /utaomba kuoanisha mwendo wa midomo/);
  assert.match(html, /Sauti imejumuishwa kwenye bei ya video/);
  assert.match(pikaAdapter, /speechChargeTzs: 0/);
  assert.doesNotMatch(server, /registerStudioFalRoutes|\/api\/video\/estimate|app\.post\('\/api\/video'/);
  assert.doesNotMatch(adapter, /avatar-video|motion\/estimate/);
  assert.doesNotMatch(registry, /fal\.ai|id: 'fal'|openrouter-video|heygen|runway|luma/);
  assert.match(registry, /id: 'pollinations'.*services: \['image_generation'\]/);
  assert.deepEqual((registry.match(/id: 'ltx25'/g) || []).length, 1);
  assert.match(adapter, /studio_ltx25_720p_second_tzs/);
  assert.match(adapter, /studio_ltx25_1080p_second_tzs/);
  assert.match(billing, /LTX-2\.5 Video 720p/);
  assert.match(billing, /LTX-2\.5 Video 1080p/);
  assert.match(landing, /Mlimani Labs Studio/);
  assert.doesNotMatch(landing, /Music Generator|Talking Avatar|Full Motion Avatar/);
  assert.doesNotMatch(landing, /Talking Avatar|Full Motion Avatar|fal-studio\.html/);
  assert.match(server, /app\.post\('\/api\/studio\/music'/);
  assert.match(server, /ELEVENLABS_API_KEY/);
  assert.match(server, /registerPawaPayRoutes/);
});

test('Live Talk uses realistic provider avatars and does not fall back to sandbox', () => {
  const server = readFileSync('server.js', 'utf8');
  assert.match(server, /LIVEAVATAR_REAL_HUMAN_AVATAR_IDS/);
  assert.match(server, /appearance: 'real-human'/);
  assert.match(server, /Avatar halisi ya .*bado haijaunganishwa/);
  assert.doesNotMatch(server, /let avatarId = LIVEAVATAR_SANDBOX_AVATAR/);
});
