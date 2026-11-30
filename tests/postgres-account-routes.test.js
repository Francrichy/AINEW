import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresAccountRoutes } from '../account-postgres-routes.js';

test('PostgreSQL account routes register user, wallet usage, bots and partner workflows', () => {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET', path, handlers]); }, post(path, ...handlers) { this.routes.push(['POST', path, handlers]); }, put(path, ...handlers) { this.routes.push(['PUT', path, handlers]); }, delete(path, ...handlers) { this.routes.push(['DELETE', path, handlers]); } };
  const db = { query: async () => ({ rows: [], rowCount: 0 }) };
  const wallet = { cashWalletBalance: async () => 0, walletAvailable: async () => 0 };
  registerPostgresAccountRoutes(app, { db, need: (_req,_res,next) => next(), wallet, plans: { free: { name: 'Bure', bots: 2 } } });
  for (const [method, path] of [
    ['GET','/api/me'], ['GET','/api/plans'], ['GET','/api/usage'], ['GET','/api/developer'],
    ['GET','/api/bots'], ['POST','/api/bots'], ['PUT','/api/bots/:id'], ['DELETE','/api/bots/:id'],
    ['POST','/api/partners/apply'],
  ]) assert.ok(app.routes.some(route => route[0] === method && route[1] === path), 'missing ' + method + ' ' + path);
});

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
test('/api/me preserves anonymous and free-user daily quotas and legacy video credits',async()=>{
 const app={routes:[],get(path,...handlers){this.routes.push({method:'GET',path,handlers});},post(){},put(){},delete(){}};
 const db={query:async(sql,values=[])=>{if(/SELECT n FROM daily/.test(sql))return{rows:[{n:values[0]==='u7'?2:1}]};if(/SELECT plan,ref,created,amount_tzs/.test(sql))return{rows:[]};return{rows:[]};}};
 const wallet={cashWalletBalance:async()=>0,walletAvailable:async(_id,service)=>service==='video'?0:5,walletModeEnabled:async()=>false};
 registerPostgresAccountRoutes(app,{db,need:(_q,_s,next)=>next(),wallet,plans:{free:{name:'Bure',bots:2}},env:{FREE_DAILY:'6',ANON_DAILY:'3',IMG_FREE_DAILY:'2',IMG_ANON_DAILY:'1'}});
 const handler=app.routes.find(x=>x.path==='/api/me').handlers.at(-1);
 const anonymous=response();await handler({ip:'10.0.0.1'},anonymous);
 assert.equal(anonymous.body.dailyLimit,3);assert.equal(anonymous.body.dailyLeft,2);assert.equal(anonymous.body.imgLeft,0);
 const free=response();await handler({user:{id:7,plan:'free',video_credits:4,video_expires:Date.now()+60000},ip:'10.0.0.1'},free);
 assert.equal(free.body.dailyLimit,6);assert.equal(free.body.dailyLeft,4);assert.equal(free.body.videoCredits,4);
});

test('/api/me removes daily message limit for a free user with Cash Wallet balance',async()=>{
 const app={routes:[],get(path,...handlers){this.routes.push({path,handlers});},post(){},put(){},delete(){}};
 const db={query:async(sql)=>/SELECT n FROM daily/.test(sql)?{rows:[{n:5}]}:{rows:[]}};
 const wallet={cashWalletBalance:async()=>2000,walletAvailable:async()=>0,walletModeEnabled:async()=>false};
 registerPostgresAccountRoutes(app,{db,need:(_q,_s,next)=>next(),wallet,plans:{free:{name:'Bure',bots:2}},env:{FREE_DAILY:'6'}});
 const res=response();await app.routes.find(x=>x.path==='/api/me').handlers.at(-1)({user:{id:8,plan:'free'},ip:'x'},res);
 assert.equal(res.body.dailyLimit,null);assert.equal(res.body.dailyLeft,null);
});
