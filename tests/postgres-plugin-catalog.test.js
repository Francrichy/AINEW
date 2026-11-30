import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresPluginRuntime } from '../plugin-runtime-postgres.js';

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}

test('PostgreSQL plugin catalog returns categories and tenant-scoped enabled, pending, locked and soon states',async()=>{
 const routes=[],app={get(path,...handlers){routes.push({method:'GET',path,handlers});},post(path,...handlers){routes.push({method:'POST',path,handlers});},delete(path,...handlers){routes.push({method:'DELETE',path,handlers});}};
 const db={query:async(sql,values=[])=>{
  if(/SELECT provider,meta FROM connections/.test(sql))return{rows:[
   {provider:'github',meta:JSON.stringify({login:'tenant-a'})},
   {provider:'mlimanifleet',meta:JSON.stringify({status:'active',expiresAt:Date.now()+60000})},
   {provider:'cx:google_drive',meta:JSON.stringify({status:'pending'})},
  ]};
  if(/SELECT plugin_id FROM plugin_prefs/.test(sql))return{rows:[{plugin_id:'hesabu'}]};
  return{rows:[]};
 }};
 const runtime=registerPostgresPluginRuntime(app,{db,need:()=>{},requirePluginTest:()=>{},wallet:{cashWalletBalance:async()=>0},enc:v=>'enc:'+v,dec:v=>v.replace('enc:',''),pluginTestAllowed:()=>true,fetchImpl:async()=>({ok:true,json:async()=>({})})});
 const route=routes.find(r=>r.path==='/api/plugins'),res=response();
 await route.handlers.at(-1)({user:{id:31,plan:'free'}},res,err=>{throw err;});
 assert.ok(res.body.categories.some(c=>c[0]==='sme'));
 const byId=Object.fromEntries(res.body.plugins.map(p=>[p.id,p]));
 assert.equal(byId.hesabu.enabled,true);
 assert.equal(byId.github.enabled,true);
 assert.equal(byId.mlimanifleet.enabled,true);
 assert.equal(byId.google_drive.pending,true);
 assert.equal(byId.google_drive.soon,true);
 assert.equal(byId.github.locked,true);
 assert.equal(byId.whatsapp_biz.soon,true);
 assert.equal(byId.google_drive.meta.status,'pending');
 assert.equal(runtime.agent!==undefined,true);
});

test('PostgreSQL plugin catalog applies paid-plan access and configured Composio metadata',async()=>{
 const routes=[],app={get(path,...handlers){routes.push({path,handlers});},post(){},delete(){}};
 const db={query:async sql=>/SELECT provider,meta FROM connections/.test(sql)?{rows:[]}:{rows:[]}};
 registerPostgresPluginRuntime(app,{db,need:()=>{},requirePluginTest:()=>{},wallet:{cashWalletBalance:async()=>25},enc:v=>v,dec:v=>v,pluginTestAllowed:()=>true,plans:['free','pro'],builtinPlans:['pro'],composioPlans:['free','pro'],freePluginIds:['google_drive'],composioConfigs:[{id:'google_drive',name:'Google Drive',authConfigId:'auth1',tools:['search']}],env:{COMPOSIO_API_KEY:'test'},fetchImpl:async()=>({ok:true,json:async()=>({})})});
 const res=response();
 await routes.find(r=>r.path==='/api/plugins').handlers.at(-1)({user:{id:7,plan:'free'}},res,err=>{throw err;});
 const byId=Object.fromEntries(res.body.plugins.map(p=>[p.id,p]));
 assert.equal(byId.hesabu.locked,true);
 assert.equal(byId.google_drive.soon,false);
 assert.equal(byId.google_drive.freeEligible,true);
 assert.equal(byId.google_drive.locked,false);
 assert.equal(byId.github.locked,false);
});
