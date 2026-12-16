const clean = v => typeof v === 'string' ? v.trim().replace(/^['"]|['"]$/g, '') : '';

// No key value from this classification is ever returned to the caller.
export function directSecretKind(env) {
  const value = clean(env.TOSS_SECRET_KEY);
  if (!value) return 'absent';
  if (/^test_(gsk|sk)_[A-Za-z0-9_-]+$/.test(value)) return 'test';
  return 'conflict';
}

export function tossConfig(env) {
  const secretKey = clean(env.TOSS_SECRET_KEY);
  const mid = clean(env.TOSS_EXPECTED_MID);
  const token = clean(env.TOSS_RELAY_TOKEN);
  const url = clean(env.TOSS_RELAY_URL);
  // Production uses only the managed relay. Never read or return any inherited
  // client key, even if the relay is unavailable or partially configured.
  if (env.VERCEL_ENV === 'production') {
    const variantKey = clean(env.TOSS_WIDGET_VARIANT_KEY);
    const agreementVariantKey = clean(env.TOSS_AGREEMENT_VARIANT_KEY);
    const configured = directSecretKind(env) !== 'conflict' && mid === 'noeul5amfn'
      && url === 'https://rozena.co.kr/v1/noeul' && /^[a-f0-9]{64}$/.test(token)
      && variantKey === 'NOEUL' && agreementVariantKey === 'AGREEMENT';
    return { configured, live:true, mid, clientKey:'', variantKey, agreementVariantKey, url, token };
  }
  const clientKey = clean(env.TOSS_CLIENT_KEY);
  // A partial relay configuration must never silently switch to the direct flow.
  const live = Boolean(url || token || clientKey.startsWith('live_') || secretKey.startsWith('live_'));
  const variantKey = clean(env.TOSS_WIDGET_VARIANT_KEY) || (live ? '' : 'DEFAULT');
  const agreementVariantKey = clean(env.TOSS_AGREEMENT_VARIANT_KEY) || (live ? '' : 'AGREEMENT');
  const test = /^test_gck_.+/.test(clientKey) && /^test_gsk_.+/.test(secretKey)
    && env.VERCEL_ENV !== 'production';
  const configured = live
    ? !clientKey && !secretKey && env.VERCEL_ENV !== 'preview'
      && variantKey === 'NOEUL' && agreementVariantKey === 'AGREEMENT'
      && /^[A-Za-z0-9_-]{4,64}$/.test(mid) && /^https:\/\/[a-z0-9.-]+\/v1\/noeul$/i.test(url)
      && /^[a-zA-Z0-9_-]{43,128}$/.test(token)
    : test;
  return { configured, live, mid, clientKey: live ? '' : clientKey, variantKey, agreementVariantKey, url, token };
}
