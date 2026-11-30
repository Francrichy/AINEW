import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPostgresBotAndPartnerRoutes} from '../bots-partners-postgres.js';
function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
function setup({count=0}={}){const app={routes:[],get(path,...handlers){this.routes.push({method:'GET',path,handlers});},post(path,...handlers){this.routes.push({method:'POST',path,handlers});},put(path,...handlers){this.routes.push({method:'PUT',path,handlers});},delete(path,...handlers){this.routes.push({method:'DELETE',path,handlers});}},calls=[];const query=async(sql,values=[])=>{calls.push({sql,values});if(/COUNT\s*\(/.test(sql))return{rows:[{count}]};if(/RETURNING id/.test(sql))return{rows:[{id:55}]};if(/RETURNING id/.test(sql)&&/UPDATE/.test(sql))return{rows:[{id:55}]};return{rows:[]};};const db={query,transaction:async fn=>fn({query})};registerPostgresBotAndPartnerRoutes(app,{db,need:(_q,_s,next)=>next(),plans:{free:{bots:2},paid:{bots:5}},notify:async()=>{},now:()=>99});return{app,calls};}
test('PostgreSQL bot creation enforces plan limit and scopes data to user',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.method==='POST'&&x.path==='/api/bots').handlers.at(-1),res=response();
 await route({user:{id:8,plan:'free'},body:{name:'Support',prompt:'Help customers'}},res);
 assert.equal(res.body.id,55);assert.deepEqual(s.calls.at(-1).values,[8,'Support','Help customers']);assert.ok(s.calls.some(x=>/pg_advisory_xact_lock/.test(x.sql)));
});
test('PostgreSQL bot creation rejects over-limit users',async()=>{
 const s=setup({count:2}),route=s.app.routes.find(x=>x.method==='POST'&&x.path==='/api/bots').handlers.at(-1),res=response();
 await route({user:{id:8,plan:'free'},body:{name:'Third',prompt:'Help'}},res);
 assert.equal(res.statusCode,403);
});
test('PostgreSQL bot updates and deletes are owner-scoped',async()=>{
 const s=setup(),update=s.app.routes.find(x=>x.method==='PUT').handlers.at(-1),del=s.app.routes.find(x=>x.method==='DELETE').handlers.at(-1),res=response();
 await update({user:{id:8},params:{id:'55'},body:{name:'New',prompt:'New prompt'}},res);
 assert.deepEqual(s.calls.at(-1).values,['New','New prompt','55',8]);
 await del({user:{id:8},params:{id:'55'}},response());
 assert.deepEqual(s.calls.at(-1).values,['55',8]);
});
test('PostgreSQL partner application validates required fields and stores submissions',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.path==='/api/partners/apply').handlers.at(-1),bad=response();
 await route({body:{}},bad);assert.equal(bad.statusCode,400);
 const good=response();await route({body:{company:'Example',contact:'Jane',email:'jane@example.com',description:'A plugin'}} ,good);
 assert.equal(good.body.id,55);assert.equal(s.calls.at(-1).values[0],'Example');
});
