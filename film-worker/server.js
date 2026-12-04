import express from 'express';
import { buildFilmClipPlan } from './film-plan.js';
import Database from 'better-sqlite3';
import ffmpegPath from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const app = express();
app.use(express.json({ limit: '10mb' }));
const PORT = Number(process.env.PORT || 10000);
const TOKEN = String(process.env.MLIMANI_INTERNAL_TOKEN || '');
const RUNPOD_API_KEY = String(process.env.RUNPOD_API_KEY || '').trim();
const RUNPOD_ENDPOINT_ID = String(process.env.RUNPOD_LTX25_ENDPOINT_ID || '').trim();
const LTX25_ENABLED = String(process.env.LTX25_PILOT_ENABLED || 'false').toLowerCase() === 'true';
const RUNPOD_BASE = 'https://api.runpod.ai/v2';
const MODEL = 'LTX-2.5';
const LTX_POLL_INTERVAL_MS = Math.max(5000, Number(process.env.LTX25_POLL_INTERVAL_MS || 10000));
const LTX_MAX_POLLS = Math.max(60, Number(process.env.LTX25_MAX_POLL_ATTEMPTS || 8640));
const DATA_DIR = path.resolve(process.env.FILM_DATA_DIR || './film-data');
const OUTPUT_DIR = path.join(DATA_DIR, 'outputs');
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'film-worker.db'));
db.pragma('journal_mode = WAL');
db.exec(`
 CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, language TEXT NOT NULL,
  scenes_json TEXT NOT NULL, external_job_id TEXT, status TEXT NOT NULL DEFAULT 'queued', progress INTEGER NOT NULL DEFAULT 0,
  completed_scenes INTEGER NOT NULL DEFAULT 0, total_scenes INTEGER NOT NULL,
  output_path TEXT, output_key TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS clips (
  job_id TEXT NOT NULL, clip_index INTEGER NOT NULL, scene_index INTEGER NOT NULL,
  part_index INTEGER NOT NULL, seconds INTEGER NOT NULL, video_id TEXT, status TEXT NOT NULL DEFAULT 'queued',
  file_path TEXT, PRIMARY KEY(job_id,clip_index)
 );
`);
try { db.exec('ALTER TABLE jobs ADD COLUMN reference_image_path TEXT'); } catch {}
const s3 = process.env.R2_ENDPOINT && process.env.R2_BUCKET && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY
 ? new S3Client({ region: process.env.R2_REGION || 'auto', endpoint: process.env.R2_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } })
 : null;
