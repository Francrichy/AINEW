import test from 'node:test';
import assert from 'node:assert/strict';
import { getPawaPayLiveGate } from '../pawapay-live-gate.js';

const ready = {
  PAWAPAY_ENV: 'live',
  PAWAPAY_LIVE_ENABLED: 'true',
  AINEW_POSTGRES_RUNTIME_READY: 'true',
  PAWAPAY_API_TOKEN: 'test-token-not-a-real-secret',
  PAWAPAY_TZA_CORRESPONDENTS: 'VODACOM_TZ, AIRTEL_TZ'
};

test('PawaPay Live remains blocked by default', () => {
  assert.equal(getPawaPayLiveGate({ PAWAPAY_ENV: 'live' }).allowed, false);
});

test('PawaPay Live requires every explicit safety gate', () => {
  assert.equal(getPawaPayLiveGate(ready).allowed, true);
  for (const key of Object.keys(ready)) {
    const incomplete = { ...ready, [key]: '' };
    assert.equal(getPawaPayLiveGate(incomplete).allowed, false, key);
  }
});

test('PawaPay Live cannot be enabled in Sandbox mode', () => {
  assert.equal(getPawaPayLiveGate({ ...ready, PAWAPAY_ENV: 'sandbox' }).allowed, false);
});

test('PawaPay Live rejects whitespace-only credentials and correspondent lists', () => {
  assert.equal(getPawaPayLiveGate({ ...ready, PAWAPAY_API_TOKEN: '   ' }).allowed, false);
  assert.equal(getPawaPayLiveGate({ ...ready, PAWAPAY_TZA_CORRESPONDENTS: ' , ' }).allowed, false);
});
