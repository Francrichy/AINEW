import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresPawaPayRoutes } from '../pawapay-postgres.js';

function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(key, value) { this.headers[key] = value; return this; },
  };
}

test('PostgreSQL PawaPay callback credits a pending wallet deposit once only', async () => {
  const app = { mounted: [], webhooks: [], use(...args) { this.mounted.push(args); }, post(...args) { this.webhooks.push(args); } };
  let paymentStatus = 'pending', walletCredits = 0, ledgerExists = false;
  const pending = { id: 12, user_id: 7, plan: 'wallet_topup', amount_tzs: 5000, ref: '123e4567-e89b-12d3-a456-426614174000', status: 'pending' };
  const db = {
    query: async (sql) => {
      if (/SELECT \* FROM payments WHERE ref/.test(sql)) return { rows: paymentStatus === 'pending' ? [pending] : [] };
      throw new Error('Unexpected pool query: ' + sql);
    },
    transaction: async callback => callback({
      query: async (sql, values = []) => {
        if (/SELECT \* FROM payments WHERE id/.test(sql)) return { rows: paymentStatus === 'pending' ? [pending] : [] };
        if (/SELECT pg_advisory_xact_lock/.test(sql)) return { rows: [{}] };
        if (/SELECT id FROM credits_ledger WHERE reference/.test(sql)) return { rows: ledgerExists ? [{ id: 3 }] : [] };
        if (/INSERT INTO wallet_balances/.test(sql)) { walletCredits += values[1]; return { rows: [{ balance: walletCredits }] }; }
        if (/INSERT INTO credits_ledger/.test(sql)) { ledgerExists = true; return { rows: [{ id: 3 }] }; }
        if (/SELECT COALESCE\(SUM\(balance\)/.test(sql)) return { rows: [{ balance: walletCredits }] };
        if (/UPDATE payments SET status='approved'/.test(sql)) { paymentStatus = 'approved'; return { rows: [{ id: 12 }] }; }
        throw new Error('Unexpected transaction query: ' + sql);
      },
    }),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ data: {
      depositId: pending.ref, status: 'COMPLETED', country: 'TZA', currency: 'TZS', depositAmount: '5000',
    } }),
  });
  try {
    registerPostgresPawaPayRoutes(app, { db, need: (_req,_res,next) => next(), env: { PAWAPAY_ENV: 'sandbox', PAWAPAY_API_TOKEN: 'test-token' } });
    const router = app.mounted[0][1];
    const callbackRoute = router.stack.find(layer => layer.route?.path === '/webhooks/pawapay/deposits');
    const handler = callbackRoute.route.stack[0].handle;
    const req = { body: { depositId: pending.ref } };
    const first = response();
    await handler(req, first);
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.applied, true);
    assert.equal(walletCredits, 5000);
    const second = response();
    await handler(req, second);
    assert.equal(second.body.ignored, true);
    assert.equal(walletCredits, 5000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('PostgreSQL PawaPay routes expose configuration and webhook paths', () => {
  const app = { mounted: [], webhooks: [], use(...args) { this.mounted.push(args); }, post(...args) { this.webhooks.push(args); } };
  const db = { query: async () => ({ rows: [] }), transaction: async fn => fn({ query: async () => ({ rows: [] }) }) };
  registerPostgresPawaPayRoutes(app, { db, need: (_req,_res,next) => next(), env: {} });
  const router = app.mounted[0][1];
  assert.ok(router.stack.some(layer => layer.route?.path === '/config'));
  assert.ok(router.stack.some(layer => layer.route?.path === '/deposits'));
  assert.equal(app.webhooks[0][0], '/api/webhooks/pawapay/deposits');
});

test('PostgreSQL PawaPay callback rejects a deposit amount mismatch before applying credits',async()=>{
 const app={mounted:[],webhooks:[],use(...args){this.mounted.push(args);},post(...args){this.webhooks.push(args);}};
 const payment={id:21,user_id:8,plan:'wallet_topup',amount_tzs:5000,ref:'123e4567-e89b-12d3-a456-426614174000',status:'pending'};
 let transactions=0;
 const db={query:async sql=>/SELECT \* FROM payments WHERE ref/.test(sql)?{rows:[payment]}:{rows:[]},transaction:async fn=>{transactions++;return fn({query:async()=>({rows:[]})});}};
 registerPostgresPawaPayRoutes(app,{db,need:(_req,_res,next)=>next(),env:{PAWAPAY_ENV:'sandbox',PAWAPAY_API_TOKEN:'test-token'},fetchImpl:async()=>({ok:true,json:async()=>({data:{depositId:payment.ref,status:'COMPLETED',country:'TZA',currency:'TZS',depositAmount:'5001'}})})});
 const router=app.mounted[0][1],layer=router.stack.find(x=>x.route?.path==='/webhooks/pawapay/deposits'),handler=layer.route.stack[0].handle,res=response();
 await handler({body:{depositId:payment.ref}},res);
 assert.equal(res.statusCode,409);
 assert.equal(transactions,0);
});

test('PawaPay Live stays blocked unless every explicit readiness gate is enabled',async()=>{
 const app={mounted:[],webhooks:[],use(...args){this.mounted.push(args);},post(...args){this.webhooks.push(args);}};
 let called=false;
 const db={query:async()=>({rows:[]}),transaction:async fn=>fn({query:async()=>({rows:[]})})};
 registerPostgresPawaPayRoutes(app,{db,need:(_req,_res,next)=>next(),env:{PAWAPAY_ENV:'live',PAWAPAY_API_TOKEN:'test-token',PAWAPAY_TZA_CORRESPONDENTS:'MPESA',PAWAPAY_LIVE_ENABLED:'false',AINEW_POSTGRES_RUNTIME_READY:'false'},fetchImpl:async()=>{called=true;throw new Error('must not call provider');}});
 const router=app.mounted[0][1],layer=router.stack.find(x=>x.route?.path==='/deposits'),handler=layer.route.stack.at(-1).handle,res=response();
 await handler({user:{id:9},body:{amountTzs:5000,phone:'0712345678',correspondent:'MPESA'}},res);
 assert.equal(res.statusCode,403);
 assert.equal(called,false);
});
