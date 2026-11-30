import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresPluginRuntime } from '../plugin-runtime-postgres.js';

test('PostgreSQL plugin runtime mounts built-in, Fleet and connection routes behind shared agent',async()=>{
 const routes=[],app={get(path,...handlers){routes.push(['GET',path,handlers]);},post(path,...handlers){routes.push(['POST',path,handlers]);},delete(path,...handlers){routes.push(['DELETE',path,handlers]);}};
 const db={query:async(sql,values=[])=>{if(/SELECT plugin_id FROM plugin_prefs/.test(sql))return{rows:[{plugin_id:'hesabu'}]};if(/SELECT meta FROM connections/.test(sql))return{rows:[]};return{rows:[]};}};
 const runtime=registerPostgresPluginRuntime(app,{db,need:()=>{},requirePluginTest:()=>{},wallet:{cashWalletBalance:async()=>0},enc:v=>'enc:'+v,dec:v=>v.replace('enc:',''),pluginTestAllowed:()=>true,fetchImpl:async()=>({ok:true,json:async()=>({})})});
 assert.ok(routes.some(r=>r[1]==='/api/connections'));
 assert.ok(routes.some(r=>r[1]==='/api/plugins/:id/toggle'));
 assert.ok(routes.some(r=>r[1]==='/api/plugins/mlimanifleet/connect'));
 assert.equal(routes.some(r=>r[1]==='/api/plugins/:id/connect'),false);
 const active=await runtime.agent.activeTools({id:11,plan:'free'});
 assert.ok(active.specs.some(s=>s.function.name==='calculator'));
 assert.ok(await runtime.agent.getTool({id:11},'calculator'));
 assert.equal(await runtime.agent.getTool({id:12},'calculator'),null);
});

test('PostgreSQL plugin runtime requires encryption and plugin-test gate dependencies',()=>{
 assert.throws(()=>registerPostgresPluginRuntime({}, {db:{query:async()=>({rows:[]})},need:()=>{},requirePluginTest:()=>{}}),/encryption|middleware/i);
});
