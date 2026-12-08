import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPawaPayRejectionReason } from '../pawapay.js';

test('extracts nested PawaPay rejection message', () => {
  assert.equal(
    extractPawaPayRejectionReason({ data: [{ rejectionReason: { rejectionMessage: 'Subscriber not found' } }] }),
    'Subscriber not found'
  );
});

test('extracts a provider message fallback and sanitizes markup', () => {
  assert.equal(
    extractPawaPayRejectionReason({ errorMessage: '<b>Network unavailable</b>\nTry later' }),
    'Network unavailable Try later'
  );
});

test('returns empty string when provider did not explain rejection', () => {
  assert.equal(extractPawaPayRejectionReason({ status: 'REJECTED' }), '');
});
