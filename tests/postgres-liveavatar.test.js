import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresLiveAvatarRoutes } from '../liveavatar-postgres.js';

function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
function setup({session=null,price=100,balance=1000}={}){
 const app={routes:[],post(path,...handlers){this.routes.push({method:'POST',path,handlers});},get(path,...handlers){this.routes.push({method:'GET',path,handlers});}};
 const calls=[];let row=session;const db={query:async(sql,values=[])=>{calls.push({sql,values});if(/UPDATE live_talk_sessions SET status='active'/.test(sql)){if(row&&row.session_id===values[1]&&row.user_id===values[2]&&row.status==='pending'&&row.expires_at>values[0]){row={...row,status:'active',connected_at:row.connected_at||values[0]};return{rows:[{session_id:row.session_id}]};}return{rows:[]};}if(/SELECT status FROM live_talk_sessions/.test(sql))return{rows:row&&row.session_id===values[0]&&row.user_id===values[1]?[{status:row.status}]:[]};if(/SELECT billing_mode,unit_price_tzs/.test(sql))return{rows:row?[{billing_mode:row.billing_mode,unit_price_tzs:row.unit_price_tzs}]:[]};if(/SELECT customer_price/.test(sql))return{rows:[{customer_price:price}]};if(/SELECT \* FROM live_talk_sessions/.test(sql))return{rows:row?[{...row}]:[]};if(/UPDATE live_talk_sessions SET status=\$1/.test(sql)){row={...row,status:values[0],billed_minutes:values[1],ended_at:values[2]};return{rows:[]};}return{rows:[]};}};
 db.transaction=async fn=>fn({query:db.query});
 const wallet={cashWalletBalance:async()=>balance,walletAvailable:async()=>10,walletModeEnabled:async()=>true};
 registerPostgresLiveAvatarRoutes(app,{db,need:(_q,_s,next)=>next(),wallet,catalog:async()=>({avatars:[],voices:[]}),createContext:async()=>'context-1',providerRequest:async()=>({data:{session_token:'token-1',session_id:'provider-session'}}),now:()=>100000,randomUUID:()=> '123e4567-e89b-42d3-a456-426614174000',logger:{error(){}}});
 return{app,calls,get row(){return row;}};
}
test('LiveAvatar connected callback is scoped to owner and idempotent',async()=>{
 const s=setup({session:{session_id:'123e4567-e89b-42d3-a456-426614174000',user_id:4,status:'pending',expires_at:200000}});
 const route=s.app.routes.find(x=>x.path==='/api/liveavatar/connected').handlers.at(-1),res=response();
 await route({user:{id:4},body:{billingSessionId:'123e4567-e89b-42d3-a456-426614174000'}},res);
 assert.equal(res.body.ok,true);assert.equal(s.row.status,'active');
 const again=response();await route({user:{id:4},body:{billingSessionId:'123e4567-e89b-42d3-a456-426614174000'}},again);
 assert.equal(again.body.ok,true);
 const wrong=response();await route({user:{id:9},body:{billingSessionId:'123e4567-e89b-42d3-a456-426614174000'}},wrong);
 assert.equal(wrong.statusCode,404);
});
test('LiveAvatar end endpoint rejects malformed session IDs',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.path==='/api/liveavatar/end').handlers.at(-1),res=response();
 await route({user:{id:2},body:{billingSessionId:'bad'}},res);
 assert.equal(res.statusCode,400);
});
test('LiveAvatar catalog route returns provider catalog without exposing credentials',async()=>{
 const s=setup(),route=s.app.routes.find(x=>x.path==='/api/liveavatar/catalog').handlers.at(-1),res=response();
 await route({},res);
 assert.deepEqual(res.body,{connected:true,avatars:[],voices:[]});
});
