import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresDeveloperRoutes } from '../developer-postgres-routes.js';
function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
test('PostgreSQL developer route shows API endpoint and requires wallet funding for free users',async()=>{
 const app={routes:[],get(path,...handlers){this.routes.push({path,handlers});}};
 const wallet={cashWalletBalance:async()=>1500};
 registerPostgresDeveloperRoutes(app,{db:{query:async()=>({rows:[]})},need:(_q,_s,next)=>next(),wallet,env:{SITE_URL:'https://mlimani.net'},apiMax:3000,apiRpm:25});
 assert.deepEqual(app.routes.map(x=>x.path),['/api/developer']);
 const handler=app.routes[0].handlers.at(-1),res=response();
 await handler({user:{id:8,plan:'free'}},res);
 assert.equal(res.body.endpoint,'/v1/chat');assert.equal(res.body.limits.walletBalanceTzs,1500);
});
test('PostgreSQL developer route blocks free users without Cash Wallet funds',async()=>{
 const app={routes:[],get(path,...handlers){this.routes.push({path,handlers});}};
 registerPostgresDeveloperRoutes(app,{db:{query:async()=>({rows:[]})},need:(_q,_s,next)=>next(),wallet:{cashWalletBalance:async()=>0},env:{}});
 const res=response();await app.routes[0].handlers.at(-1)({user:{id:2,plan:'free'}},res);
 assert.equal(res.statusCode,402);
});
