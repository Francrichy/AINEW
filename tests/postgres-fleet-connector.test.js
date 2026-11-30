import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPostgresFleetConnectorRoutes} from '../fleet-connector-postgres.js';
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
