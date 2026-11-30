import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresPluginAgentAdapter } from '../plugin-agent-postgres.js';

test('PostgreSQL plugin adapter combines Composio and Fleet tools for a single tenant',async()=>{
 const calls=[];
 const composio={activeTools:async user=>({specs:[{type:'function',function:{name:'cx_drive_list',parameters:{type:'object'}}}],notes:['Drive connected']}),getTool:async(_u,n)=>({name:n,w:false}),executeTool:async(id,n)=>{calls.push(['cx',id,n]);return{source:'composio'};}};
 const fleet={toolsForUser:async user=>({specs:[{type:'function',function:{name:'mlimani_list_vehicles',parameters:{type:'object'}}}],notes:['Fleet connected']}),getTool:async(_u,n)=>({name:n,w:false}),executeTool:async(id,n)=>{calls.push(['fleet',id,n]);return{source:'fleet'};}};
 const adapter=createPostgresPluginAgentAdapter([composio,fleet]),user={id:14};
 const active=await adapter.activeTools(user);
 assert.equal(active.specs.length,2);assert.equal(active.notes.length,2);
 assert.equal((await adapter.getTool(user,'cx_drive_list')).name,'cx_drive_list');
 assert.deepEqual(await adapter.executeTool(14,'mlimani_list_vehicles',{}),{source:'fleet'});
 assert.deepEqual(calls,[['fleet',14,'mlimani_list_vehicles']]);
});

test('PostgreSQL plugin adapter does not expose another user tool cache',async()=>{
 const a={activeTools:async()=>({specs:[{function:{name:'tenant_tool'}}]}),getTool:async()=>({name:'tenant_tool'}),executeTool:async()=>({ok:true})};
 const adapter=createPostgresPluginAgentAdapter([a]);
 await adapter.activeTools({id:1});
 assert.equal(await adapter.getTool({id:2},'tenant_tool'),null);
 await assert.rejects(adapter.executeTool(2,'tenant_tool',{}),/haipo/);
});

test('PostgreSQL plugin adapter forwards explicit approval to the owning provider',async()=>{
 let received=null;
 const a={activeTools:async()=>({specs:[{function:{name:'write_tool'}}]}),getTool:async()=>({name:'write_tool',w:true}),executeTool:async(_id,_name,_args,options)=>{received=options;return{ok:true};}};
 const adapter=createPostgresPluginAgentAdapter([a]);await adapter.activeTools({id:3});
 await adapter.executeTool(3,'write_tool',{}, {approved:true});
 assert.deepEqual(received,{approved:true});
});
