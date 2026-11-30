import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPostgresFleetConnectorRoutes,createPostgresFleetAgentAdapter} from '../fleet-connector-postgres.js';
function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
function setup({valid=true}={}){const app={routes:[],post(path,...handlers){this.routes.push({method:'POST',path,handlers});},delete(path,...handlers){this.routes.push({method:'DELETE',path,handlers});}},calls=[];const db={query:async(sql,values)=>{calls.push({sql,values});return{rows:[]};}};const fetchImpl=async(_url,opts)=>({ok:true,json:async()=>opts.body.includes('initialize')?{result:{serverInfo:{name:'Fleet'}}}:{result:{tools:valid?[{name:'mlimani_list_vehicles',description:'List vehicles',inputSchema:{type:'object'}}]:[]}}});registerPostgresFleetConnectorRoutes(app,{db,need:(_q,_s,next)=>next(),requirePluginTest:(_q,_s,next)=>next(),enc:x=>'encrypted:'+x,env:{MLIMANI_FLEET_URL:'https://fleet.example'},fetchImpl,now:()=>1000});return{app,calls};}
test('Fleet connector verifies MCP, encrypts token and stores tenant-scoped tools',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.path==='/api/plugins/mlimanifleet/connect').handlers.at(-1),res=response();
 const token='x'.repeat(45);await route({user:{id:12},body:{token}},res);
 assert.equal(res.body.ok,true);assert.equal(s.calls[0].values[0],12);assert.equal(s.calls[0].values[1],'encrypted:'+token);
 const meta=JSON.parse(s.calls[0].values[2]);assert.equal(meta.tenantScoped,true);assert.equal(meta.tools[0].name,'mlimani_list_vehicles');
});
test('Fleet connector rejects token when MCP tools are unavailable',async()=>{
 const s=setup({valid:false}),route=s.app.routes.find(x=>x.path==='/api/plugins/mlimanifleet/connect').handlers.at(-1),res=response();
 await route({user:{id:12},body:{token:'x'.repeat(45)}},res);assert.equal(res.statusCode,400);assert.equal(s.calls.length,0);
});
test('Fleet connector disconnect is scoped to authenticated owner',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.method==='DELETE').handlers.at(-1),res=response();
 await route({user:{id:44}},res);assert.equal(res.body.ok,true);assert.deepEqual(s.calls[0].values,[44]);
});

test('Fleet chat adapter exposes tenant tools and executes only the owner connection',async()=>{
 const calls=[],remote=[];
 const meta={status:'active',endpoint:'https://fleet.example',expiresAt:5000,tools:[{name:'mlimani_list_vehicles',description:'List vehicles',inputSchema:{type:'object',properties:{}}},{name:'mlimani_request_write_approval',description:'Request write approval',inputSchema:{type:'object',properties:{}}}]};
 const db={query:async(sql,values=[])=>{calls.push({sql,values});if(/SELECT meta FROM connections/.test(sql))return{rows:values[0]===12?[{meta:JSON.stringify(meta)}]:[]};if(/SELECT secret,meta FROM connections/.test(sql))return{rows:values[0]===12?[{secret:'enc-token',meta:JSON.stringify(meta)}]:[]};return{rows:[]};}};
 const adapter=createPostgresFleetAgentAdapter({db,decrypt:v=>v==='enc-token'?'fleet-token':'',now:()=>1000,fetchImpl:async(url,opts)=>{remote.push({url,opts});return{ok:true,json:async()=>({result:{content:[{type:'text',text:'{"vehicles":3}'}]}})};}});
 const active=await adapter.toolsForUser({id:12});
 assert.equal(active.tools.length,2);assert.equal(active.specs.length,2);
 assert.equal((await adapter.getTool({id:12},'mlimani_request_write_approval')).w,true);
 await assert.rejects(adapter.executeTool(12,'mlimani_request_write_approval',{}),/inahitaji idhini/);
 const result=await adapter.executeTool(12,'mlimani_list_vehicles',{});
 assert.deepEqual(result,{vehicles:3});
 assert.match(remote[0].url,/fleet\.example\/api\/mcp/);
 assert.match(remote[0].opts.headers.Authorization,/fleet-token/);
 assert.equal(remote[0].opts.body.includes('mlimani_list_vehicles'),true);
});

test('Fleet chat adapter excludes expired or foreign tenant connections',async()=>{
 const db={query:async(sql,values=[])=>/SELECT meta FROM connections/.test(sql)?{rows:values[0]===1?[{meta:JSON.stringify({status:'active',expiresAt:999,tools:[{name:'mlimani_list_vehicles'}]})}]:[]}:{rows:[]}};
 const adapter=createPostgresFleetAgentAdapter({db,decrypt:v=>v,now:()=>1000,fetchImpl:async()=>{throw new Error('should not call');}});
 assert.equal((await adapter.toolsForUser({id:1})).tools.length,0);
 assert.equal((await adapter.toolsForUser({id:2})).tools.length,0);
});

test('Fleet chat adapter rechecks tool membership before every provider call',async()=>{
 const active={status:'active',endpoint:'https://fleet.example',expiresAt:5000,tools:[{name:'mlimani_list_vehicles',inputSchema:{type:'object'}}]};
 const db={query:async(sql)=>/SELECT meta FROM connections/.test(sql)?{rows:[{meta:JSON.stringify(active)}]}:/SELECT secret,meta FROM connections/.test(sql)?{rows:[{secret:'enc',meta:JSON.stringify({...active,tools:[]})}]}:{rows:[]}};
 const adapter=createPostgresFleetAgentAdapter({db,decrypt:v=>v,now:()=>1000,fetchImpl:async()=>{throw new Error('must not call provider');}});
 await adapter.toolsForUser({id:4});
 await assert.rejects(adapter.executeTool(4,'mlimani_list_vehicles',{}),/haipo tena/);
});
