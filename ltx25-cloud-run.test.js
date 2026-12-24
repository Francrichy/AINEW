import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { cloudRunLtx25Config, verifyLtx25Callback } from './ltx25-cloud-run.js';

const secret = 'a'.repeat(48);
const payloadKey = Buffer.alloc(32, 7).toString('base64');
const credentials = JSON.stringify({
  type: 'service_account',
  client_email: 'ltx-jobs@example.iam.gserviceaccount.com',
  private_key: 'test-private-key',
});

test('Cloud Run LTX remains disabled unless explicitly enabled', () => {
  assert.equal(cloudRunLtx25Config({ LTX25_CUSTOMER_ENABLED: 'false' }), null);
});

test('Cloud Run LTX config requires complete job and callback settings', () => {
  const config = cloudRunLtx25Config({
    LTX25_CUSTOMER_ENABLED: 'true',
    LTX25_CLOUD_RUN_PROJECT_ID: 'ainew-518405',
    LTX25_CLOUD_RUN_REGION: 'asia-southeast1',
    LTX25_CLOUD_RUN_JOB: 'mlimani-ltx25',
    LTX25_CALLBACK_URL: 'https://www.mlimani.net/api/studio/ltx25/internal/callback',
    LTX25_CALLBACK_SECRET: secret,
    LTX25_PAYLOAD_ENCRYPTION_KEY: payloadKey,
    GOOGLE_SERVICE_ACCOUNT_JSON: credentials,
  });
  assert.equal(config.projectId, 'ainew-518405');
  assert.equal(config.region, 'asia-southeast1');
  assert.equal(config.jobName, 'mlimani-ltx25');
  assert.equal(config.callbackSecret, secret);
  assert.equal(config.payloadEncryptionKey.length, 32);
});

test('Cloud Run LTX config rejects non-HTTPS callback URLs and short secrets', () => {
  const base = {
    LTX25_CUSTOMER_ENABLED: 'true',
    LTX25_CLOUD_RUN_PROJECT_ID: 'ainew-518405',
    LTX25_CLOUD_RUN_REGION: 'asia-southeast1',
    LTX25_CLOUD_RUN_JOB: 'mlimani-ltx25',
    LTX25_CALLBACK_URL: 'http://example.com/callback',
    LTX25_CALLBACK_SECRET: 'short',
    LTX25_PAYLOAD_ENCRYPTION_KEY: payloadKey,
    GOOGLE_SERVICE_ACCOUNT_JSON: credentials,
  };
  assert.equal(cloudRunLtx25Config(base), null);
});

test('LTX callback HMAC accepts exact body and rejects tampering', () => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = '{"job_id":"job-123","phase":"generating"}';
  const signature = createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  const config = { callbackSecret: secret };
  assert.equal(verifyLtx25Callback(config, body, timestamp, 'sha256=' + signature), true);
  assert.equal(verifyLtx25Callback(config, body + ' ', timestamp, 'sha256=' + signature), false);
  assert.equal(verifyLtx25Callback(config, body, String(Number(timestamp) - 301), 'sha256=' + signature), false);
});
