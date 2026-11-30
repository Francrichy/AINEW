import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresVideoRoutes } from '../video-postgres.js';

function response(){return{statusCode:200,body:null,headers:{},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;},set(k,v){this.headers[k]=v;return this;},type(v){this.headers['Content-Type']=v;return this;},send(v){this.body=v;return this;},end(){return this;}};}
function setup({providerResponse=null,fetchError=null,autoProcess=false,price=500,balance=1000}={}){
 const app={routes:[],post(path,...handlers){this.routes.push({method:'POST',path,handlers});},get(path,...handlers){this.routes.push({method:'GET',path,handlers});}};
 const calls=[],txCalls=[];let job=null,reference=null;
 const direct=async(sql,values=[])=>{
  calls.push({sql,values});
  if(/SELECT customer_price FROM admin_pricing/.test(sql))return{rows:[{customer_price:price}]};
  if(/SELECT \* FROM video_jobs WHERE id=\$1$/.test(sql))return{rows:job&&job.id===values[0]?[{...job}]:[]};
  if(/UPDATE video_jobs SET status='working'/.test(sql)){if(job)job.status='working';return{rows:job?[{...job}]:[]};}
  if(/UPDATE video_jobs SET status='done'/.test(sql)){if(job){job.status='done';job.billing_status='captured';job.content_type=values[0];job.output=values[1];}return{rows:[]};}
  if(/UPDATE video_jobs SET status='review'/.test(sql)){if(job){job.status='review';job.billing_status='review';job.error=values[0];}return{rows:[]};}
  if(/SELECT status FROM video_jobs/.test(sql))return{rows:job?[{status:job.status}]:[]};
  if(/SELECT status,error,billing_status FROM video_jobs/.test(sql))return{rows:job?[{status:job.status,error:job.error,billing_status:job.billing_status}]:[]};
  if(/SELECT content_type,output FROM video_jobs/.test(sql))return{rows:job&&job.status==='done'?[{content_type:job.content_type,output:job.output}]:[]};
  if(/SELECT content_type,image_data FROM video_reference_images/.test(sql))return{rows:reference&&reference.id===values[0]&&reference.expires_at>values[1]?[{content_type:reference.content_type,image_data:reference.image_data}]:[]};
  if(/INSERT INTO video_reference_images/.test(sql)){reference={id:values[0],user_id:values[1],content_type:values[2],image_data:values[3],created_at:values[4],expires_at:values[5]};return{rows:[]};}
  if(/DELETE FROM video_reference_images/.test(sql)){reference=null;return{rows:[]};}
  return{rows:[],rowCount:1};
 };
 const tx=async(sql,values=[])=>{
  txCalls.push({sql,values});
  if(/SELECT id FROM video_jobs WHERE user_id/.test(sql))return{rows:[]};
  if(/SELECT n FROM daily/.test(sql))return{rows:[{n:0}]};
  if(/SELECT bucket,balance,expires_at FROM wallet_balances/.test(sql))return{rows:[{bucket:'purchased',balance,expires_at:null}]};
  if(/SELECT COALESCE\(SUM\(balance\)/.test(sql))return{rows:[{balance:balance-500}]};
  if(/INSERT INTO video_jobs/.test(sql)){job={id:values[0],user_id:values[1],status:'queued',billing_status:'reserved',provider:values[2],duration_seconds:values[3],credits_required:values[4],purpose:values[5],avatar_quality:values[6],aspect_ratio:values[7],prompt:values[8],reference_id:values[9],cash_charge_tzs:values[10],created_at:values[11],updated_at:values[11],expires_at:values[12],daily_day:values[13]};return{rows:[]};}
  if(/SELECT \* FROM video_jobs WHERE id=\$1 FOR UPDATE/.test(sql))return{rows:job?[{...job}]:[]};
  if(/SELECT id FROM credits_ledger/.test(sql))return{rows:[]};
  if(/INSERT INTO wallet_balances/.test(sql))return{rows:[{balance:500}]};
  if(/INSERT INTO credits_ledger/.test(sql))return{rows:[{id:91}]};
  if(/UPDATE video_jobs SET status='error'/.test(sql)){if(job){job.status='error';job.billing_status='refunded';job.error=values[0];}return{rows:[]};}
  return{rows:[],rowCount:1};
 };
 const db={query:direct,transaction:async fn=>fn({query:tx})};
 const wallet={cashWalletBalance:async()=>balance,consumeWalletCredits:async()=>({})};
 const fetchImpl=async()=>{if(fetchError)throw fetchError;return providerResponse||{ok:true,status:200,headers:{get:()=> 'video/mp4'},arrayBuffer:async()=>new Uint8Array([4,5,6]).buffer,text:async()=>''};};
 const result=registerPostgresVideoRoutes(app,{db,need:(_q,_s,next)=>next(),wallet,env:{VIDEO_PROVIDER:'pollinations',POLLINATIONS_API_KEY:'test',VIDEO_DAILY:'5'},fetchImpl,now:()=>Date.UTC(2026,10,30),uuid:()=> '123e4567-e89b-42d3-a456-426614174000',sleep:async()=>{},autoProcess,logger:{error(){}}});
 return{app,calls,txCalls,get job(){return job;},get reference(){return reference;},...result};
}
async function createJob(h){
 const handler=h.app.routes.find(x=>x.method==='POST'&&x.path==='/api/video').handlers.at(-1),res=response();
 await handler({user:{id:8},body:{duration:5,avatarQuality:'realistic',expectedChargeTzs:500,prompt:'A person speaking to camera',aspectRatio:'9:16'}},res);
 return res;
}

test('PostgreSQL video job reserves Cash Wallet, daily quota and persists job before processing',async()=>{
 const h=setup(),res=await createJob(h);
 assert.equal(res.statusCode,202);assert.equal(res.body.status,'queued');
 assert.equal(h.job.user_id,8);assert.equal(h.job.billing_status,'reserved');
 assert.ok(h.txCalls.some(x=>/pg_advisory_xact_lock/.test(x.sql)));
 assert.ok(h.txCalls.some(x=>/INSERT INTO credits_ledger/.test(x.sql)));
 assert.ok(h.txCalls.some(x=>/INSERT INTO daily/.test(x.sql)));
});

test('PostgreSQL video worker captures Wallet reservation and stores completed video',async()=>{
 const h=setup(),created=await createJob(h);
 await h.processJob(created.body.id);
 assert.equal(h.job.status,'done');assert.equal(h.job.billing_status,'captured');
 assert.equal(h.job.content_type,'video/mp4');assert.deepEqual([...h.job.output],[4,5,6]);
});

test('PostgreSQL video worker keeps reservation in review after ambiguous provider timeout',async()=>{
 const h=setup({fetchError:new TypeError('network connection lost')}),created=await createJob(h);
 await h.processJob(created.body.id);
 assert.equal(h.job.status,'review');assert.equal(h.job.billing_status,'review');
 assert.equal(h.txCalls.filter(x=>/INSERT INTO wallet_balances/.test(x.sql)).length,0);
});

test('PostgreSQL video worker refunds Wallet and quota after explicit provider failure',async()=>{
 const h=setup({providerResponse:{ok:false,status:400,headers:{get:()=> 'text/plain'},text:async()=>'bad prompt'} }),created=await createJob(h);
 await h.processJob(created.body.id);
 assert.equal(h.job.status,'error');assert.equal(h.job.billing_status,'refunded');
 assert.ok(h.txCalls.some(x=>/INSERT INTO wallet_balances/.test(x.sql)));
 assert.ok(h.txCalls.some(x=>/UPDATE daily SET n=GREATEST/.test(x.sql)));
});

test('PostgreSQL video reference images are stored and served only before expiry',async()=>{
 const h=setup(),upload=h.app.routes.find(x=>x.path==='/api/video/reference'&&x.method==='POST').handlers.at(-1),uploaded=response();
 await upload({user:{id:8},headers:{'content-type':'image/png'},body:Buffer.from([1,2,3])},uploaded);
 assert.equal(uploaded.body.referenceId,'123e4567-e89b-42d3-a456-426614174000');
 const get=h.app.routes.find(x=>x.path==='/api/video/reference/:id'&&x.method==='GET').handlers.at(-1),served=response();
 await get({params:{id:uploaded.body.referenceId}},served);
 assert.equal(served.headers['Content-Type'],'image/png');assert.deepEqual([...served.body],[1,2,3]);
});
