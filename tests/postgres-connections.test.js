import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresConnectionRoutes } from '../connections-postgres.js';

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function setup({ plan = 'kawaida', balance = 0, fetchImpl, pluginPlans } = {}) {
  const app = { routes: [], get(path, ...handlers) { this.routes.push(['GET',path,handlers]); }, post(path, ...handlers) { this.routes.push(['POST',path,handlers]); }, delete(path, ...handlers) { this.routes.push(['DELETE',path,handlers]); } };
  const calls = [];
  const db = { query: async (sql, values=[]) => { calls.push({sql,values}); return { rows: [{ provider:'github', meta:'{"login":"owner"}', created:123 }] }; } };
  const wallet = { cashWalletBalance: async () => balance };
  registerPostgresConnectionRoutes(app,{db,need:(_req,_res,next)=>next(),wallet,enc:value=>'encrypted:'+value,env:{},pluginPlans:pluginPlans||['free','kawaida','biashara','kampuni'],fetchImpl:fetchImpl|| (async()=>({ok:true,json:async()=>({login:'owner'})}))});
  return {app,calls};
}

test('PostgreSQL connection listing parses metadata and scopes rows to the owner', async()=>{
  const {app,calls}=setup();
  const route=app.routes.find(x=>x[0]==='GET')[2].at(-1),res=response();
  await route({user:{id:9}},res);
  assert.deepEqual(res.body[0].meta,{login:'owner'});
  assert.deepEqual(calls[0].values,[9]);
});

test('GitHub connection verifies token and stores only encrypted secret', async()=>{
  const {app,calls}=setup();
  const route=app.routes.find(x=>x[0]==='POST'&&x[1]==='/api/connections/:provider')[2].at(-1),res=response();
  await route({user:{id:8,plan:'kawaida'},params:{provider:'github'},body:{token:'github-token-123',default:'owner/repo'}},res);
  assert.equal(res.body.ok,1);
  assert.equal(calls[0].values[0],8);
  assert.equal(calls[0].values[1],'github');
  assert.equal(calls[0].values[2],'encrypted:github-token-123');
  assert.deepEqual(JSON.parse(calls[0].values[3]),{login:'owner',defaultRepo:'owner/repo'});
});

test('Free accounts without wallet balance cannot connect external providers',async()=>{
  const {app,calls}=setup({plan:'free',balance:0,pluginPlans:['kawaida','biashara','kampuni']});
  const route=app.routes.find(x=>x[0]==='POST'&&x[1]==='/api/connections/:provider')[2].at(-1),res=response();
  await route({user:{id:8,plan:'free'},params:{provider:'github'},body:{token:'github-token-123'}},res);
  assert.equal(res.statusCode,402);
  assert.equal(calls.length,0);
});
