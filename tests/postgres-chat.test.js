import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresChatRoutes } from '../chat-postgres.js';

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
function setup({activeTools=async()=>({specs:[],notes:[]}),getTool=()=>null,fetchSequence=[]}={}){
 const app={routes:[],post(path,...handlers){this.routes.push({method:'POST',path,handlers});}};
 const calls=[];let fetchIndex=0,executed=0;
 const db={query:async(sql,values=[])=>{calls.push({sql,values});if(/SELECT n FROM daily/.test(sql))return{rows:[{n:0}]};if(/INSERT INTO daily/.test(sql))return{rows:[{n:1}]};if(/SELECT config_key,customer_price/.test(sql))return{rows:[{config_key:'markup_multiplier',customer_price:4},{config_key:'usd_tzs',customer_price:2600}]};if(/SELECT \* FROM users WHERE id/.test(sql))return{rows:[{id:5,plan:'free',credit_used:0}]};return{rows:[],rowCount:1};}};
 const wallet={cashWalletBalance:async()=>0,walletAvailable:async()=>0,walletModeEnabled:async()=>false,consumeWalletCredits:async()=>({})};
 const fetchImpl=async()=>({ok:true,json:async()=>fetchSequence[Math.min(fetchIndex++,fetchSequence.length-1)]||{choices:[{message:{content:'hello'}}],usage:{prompt_tokens:2,completion_tokens:2,cost:0}}});
 registerPostgresChatRoutes(app,{db,env:{OPENROUTER_API_KEY:'test-key',FREE_FIRST:'true'},plans:{free:{name:'Pay As You Go',price:0,bots:10,maxTokens:1000,tier:'eco'}},wallet,need:(_req,_res,next)=>next(),cheapest:async()=>[],freeModels:async()=>[{id:'free:chat',p:0,c:0}],freeToolModels:async()=>[{id:'free:tools:free',p:0,c:0}],activeTools,getTool,executeTool:async()=>{executed++;return{ok:true};},limitFor:async()=>3,keyFor:req=>'u'+req.user.id,meInfo:async()=>({loggedIn:true}),fetchImpl,now:()=>1000,uuid:()=> 'approval-1'});
 return{app,calls,get executed(){return executed;}};
}

test('PostgreSQL chat route uses free model and increments EAT daily usage',async()=>{
 const h=setup(),handler=h.app.routes.find(x=>x.path==='/api/chat').handlers.at(-1),res=response();
 await handler({user:{id:5,plan:'free',credit_used:0},body:{messages:[{role:'user',content:'Habari'}]},ip:'127.0.0.1'},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.reply,'hello');
 assert.ok(h.calls.some(x=>/INSERT INTO daily/.test(x.sql)));
});

test('PostgreSQL chat agent requires owner approval for write tools',async()=>{
 const h=setup({
  activeTools:async()=>({specs:[{type:'function',function:{name:'cx_create_file',description:'Create file',parameters:{type:'object',properties:{}}}}],notes:['Drive connected']}),
  getTool:async()=>({w:true,summary:'Create a file'}),
  fetchSequence:[
   {choices:[{message:{tool_calls:[{id:'call-1',function:{name:'cx_create_file',arguments:'{}'}}]}}],usage:{prompt_tokens:2,completion_tokens:2,cost:0}},
   {choices:[{message:{content:'Sawa, nimeacha bila kufanya mabadiliko.'}}],usage:{prompt_tokens:2,completion_tokens:2,cost:0}},
  ],
 });
 const chat=h.app.routes.find(x=>x.path==='/api/chat').handlers.at(-1),chatRes=response();
 await chat({user:{id:5,plan:'free',credit_used:0},body:{messages:[{role:'user',content:'Tengeneza faili'}]},ip:'127.0.0.1'},chatRes);
 assert.equal(chatRes.statusCode,200);
 assert.equal(chatRes.body.pending.tool,'cx_create_file');
 const approve=h.app.routes.find(x=>x.path==='/api/approve').handlers.at(-1),wrong=response();
 await approve({user:{id:99},body:{id:'approval-1',allow:true}},wrong);
 assert.equal(wrong.statusCode,404);
 const denied=response();
 await approve({user:{id:5},body:{id:'approval-1',allow:'false'}},denied);
 assert.equal(denied.statusCode,200);
 assert.equal(denied.body.reply,'Sawa, nimeacha bila kufanya mabadiliko.');
 assert.equal(h.executed,0,'a string value must not count as explicit user approval');
});
