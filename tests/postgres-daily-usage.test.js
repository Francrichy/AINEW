import test from 'node:test';
import assert from 'node:assert/strict';
import {getDailyUsage,incrementDailyUsage,getDailyUsageSnapshot} from '../db/daily-usage-postgres.js';

function fakeDb(rows=[]){const calls=[];return{calls,query:async(sql,values)=>{calls.push({sql,values});if(/RETURNING n/.test(sql))return{rows:[{n:values[2]}]};return{rows};}};}
test('Daily usage keys use East Africa calendar date',async()=>{
 const db=fakeDb([{n:7}]);
 const count=await getDailyUsage(db,'u12',Date.parse('2026-11-30T22:30:00Z'));
 assert.equal(count,7);
 assert.equal(db.calls[0].values[1],'2026-12-01');
});
test('Daily usage increment uses an atomic PostgreSQL upsert',async()=>{
 const db=fakeDb();const count=await incrementDailyUsage(db,'img:u4',-1,Date.parse('2026-11-30T10:00:00Z'));
 assert.equal(count,-1);
 assert.match(db.calls[0].sql,/ON CONFLICT\(k,d\) DO UPDATE SET n=daily\.n\+EXCLUDED\.n RETURNING n/);
 assert.deepEqual(db.calls[0].values,['img:u4','2026-11-30',-1]);
});
test('Daily usage snapshot returns zero for absent keys',async()=>{
 const db=fakeDb([{k:'u1',n:3}]);
 assert.deepEqual(await getDailyUsageSnapshot(db,['u1','u2'],0),{u1:3,u2:0});
});
