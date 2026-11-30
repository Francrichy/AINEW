import { getDailyUsage, incrementDailyUsage } from './db/daily-usage-postgres.js';
const BAD=/(nude|naked|porn|sex|uchi|ngono|gore|mauaji)/i;
const route=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);

export function registerPostgresImageRoute(app,{db,env=process.env,freeModels,cheapest,imgLimit,keyFor,meInfo=async()=>({}),fetchImpl=globalThis.fetch,now=()=>Date.now()}){
 if(!db?.query||typeof imgLimit!=='function'||typeof keyFor!=='function'||typeof fetchImpl!=='function')throw new TypeError('PostgreSQL, image limits and fetch dependencies are required.');
 const OR_KEY=env.OPENROUTER_API_KEY,OR_URL=String(env.OPENROUTER_URL||'https://openrouter.ai/api/v1').replace(/\/+$/,''),PK=env.POLLINATIONS_API_KEY;
 async function translate(prompt){
  if(!OR_KEY||typeof freeModels!=='function'||typeof cheapest!=='function')return prompt;
  const ids=[...(env.FREE_FIRST!=='false'?(await freeModels()).slice(0,1).map(x=>x.id):[]),...(await cheapest('eco')).slice(0,1).map(x=>x.id)];
  for(const id of ids){
   try{
    const response=await fetchImpl(OR_URL+'/chat/completions',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+OR_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:id,max_tokens:150,messages:[{role:'system',content:'Translate the image description to English. Output only the translation.'},{role:'user',content:prompt}]})});
    const data=await response.json().catch(()=>({})),text=data.choices?.[0]?.message?.content?.trim();
    if(response.ok&&text)return text;
   }catch{}
  }
  return prompt;
 }
 app.post('/api/image',route(async(req,res)=>{
  const prompt=String(req.body?.prompt||'').trim().slice(0,400);
  if(prompt.length<3)return res.status(400).json({error:'Eleza picha unayotaka.'});
  if(BAD.test(prompt))return res.status(400).json({error:'Maelezo haya hayaruhusiwi.'});
  const key='img:'+keyFor(req),limit=Number(imgLimit(req.user));
  const used=await getDailyUsage(db,key,now());
  if(used>=limit)return res.status(429).json({error:req.user?'Picha za leo zimeisha. Rudi kesho.':'Picha ya bure ya leo imeisha. Fungua akaunti kupata zaidi.',me:await meInfo(req)});
  await incrementDailyUsage(db,key,1,now());
  try{
   const english=await translate(prompt),query='width=768&height=768&nologo=true&seed='+Math.floor(Math.random()*1e6);
   const url=PK?'https://gen.pollinations.ai/image/'+encodeURIComponent(english)+'?model=flux&'+query:'https://image.pollinations.ai/prompt/'+encodeURIComponent(english)+'?'+query;
   const response=await fetchImpl(url,{headers:PK?{Authorization:'Bearer '+PK}:{},signal:AbortSignal.timeout(70000)});
   const contentType=response.headers?.get?.('content-type')||'';
   if(!response.ok||!contentType.startsWith('image/'))throw new Error('picha imeshindwa '+response.status);
   const bytes=Buffer.from(await response.arrayBuffer());
   return res.json({image:'data:'+contentType+';base64,'+bytes.toString('base64'),me:await meInfo(req)});
  }catch(error){
   await incrementDailyUsage(db,key,-1,now());
   console.error('PostgreSQL image error:',error.message);
   return res.status(502).json({error:'Samahani, huduma ya picha ina shida kwa sasa. Jaribu tena baadaye.'});
  }
 }));
 return app;
}
