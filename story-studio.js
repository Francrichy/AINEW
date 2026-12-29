import { PutObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function registerStoryStudioRoutes(app, { need, env, studioS3, R2_BUCKET, randomUUID }) {
  const root = userId => 'mlimani-studio/users/' + userId + '/story-studio/';
  const requireStorage = res => {
    if (!studioS3 || !R2_BUCKET) {
      res.status(503).json({ error: 'Hifadhi ya miradi haipatikani kwa sasa.' });
      return false;
    }
    return true;
  };
  const safeText = (value, max = 1200) => String(value || '').trim().slice(0, max);
  const outlineUsage = new Map();
  const readJson = async key => {
    const object = await studioS3.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    return JSON.parse(await object.Body.transformToString());
  };
  const signedImage = async key => key ? getSignedUrl(studioS3, new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }), { expiresIn: 600 }) : null;

  app.get('/api/story-studio/characters', need, async (req, res) => {
    if (!requireStorage(res)) return;
    try {
      const prefix = root(req.user.id) + 'characters/';
      const listed = await studioS3.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, Prefix: prefix, MaxKeys: 100 }));
      const characters = [];
      for (const item of listed.Contents || []) {
        if (!item.Key?.endsWith('.json')) continue;
        try {
          const character = await readJson(item.Key);
          if (character.ownerId !== req.user.id) continue;
          characters.push({ ...character, referenceImages: await Promise.all((character.imageKeys || []).map(async key => ({ key, url: await signedImage(key) }))) });
        } catch (error) { console.warn('Story character record skipped:', error.message); }
      }
      characters.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      res.set('Cache-Control', 'no-store');
      res.json({ characters });
    } catch (error) {
      console.error('Story Studio character list:', error.message);
      res.status(502).json({ error: 'Imeshindikana kupakia characters.' });
    }
  });

  app.get('/api/story-studio/characters/:id/reference/:index', need, async (req, res) => {
    if (!requireStorage(res)) return;
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Character ID si sahihi.' });
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index > 4) return res.status(400).json({ error: 'Reference index si sahihi.' });
    try {
      const character = await readJson(root(req.user.id) + 'characters/' + req.params.id + '.json');
      if (character.ownerId !== req.user.id || !character.imageKeys?.[index]) return res.status(404).json({ error: 'Picha ya character haijapatikana.' });
      const key = character.imageKeys[index];
      const object = await studioS3.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
      res.setHeader('Content-Type', object.ContentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      object.Body.on('error', error => { if (!res.headersSent) res.status(502); res.destroy(error); });
      object.Body.pipe(res);
      res.on('close', () => { if (!res.writableEnded) object.Body.destroy?.(); });
    } catch (error) {
      if (!res.headersSent) res.status(404).json({ error: 'Picha ya character haijapatikana.' });
    }
  });

  app.post('/api/story-studio/characters/upload', need, async (req, res) => {
    if (!requireStorage(res)) return;
    const contentType = String(req.body?.contentType || '').toLowerCase();
    const sizeBytes = Number(req.body?.sizeBytes || 0);
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[contentType];
    if (!ext) return res.status(415).json({ error: 'Tumia picha ya JPG, PNG au WEBP.' });
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 10 * 1024 * 1024) return res.status(413).json({ error: 'Kila picha iwe na ukubwa usiozidi MB 10.' });
    const id = randomUUID();
    const key = root(req.user.id) + 'references/' + id + '.' + ext;
    try {
      const uploadUrl = await getSignedUrl(studioS3, new PutObjectCommand({
        Bucket: R2_BUCKET, Key: key, ContentType: contentType,
        Metadata: { owner: String(req.user.id), purpose: 'story-character-reference', 'expected-size': String(sizeBytes) }
      }), { expiresIn: 600 });
      res.json({ uploadUrl, key, headers: { 'Content-Type': contentType, 'x-amz-meta-owner': String(req.user.id), 'x-amz-meta-purpose': 'story-character-reference', 'x-amz-meta-expected-size': String(sizeBytes) }, expiresIn: 600 });
    } catch (error) {
      console.error('Story Studio upload presign:', error.message);
      res.status(502).json({ error: 'Imeshindikana kuandaa upakiaji wa picha.' });
    }
  });

  app.post('/api/story-studio/characters', need, async (req, res) => {
    if (!requireStorage(res)) return;
    const name = safeText(req.body?.name, 70);
    const description = safeText(req.body?.description, 1800);
    const mode = req.body?.mode === 'upload' ? 'upload' : 'ai';
    const imageKeys = Array.isArray(req.body?.imageKeys) ? [...new Set(req.body.imageKeys.map(v => safeText(v, 500)).filter(Boolean))].slice(0, 5) : [];
    if (name.length < 2 || description.length < 8) return res.status(400).json({ error: 'Weka jina na maelezo ya kutosha ya character.' });
    if (!imageKeys.length) return res.status(400).json({ error: 'Ongeza angalau picha moja ya reference.' });
    const prefix = root(req.user.id) + 'references/';
    if (imageKeys.some(key => !key.startsWith(prefix))) return res.status(403).json({ error: 'Picha ya reference si ya akaunti hii.' });
    try {
      for (const key of imageKeys) {
        const head = await studioS3.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        if (String(head.Metadata?.owner || '') !== String(req.user.id) || head.Metadata?.purpose !== 'story-character-reference' || Number(head.ContentLength || 0) < 1 || Number(head.ContentLength || 0) > 10 * 1024 * 1024 || Number(head.Metadata?.['expected-size'] || 0) !== Number(head.ContentLength || 0)) {
          return res.status(403).json({ error: 'Picha ya reference haijathibitishwa.' });
        }
      }
      const id = randomUUID();
      const now = Date.now();
      const character = { id, ownerId: req.user.id, name, description, mode, imageKeys, createdAt: now, updatedAt: now };
      await studioS3.send(new PutObjectCommand({
        Bucket: R2_BUCKET, Key: root(req.user.id) + 'characters/' + id + '.json',
        Body: JSON.stringify(character), ContentType: 'application/json',
        Metadata: { owner: String(req.user.id) }
      }));
      res.status(201).json({ character: { ...character, referenceImages: await Promise.all(imageKeys.map(async key => ({ key, url: await signedImage(key) }))) } });
    } catch (error) {
      console.error('Story Studio character save:', error.message);
      res.status(error.status || 502).json({ error: error.message || 'Imeshindikana kuhifadhi character.' });
    }
  });

  app.delete('/api/story-studio/characters/:id', need, async (req, res) => {
    if (!requireStorage(res)) return;
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Character ID si sahihi.' });
    const recordKey = root(req.user.id) + 'characters/' + req.params.id + '.json';
    try {
      const character = await readJson(recordKey);
      if (character.ownerId !== req.user.id) return res.status(404).json({ error: 'Character hajapatikana.' });
      for (const key of character.imageKeys || []) await studioS3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
      await studioS3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: recordKey }));
      res.json({ ok: true });
    } catch (error) {
      res.status(error.$metadata?.httpStatusCode === 404 ? 404 : (error.status || 502)).json({ error: 'Imeshindikana kufuta character.' });
    }
  });

  app.post('/api/story-studio/outline', need, async (req, res) => {
    const now = Date.now();
    const previous = (outlineUsage.get(req.user.id) || []).filter(timestamp => now - timestamp < 60 * 60 * 1000);
    if (previous.length >= 10) return res.status(429).json({ error: 'Umeunda story outlines nyingi kwa saa hii. Jaribu tena baadaye.' });
    if (outlineUsage.size > 5000) outlineUsage.clear();
    outlineUsage.set(req.user.id, [...previous, now]);
    const story = safeText(req.body?.story, 10000);
    const language = req.body?.language === 'en' ? 'en' : 'sw';
    if (story.length < 30) return res.status(400).json({ error: 'Andika story yenye maelezo angalau herufi 30.' });
    if (!env.OPENROUTER_API_KEY) return res.status(503).json({ error: 'Story planner haipatikani kwa sasa.' });
    try {
      const response = await fetch((env.OPENROUTER_URL || 'https://openrouter.ai/api/v1') + '/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.OPENROUTER_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'google/gemini-2.5-flash',
          temperature: 0.35,
          max_tokens: 9000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: language === 'en'
              ? 'You are a film storyboard planner. Split the supplied story into consecutive scenes, each exactly 15 seconds. Preserve the supplied plot and chronology; do not invent characters or events. Return JSON only: {"title":"...","scenes":[{"number":1,"durationSeconds":15,"summary":"...","visualPrompt":"...","dialogue":"...","continuity":"..."}]}. Make as many scenes as needed, usually 4-20. Each visualPrompt should be a concise cinematic shot description. continuity must describe what carries forward from the previous scene.'
              : 'Wewe ni mpangaji wa storyboard za filamu. Gawa story iliyotolewa katika scenes zinazofuatana, kila moja sekunde 15 kamili. Hifadhi plot na mpangilio wa matukio; usibuni wahusika au matukio mapya. Rudisha JSON pekee: {"title":"...","scenes":[{"number":1,"durationSeconds":15,"summary":"...","visualPrompt":"...","dialogue":"...","continuity":"..."}]}. Tengeneza scenes kadri story inavyohitaji, kwa kawaida 4-20. visualPrompt iwe maelezo mafupi ya picha ya sinema. continuity ieleze kinachoendelea kutoka scene iliyotangulia.' },
            { role: 'user', content: story }
          ]
        }),
        signal: AbortSignal.timeout(90000)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'Story planner response ' + response.status);
      let raw = payload.choices?.[0]?.message?.content || '';
      raw = raw.replace(/^\u0060{3}(?:json)?\s*/i, '').replace(/\s*\u0060{3}$/,'').trim();
      const parsed = JSON.parse(raw);
      const scenes = Array.isArray(parsed.scenes) ? parsed.scenes.slice(0, 120).map((scene, index) => ({
        id: randomUUID(), number: index + 1, durationSeconds: 15,
        summary: safeText(scene.summary, 600),
        visualPrompt: safeText(scene.visualPrompt, 1600),
        dialogue: safeText(scene.dialogue, 800),
        continuity: safeText(scene.continuity, 600),
        characterIds: []
      })) : [];
      if (!scenes.length) throw new Error('Storyboard haina scenes.');
      res.json({ title: safeText(parsed.title || 'Story mpya', 100), scenes });
    } catch (error) {
      console.error('Story Studio outline:', error.message);
      res.status(502).json({ error: 'Imeshindikana kugawa story katika scenes. Jaribu tena.' });
    }
  });

  app.post('/api/story-studio/projects', need, async (req, res) => {
    if (!requireStorage(res)) return;
    const title = safeText(req.body?.title, 100) || 'Story mpya';
    const story = safeText(req.body?.story, 10000);
    const characters = Array.isArray(req.body?.characters) ? [...new Set(req.body.characters.map(v => safeText(v, 80)))].slice(0, 20) : [];
    const scenes = Array.isArray(req.body?.scenes) ? req.body.scenes.slice(0, 30) : [];
    if (!story || !scenes.length) return res.status(400).json({ error: 'Story na scenes vinahitajika.' });
    const id = randomUUID(), now = Date.now();
    const project = { id, ownerId: req.user.id, title, story, characters, scenes, createdAt: now, updatedAt: now, type: 'story' };
    try {
      await studioS3.send(new PutObjectCommand({
        Bucket: R2_BUCKET, Key: root(req.user.id) + 'projects/' + id + '.json',
        Body: JSON.stringify(project), ContentType: 'application/json',
        Metadata: { owner: String(req.user.id) }
      }));
      res.status(201).json({ project: { id, title, scenesCount: scenes.length, createdAt: now } });
    } catch (error) {
      console.error('Story Studio project save:', error.message);
      res.status(502).json({ error: 'Imeshindikana kuhifadhi story project.' });
    }
  });

  app.put('/api/story-studio/projects/:id', need, async (req, res) => {
    if (!requireStorage(res)) return;
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Project ID si sahihi.' });
    const title = safeText(req.body?.title, 100) || 'Story mpya';
    const story = safeText(req.body?.story, 10000);
    const characters = Array.isArray(req.body?.characters) ? [...new Set(req.body.characters.map(v => safeText(v, 80)))].slice(0, 20) : [];
    const scenes = Array.isArray(req.body?.scenes) ? req.body.scenes.slice(0, 120) : [];
    if (!story || !scenes.length) return res.status(400).json({ error: 'Story na scenes vinahitajika.' });
    const key = root(req.user.id) + 'projects/' + req.params.id + '.json';
    try {
      const existing = await readJson(key);
      if (existing.ownerId !== req.user.id) return res.status(404).json({ error: 'Project haijapatikana.' });
      const project = { ...existing, title, story, characters, scenes, updatedAt: Date.now() };
      await studioS3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: JSON.stringify(project), ContentType: 'application/json', Metadata: { owner: String(req.user.id) } }));
      res.json({ project: { id: project.id, title, scenesCount: scenes.length, updatedAt: project.updatedAt } });
    } catch (error) {
      res.status(error.$metadata?.httpStatusCode === 404 ? 404 : 502).json({ error: 'Imeshindikana kusasisha story project.' });
    }
  });

  app.get('/api/story-studio/projects', need, async (req, res) => {
    if (!requireStorage(res)) return;
    try {
      const listed = await studioS3.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, Prefix: root(req.user.id) + 'projects/', MaxKeys: 100 }));
      const projects = [];
      for (const item of listed.Contents || []) {
        if (!item.Key?.endsWith('.json')) continue;
        try {
          const project = await readJson(item.Key);
          if (project.ownerId === req.user.id) projects.push({ id: project.id, title: project.title, scenesCount: project.scenes?.length || 0, updatedAt: project.updatedAt });
        } catch {}
      }
      projects.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      res.json({ projects });
    } catch (error) {
      res.status(502).json({ error: 'Imeshindikana kupakia story projects.' });
    }
  });

  app.get('/api/story-studio/projects/:id', need, async (req, res) => {
    if (!requireStorage(res)) return;
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Project ID si sahihi.' });
    try {
      const project = await readJson(root(req.user.id) + 'projects/' + req.params.id + '.json');
      if (project.ownerId !== req.user.id) return res.status(404).json({ error: 'Project haijapatikana.' });
      res.json({ project });
    } catch (error) {
      res.status(error.$metadata?.httpStatusCode === 404 ? 404 : 502).json({ error: 'Imeshindikana kufungua story project.' });
    }
  });
}
