import express from 'express';
import { randomUUID } from 'node:crypto';
import { consumeWalletCreditsInTransaction, creditCashWalletInTransaction } from './db/billing-postgres.js';

const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const number=v=>Number.isFinite(Number(v))?Number(v):0;
const qualityMap={
 realistic:{key:'video_realistic_5s_tzs',label:'Avatar halisi',instruction:'Photorealistic real human people, natural skin texture, realistic facial anatomy, lifelike eyes and hands, natural body movement, cinematic live-action footage. Do not use cartoon, anime, illustration or 3D character styling.'},
 stylized:{key:'video_stylized_5s_tzs',label:'Avatar ya mtindo',instruction:'Stylized cinematic character design, semi-realistic appearance, artistic lighting and textures, clearly not a fully photorealistic live-action person. Avoid cartoon exaggeration.'},
 cartoon:{key:'video_cartoon_5s_tzs',label:'Katuni',instruction:'Clearly animated cartoon characters, expressive simplified shapes, illustrated textures, family-friendly animation style. Do not make the characters look like real people.'},
};
const ambiguous=e=>['AbortError','TimeoutError'].includes(e?.name)||['ETIMEDOUT','ECONNRESET'].includes(e?.code)||e instanceof TypeError||number(e?.status)>=500;

export function registerPostgresVideoRoutes(app,{db,need,env=process.env,wallet,fetchImpl=globalThis.fetch,now=()=>Date.now(),uuid=randomUUID,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),autoProcess=true,logger=console}){
 if(!db?.query||!db?.transaction||typeof need!=='function'||!wallet?.cashWalletBalance||!wallet?.consumeWalletCredits)throw new TypeError('PostgreSQL, auth and Wallet are required.');
 const provider=String(env.VIDEO_PROVIDER||'pollinations').toLowerCase(),orUrl=String(env.OPENROUTER_URL||'https://openrouter.ai/api/v1').replace(/\/+$/,'');
 const orKey=env.OPENROUTER_API_KEY,pollinationsKey=env.POLLINATIONS_API_KEY;
 const day=()=>new Date(now()+3*3600e3).toISOString().slice(0,10);
 const price=async key=>number((await db.query('SELECT customer_price FROM admin_pricing WHERE config_key=$1',[key])).rows[0]?.customer_price);
 const videoEstimate=async(duration,quality,balance)=>{
  const selected=qualityMap[quality];if(!selected)return{enabled:false,error:'Chagua ubora wa avatar unaotakiwa.'};
  const rate=await price(selected.key),charge=rate*Math.ceil(duration/5),configured=provider==='openrouter'?Boolean(orKey&&env.OPENROUTER_VIDEO_MODEL):provider==='pollinations'?Boolean(pollinationsKey):false;
  return{quality,qualityLabel:selected.label,duration,customerPricePer5SecondsTzs:rate,estimatedChargeTzs:charge,walletBalanceTzs:balance,enabled:Boolean(configured&&rate>0&&balance>=charge),provider,note:!configured?'API ya mtoa huduma wa video haijaunganishwa au VIDEO_PROVIDER si sahihi.':rate<=0?'Admin bado hajaweka bei ya ubora huu.':balance<charge?'Salio la Wallet halitoshi.':'Bei na salio viko tayari.'};
 };
 const markReview=async(id,message)=>db.query("UPDATE video_jobs SET status='review',billing_status='review',error=$1,updated_at=$2 WHERE id=$3 AND billing_status='reserved'",[String(message).slice(0,500),now(),id]);
 const refundJob=async(id,message)=>db.transaction(async tx=>{
  const found=await tx.query('SELECT * FROM video_jobs WHERE id=$1 FOR UPDATE',[id]),job=found.rows[0];
  if(!job||job.billing_status!=='reserved')return false;
  await creditCashWalletInTransaction(tx,job.user_id,number(job.cash_charge_tzs),'video-refund:'+job.id,'Refund ya AI Video iliyoshindwa');
  await tx.query("UPDATE video_jobs SET status='error',billing_status='refunded',error=$1,updated_at=$2 WHERE id=$3",[String(message).slice(0,500),now(),id]);
  await tx.query('UPDATE daily SET n=GREATEST(0,n-1) WHERE k=$1 AND d=$2',['vid:u'+job.user_id,job.daily_day]);
  return true;
 });
 const request=async(url,options={},timeout=30000)=>fetchImpl(url,{...options,signal:AbortSignal.timeout(timeout)});
 const parseJson=async response=>response.json().catch(()=>({}));
 const processJob=async id=>{
  let found=await db.query('SELECT * FROM video_jobs WHERE id=$1',[id]),job=found.rows[0];if(!job||['done','error','review'].includes(job.status))return;
  if(job.status==='queued'){
   const claim=await db.query("UPDATE video_jobs SET status='working',updated_at=$1 WHERE id=$2 AND status='queued' RETURNING *",[now(),id]);
   if(!claim.rows[0])return;job=claim.rows[0];
  }
  try{
   const quality=qualityMap[job.avatar_quality],prompt=job.prompt+'\n\nVISUAL AVATAR QUALITY: '+quality.instruction,aspect=job.aspect_ratio||'9:16';
   let output,contentType='video/mp4';
   if(job.provider==='openrouter'){
    let providerId=job.provider_job_id,pollingUrl=job.polling_url;
    if(!providerId){
     const payload={model:env.OPENROUTER_VIDEO_MODEL,prompt,duration:job.duration_seconds,aspect_ratio:aspect,resolution:env.OPENROUTER_VIDEO_RESOLUTION||'720p',generate_audio:env.OPENROUTER_VIDEO_AUDIO==='true'};
     if(job.reference_id){const base=String(env.PUBLIC_BASE_URL||env.SITE_URL||env.RENDER_EXTERNAL_URL||'https://ainew-jju3.onrender.com').replace(/\/+$/,'');payload.input_references=[{type:'image_url',image_url:{url:base+'/api/video/reference/'+job.reference_id}}];}
     const submitted=await request(orUrl+'/videos',{method:'POST',headers:{Authorization:'Bearer '+orKey,'Content-Type':'application/json'},body:JSON.stringify(payload)},30000),data=await parseJson(submitted);
     if(!submitted.ok||!data.id||!data.polling_url){const e=new Error('OpenRouter: '+String(data.error?.message||data.error||data.message||'Ombi halikukubaliwa.').slice(0,400));e.status=submitted.status;throw e;}
     const parsed=new URL(data.polling_url,orUrl+'/');if(parsed.origin!==new URL(orUrl).origin)throw new Error('OpenRouter polling URL haikubaliki.');
     providerId=String(data.id);pollingUrl=parsed.toString();job.provider_job_id=providerId;job.polling_url=pollingUrl;
     await db.query('UPDATE video_jobs SET provider_job_id=$1,polling_url=$2,updated_at=$3 WHERE id=$4',[providerId,pollingUrl,now(),id]);
    }
    const deadline=now()+12*60*1000;let completed=null;
    while(now()<deadline){
     await sleep(15000);
     const poll=await request(pollingUrl,{headers:{Authorization:'Bearer '+orKey}},30000),state=await parseJson(poll);
     if(!poll.ok)throw new Error('OpenRouter imeshindwa kufuatilia video (HTTP '+poll.status+').');
     if(state.status==='completed'){completed=state;break;}
     if(['failed','cancelled','expired'].includes(state.status)){const e=new Error('OpenRouter video '+state.status+': '+String(state.error||'Sababu haikutolewa.').slice(0,300));e.status=422;e.providerFailed=true;throw e;}
    }
    if(!completed){const e=new Error('OpenRouter bado inatengeneza video. Hali itahitaji ukaguzi.');e.name='TimeoutError';throw e;}
    const contentUrl=completed.unsigned_urls?.[0]||(orUrl+'/videos/'+encodeURIComponent(providerId)+'/content?index=0');
    const parsedContent=new URL(contentUrl);if(parsedContent.protocol!=='https:')throw new Error('Video content URL si HTTPS.');
    const downloaded=await request(parsedContent.toString(),{headers:{Authorization:'Bearer '+orKey}},120000);
    contentType=downloaded.headers.get('content-type')||'video/mp4';
    if(!downloaded.ok||!contentType.startsWith('video/'))throw new Error('OpenRouter imeshindwa kurudisha faili la video (HTTP '+downloaded.status+').');
    output=Buffer.from(await downloaded.arrayBuffer());
   }else{
    const model=job.duration_seconds===15?(env.VIDEO_MODEL_15S||'bytedance/seedance-2.0'):(env.VIDEO_MODEL||'seedance');
    let reference='';
    if(job.reference_id){const base=String(env.PUBLIC_BASE_URL||env.SITE_URL||env.RENDER_EXTERNAL_URL||'https://ainew-jju3.onrender.com').replace(/\/+$/,'');reference='&reference_images='+encodeURIComponent(JSON.stringify([base+'/api/video/reference/'+job.reference_id]));}
    const url='https://gen.pollinations.ai/video/'+encodeURIComponent(prompt)+'?model='+encodeURIComponent(model)+'&duration='+job.duration_seconds+'&aspectRatio='+encodeURIComponent(aspect)+reference;
    const response=await request(url,{headers:{Authorization:'Bearer '+pollinationsKey,Accept:'video/mp4'}},290000);
    contentType=response.headers.get('content-type')||'';
    if(!response.ok||!contentType.startsWith('video/')){const detail=(await response.text().catch(()=> '')).replace(/\s+/g,' ').slice(0,500);const e=new Error('Mlimani imeshindwa kupata video (HTTP '+response.status+'). '+detail);e.status=response.status;throw e;}
    output=Buffer.from(await response.arrayBuffer());
   }
   if(!output?.length||output.length>20*1024*1024)throw new Error('Faili la video si sahihi au limezidi MB 20.');
   await db.query("UPDATE video_jobs SET status='done',billing_status='captured',content_type=$1,output=$2,error=NULL,updated_at=$3 WHERE id=$4 AND billing_status='reserved'",[contentType,output,now(),id]);
  }catch(error){
   const ambiguousOutcome=!error.providerFailed&&(job.provider_job_id||ambiguous(error));
   if(ambiguousOutcome){try{await markReview(id,error.message);}catch(reviewError){logger.error('Video review state failed:',id,reviewError.message);}}
   else{try{await refundJob(id,error.message);}catch(refundError){logger.error('Video refund failed:',id,refundError.message);try{await markReview(id,'Refund review required: '+refundError.message);}catch{}}}
   logger.error('PostgreSQL video job failed:',id,error.message);
  }finally{
   if(job.reference_id){try{const latest=await db.query('SELECT status FROM video_jobs WHERE id=$1',[id]);if(['done','error'].includes(latest.rows[0]?.status))await db.query('DELETE FROM video_reference_images WHERE id=$1',[job.reference_id]);}catch(e){logger.error('Video reference cleanup failed:',e.message);}}
  }
 };
 app.post('/api/video/reference',express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'}),need,asyncRoute(async(req,res)=>{
  const type=String(req.headers['content-type']||'').split(';')[0].toLowerCase();
  if(!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({error:'Chagua picha ya bidhaa kwanza.'});
  if(!['image/jpeg','image/png','image/webp'].includes(type))return res.status(415).json({error:'Picha lazima iwe JPG, PNG au WEBP.'});
  if(req.body.length>5*1024*1024)return res.status(413).json({error:'Picha isizidi MB 5.'});
  const id=uuid(),stamp=now(),expires=stamp+20*60*1000;
  await db.query('INSERT INTO video_reference_images(id,user_id,content_type,image_data,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6)',[id,req.user.id,type,req.body,stamp,expires]);
  return res.json({referenceId:id,expiresAt:expires});
 }));
 app.get('/api/video/reference/:id',asyncRoute(async(req,res)=>{
  const result=await db.query('SELECT content_type,image_data FROM video_reference_images WHERE id=$1 AND expires_at>$2',[req.params.id,now()]),image=result.rows[0];
  if(!image)return res.status(404).end();
  res.set('Cache-Control','no-store, max-age=0').type(image.content_type).send(image.image_data);
 }));
 app.get('/api/video/estimate',need,asyncRoute(async(req,res)=>{
  const duration=Number(req.query.duration||5),quality=String(req.query.quality||'realistic');
  if(![5,15].includes(duration))return res.status(400).json({error:'Chagua sekunde 5 au 15.'});
  if(!qualityMap[quality])return res.status(400).json({error:'Ubora wa avatar si sahihi.'});
  return res.json(await videoEstimate(duration,quality,await wallet.cashWalletBalance(req.user.id)));
 }));
 app.post('/api/video',need,asyncRoute(async(req,res)=>{
  const user=req.user,duration=Number(req.body?.duration||5),quality=String(req.body?.avatarQuality||'realistic');
  if(![5,15].includes(duration))return res.status(400).json({error:'Kwa sasa video za sekunde 5 au 15 pekee ndizo zinazotumika.'});
  if(!qualityMap[quality])return res.status(400).json({error:'Chagua ubora sahihi wa avatar.'});
  if(!['pollinations','openrouter'].includes(provider))return res.status(503).json({error:'VIDEO_PROVIDER lazima iwe pollinations au openrouter.'});
  if(provider==='pollinations'&&!pollinationsKey)return res.status(503).json({error:'Pollinations API key haijawekwa kwenye Render.'});
  if(provider==='openrouter'&&(!orKey||!env.OPENROUTER_VIDEO_MODEL))return res.status(503).json({error:'OpenRouter video API key au model haijawekwa kwenye Render.'});
  const estimate=await videoEstimate(duration,quality,await wallet.cashWalletBalance(user.id));
  if(estimate.customerPricePer5SecondsTzs<=0)return res.status(503).json({error:estimate.note});
  const expected=Number(req.body?.expectedChargeTzs);
  if(!Number.isFinite(expected)||Math.abs(expected-estimate.estimatedChargeTzs)>0.01)return res.status(409).json({error:'Bei imebadilika. Tafadhali kagua makadirio mapya kabla ya kuendelea.',currentEstimate:estimate});
  if(!estimate.enabled)return res.status(402).json({error:'Salio la Wallet halitoshi kwa ubora huu wa video. Ongeza salio kuendelea.'});
  const aspect=['9:16','16:9','1:1'].includes(req.body?.aspectRatio)?req.body.aspectRatio:'9:16',purpose=req.body?.purpose==='advertisement'&&duration===15?'advertisement':'video',credits=Math.ceil(duration/5),referenceId=String(req.body?.referenceId||'');
  let reference=null;
  if(referenceId){const found=await db.query('SELECT id FROM video_reference_images WHERE id=$1 AND user_id=$2 AND expires_at>$3',[referenceId,user.id,now()]);reference=found.rows[0];if(!reference)return res.status(400).json({error:'Picha ya bidhaa imeisha muda. Chagua picha tena.'});if(duration!==15||purpose!=='advertisement')return res.status(400).json({error:'Picha ya bidhaa inatumika kwenye tangazo la sekunde 15 pekee.'});}
  const raw=String(req.body?.prompt||'').trim().slice(0,1600);
  if(raw.length<3)return res.status(400).json({error:'Eleza video unayotaka.'});
  if(/(nude|naked|porn|sex|uchi|ngono|gore|mauaji)/i.test(raw))return res.status(400).json({error:'Maelezo haya hayaruhusiwi.'});
  const id=uuid(),stamp=now(),expires=stamp+15*60*1000,charge=estimate.estimatedChargeTzs,key='vid:u'+user.id,usageDay=day();
  try{
   await db.transaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['video-user:'+user.id]);
    const active=await tx.query("SELECT id FROM video_jobs WHERE user_id=$1 AND status IN ('queued','working') FOR UPDATE",[user.id]);
    if(active.rows.length)throw Object.assign(new Error('Subiri video ya kwanza imalizike.'),{status:429});
    const usage=await tx.query('SELECT n FROM daily WHERE k=$1 AND d=$2 FOR UPDATE',[key,usageDay]);
    if(number(usage.rows[0]?.n)>=Math.max(1,Number(env.VIDEO_DAILY||5)))throw Object.assign(new Error('Video za leo zimeisha. Rudi kesho.'),{status:429});
    await consumeWalletCreditsInTransaction(tx,user.id,'cash',charge,'AI Video '+quality+' sekunde '+duration+' reservation '+id);
    await tx.query("INSERT INTO video_jobs(id,user_id,status,billing_status,provider,duration_seconds,credits_required,purpose,avatar_quality,aspect_ratio,prompt,reference_id,cash_charge_tzs,created_at,updated_at,expires_at,daily_day) VALUES($1,$2,'queued','reserved',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14)",[id,user.id,provider,duration,credits,purpose,quality,aspect,raw,referenceId||null,charge,stamp,expires,usageDay]);
    await tx.query('INSERT INTO daily(k,d,n) VALUES($1,$2,1) ON CONFLICT(k,d) DO UPDATE SET n=daily.n+1',[key,usageDay]);
   });
  }catch(error){return res.status(error.status||402).json({error:error.message||'Salio limebadilika. Angalia Wallet yako.'});}
  if(autoProcess)void processJob(id);
  return res.status(202).json({id,duration,creditsRequired:credits,purpose,avatarQuality:quality,chargedTzs:charge,billingStatus:'reserved',status:'queued',walletBalanceTzs:await wallet.cashWalletBalance(user.id)});
 }));
 app.get('/api/video/:id',need,asyncRoute(async(req,res)=>{
  const result=await db.query('SELECT status,error,billing_status FROM video_jobs WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]),job=result.rows[0];
  if(!job)return res.status(404).json({error:'Haipo.'});
  return res.json({status:job.status,error:job.status==='error'||job.status==='review'?job.error:null,billingStatus:job.billing_status});
 }));
 app.get('/api/video/:id/file',need,asyncRoute(async(req,res)=>{
  const result=await db.query("SELECT content_type,output FROM video_jobs WHERE id=$1 AND user_id=$2 AND status='done' AND billing_status='captured'",[req.params.id,req.user.id]),job=result.rows[0];
  if(!job||!job.output)return res.status(404).end();
  res.set('Content-Type',job.content_type||'video/mp4').set('Cache-Control','private, no-store').send(job.output);
 }));
 async function recoverQueuedJobs(){
  const queued=await db.query("SELECT id FROM video_jobs WHERE status='queued' ORDER BY created_at LIMIT 20");
  for(const row of queued.rows)void processJob(row.id);
  const working=await db.query("SELECT id,provider,provider_job_id FROM video_jobs WHERE status='working'");
  for(const row of working.rows){
   if(row.provider==='openrouter'&&row.provider_job_id)void processJob(row.id);
   else await markReview(row.id,'Seva ilianza upya wakati provider alikuwa anatengeneza video; hali inahitaji ukaguzi wa mikono.');
  }
  await db.query('DELETE FROM video_reference_images WHERE expires_at<=$1',[now()]);
  await db.query('DELETE FROM video_jobs WHERE expires_at<=$1 AND status IN (\'done\',\'error\')',[now()]);
 }
 return Object.freeze({processJob,recoverQueuedJobs,videoEstimate});
}
