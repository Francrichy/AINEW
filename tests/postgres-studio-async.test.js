import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReplicateInput, estimateHeyGenDurationSeconds, normalizeStudioAsyncJob, registerPostgresStudioAsyncRoutes } from '../studio-async-postgres.js';

test('Replicate async input template substitutes nested approved placeholders', () => {
  const result = buildReplicateInput('{"prompt":"{{prompt}}","image":"{{imageUrl}}","opts":{"seconds":"{{durationSeconds}}","ratio":"{{aspectRatio}}"}}', {
    prompt: 'Mlimani video', imageUrl: 'https://example.com/frame.png', durationSeconds: 5, aspectRatio: '16:9',
  });
  assert.deepEqual(result, { prompt: 'Mlimani video', image: 'https://example.com/frame.png', opts: { seconds: 5, ratio: '16:9' } });
});

test('Replicate async input rejects invalid templates', () => {
  assert.throws(() => buildReplicateInput('[]', { prompt: 'x' }), /JSON object/);
  assert.throws(() => buildReplicateInput('{"image":"{{imageUrl}}"}', { prompt: 'x' }), /prompt/);
});

test('PostgreSQL Studio async routes register all provider workflows', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); } };
  const db = { query: async () => ({ rows: [] }), transaction: async fn => fn({ query: async () => ({ rows: [] }) }) };
  const wallet = { cashWalletBalance: async () => 0 };
  const need = (_req, _res, next) => next();
  registerPostgresStudioAsyncRoutes(app, { db, need, env: {}, wallet });
  for (const [method, path] of [
    ['GET','/api/studio/motion/estimate'], ['POST','/api/studio/motion/jobs'],
    ['GET','/api/studio/avatar-video/estimate'], ['GET','/api/studio/animation/estimate'],
    ['POST','/api/studio/animation/jobs'], ['GET','/api/studio/heygen/catalog'],
    ['POST','/api/studio/avatar-video/jobs'], ['GET','/api/studio/async-jobs/:id'],
  ]) assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
});

test('HeyGen script duration uses whitespace-separated words and safe bounds',()=>{
 assert.equal(estimateHeyGenDurationSeconds('one two three four five'),5);
 assert.equal(estimateHeyGenDurationSeconds('word '.repeat(250)),100);
 assert.equal(estimateHeyGenDurationSeconds('word '.repeat(5000)),600);
});

test('Studio async provider statuses normalize completion, failure and processing',()=>{
 assert.deepEqual(normalizeStudioAsyncJob('runway',{status:'SUCCEEDED',output:['https://cdn.example/video.mp4']}),{status:'completed',outputUrl:'https://cdn.example/video.mp4',error:null});
 assert.equal(normalizeStudioAsyncJob('replicate',{status:'failed',error:'provider failure'}).status,'failed');
 assert.equal(normalizeStudioAsyncJob('luma',{state:'queued'}).status,'processing');
 assert.equal(normalizeStudioAsyncJob('heygen',{data:{video:{status:'completed',video_url:'https://cdn.example/avatar.mp4'}}}).outputUrl,'https://cdn.example/avatar.mp4');
});

