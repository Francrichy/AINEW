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
