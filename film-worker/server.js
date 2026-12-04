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
const RUNPOD_KEY = String(process.env.RUNPOD_API_KEY || '');
const RUNPOD_ENDPOINT_ID = String(process.env.RUNPOD_LTX25_ENDPOINT_ID || '');
const RUNPOD_BASE = RUNPOD_ENDPOINT_ID ? 'https://api.runpod.ai/v2/' + encodeURIComponent(RUNPOD_ENDPOINT_ID) : '';
const MODEL = 'LTX-2.5';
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
  file_path TEXT, ltx_job_id TEXT, output_key TEXT, PRIMARY KEY(job_id,clip_index)
 );
`);
try { db.exec('ALTER TABLE jobs ADD COLUMN reference_image_path TEXT'); } catch {}
try { db.exec('ALTER TABLE clips ADD COLUMN ltx_job_id TEXT'); } catch {}
try { db.exec('ALTER TABLE clips ADD COLUMN output_key TEXT'); } catch {}
const s3 = process.env.R2_ENDPOINT && process.env.R2_BUCKET && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY
 ? new S3Client({ region: 'auto', endpoint: process.env.R2_ENDPOINT, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } })
 : null;
const bucket = process.env.R2_BUCKET || '';
const active = new Set();
let queueRunning = false;
try { db.exec('ALTER TABLE jobs ADD COLUMN external_job_id TEXT'); } catch {}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const auth = (req,res,next) => {
 if (!TOKEN || req.headers.authorization !== 'Bearer ' + TOKEN) return res.status(403).json({ error:'Hapana.' });
 next();
};
async function runpod(pathname, options={}) {
 if (!RUNPOD_KEY || !RUNPOD_BASE) throw new Error('RUNPOD_API_KEY au RUNPOD_LTX25_ENDPOINT_ID haijawekwa.');
 const response = await fetch(RUNPOD_BASE + pathname, {
  ...options,
  headers: { Authorization:'Bearer '+RUNPOD_KEY, ...(options.headers||{}) },
  signal: options.signal || AbortSignal.timeout(30000)
 });
 const body = await response.json().catch(()=>({}));
 if (!response.ok) {
  const error = new Error(body.error || body.message || 'RunPod LTX-2.5 request failed.');
  error.status = response.status;
  throw error;
 }
 return body;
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
async function extractLastFrame(videoPath, imagePath) {
 await runFfmpeg(['-y','-sseof','-0.1','-i',videoPath,'-frames:v','1','-q:v','2','-update','1',imagePath]);
 if(!fs.existsSync(imagePath)||fs.statSync(imagePath).size<128) throw new Error('Imeshindikana kutoa fremu ya mwisho kwa ajili ya kuendeleza scene.');
}
function filmDimensions(aspectRatio) {
 if(aspectRatio==='9:16') return [720,1280];
 if(aspectRatio==='1:1') return [720,720];
 return [1280,720];
}
async function normalizeClip(sourcePath,destinationPath,aspectRatio) {
 const [width,height]=filmDimensions(aspectRatio);
 await runFfmpeg([
  '-y','-i',sourcePath,
  '-map','0:v:0','-map','0:a:0?',
  '-vf',`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=24,setsar=1`,
  '-c:v','libx264','-preset','veryfast','-crf','23','-pix_fmt','yuv420p',
  '-c:a','aac','-ar','48000','-ac','2','-movflags','+faststart',
  destinationPath
 ]);
 if(!fs.existsSync(destinationPath)||fs.statSync(destinationPath).size<1024) throw new Error('Clip haikuweza kusawazishwa kwa muundo wa filamu.');
}
async function getClip(clip, jobDir) {
 const file=path.join(jobDir,'clip-'+clip.clip_index+'.mp4');
 if(clip.status==='completed' && fs.existsSync(file)) return file;
 let runpodJobId=clip.video_id;
 let ltxJobId=clip.ltx_job_id;
 if(!runpodJobId && clip.status==='submitting' && ltxJobId) {
  const error=new Error('RunPod submission ilikatika kabla job ID haijahifadhiwa. Kazi imewekwa kwenye ukaguzi ili kuepuka malipo mara mbili.');
  error.submissionUncertain=true;
  throw error;
 }
 if(!runpodJobId) {
  ltxJobId=ltxJobId||randomUUID();
  let imagePayload=null;
  if (clip.reference_image_path && fs.existsSync(clip.reference_image_path)) {
   if(!s3) throw new Error('Cloudflare R2 lazima iwe imeunganishwa ili kutumia picha ya rejea.');
   const ext=path.extname(clip.reference_image_path).toLowerCase();
   const contentType=ext==='.jpg'||ext==='.jpeg'?'image/jpeg':ext==='.png'?'image/png':'image/webp';
   const imageKey='studio/ltx25-input/'+clip.owner_id+'/'+ltxJobId+'/reference'+(contentType==='image/jpeg'?'.jpg':contentType==='image/png'?'.png':'.webp');
   await s3.send(new PutObjectCommand({Bucket:bucket,Key:imageKey,Body:fs.createReadStream(clip.reference_image_path),ContentType:contentType}));
   const imageUrl=await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:imageKey}),{expiresIn:86400});
   imagePayload={image_url:imageUrl,image_object_key:imageKey};
  }
  const input={
   prompt:clip.prompt,
   duration_seconds:clip.seconds,
   aspect_ratio:clip.aspect_ratio||'16:9',
   resolution:'720p',
   quality:'standard',
   seed:Math.floor(Math.random()*2147483648),
   owner_id:String(clip.owner_id),
   job_id:ltxJobId,
   ...(imagePayload||{})
  };
  db.prepare("UPDATE clips SET ltx_job_id=?,status='submitting' WHERE job_id=? AND clip_index=?").run(ltxJobId,clip.job_id,clip.clip_index);
  let created;
  try {
   created=await runpod('/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input})});
  } catch(error) {
   if(!error.status || error.status>=500 || error.status===408 || error.status===429) error.submissionUncertain=true;
   throw error;
  }
  runpodJobId=created.id;
  if(!runpodJobId) { const error=new Error('RunPod haikurudisha job ID ya LTX-2.5; hali ya kazi haijathibitishwa.'); error.submissionUncertain=true; throw error; }
  db.prepare('UPDATE clips SET video_id=?,ltx_job_id=?,status=? WHERE job_id=? AND clip_index=?').run(runpodJobId,ltxJobId,'submitted',clip.job_id,clip.clip_index);
 }
 let result=null;
 for(let attempt=0;attempt<360;attempt++) {
  try { result=await runpod('/status/'+encodeURIComponent(runpodJobId)); }
  catch(error) { if(!error.status || error.status>=500) error.submissionUncertain=true; throw error; }
  const status=String(result.status||'').toUpperCase();
  if(status==='COMPLETED') break;
  if(['FAILED','CANCELLED','TIMED_OUT'].includes(status)) {
   const detail=result.error || result.output?.message || result.output?.error || 'RunPod imeshindwa kutengeneza clip ya LTX-2.5.';
   throw new Error(String(detail).slice(0,1200));
  }
  await sleep(10000);
 }
 if(String(result?.status||'').toUpperCase()!=='COMPLETED') { const error=new Error('RunPod haijathibitisha kukamilika kwa clip ndani ya saa moja.'); error.submissionUncertain=true; throw error; }
 const output=result.output||{};
 const generated=output.output||{};
 if(output.status!=='completed'||!generated.storage_key) {
  throw new Error(output.message||output.error||'LTX-2.5 haikurudisha MP4 iliyothibitishwa kwenye R2.');
 }
 const expectedKey='studio/ltx25/'+String(clip.owner_id)+'/'+String(ltxJobId||'')+'.mp4';
 if(!ltxJobId || generated.storage_key!==expectedKey) {
  throw new Error('R2 storage key ya clip haikupita ukaguzi wa akaunti.');
 }
 let response;
 const clipUrl=await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:generated.storage_key}),{expiresIn:600});
 try { response=await fetch(clipUrl,{signal:AbortSignal.timeout(180000)}); }
 catch(error) { error.submissionUncertain=true; throw error; }
 if(!response.ok) { const error=new Error('Imeshindikana kupakua clip ya LTX-2.5 kutoka Cloudflare R2 (HTTP '+response.status+').'); if(response.status>=500 || response.status===408 || response.status===429) error.submissionUncertain=true; throw error; }
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length<1024) throw new Error('Clip iliyorejeshwa na LTX-2.5 ni ndogo au si video halali.');
 fs.writeFileSync(file,bytes,{flag:'w'});
 db.prepare("UPDATE clips SET status='completed',file_path=?,output_key=? WHERE job_id=? AND clip_index=?").run(file,generated.storage_key,clip.job_id,clip.clip_index);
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
 if(!RUNPOD_KEY||!RUNPOD_ENDPOINT_ID||!s3||!bucket) {
  console.error('Film queue paused: LTX-2.5 RunPod and Cloudflare R2 must both be configured.');
  return;
 }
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
  const insert=db.prepare('INSERT OR IGNORE INTO clips(job_id,clip_index,scene_index,part_index,seconds,status) VALUES(?,?,?,?,?,\'queued\')');
  chunks.forEach((c,i)=>insert.run(jobId,i,c.sceneIndex,c.partIndex,c.seconds,'queued'));
  const clipRows=db.prepare('SELECT * FROM clips WHERE job_id=? ORDER BY clip_index').all(jobId);
  const files=[];
  const filmAspectRatio=chunks[0]?.aspect_ratio||'16:9';
  for(let i=0;i<clipRows.length;i++) {
   let conditioningImagePath=i===0?referenceImagePath:null;
   if(chunks[i].partIndex>0) {
    const previousFile=files[i-1];
    if(!previousFile) throw new Error('Clip iliyotangulia haipo kwa ajili ya kuendeleza scene.');
    conditioningImagePath=path.join(jobDir,'continuation-'+i+'.jpg');
    await extractLastFrame(previousFile,conditioningImagePath);
   }
   const clip={...clipRows[i],...chunks[i],job_id:jobId,owner_id:job.owner_id,reference_image_path:conditioningImagePath};
   const rawFile=await getClip(clip,jobDir);
   const normalizedFile=path.join(jobDir,'normalized-'+i+'.mp4');
   await normalizeClip(rawFile,normalizedFile,filmAspectRatio);
   files.push(normalizedFile);
   const done=db.prepare("SELECT COUNT(*) AS n FROM clips WHERE job_id=? AND status='completed'").get(jobId).n;
   const progress=Math.min(94,Math.round((done/clipRows.length)*90));
   const sceneStats=db.prepare('SELECT scene_index,COUNT(*) AS total,SUM(CASE WHEN status=\'completed\' THEN 1 ELSE 0 END) AS done FROM clips WHERE job_id=? GROUP BY scene_index').all(jobId);
   const completedScenes=sceneStats.filter(x=>x.total===x.done).length;
   db.prepare('UPDATE jobs SET progress=?,completed_scenes=?,updated_at=? WHERE id=?').run(progress,completedScenes,Date.now(),jobId);
  }
  const list=path.join(jobDir,'concat.txt');
  fs.writeFileSync(list,files.map(file=>"file '"+file.replace(/'/g,"'\\''")+"'").join('\n'));
  const output=path.join(OUTPUT_DIR,jobId+'.mp4');
  await runFfmpeg(['-y','-f','concat','-safe','0','-i',list,'-c','copy','-movflags','+faststart',output]);
  let outputKey=null;
  outputKey='films/'+job.owner_id+'/'+jobId+'.mp4';
  await s3.send(new PutObjectCommand({Bucket:bucket,Key:outputKey,Body:fs.createReadStream(output),ContentType:'video/mp4'}));
  const temporaryKeys=db.prepare('SELECT output_key FROM clips WHERE job_id=? AND output_key IS NOT NULL').all(jobId);
  for(const item of temporaryKeys) await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:item.output_key})).catch(error=>console.warn('Temporary LTX clip cleanup failed:',error.message));
  db.prepare("UPDATE jobs SET status='completed',progress=100,completed_scenes=total_scenes,output_path=?,output_key=?,updated_at=? WHERE id=?")
   .run(output,outputKey,Date.now(),jobId);
  await notifyApp(job.external_job_id,'completed');
  // Once the final MP4 is safely stored, remove intermediate clips to keep the persistent disk available.
  fs.rmSync(jobDir,{recursive:true,force:true});
  if(job.reference_image_path) fs.rmSync(job.reference_image_path,{force:true});
 } catch(error) {
  console.error('Film job failed',jobId,error);
  const review=Boolean(error.submissionUncertain);
  db.prepare("UPDATE jobs SET status=?,error=?,updated_at=? WHERE id=?").run(review?'refund_review':'failed',String(error.message||'Uzalishaji umeshindwa.').slice(0,1000),Date.now(),jobId);
  await notifyApp(job.external_job_id,review?'refund_review':'failed',String(error.message||'Uzalishaji umeshindwa.').slice(0,500));
  if(job.reference_image_path) fs.rmSync(job.reference_image_path,{force:true});
 } finally { active.delete(jobId); }
}
app.get('/health',(_req,res)=>res.json({ok:true,provider:RUNPOD_KEY&&RUNPOD_ENDPOINT_ID?'runpod':'runpod-config-missing',model:MODEL,storage:s3?'r2':'r2-config-missing'}));
app.post('/jobs',auth,(req,res)=>{
 if(!RUNPOD_KEY||!RUNPOD_ENDPOINT_ID) return res.status(503).json({error:'RUNPOD_API_KEY au RUNPOD_LTX25_ENDPOINT_ID haijawekwa kwenye Film Worker.'});
 if(!s3||!bucket) return res.status(503).json({error:'Cloudflare R2 haijaunganishwa kwenye Film Worker.'});
 const ownerId=String(req.body?.ownerId||'').slice(0,80), externalJobId=String(req.body?.externalJobId||'').slice(0,80), title=String(req.body?.title||'Mlimani Film').slice(0,120);
 const scenes=req.body?.scenes;
 if(!ownerId||!externalJobId||!Array.isArray(scenes)||!scenes.length||scenes.length>360) return res.status(400).json({error:'Taarifa za filamu si sahihi.'});
 const total=scenes.reduce((n,s)=>n+Number(s.duration||0),0);
 if(total<60||total>1800||scenes.some(s=>!String(s.prompt||'').trim()||![5,10,15].includes(Number(s.duration)))) return res.status(400).json({error:'Scenes lazima ziwe na muda wa sekunde 5, 10 au 15 na jumla dakika 1 hadi 30.'});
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
 console.log('Mlimani Film Worker listening on '+PORT+'; provider '+MODEL+' via RunPod; storage '+(s3?'R2':'not configured'));
 if(!TOKEN) console.warn('MLIMANI_INTERNAL_TOKEN is missing; protected job routes will reject requests.');
 db.prepare("UPDATE jobs SET status='queued',updated_at=? WHERE status='processing'").run(Date.now());
 setImmediate(pumpQueue);
});
function shutdown(){server.close(()=>{db.close();process.exit(0)});}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