function studioHarness({owner=5,providerResponse={id:'remote-job-1'},pollResponse={status:'SUCCEEDED',output:['https://cdn.example/video.mp4']},fetchError=null}={}){
 const routes=[],calls=[];let job=null;
 const app={routes,get(path,...handlers){this.routes.push({method:'GET',path,handlers});},post(path,...handlers){this.routes.push({method:'POST',path,handlers});}};
 const query=async(sql,values=[])=>{
  calls.push({sql,values});
  if(/SELECT customer_price FROM admin_pricing/.test(sql))return{rows:[{customer_price:10}]};
  if(/SELECT \* FROM studio_async_jobs WHERE id=\$1 AND user_id=\$2/.test(sql))return{rows:job&&job.id===values[0]&&job.user_id===values[1]?[{...job}]:[]};
  if(/SELECT billing_status FROM studio_async_jobs/.test(sql))return{rows:job?[{billing_status:job.billing_status}]:[]};
  if(/UPDATE studio_async_jobs SET provider_job_id=COALESCE/.test(sql)){if(job){job.provider_job_id=values[0];job.billing_status='capture_review';job.status='processing';}return{rowCount:1,rows:[]};}
  if(/UPDATE studio_async_jobs SET provider_job_id/.test(sql)){if(job){job.provider_job_id=values[0];job.status='processing';}return{rowCount:1,rows:[]};}
  if(/UPDATE studio_async_jobs SET status='completed'/.test(sql)){if(job){job.status='completed';job.billing_status='captured';job.output_url=values[0];}return{rowCount:1,rows:[]};}
  if(/UPDATE studio_async_jobs SET status='processing'/.test(sql)){return{rowCount:1,rows:[]};}
  return{rows:[],rowCount:1};
 };
 const txQuery=async(sql,values=[])=>{
  calls.push({sql,values});
  if(/SELECT bucket,balance,expires_at FROM wallet_balances/.test(sql))return{rows:[{bucket:'purchased',balance:500,expires_at:null}]};
  if(/SELECT COALESCE\(SUM\(balance\)/.test(sql))return{rows:[{balance:490}]};
  if(/INSERT INTO studio_async_jobs/.test(sql)){job={id:values[0],user_id:values[1],provider:values[2],job_type:values[3],prompt:values[4],duration_seconds:values[5],charge_tzs:values[6],billing_status:'reserved',status:'submitting',created_at:values[7],updated_at:values[7]};return{rowCount:1,rows:[]};}
  if(/SELECT \* FROM studio_async_jobs WHERE id=\$1 FOR UPDATE/.test(sql))return{rows:job?[{...job}]:[]};
  if(/UPDATE studio_async_jobs SET billing_status='refunded'/.test(sql)){if(job){job.billing_status='refunded';job.status='failed';}return{rowCount:1,rows:[]};}
  return{rows:[],rowCount:1};
 };
 const db={query,transaction:async fn=>fn({query:txQuery})};
 const wallet={cashWalletBalance:async()=>500};
 const fetchImpl=async(url)=>{if(fetchError)throw fetchError;return{ok:true,json:async()=>String(url).includes('/text_to_video')?providerResponse:pollResponse};};
 registerPostgresStudioAsyncRoutes(app,{db,need:(_req,_res,next)=>next(),env:{RUNWAY_API_KEY:'runway-test'},wallet,fetchImpl,clock:()=>1000,uuid:()=> 'studio-job-1'});
 return{app,calls,get job(){return job;}};
}
function mockResponse(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}

test('Studio Motion reserves Wallet credits and records provider job atomically',async()=>{
 const h=studioHarness(),handler=h.app.routes.find(x=>x.method==='POST'&&x.path==='/api/studio/motion/jobs').handlers.at(-1),res=mockResponse();
 await handler({user:{id:5},body:{provider:'runway',prompt:'A moving cinematic landscape',durationSeconds:5,aspectRatio:'16:9',expectedChargeTzs:50}},res);
 assert.equal(res.statusCode,202);
 assert.equal(res.body.jobId,'studio-job-1');
 assert.equal(h.job.user_id,5);
 assert.equal(h.job.provider_job_id,'remote-job-1');
 assert.equal(h.job.billing_status,'reserved');
 const walletDebit=h.calls.findIndex(x=>/INSERT INTO credits_ledger/.test(x.sql));
 const jobInsert=h.calls.findIndex(x=>/INSERT INTO studio_async_jobs/.test(x.sql));
 assert.ok(walletDebit>=0&&jobInsert>walletDebit,'Wallet debit and job row are in the same transaction');
});

test('Studio async polling is owner-scoped and captures the reserved charge on completion',async()=>{
 const h=studioHarness(),create=h.app.routes.find(x=>x.method==='POST'&&x.path==='/api/studio/motion/jobs').handlers.at(-1),created=mockResponse();
 await create({user:{id:5},body:{provider:'runway',prompt:'A moving cinematic landscape',durationSeconds:5,expectedChargeTzs:50}},created);
 const poll=h.app.routes.find(x=>x.method==='GET'&&x.path==='/api/studio/async-jobs/:id').handlers.at(-1),wrong=mockResponse();
 await poll({user:{id:99},params:{id:'studio-job-1'}},wrong);
 assert.equal(wrong.statusCode,404);
 const right=mockResponse();
 await poll({user:{id:5},params:{id:'studio-job-1'}},right);
 assert.equal(right.body.status,'completed');
 assert.equal(right.body.billingStatus,'captured');
 assert.equal(right.body.outputUrl,'https://cdn.example/video.mp4');
});

test('Studio async does not auto-refund when provider submission outcome is ambiguous',async()=>{
 const h=studioHarness({fetchError:new TypeError('network connection lost')}),handler=h.app.routes.find(x=>x.method==='POST'&&x.path==='/api/studio/motion/jobs').handlers.at(-1),res=mockResponse();
 await handler({user:{id:5},body:{provider:'runway',prompt:'A moving cinematic landscape',durationSeconds:5,expectedChargeTzs:50}},res);
 assert.equal(res.statusCode,202);
 assert.equal(res.body.status,'submission_review');
 assert.equal(h.job.billing_status,'capture_review');
 assert.equal(h.job.status,'processing');
 assert.equal(h.calls.some(x=>/UPDATE studio_async_jobs SET billing_status='refunded'/.test(x.sql)),false);
});
