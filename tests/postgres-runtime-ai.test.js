import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresAiStudioRoutes } from '../runtime-postgres-ai.js';

test('PostgreSQL AI and Studio route composition mounts chat, plugins, image, Studio, film and PawaPay once',async()=>{
 const app={routes:[],mounts:[],get(path,...handlers){this.routes.push(['GET',path,handlers]);},post(path,...handlers){this.routes.push(['POST',path,handlers]);},put(path,...handlers){this.routes.push(['PUT',path,handlers]);},delete(path,...handlers){this.routes.push(['DELETE',path,handlers]);},use(...args){this.mounts.push(args);}};
 const db={query:async()=>({rows:[],rowCount:0}),transaction:async fn=>fn({query:async()=>({rows:[],rowCount:0})})};
 const wallet={cashWalletBalance:async()=>1000,walletAvailable:async()=>100,walletModeEnabled:async()=>true,consumeWalletCredits:async()=>({}),creditCashWallet:async()=>({})};
 const need=(_q,_s,next)=>next(),admin=(_q,_s,next)=>next();
 const pluginRuntimeOptions={enc:v=>'enc:'+v,dec:v=>String(v).replace('enc:',''),requirePluginTest:need,pluginTestAllowed:()=>true,catalog:[]};
 const chatOptions={cheapest:async()=>[{id:'paid:model',p:0,c:0}],freeModels:async()=>[{id:'free:model',p:0,c:0}],freeToolModels:async()=>[{id:'free:tools',p:0,c:0}],limitFor:async()=>5,keyFor:()=> 'u5',meInfo:async()=>({})};
 const imageOptions={freeModels:async()=>[],cheapest:async()=>[],imgLimit:()=>2,keyFor:()=> 'u5',meInfo:async()=>({})};
 const apiChatOptions={cheapest:async()=>[{id:'paid:model',p:0,c:0}]};
 const liveAvatarOptions={catalog:async()=>({avatars:[],voices:[]}),createContext:async()=>'context',providerRequest:async()=>({})};
 const result=await registerPostgresAiStudioRoutes(app,{db,env:{PAWAPAY_ENV:'sandbox'},plans:{free:{name:'Bure',bots:2},kawaida:{name:'Kawaida',bots:1}},videoPackages:{},wallet,need,admin,pluginRuntimeOptions,chatOptions,imageOptions,apiChatOptions,liveAvatarOptions});
 const keys=app.routes.map(x=>x[0]+' '+x[1]);
 assert.equal(new Set(keys).size,keys.length,'AI/Studio routes must not be registered twice');
 for(const [method,path] of [['POST','/api/chat'],['POST','/api/approve'],['POST','/api/image'],['POST','/api/video'],['GET','/api/video/estimate'],['POST','/v1/chat'],['POST','/api/studio/motion/jobs'],['POST','/api/liveavatar/session-token']])assert.ok(keys.includes(method+' '+path),path+' route missing');
 assert.ok(app.mounts.some(x=>x[0]==='/api/pawapay'),'PawaPay/Studio router mount missing');
 assert.ok(result.plugins.agent);assert.ok(result.video);
});