const bucket = process.env.R2_BUCKET || '';
const active = new Set();
let queueRunning = false;
try { db.exec('ALTER TABLE jobs ADD COLUMN external_job_id TEXT'); } catch {}
try { db.exec('ALTER TABLE clips ADD COLUMN ltx_job_id TEXT'); } catch {}
try { db.exec('ALTER TABLE clips ADD COLUMN target_seconds INTEGER NOT NULL DEFAULT 0'); } catch {}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const auth = (req,res,next) => {
 if (!TOKEN || req.headers.authorization !== 'Bearer ' + TOKEN) return res.status(403).json({ error:'Hapana.' });
 next();
};
const transient = new Set([408,429,500,502,503,504,520,522,524]);
async function runpodFetch(pathname, options = {}) {
 if (!RUNPOD_API_KEY || !RUNPOD_ENDPOINT_ID) throw new Error('RUNPOD_API_KEY au RUNPOD_LTX25_ENDPOINT_ID haijawekwa.');
 let last;
 const method = String(options.method || 'GET').toUpperCase();
 const maxAttempts = method === 'GET' ? 5 : 1;
 for (let attempt = 0; attempt < maxAttempts; attempt++) {
  try {
   const response = await fetch(RUNPOD_BASE + '/' + encodeURIComponent(RUNPOD_ENDPOINT_ID) + pathname, {
    ...options,
    headers: { Authorization: 'Bearer ' + RUNPOD_API_KEY, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(30000)
   });
   const body = await response.json().catch(() => ({}));
   if (!response.ok) {
    const error = new Error(body.error || body.message || 'RunPod LTX-2.5 haijibu.');
    error.status = response.status;
    if (method === 'GET' && transient.has(response.status) && attempt < maxAttempts - 1) {
     last = error;
    } else {
     if (method === 'POST' && (response.status >= 500 || transient.has(response.status))) error.code = 'LTX_SUBMIT_UNKNOWN';
     throw error;
    }
   } else return body;
  } catch (error) {
   last = error;
   if (error.code === 'LTX_SUBMIT_UNKNOWN' || (error.status && !transient.has(error.status))) throw error;
   if (method !== 'GET' || attempt === maxAttempts - 1) {
    if (method === 'POST' && (!error.status || error.status >= 500 || error.name === 'AbortError' || error.name === 'TimeoutError')) error.code = 'LTX_SUBMIT_UNKNOWN';
    throw error;
   }
  }
  await sleep(Math.min(15000, 1000 * (2 ** attempt)));
 }
 throw last || new Error('RunPod status haipatikani.');
}
async function submitLtxJob(input) {
 return runpodFetch('/run', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ input })
 });
}
const chunksFor = scenes => buildFilmClipPlan(scenes).clips;
function runFfmpeg(args) {
 return new Promise((resolve,reject)=>{
  if(!ffmpegPath) return reject(new Error('FFmpeg binary haikupatikana.'));
  const child=spawn(ffmpegPath,args,{stdio:['ignore','ignore','pipe']});
  let stderr='';
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-5000)});
  child.on('error',reject);
  child.on('close',code=>code===0?resolve():reject(new Error('FFmpeg imeshindwa: '+stderr.slice(-1200))));
 });
}
async function getClip(clip, jobDir, job) {
 if (!s3 || !bucket) throw new Error('Cloudflare R2 haijaunganishwa kwenye Film Worker.');
 if (!/^\d+$/.test(String(job.owner_id))) throw new Error('ownerId ya Mlimani lazima iwe namba halali kwa LTX-2.5.');
 const file = path.join(jobDir, 'clip-' + clip.clip_index + '.mp4');
 if (clip.status === 'completed' && fs.existsSync(file)) return file;
 let ltxJobId = clip.ltx_job_id;
 if (!ltxJobId) {
  ltxJobId = randomUUID();
  db.prepare('UPDATE clips SET ltx_job_id=? WHERE job_id=? AND clip_index=?').run(ltxJobId, clip.job_id, clip.clip_index);
 }
 let providerJobId = clip.video_id;
 if (!providerJobId && ['submitting','submission_unknown'].includes(String(clip.status || ''))) {
  const error = new Error('RunPod submission inaweza kuwa ilikubaliwa kabla ya worker kusimama. Kazi imewekwa kwenye ukaguzi ili kuepuka kutuma GPU job ya pili.');
  error.code = 'LTX_SUBMIT_UNKNOWN';
  throw error;
 }
 if (!providerJobId) {
  db.prepare("UPDATE clips SET status='submitting' WHERE job_id=? AND clip_index=?").run(clip.job_id, clip.clip_index);
  const input = {
   prompt: clip.prompt,
   duration_seconds: clip.modelSeconds,
   aspect_ratio: clip.aspect_ratio || '16:9',
   resolution: String(process.env.LTX25_FILM_RESOLUTION || '720p'),
   quality: 'standard',
   seed: Math.floor(Math.random() * 2147483647),
   owner_id: String(job.owner_id),
   job_id: ltxJobId
  };
  if (clip.clip_index === 0 && clip.reference_image_path && fs.existsSync(clip.reference_image_path)) {
   const ext = path.extname(clip.reference_image_path).toLowerCase();
   const mime = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.png' ? 'png' : 'webp';
   const contentType = 'image/' + mime;
   const imageKey = 'studio/ltx25-input/' + String(job.owner_id) + '/' + ltxJobId + '/reference.' + (mime === 'jpeg' ? 'jpg' : mime);
   const imageSize = fs.statSync(clip.reference_image_path).size;
   await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: imageKey, Body: fs.createReadStream(clip.reference_image_path), ContentType: contentType, ContentLength: imageSize
   }));
   input.image_url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: imageKey }), { expiresIn: 3600 });
   input.image_object_key = imageKey;
  }
  try {
   const submitted = await submitLtxJob(input);
   if (!submitted.id) {
    const error = new Error('RunPod haikurudisha job ID; hali ya kuwasilisha haijathibitishwa.');
    error.code = 'LTX_SUBMIT_UNKNOWN';
    throw error;
   }
   providerJobId = String(submitted.id);
   db.prepare("UPDATE clips SET video_id=?,status='submitted' WHERE job_id=? AND clip_index=?").run(providerJobId, clip.job_id, clip.clip_index);
  } catch (error) {
   if (error.code === 'LTX_SUBMIT_UNKNOWN') {
    db.prepare("UPDATE clips SET status='submission_unknown' WHERE job_id=? AND clip_index=?").run(clip.job_id, clip.clip_index);
   }
   throw error;
  }
 }
 let remote = null;
 for (let attempt = 0; attempt < LTX_MAX_POLLS; attempt++) {
  try {
   remote = await runpodFetch('/status/' + encodeURIComponent(providerJobId));
  } catch (error) {
   if (error.status && error.status >= 400 && error.status < 500 && !transient.has(error.status)) throw error;
   await sleep(LTX_POLL_INTERVAL_MS);
   continue;
  }
  const state = String(remote.status || '').toUpperCase();
  if (state === 'COMPLETED') break;
  if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(state)) {
   throw new Error(remote.error || remote.output?.message || 'LTX-2.5 imeshindwa kutengeneza clip (' + state + ').');
  }
  await sleep(LTX_POLL_INTERVAL_MS);
 }
 if (String(remote?.status || '').toUpperCase() !== 'COMPLETED') {
  const error = new Error('Hali ya kazi ya LTX-2.5 haijathibitishwa. Malipo yamewekwa kwenye ukaguzi badala ya refund ya moja kwa moja.');
  error.code = 'LTX_STATUS_UNCONFIRMED';
  throw error;
 }
 const output = remote.output || {};
 const expectedKey = 'studio/ltx25/' + String(job.owner_id) + '/' + ltxJobId + '.mp4';
 if (output.status !== 'completed' || output.job_id !== ltxJobId || output.output?.storage_key !== expectedKey) {
  throw new Error(output.message || output.error || 'Matokeo ya LTX hayajapita ukaguzi wa mmiliki au storage key.');
 }
 const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: expectedKey }));
 if (!object.Body) throw new Error('Video ya LTX haipatikani kwenye Cloudflare R2.');
 const rawFile = path.join(jobDir, 'raw-' + clip.clip_index + '.mp4');
 const bytes = Buffer.from(await object.Body.transformToByteArray());
 if (bytes.length < 1024) throw new Error('Clip iliyohifadhiwa R2 ni ndogo au si MP4 halali.');
 fs.writeFileSync(rawFile, bytes);
 await runFfmpeg([
  '-y', '-i', rawFile, '-t', String(clip.targetSeconds),
  '-map', '0:v:0', '-map', '0:a?',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
  '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', file
 ]);
 if (!fs.existsSync(file) || fs.statSync(file).size < 1024) throw new Error('FFmpeg haikuunda clip halali baada ya kukata muda.');
 db.prepare("UPDATE clips SET status='completed',file_path=? WHERE job_id=? AND clip_index=?").run(file, clip.job_id, clip.clip_index);
 await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: expectedKey })).catch(() => {});
 fs.rmSync(rawFile, { force: true });
 return file;
}
async function notifyApp(appJobId,status,error) {
 if(!appJobId||!process.env.APP_CALLBACK_URL) return;
 try {
  await fetch(process.env.APP_CALLBACK_URL,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+TOKEN},
   body:JSON.stringify({appJobId,status,error}),signal:AbortSignal.timeout(15000)});
 } catch(e) { console.error('App callback failed:',e.message); }
}
async function pumpQueue() {
 if(queueRunning) return;
 queueRunning=true;
 try {
  while(true) {
   const next=db.prepare("SELECT id FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").get();
   if(!next) break;
   await processJob(next.id);
  }
 } finally { queueRunning=false; }
}
async function processJob(jobId) {
 if(active.has(jobId)) return;
 active.add(jobId);
 const job=db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId);
 if(!job) {active.delete(jobId);return;}
 const jobDir=path.join(DATA_DIR,'work',jobId);
 try {
  fs.mkdirSync(jobDir,{recursive:true});
  db.prepare("UPDATE jobs SET status='processing',error=NULL,updated_at=? WHERE id=?").run(Date.now(),jobId);
  const scenes=JSON.parse(job.scenes_json);
  const chunks=chunksFor(scenes);
  const referenceImagePath=job.reference_image_path || null;
  const insert=db.prepare('INSERT OR IGNORE INTO clips(job_id,clip_index,scene_index,part_index,seconds,target_seconds,status) VALUES(?,?,?,?,?,?,\'queued\')');
  chunks.forEach((c,i)=>insert.run(jobId,i,c.sceneIndex,c.partIndex,c.modelSeconds,c.targetSeconds,'queued'));
  const clipRows=db.prepare('SELECT * FROM clips WHERE job_id=? ORDER BY clip_index').all(jobId);
  const files=[];
  for(let i=0;i<clipRows.length;i++) {
   const clip={...clipRows[i],...chunks[i],job_id:jobId,reference_image_path:referenceImagePath};
   const file=await getClip(clip,jobDir,job);
   files.push(file);
   const done=db.prepare("SELECT COUNT(*) AS n FROM clips WHERE job_id=? AND status='completed'").get(jobId).n;
   const progress=Math.min(94,Math.round((done/clipRows.length)*90));
   const sceneStats=db.prepare('SELECT scene_index,COUNT(*) AS total,SUM(CASE WHEN status=\'completed\' THEN 1 ELSE 0 END) AS done FROM clips WHERE job_id=? GROUP BY scene_index').all(jobId);
   const completedScenes=sceneStats.filter(x=>x.total===x.done).length;
   db.prepare('UPDATE jobs SET progress=?,completed_scenes=?,updated_at=? WHERE id=?').run(progress,completedScenes,Date.now(),jobId);
  }
  const list=path.join(jobDir,'concat.txt');
  fs.writeFileSync(list,files.map(file=>"file '"+file.replace(/'/g,"'\\''")+"'").join('\n'));
  const output=path.join(OUTPUT_DIR,jobId+'.mp4');
  await runFfmpeg(['-y','-f','concat','-safe','0','-i',list,'-c:v','libx264','-preset','veryfast','-crf','23','-c:a','aac','-movflags','+faststart',output]);
  let outputKey=null;
  if(s3) {
   outputKey='films/'+job.owner_id+'/'+jobId+'.mp4';
   const outputSize=fs.statSync(output).size;
   await s3.send(new PutObjectCommand({Bucket:bucket,Key:outputKey,Body:fs.createReadStream(output),ContentType:'video/mp4',ContentLength:outputSize}));
  }
  db.prepare("UPDATE jobs SET status='completed',progress=100,completed_scenes=total_scenes,output_path=?,output_key=?,updated_at=? WHERE id=?")
   .run(output,outputKey,Date.now(),jobId);
  await notifyApp(job.external_job_id,'completed');
  // Once the final MP4 is safely stored, remove intermediate clips to keep the persistent disk available.
  fs.rmSync(jobDir,{recursive:true,force:true});
  if(job.reference_image_path) fs.rmSync(job.reference_image_path,{force:true});
 } catch(error) {
  console.error('Film job failed',jobId,error);
  const needsReview = ['LTX_SUBMIT_UNKNOWN','LTX_STATUS_UNCONFIRMED'].includes(error.code);
  db.prepare("UPDATE jobs SET status=?,error=?,updated_at=? WHERE id=?").run(needsReview?'refund_review':'failed',String(error.message||'Uzalishaji umeshindwa.').slice(0,1000),Date.now(),jobId);
  if(!needsReview) await notifyApp(job.external_job_id,'failed',String(error.message||'Uzalishaji umeshindwa.').slice(0,500));
  if(job.reference_image_path) fs.rmSync(job.reference_image_path,{force:true});
 } finally { active.delete(jobId); }
}
app.get('/health',(_req,res)=>res.json({ok:true,provider:'ltx-2.5-runpod',configured:Boolean(RUNPOD_API_KEY&&RUNPOD_ENDPOINT_ID&&LTX25_ENABLED),model:MODEL,storage:s3?'cloudflare-r2':'missing'}));
app.post('/jobs',auth,(req,res)=>{
 if(!RUNPOD_API_KEY || !RUNPOD_ENDPOINT_ID || !LTX25_ENABLED) return res.status(503).json({error:'RunPod LTX-2.5 haijawezeshwa kwenye Film Worker. Hakuna job mpya iliyoanzishwa.'});
 if(!s3 || !bucket) return res.status(503).json({error:'Cloudflare R2 haijaunganishwa kwenye Film Worker. Hakuna job mpya iliyoanzishwa.'});
 const ownerId=String(req.body?.ownerId||'').slice(0,80), externalJobId=String(req.body?.externalJobId||'').slice(0,80), title=String(req.body?.title||'Mlimani Film').slice(0,120);
 const scenes=req.body?.scenes;
 if(!/^\d+$/.test(ownerId)||!externalJobId||!Array.isArray(scenes)||!scenes.length||scenes.length>360) return res.status(400).json({error:'Taarifa za filamu si sahihi.'});
 const total=scenes.reduce((n,s)=>n+Number(s.duration||0),0);
 if(total<60||total>1800||scenes.some(s=>!String(s.prompt||'').trim()||![5,10,15].includes(Number(s.duration)))) return res.status(400).json({error:'Scenes lazima ziwe na muda wa sekunde 5, 10 au 15 na jumla dakika 1 hadi 30.'});
 const existing=db.prepare('SELECT id,status,total_scenes FROM jobs WHERE owner_id=? AND external_job_id=?').get(ownerId,externalJobId);
 if(existing) return res.status(202).json({jobId:existing.id,status:existing.status,totalScenes:existing.total_scenes,provider:MODEL,reused:true});
 const referenceImage=String(req.body?.referenceImage || '');
 let referenceImagePath=null;
 if(referenceImage) {
  if(referenceImage.length>7*1024*1024) return res.status(400).json({error:'Picha ya rejea imezidi MB 5.'});
  const match=referenceImage.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+=*)$/);
  if(!match) return res.status(400).json({error:'Muundo wa picha ya rejea si sahihi.'});
  const bytes=Buffer.from(match[2],'base64');
  const type=match[1];
  const valid=type==='jpeg'?bytes.length>3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff:
   type==='png'?bytes.length>8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
   bytes.length>12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  if(!valid||bytes.length>5*1024*1024) return res.status(400).json({error:'Picha ya rejea si halali au imezidi MB 5.'});
  const refsDir=path.join(DATA_DIR,'references');
  fs.mkdirSync(refsDir,{recursive:true});
  const ext=type==='jpeg'?'.jpg':'.'+type;
  referenceImagePath=path.join(refsDir,randomUUID()+ext);
  fs.writeFileSync(referenceImagePath,bytes,{flag:'wx',mode:0o600});
 }
 const id=randomUUID(),now=Date.now();
 try {
  db.prepare('INSERT INTO jobs(id,owner_id,title,language,scenes_json,external_job_id,status,total_scenes,reference_image_path,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
   .run(id,ownerId,title,String(req.body.language||'sw'),JSON.stringify(scenes),externalJobId,'queued',scenes.length,referenceImagePath,now,now);
 } catch (error) {
  if (referenceImagePath) fs.rmSync(referenceImagePath,{force:true});
  throw error;
 }
 setImmediate(pumpQueue);
 res.status(202).json({jobId:id,status:'queued',totalScenes:scenes.length});
});
app.get('/jobs/external/:externalJobId',auth,(req,res)=>{
 const job=db.prepare('SELECT id,status,total_scenes,progress,completed_scenes,title,error FROM jobs WHERE external_job_id=? AND owner_id=?')
  .get(String(req.params.externalJobId||''),String(req.query.ownerId||''));
 if(!job) return res.status(404).json({error:'Kazi haijapatikana.'});
 res.json({jobId:job.id,status:job.status,totalScenes:job.total_scenes,progressPercent:job.progress,completedScenes:job.completed_scenes,title:job.title,error:job.error,reused:true});
});
app.get('/jobs/:id',auth,(req,res)=>{
 const job=db.prepare('SELECT * FROM jobs WHERE id=? AND owner_id=?').get(req.params.id,String(req.query.ownerId||''));
 if(!job) return res.status(404).json({error:'Kazi haipatikani.'});
 res.json({jobId:job.id,status:job.status,progressPercent:job.progress,completedScenes:job.completed_scenes,totalScenes:job.total_scenes,title:job.title,error:job.error,output:job.status==='completed'?{ready:true}:null});
});
app.get('/jobs/:id/download',auth,async(req,res)=>{
 const job=db.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=? AND status='completed'").get(req.params.id,String(req.query.ownerId||''));
 if(!job) return res.status(404).json({error:'Filamu bado haijakamilika.'});
 if(job.output_key&&s3) {
  const url=await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:job.output_key}),{expiresIn:600});
  return res.json({url,expiresIn:600});
 }
 return res.json({localFile:true,expiresIn:600});
});
app.get('/jobs/:id/file',auth,(req,res)=>{
 const job=db.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=? AND status='completed'").get(req.params.id,String(req.query.ownerId||''));
 if(!job) return res.status(404).json({error:'Filamu haijakamilika.'});
 if(job.output_key&&s3) return res.status(409).json({error:'Faili hili linapatikana kupitia kiungo salama cha R2.'});
 if(!job.output_path||!fs.existsSync(job.output_path)) return res.status(404).json({error:'Faili la video halipo tena kwenye storage ya muda.'});
 res.type('mp4').download(job.output_path,'mlimani-film.mp4');
});
const server=app.listen(PORT,'0.0.0.0',()=>{
 console.log('Mlimani Film Worker listening on '+PORT+'; provider '+MODEL+' via RunPod; storage '+(s3?'Cloudflare R2':'missing'));
 if(!TOKEN) console.warn('MLIMANI_INTERNAL_TOKEN is missing; protected job routes will reject requests.');
 db.prepare("UPDATE jobs SET status='queued',updated_at=? WHERE status='processing'").run(Date.now());
 setImmediate(pumpQueue);
});
function shutdown(){server.close(()=>{db.close();process.exit(0)});}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
