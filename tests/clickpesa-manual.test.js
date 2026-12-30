import test from 'node:test';
import assert from 'node:assert/strict';
import { registerClickPesaManualRoutes } from '../clickpesa-manual.js';

async function submitTopup(amountTzs) {
  const routes = new Map();
  const app = { post(path, ...handlers) { routes.set(path, handlers.at(-1)); }, get() {} };
  const pool = {
    async query(sql) {
      if (sql.includes('INSERT INTO ainew_wallet_payments')) {
        return { rows: [{ ref: 'test-ref', status: 'pending', amount_tzs: amountTzs, created: 1 }] };
      }
      return { rows: [] };
    }
  };
  registerClickPesaManualRoutes(app, { pool, need: (_req, _res, next) => next(), admin: () => {}, db: null });
  let statusCode = 200, payload = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { payload = body; return this; }
  };
  await routes.get('/api/clickpesa/manual/topups')(
    { user: { id: 42 }, body: { amountTzs, phone: '0712345678', note: 'Payment proof from SMS' } },
    res
  );
  return { statusCode, payload };
}

test('ClickPesa wallet top-up has no Mlimani-imposed minimum or maximum amount', async () => {
  for (const amount of [1, 500, 10000, 5000000000]) {
    const result = await submitTopup(amount);
    assert.equal(result.statusCode, 201, 'amount ' + amount + ' should be accepted for manual gateway review');
    assert.equal(result.payload.ok, true);
  }
});

test('ClickPesa wallet top-up rejects zero, negative and unsafe non-integer amounts', async () => {
  for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await submitTopup(amount);
    assert.equal(result.statusCode, 400);
  }
});
