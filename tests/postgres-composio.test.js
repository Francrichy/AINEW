import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresComposio, createPostgresComposioAgentAdapter } from '../composio-postgres.js';

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
const config=[{id:'google_drive',authConfigId:'auth-drive',tools:['GOOGLEDRIVE_LIST_FILES'],write:[]}];

test('Composio connection is encrypted and scoped to the authenticated user',async()=>{
 const calls=[],app={routes:[],post(path,...handlers){this.routes.push({path,handlers});}};
 const db={query:async(sql,values=[])=>{calls.push({sql,values});return{rows:[]};}};
 const plugin=createPostgresComposio({db,configs:config,plans:['free','paid'],freePluginIds:['google_drive'],apiKey:'test',encrypt:v=>'encrypted:'+v,decrypt:v=>v.replace('encrypted:',''),fetchImpl:async()=>({ok:true,json:async()=>({redirect_url:'https://connect.example/link',connected_account_id:'acct-1'})})});
 plugin.registerRoutes(app,{need:(_q,_s,next)=>next()});
 const handler=app.routes.find(x=>x.path==='/api/plugins/:id/connect').handlers.at(-1),res=response();
 await handler({user:{id:17,plan:'free'},params:{id:'google_drive'}},res);
 assert.equal(res.body.url,'https://connect.example/link');
 assert.deepEqual(calls[0].values.slice(0,4),[17,'cx:google_drive','encrypted:acct-1','{"status":"pending"}']);
});

test('Composio tool execution reserves free quota and sends tenant-specific identity',async()=>{
 const calls=[],remote=[];
 const db={
  query:async(sql,values=[])=>{calls.push({sql,values});if(/SELECT plan FROM users/.test(sql))return{rows:[{plan:'free'}]};if(/SELECT secret,meta FROM connections/.test(sql))return{rows:[{secret:'encrypted:acct-2',meta:'{"status":"active"}'}]};return{rows:[],rowCount:1};},
  transaction:async fn=>fn({query:async(sql,values=[])=>{calls.push({sql,values});if(/SELECT calls FROM composio_usage/.test(sql))return{rows:[{calls:0}]};if(/SUM\(calls\)/.test(sql))return{rows:[{calls:0}]};return{rows:[]};}})
 };
 const plugin=createPostgresComposio({db,configs:config,plans:['free','paid'],freePluginIds:['google_drive'],apiKey:'test',encrypt:v=>v,decrypt:v=>v.replace('encrypted:',''),now:()=>Date.UTC(2026,10,30),fetchImpl:async(url,options)=>{remote.push({url,options});return{ok:true,json:async()=>({successful:true,data:{files:[]}})};}});
 const result=await plugin.execute(17,{plugin:'google_drive',slug:'GOOGLEDRIVE_LIST_FILES'},{folder:'root'});
 assert.deepEqual(result,{files:[]});
 assert.ok(calls.some(c=>/pg_advisory_xact_lock/.test(c.sql)));
 assert.ok(calls.some(c=>/INSERT INTO composio_usage/.test(c.sql)));
 const body=JSON.parse(remote[0].options.body);
 assert.equal(body.connected_account_id,'acct-2');
 assert.equal(body.user_id,'mlm-17');
 assert.deepEqual(body.arguments,{folder:'root'});
});

test('Composio rejects non-eligible free plugins before calling provider',async()=>{
 let called=false;
 const db={query:async(sql)=>/SELECT plan FROM users/.test(sql)?{rows:[{plan:'free'}]}:{rows:[{secret:'x'}]}};
 const plugin=createPostgresComposio({db,configs:config,plans:['free','paid'],freePluginIds:[],apiKey:'test',encrypt:v=>v,decrypt:v=>v,fetchImpl:async()=>{called=true;return{ok:true,json:async()=>({})};}});
 await assert.rejects(plugin.execute(17,{plugin:'google_drive',slug:'GOOGLEDRIVE_LIST_FILES'},{}),/mpango wako/i);
 assert.equal(called,false);
});

test('Composio active tools expose shared-agent schema and write-consent metadata',async()=>{
 const db={query:async(sql)=>{if(/SELECT provider,meta/.test(sql))return{rows:[{provider:'cx:google_drive',meta:'{"status":"active"}'}]};return{rows:[]};}};
 const plugin=createPostgresComposio({db,configs:[{...config[0],write:['GOOGLEDRIVE_LIST_FILES']}],plans:['free','paid'],freePluginIds:['google_drive'],apiKey:'test',encrypt:v=>v,decrypt:v=>v,fetchImpl:async()=>({ok:true,json:async()=>({description:'List files',input_parameters:{type:'object',properties:{q:{type:'string'}}}})})});
 const result=await plugin.toolsForUser({id:7,plan:'free'});
 assert.equal(result.tools.length,1);
 assert.equal(result.tools[0].cx,true);
 assert.equal(result.tools[0].w,true);
 assert.equal(result.specs[0].function.name,'cx_googledrive_list_files');
 assert.match(result.specs[0].function.description,/ruhusa ya mtumiaji/);
});

test('Composio active tools ignore pending connections and paid-only plugins on free plan',async()=>{
 const db={query:async()=>({rows:[{provider:'cx:google_drive',meta:'{"status":"pending"}'},{provider:'cx:paid_app',meta:'{"status":"active"}'}]})};
 const plugin=createPostgresComposio({db,configs:[{...config[0]},{id:'paid_app',authConfigId:'auth-paid',tools:['PAID_TOOL']}],plans:['free','paid'],freePluginIds:[],apiKey:'test',encrypt:v=>v,decrypt:v=>v,fetchImpl:async()=>({ok:true,json:async()=>({input_parameters:{type:'object'}})})});
 const result=await plugin.toolsForUser({id:7,plan:'free'});
 assert.equal(result.tools.length,0);
});

test('Composio chat adapter enforces explicit approval for write tools',async()=>{
 let executed=0;
 const tool={name:'cx_google_drive_create_file',plugin:'google_drive',slug:'GOOGLEDRIVE_CREATE_FILE',w:true,d:'Create file',schema:{type:'object'}};
 const adapter=createPostgresComposioAgentAdapter({
  toolsForUser:async()=>({tools:[tool],specs:[{type:'function',function:{name:tool.name,parameters:tool.schema}}],notes:[]}),
  execute:async()=>{executed++;return{ok:true};},
 });
 const user={id:33,plan:'free'};
 const active=await adapter.activeTools(user);
 assert.equal(active.specs.length,1);
 assert.equal((await adapter.getTool(user,tool.name)).w,true);
 await assert.rejects(adapter.executeTool(33,tool.name,{}),/inahitaji idhini/);
 assert.equal(executed,0);
 const result=await adapter.executeTool(33,tool.name,{}, {approved:true});
 assert.deepEqual(result,{ok:true});
 assert.equal(executed,1);
});

test('Composio execution refuses a pending or unverified connection',async()=>{
 const db={query:async(sql)=>{if(/SELECT plan FROM users/.test(sql))return{rows:[{plan:'paid'}]};if(/SELECT secret,meta FROM connections/.test(sql))return{rows:[{secret:'secret',meta:'{"status":"pending"}'}]};return{rows:[]};}};
 const plugin=createPostgresComposio({db,configs:config,plans:['free','paid'],freePluginIds:['google_drive'],apiKey:'test',encrypt:v=>v,decrypt:v=>v,fetchImpl:async()=>{throw new Error('provider must not be called');}});
 await assert.rejects(plugin.execute(8,{plugin:'google_drive',slug:'GOOGLEDRIVE_LIST_FILES'},{}),/bado haujathibitishwa/);
});
