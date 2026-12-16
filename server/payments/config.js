const clean = v => typeof v === 'string' ? v.trim().replace(/^['"]|['"]$/g, '') : '';

export function tossConfig(env) {
  const clientKey = clean(env.TOSS_CLIENT_KEY);
  const secretKey = clean(env.TOSS_SECRET_KEY);
  const mid = clean(env.TOSS_EXPECTED_MID);
  const token = clean(env.TOSS_RELAY_TOKEN);
  const url = clean(env.TOSS_RELAY_URL);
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
  return { configured, live, mid, clientKey, variantKey, agreementVariantKey, url, token };
}
