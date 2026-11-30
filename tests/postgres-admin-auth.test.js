import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresAdminMiddleware } from '../admin-auth-postgres.js';
function response(){return{statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
test('PostgreSQL runtime admin middleware accepts only exact configured key',()=>{
 const admin=createPostgresAdminMiddleware({env:{ADMIN_KEY:'a-secure-test-key'}});
 let next=0;const ok=admin({headers:{'x-admin-key':'a-secure-test-key'}},response(),()=>{next++;});
 assert.equal(ok,undefined);assert.equal(next,1);
 const bad=response();admin({headers:{'x-admin-key':'wrong'}},bad,()=>{next++;});
 assert.equal(bad.statusCode,403);assert.equal(next,1);
});
test('PostgreSQL runtime admin middleware fails closed when no key is configured',()=>{
 const admin=createPostgresAdminMiddleware({env:{}}),res=response();admin({headers:{'x-admin-key':'anything'}},res,()=>{throw new Error('must not pass');});
 assert.equal(res.statusCode,403);
});
