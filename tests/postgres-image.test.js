import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresImageRoute } from '../image-postgres.js';
function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
function setup({used=0,failImage=false}={}){
 const app={routes:[],post(path,...handlers){this.routes.push({path,handlers});}},calls=[];
 const db={query:async(sql,values=[])=>{calls.push({sql,values});if(/SELECT n FROM daily/.test(sql))return{rows:[{n:used}]};if(/INSERT INTO daily/.test(sql))return{rows:[{n:used+Number(values[2])}]};return{rows:[]};}};
 const fetchImpl=async()=>failImage?{ok:false,status:502,headers:{get:()=> 'text/plain'},json:async()=>({}),arrayBuffer:async()=>new ArrayBuffer(0)}:{ok:true,status:200,headers:{get:()=> 'image/png'},arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer};
 registerPostgresImageRoute(app,{db,env:{},imgLimit:()=>2,keyFor:()=> 'u4',meInfo:async()=>({loggedIn:true}),fetchImpl,now:()=>Date.UTC(2026,10,30)});
 return{app,calls};
}
test('PostgreSQL image route creates an image and increments EAT daily usage',async()=>{
 const h=setup(),handler=h.app.routes.find(x=>x.path==='/api/image').handlers.at(-1),res=response();
 await handler({user:{id:4},body:{prompt:'A mountain landscape'}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.image,'data:image/png;base64,AQID');
 assert.ok(h.calls.some(x=>/INSERT INTO daily/.test(x.sql)&&x.values[2]===1));
});
test('PostgreSQL image route rejects unsafe prompts before using quota',async()=>{
 const h=setup(),handler=h.app.routes.find(x=>x.path==='/api/image').handlers.at(-1),res=response();
 await handler({user:{id:4},body:{prompt:'nude image'}},res);
 assert.equal(res.statusCode,400);
 assert.equal(h.calls.length,0);
});
test('PostgreSQL image route refunds daily quota after provider failure',async()=>{
 const h=setup({failImage:true}),handler=h.app.routes.find(x=>x.path==='/api/image').handlers.at(-1),res=response();
 await handler({user:{id:4},body:{prompt:'A mountain landscape'}},res);
 assert.equal(res.statusCode,502);
 assert.deepEqual(h.calls.filter(x=>/INSERT INTO daily/.test(x.sql)).map(x=>x.values[2]),[1,-1]);
});
