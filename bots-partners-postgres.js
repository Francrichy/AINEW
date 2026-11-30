const asyncRoute=handler=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);
export function registerPostgresBotAndPartnerRoutes(app,{db,need,plans,notify=async()=>{},now=()=>Date.now()}){
 if(!db?.query||!db?.transaction||typeof need!=='function'||!plans)throw new TypeError('PostgreSQL database, auth and plan catalog are required.');
 app.get('/api/bots',need,asyncRoute(async(req,res)=>{
  const result=await db.query('SELECT id,name,prompt FROM bots WHERE user_id=$1 ORDER BY id',[req.user.id]);return res.json(result.rows);
 }));
 app.post('/api/bots',need,asyncRoute(async(req,res)=>{
  const plan=plans[req.user.plan],max=Number(plan?.bots||0);
  if(!plan)return res.status(403).json({error:'Mpango wa akaunti haupatikani.'});
  const name=String(req.body?.name||'').slice(0,60).trim(),prompt=String(req.body?.prompt||'').slice(0,2000).trim();
  if(!name||!prompt)return res.status(400).json({error:'Weka jina na maelekezo ya boti.'});
  const created=await db.transaction(async tx=>{
   await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['bots:'+req.user.id]);
   const count=await tx.query('SELECT COUNT(*)::int AS count FROM bots WHERE user_id=$1',[req.user.id]);
   if(Number(count.rows[0]?.count||0)>=max)return null;
   const result=await tx.query('INSERT INTO bots(user_id,name,prompt) VALUES($1,$2,$3) RETURNING id',[req.user.id,name,prompt]);
   return result.rows[0]?.id??null;
  });
  if(!created)return res.status(403).json({error:max?('Mpango wako unaruhusu boti '+max+' tu.'):'Kuunda boti kunahitaji mpango wa kulipia.'});
  return res.json({id:created});
 }));
 app.put('/api/bots/:id',need,asyncRoute(async(req,res)=>{
  const name=String(req.body?.name||'').slice(0,60).trim(),prompt=String(req.body?.prompt||'').slice(0,2000).trim();
  if(!name||!prompt)return res.status(400).json({error:'Weka jina na maelekezo ya boti.'});
  const result=await db.query('UPDATE bots SET name=$1,prompt=$2 WHERE id=$3 AND user_id=$4 RETURNING id',[name,prompt,req.params.id,req.user.id]);
  if(!result.rows.length)return res.status(404).json({error:'Boti haipatikani.'});
  return res.json({ok:1});
 }));
 app.delete('/api/bots/:id',need,asyncRoute(async(req,res)=>{
  await db.query('DELETE FROM bots WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);return res.json({ok:1});
 }));
 app.post('/api/partners/apply',asyncRoute(async(req,res)=>{
  const b=req.body||{},company=String(b.company||'').trim().slice(0,120),contact=String(b.contact||'').trim().slice(0,100),email=String(b.email||'').trim().slice(0,160),website=String(b.website||'').trim().slice(0,250),apiUrl=String(b.apiUrl||'').trim().slice(0,500),description=String(b.description||'').trim().slice(0,2000);
  if(!company||!contact||!email||!description)return res.status(400).json({error:'Jaza jina la kampuni, mtu wa mawasiliano, barua pepe na maelezo ya mfumo.'});
  const result=await db.query('INSERT INTO partner_applications(company,contact,email,website,api_url,description,created) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[company,contact,email,website,apiUrl,description,now()]);
  try{await notify('Ombi jipya la Mlimani Plugin Partner: '+company+' / '+email);}catch{}
  return res.json({ok:1,id:result.rows[0].id,message:'Ombi limepokelewa. Timu ya Mlimani italipitia kabla ya kuorodhesha plugin.'});
 }));
 return app;
}
