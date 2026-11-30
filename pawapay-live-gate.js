// Explicit release gate for real-money PawaPay deposits.
// The runtime-ready flag must only be set after the complete PostgreSQL cutover
// and payment callback/idempotency suite have passed.
export function getPawaPayLiveGate(env = {}) {
  const checks = {
    liveEnvironment: String(env.PAWAPAY_ENV || '').toLowerCase() === 'live',
    liveEnabled: env.PAWAPAY_LIVE_ENABLED === 'true',
    runtimeReady: env.AINEW_POSTGRES_RUNTIME_READY === 'true',
    tokenPresent: Boolean(String(env.PAWAPAY_API_TOKEN || '').trim()),
    correspondentsPresent: String(env.PAWAPAY_TZA_CORRESPONDENTS || '')
      .split(',').some(value => value.trim().length > 0)
  };
  return Object.freeze({ allowed: Object.values(checks).every(Boolean), checks });
}
