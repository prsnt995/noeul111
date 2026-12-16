const clean = v => typeof v === 'string' ? v.trim().replace(/^['"]|['"]$/g, '') : '';

export function tossConfig(env) {
  const clientKey = clean(env.TOSS_CLIENT_KEY);
  const secretKey = clean(env.TOSS_SECRET_KEY);
  const live = clientKey.startsWith('live_gck_');
  const mid = clean(env.TOSS_EXPECTED_MID);
  const variantKey = clean(env.TOSS_WIDGET_VARIANT_KEY) || (live ? '' : 'DEFAULT');
  const agreementVariantKey = clean(env.TOSS_AGREEMENT_VARIANT_KEY) || (live ? '' : 'AGREEMENT');
  const token = clean(env.TOSS_RELAY_TOKEN);
  const url = clean(env.TOSS_RELAY_URL);
  const test = /^test_gck_.+/.test(clientKey) && /^test_gsk_.+/.test(secretKey)
    && env.VERCEL_ENV !== 'production' && !url && !token;
  const configured = live
    ? /^live_gck_.+/.test(clientKey) && !secretKey && env.VERCEL_ENV !== 'preview'
      && variantKey === 'NOEUL' && agreementVariantKey === 'AGREEMENT'
      && /^[A-Za-z0-9_-]{4,64}$/.test(mid) && /^https:\/\/[a-z0-9.-]+\/v1\/noeul$/i.test(url)
      && /^[a-zA-Z0-9_-]{43,128}$/.test(token)
    : test;
  return { configured, live, mid, clientKey, variantKey, agreementVariantKey, url, token };
}
