import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFalInput, normalizeFalSupplierPrice, registerPostgresStudioFalRoutes } from '../studio-fal-postgres.js';

test('fal.ai input templates substitute approved placeholders',()=>{
  const input=buildFalInput('{"prompt":"{{prompt}}","seconds":"{{durationSeconds}}","image":"{{imageUrl}}"}',{prompt:'Mlimani',durationSeconds:5,imageUrl:'https://example.com/a.png'});
  assert.deepEqual(input,{prompt:'Mlimani',seconds:5,image:'https://example.com/a.png'});
});

test('fal.ai supplier price conversion applies x4 markup in TZS',()=>{
  const result=normalizeFalSupplierPrice('video','second',0.02,2600);
  assert.equal(result.providerCost,52);
  assert.equal(result.customerPrice,208);
});

test('fal.ai refuses unsupported supplier units',()=>{
  assert.throws(()=>normalizeFalSupplierPrice('video','per minute',0.2,2600),/kipimo/);
});

test('PostgreSQL fal.ai routes register all admin and user endpoints',()=>{
  const app={routes:[],get(path,...handlers){this.routes.push(['GET',path,handlers]);},post(path,...handlers){this.routes.push(['POST',path,handlers]);}};
  const db={query:async()=>({rows:[]}),transaction:async fn=>fn({query:async()=>({rows:[]})})};
  const wallet={cashWalletBalance:async()=>0};
  const need=(_req,_res,next)=>next(),admin=(_req,_res,next)=>next();
  registerPostgresStudioFalRoutes(app,{db,need,admin,env:{},wallet});
  for(const path of ['/api/admin/fal/config','/api/admin/fal/status','/api/admin/fal/pricing/:task','/api/studio/fal/:task/estimate','/api/studio/fal/:task/jobs','/api/studio/fal/jobs/:id']){
    assert.ok(app.routes.some(route=>route[1]===path),'missing route '+path);
  }
});
