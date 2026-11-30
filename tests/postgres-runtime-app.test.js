import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresApplicationRoutes } from '../runtime-postgres-app.js';

test('combined PostgreSQL application mounts core and AI/Studio routes without duplicate endpoints',async()=>{
 const app={routes:[],mounts:[],middleware:[],get(path,...handlers){this.routes.push(['GET',path,handlers]);},post(path,...handlers){this.routes.push(['POST',path,handlers]);},put(path,...handlers){this.routes.push(['PUT',path,handlers]);},delete(path,...handlers){this.routes.push(['DELETE',path,handlers]);},use(...args){if(typeof args[0]==='string')this.mounts.push(args);else this.middleware.push(args[0]);}};
 const query=async()=>({rows:[],rowCount:0}),db={query,transaction:async fn=>fn({query})};
 const env={JWT_SECRET:'a'.repeat(40),ADMIN_KEY:'admin-test-key',PAWAPAY_ENV:'sandbox'};
 const plans={free:{name:'Bure',bots:2},kawaida:{name:'Kawaida',bots:1}};
 const aiOptions={
  pluginRuntimeOptions:{enc:v=>'enc:'+v,dec:v=>String(v).replace('enc:',''),requirePluginTest:(_q,_s,n)=>n(),pluginTestAllowed:()=>true},
  chatOptions:{cheapest:async()=>[{id:'paid:model',p:0,c:0}],freeModels:async()=>[{id:'free:model',p:0,c:0}],freeToolModels:async()=>[{id:'free:tools',p:0,c:0}],limitFor:async()=>5,keyFor:()=> 'u5',meInfo:async()=>({})},
  imageOptions:{freeModels:async()=>[],cheapest:async()=>[],imgLimit:()=>2,keyFor:()=> 'u5',meInfo:async()=>({})},
  apiChatOptions:{cheapest:async()=>[{id:'paid:model',p:0,c:0}]},
  liveAvatarOptions:{catalog:async()=>({avatars:[],voices:[]}),createContext:async()=>'context',providerRequest:async()=>({})},
 };
 const result=await registerPostgresApplicationRoutes(app,{db,env,plans,videoPackages:{},aiOptions});
 const keys=app.routes.map(x=>x[0]+' '+x[1]);
 assert.equal(new Set(keys).size,keys.length,'combined runtime must not register duplicate method/path pairs');
 for(const endpoint of ['POST /api/register','POST /api/login','GET /api/me','GET /api/developer','POST /api/keys','POST /api/bots','POST /api/chat','POST /api/approve','POST /api/image','POST /api/video','POST /v1/chat','POST /api/webhooks/pawapay/deposits'])assert.ok(keys.includes(endpoint),endpoint+' missing');
 assert.equal(app.middleware.length,1);
 assert.ok(app.mounts.some(x=>x[0]==='/api'));
 assert.ok(app.mounts.some(x=>x[0]==='/api/pawapay'));
 assert.ok(result.core.wallet);assert.ok(result.ai.plugins.agent);
});
