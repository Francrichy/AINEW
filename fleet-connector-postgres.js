import { randomUUID } from 'node:crypto';
const asyncRoute=handler=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);
export function registerPostgresFleetConnectorRoutes(app,{db,need,requirePluginTest,enc,env=process.env,fetchImpl=globalThis.fetch,now=()=>Date.now()}){
 if(!db?.query||typeof need!=='function'||typeof requirePluginTest!=='function'||typeof enc!=='function')throw new TypeError('PostgreSQL, auth and encryption are required.');
 const endpoint=String(env.MLIMANI_FLEET_URL||'https://app.mlimani.net').replace(/\/+$/,'');
 app.post('/api/plugins/mlimanifleet/connect',need,requirePluginTest,asyncRoute(async(req,res)=>{
  const token=String(req.body?.token||'').trim();
  if(token.length<40||token.length>5000)return res.status(400).json({error:'Token ya Mlimani Fleet si sahihi.'});
  try{
   const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
   const initResponse=await fetchImpl(endpoint+'/api/mcp',{method:'POST',signal:AbortSignal.timeout(15000),headers,body:JSON.stringify({jsonrpc:'2.0',id:'mlimani-ai-init',method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'Mlimani AI',version:'1.0.0'}}})});
   const initialized=await initResponse.json().catch(()=>({}));
   if(!initResponse.ok||initialized.error||!initialized.result?.serverInfo)throw new Error('Token haikubaliwi na Mlimani Fleet. Tengeneza token mpya kupitia ukurasa wa AI Integration.');
   const toolsResponse=await fetchImpl(endpoint+'/api/mcp',{method:'POST',signal:AbortSignal.timeout(15000),headers,body:JSON.stringify({jsonrpc:'2.0',id:'mlimani-ai-tools',method:'tools/list',params:{}})});
   const listed=await toolsResponse.json().catch(()=>({})),tools=listed.result?.tools;
   if(!toolsResponse.ok||!Array.isArray(tools)||!tools.some(t=>t.name==='mlimani_list_vehicles'))throw new Error('Akaunti hii haina ruhusa au MCP ya Mlimani Fleet haipatikani.');
   const safeTools=tools.filter(t=>/^mlimani_[a-z0-9_]+$/.test(t.name)).map(t=>({name:t.name,description:String(t.description||t.name).slice(0,300),inputSchema:t.inputSchema||{type:'object',properties:{},additionalProperties:false}}));
   let expiresAt=now()+7*86400000;
   try{const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));if(Number(claims.exp)*1000>now())expiresAt=Number(claims.exp)*1000;}catch{}
   await db.query(`INSERT INTO connections(user_id,provider,secret,meta,created) VALUES($1,'mlimanifleet',$2,$3,$4)
    ON CONFLICT(user_id,provider) DO UPDATE SET secret=EXCLUDED.secret,meta=EXCLUDED.meta,created=EXCLUDED.created`,
    [req.user.id,enc(token),JSON.stringify({status:'active',endpoint,expiresAt,tools:safeTools,tenantScoped:true}),now()]);
   return res.json({ok:true,status:'active',expiresAt,toolCount:safeTools.length,message:'Mlimani Fleet imeunganishwa. Token itaisha baada ya siku 7.'});
  }catch(error){return res.status(400).json({error:error.message||'Imeshindikana kuunganisha Mlimani Fleet.'});}
 }));
 app.delete('/api/plugins/mlimanifleet',need,requirePluginTest,asyncRoute(async(req,res)=>{
  await db.query("DELETE FROM connections WHERE user_id=$1 AND provider='mlimanifleet'",[req.user.id]);return res.json({ok:true});
 }));
 return app;
}

export function createPostgresFleetAgentAdapter({db,decrypt,fetchImpl=globalThis.fetch,now=()=>Date.now()}){
 if(!db?.query||typeof decrypt!=='function'||typeof fetchImpl!=='function')throw new TypeError('PostgreSQL, decryption and fetch dependencies are required.');
 const cache=new Map();
 const safeMeta=row=>{try{return typeof row.meta==='string'?JSON.parse(row.meta||'{}'):(row.meta||{});}catch{return{};}};
 const descriptor=tool=>({p:'mlimanifleet',name:tool.name,d:String(tool.description||tool.name).slice(0,300),schema:tool.inputSchema||{type:'object',properties:{},additionalProperties:false},w:tool.name==='mlimani_request_write_approval'});
 const spec=t=>({type:'function',function:{name:t.name,description:t.d+(t.w?' (inahitaji ruhusa ya mtumiaji)':''),parameters:t.schema}});
 async function toolsForUser(user){
  const result=await db.query("SELECT meta FROM connections WHERE user_id=$1 AND provider='mlimanifleet'",[user.id]);
  const meta=result.rows[0]?safeMeta(result.rows[0]):{};
  if(meta.status!=='active'||Number(meta.expiresAt)<=now()||!Array.isArray(meta.tools)){cache.set(String(user.id),new Map());return{tools:[],specs:[],notes:[]};}
  const tools=meta.tools.filter(t=>/^mlimani_[a-z0-9_]+$/.test(t.name)).map(descriptor);
  cache.set(String(user.id),new Map(tools.map(t=>[t.name,t])));
  return{tools,specs:tools.map(spec),notes:['Mlimani Fleet imeunganishwa kwa taarifa za kampuni hii tu. Vitendo vinavyohitaji ruhusa vitathibitishwa na mfumo wa Fleet.']};
 }
 async function getTool(user,name){return cache.get(String(user.id))?.get(name)||null;}
 async function executeTool(userId,name,args,{approved=false}={}){
  const tool=cache.get(String(userId))?.get(name);
  if(!tool)throw new Error('Zana ya Mlimani Fleet haipo au muunganisho haujaidhinishwa.');
  if(tool.w&&!approved)throw new Error('Kitendo hiki kinahitaji idhini ya mtumiaji.');
  const result=await db.query("SELECT secret,meta FROM connections WHERE user_id=$1 AND provider='mlimanifleet'",[userId]),row=result.rows[0];
  if(!row)throw new Error('Muunganisho wa Mlimani Fleet haupo.');
  const meta=safeMeta(row);
  if(meta.status!=='active'||Number(meta.expiresAt)<=now())throw new Error('Token ya Mlimani Fleet imeisha. Unganisha tena.');
  if(!Array.isArray(meta.tools)||!meta.tools.some(item=>item.name===name))throw new Error('Zana hii haipo tena kwenye muunganisho wa Mlimani Fleet. Unganisha tena.');
  const response=await fetchImpl(String(meta.endpoint||'https://app.mlimani.net').replace(/\/+$/,'')+'/api/mcp',{
   method:'POST',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+decrypt(row.secret),'Content-Type':'application/json'},
   body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name,arguments:args||{}}})
  });
  const payload=await response.json().catch(()=>({}));
  const textResult=payload.result?.content?.find(item=>item.type==='text')?.text;
  if(!response.ok||payload.error||payload.result?.isError)throw new Error(String(textResult||payload.error?.message||'Mlimani Fleet haikukubali ombi.').slice(0,500));
  try{return JSON.parse(textResult||'{}');}catch{return{result:textResult||'Hakuna taarifa.'};}
 }
 return Object.freeze({toolsForUser,getTool,executeTool});
}
