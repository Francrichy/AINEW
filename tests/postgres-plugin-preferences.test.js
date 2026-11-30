import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresPluginPreferenceRoutes } from '../plugin-preferences-postgres.js';

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
test('PostgreSQL built-in plugin toggle upserts only the authenticated user preference',async()=>{
 const app={routes:[],post(path,...handlers){this.routes.push({path,handlers});}},calls=[];
 const db={query:async(sql,values)=>{calls.push({sql,values});return{rows:[]};}};
 registerPostgresPluginPreferenceRoutes(app,{db,need:(_q,_s,next)=>next(),catalog:[{id:'weather',kind:'builtin'}]});
 const handler=app.routes[0].handlers.at(-1),res=response();
 await handler({user:{id:22,plan:'free'},params:{id:'weather'},body:{enabled:true}},res);
 assert.equal(res.body.ok,1);
 assert.deepEqual(calls[0].values,[22,'weather',1]);
 assert.match(calls[0].sql,/ON CONFLICT\(user_id,plugin_id\)/);
});
test('PostgreSQL plugin toggle rejects unknown plugins and unauthorized plans',async()=>{
 const app={routes:[],post(path,...handlers){this.routes.push({path,handlers});}},db={query:async()=>({rows:[]})};
 registerPostgresPluginPreferenceRoutes(app,{db,need:(_q,_s,next)=>next(),catalog:[{id:'weather',kind:'builtin'}],builtinPlans:['paid']});
 const handler=app.routes[0].handlers.at(-1),missing=response(),locked=response();
 await handler({user:{id:1,plan:'paid'},params:{id:'unknown'},body:{}},missing);
 await handler({user:{id:1,plan:'free'},params:{id:'weather'},body:{}},locked);
 assert.equal(missing.statusCode,404);assert.equal(locked.statusCode,403);
});
