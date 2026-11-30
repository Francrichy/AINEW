import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresBuiltinPluginAdapter } from '../builtin-plugins-postgres.js';

test('built-in plugins load only when enabled for the authenticated user',async()=>{
 const calls=[],db={query:async(sql,values)=>{calls.push({sql,values});return{rows:[{plugin_id:'hesabu'},{plugin_id:'biashara_zana'}]};}};
 const adapter=createPostgresBuiltinPluginAdapter({db});
 const user={id:42,plan:'free'},active=await adapter.activeTools(user);
 assert.deepEqual(calls[0].values,[42]);
 assert.ok(active.specs.some(s=>s.function.name==='calculator'));
 assert.ok(active.specs.some(s=>s.function.name==='loan_calc'));
 assert.equal(active.specs.some(s=>s.function.name==='weather'),false);
 assert.ok(await adapter.getTool(user,'calculator'));
 assert.equal(await adapter.getTool({id:99},'calculator'),null);
});

test('built-in calculator safely evaluates arithmetic without dynamic code execution',async()=>{
 const adapter=createPostgresBuiltinPluginAdapter({db:{query:async()=>({rows:[{plugin_id:'hesabu'}]})}});
 await adapter.activeTools({id:1,plan:'free'});
 assert.deepEqual(await adapter.executeTool(1,'calculator',{expression:'(2500*12)/3+2^3'}),{expression:'(2500*12)/3+2^3',result:10008});
 await assert.rejects(adapter.executeTool(1,'calculator',{expression:'process.exit()'}),/Mkato si sahihi/);
 await assert.rejects(adapter.executeTool(1,'calculator',{expression:'1/0'}),/Mkato si sahihi/);
});

test('built-in VAT and loan tools validate values and return calculations',async()=>{
 const adapter=createPostgresBuiltinPluginAdapter({db:{query:async()=>({rows:[{plugin_id:'biashara_zana'}]})},vatRate:0.18});
 await adapter.activeTools({id:7,plan:'biashara'});
 const vat=await adapter.executeTool(7,'vat_calc',{amount:118000,mode:'remove'});
 assert.equal(Math.round(vat.net),100000);assert.equal(Math.round(vat.vat),18000);
 const loan=await adapter.executeTool(7,'loan_calc',{principal:1200000,annual_rate_percent:0,months:12});
 assert.equal(loan.monthly_payment,100000);assert.equal(loan.total_interest,0);
 await assert.rejects(adapter.executeTool(7,'loan_calc',{principal:-1,annual_rate_percent:10,months:12}),/Thamani/);
});

test('built-in plugin execution is blocked until user enables it',async()=>{
 const adapter=createPostgresBuiltinPluginAdapter({db:{query:async()=>({rows:[]})}});
 await adapter.activeTools({id:5,plan:'free'});
 await assert.rejects(adapter.executeTool(5,'time_tz',{}),/haijawashwa/);
});
