import { GoogleAuth } from 'google-auth-library';
import { createCipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const RUN_API = 'https://run.googleapis.com/v2';

function required(value, name) {
  const clean = String(value || '').trim();
  if (!clean) throw new Error(name + ' haijawekwa.');
  return clean;
}

function parsePayloadKey(raw) {
  const value = String(raw || '').trim();
  const key = /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('LTX25_PAYLOAD_ENCRYPTION_KEY must be a 32-byte base64 or hex key.');
  return key;
}

function encryptPayload(config, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.payloadEncryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString('base64');
}

function parseCredentials(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || !value.client_email || !value.private_key) {
      throw new Error('invalid service account');
    }
    return value;
  } catch {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON si JSON sahihi ya service account.');
  }
}

export function cloudRunLtx25Config(env = process.env) {
  if (String(env.LTX25_CUSTOMER_ENABLED || '').toLowerCase() !== 'true') return null;
  try {
    const projectId = required(env.LTX25_CLOUD_RUN_PROJECT_ID, 'LTX25_CLOUD_RUN_PROJECT_ID');
    const region = required(env.LTX25_CLOUD_RUN_REGION, 'LTX25_CLOUD_RUN_REGION');
    const jobName = required(env.LTX25_CLOUD_RUN_JOB, 'LTX25_CLOUD_RUN_JOB');
    const callbackUrl = required(env.LTX25_CALLBACK_URL, 'LTX25_CALLBACK_URL');
    const callbackSecret = required(env.LTX25_CALLBACK_SECRET, 'LTX25_CALLBACK_SECRET');
    const payloadEncryptionKey = parsePayloadKey(env.LTX25_PAYLOAD_ENCRYPTION_KEY);
    if (!callbackUrl.startsWith('https://') || callbackSecret.length < 32) return null;
    const credentials = parseCredentials(env.GOOGLE_SERVICE_ACCOUNT_JSON || env.GCP_SERVICE_ACCOUNT_JSON || '');
    return { projectId, region, jobName, callbackUrl, callbackSecret, payloadEncryptionKey, credentials };
  } catch {
    return null;
  }
}

let cachedAuthClient = null;
let cachedAuthIdentity = '';

async function accessToken(config) {
  const identity = String(config.credentials.client_email || '') + ':' + String(config.credentials.private_key_id || '');
  if (!cachedAuthClient || identity !== cachedAuthIdentity) {
    const auth = new GoogleAuth({
      credentials: config.credentials,
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
    cachedAuthClient = await auth.getClient();
    cachedAuthIdentity = identity;
  }
  const token = await cachedAuthClient.getAccessToken();
  const value = typeof token === 'string' ? token : token?.token;
  if (!value) throw new Error('Google Cloud access token haikupatikana.');
  return value;
}

async function googleRunFetch(config, url, options = {}) {
  const token = await accessToken(config);
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
    signal: options.signal || AbortSignal.timeout(25000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || data.message || 'Google Cloud Run haikupokea ombi.';
    throw Object.assign(new Error(String(message).slice(0, 400)), {
      status: response.status >= 500 ? 502 : response.status,
    });
  }
  return data;
}

export async function runLtx25CloudJob(config, payload) {
  const job = [config.projectId, config.region, config.jobName].map(encodeURIComponent);
  const url = RUN_API + '/projects/' + job[0] + '/locations/' + job[1] + '/jobs/' + job[2] + ':run';
  const data = await googleRunFetch(config, url, {
    method: 'POST',
    body: JSON.stringify({
      overrides: {
        containerOverrides: [{
          env: [
            { name: 'LTX25_JOB_PAYLOAD_ENC', value: encryptPayload(config, payload) },
            { name: 'LTX25_CALLBACK_URL', value: config.callbackUrl },
          ],
        }],
        taskCount: 1,
        timeout: '4200s',
      },
    }),
  });
  if (!data.name || typeof data.name !== 'string') throw new Error('Cloud Run haikurudisha execution operation name.');
  return data;
}

export async function getLtx25CloudOperation(config, operationName) {
  const expectedPrefix = 'projects/' + config.projectId + '/locations/' + config.region + '/operations/';
  if (typeof operationName !== 'string' || !operationName.startsWith(expectedPrefix)) {
    throw new Error('Cloud Run operation name si halali kwa project/region hii.');
  }
  const encoded = operationName.split('/').map(encodeURIComponent).join('/');
  return googleRunFetch(config, RUN_API + '/' + encoded, { method: 'GET' });
}

export function verifyLtx25Callback(config, rawBody, timestamp, signature) {
  if (!/^\d{10}$/.test(String(timestamp || ''))) return false;
  const seconds = Math.floor(Date.now() / 1000);
  if (Math.abs(seconds - Number(timestamp)) > 300) return false;
  const supplied = String(signature || '').replace(/^sha256=/, '');
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expected = createHmacDigest(config.callbackSecret, String(timestamp) + '.' + rawBody);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(supplied, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function createHmacDigest(secret, value) {
  return createHmac('sha256', secret).update(value).digest('hex');
}
