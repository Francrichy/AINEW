import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPawaPayV2DepositPayload, extractPawaPayRejectionDetails, extractPawaPayRejectionReason } from '../pawapay.js';

test('extracts nested PawaPay rejection message', () => {
  assert.equal(
    extractPawaPayRejectionReason({ data: [{ rejectionReason: { rejectionMessage: 'Subscriber not found' } }] }),
    'Subscriber not found'
  );
});

test('extracts PawaPay failureReason returned on rejected deposits', () => {
  assert.equal(extractPawaPayRejectionReason({ depositId: 'f4401bd2-1568-4140-bf2d-eb77d2b2b639', status: 'REJECTED', failureReason: 'Merchant account is not enabled for this provider' }), 'Merchant account is not enabled for this provider');
});

test('extracts a string rejectionReason', () => {
  assert.equal(extractPawaPayRejectionReason({ rejectionReason: 'Merchant account not enabled' }), 'Merchant account not enabled');
});

test('extracts a provider message fallback and sanitizes markup', () => {
  assert.equal(
    extractPawaPayRejectionReason({ errorMessage: '<b>Network unavailable</b>\nTry later' }),
    'Network unavailable Try later'
  );
});

test('extracts rejection code when provider omits the human-readable reason', () => {
  assert.deepEqual(
    extractPawaPayRejectionDetails({ data: [{ status: 'REJECTED', rejectionReason: { rejectionCode: 'ACCOUNT_NOT_FOUND' } }] }),
    { message: '', code: 'ACCOUNT_NOT_FOUND' }
  );
});

test('searches nested provider error structures and redacts phone numbers', () => {
  assert.deepEqual(
    extractPawaPayRejectionDetails({ result: { error: { code: 'MNO_ERROR', detail: 'Number 0712345678 unavailable' } } }),
    { message: 'Number [namba] unavailable', code: 'MNO_ERROR' }
  );
});

test('returns empty details when provider did not explain rejection', () => {
  assert.deepEqual(extractPawaPayRejectionDetails({ status: 'REJECTED' }), { message: '', code: '' });
});

test('builds a PawaPay V2 MMO deposit payload', () => {
  assert.deepEqual(
    buildPawaPayV2DepositPayload({
      depositId: 'f4401bd2-1568-4140-bf2d-eb77d2b2b639',
      amountTzs: 1000,
      correspondent: 'VODACOM_TZA',
      phone: '255754123456'
    }),
    {
      depositId: 'f4401bd2-1568-4140-bf2d-eb77d2b2b639',
      amount: '1000',
      currency: 'TZS',
      payer: {
        type: 'MMO',
        accountDetails: {
          provider: 'VODACOM_TZA',
          phoneNumber: '255754123456'
        }
      },
      customerMessage: 'Mlimani Wallet'
    }
  );
});
