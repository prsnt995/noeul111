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
  // Some deployments inherit a public client key. Only the exact NOEUL production
  // relay may supersede it. Never use it as a fallback or accept a local secret.
  const dedicated = env.VERCEL_ENV === 'production' && mid === 'noeul5amfn'
    && url === 'https://rozena.co.kr/v1/noeul';
  const configured = live
    ? !secretKey && (env.VERCEL_ENV === 'production' ? dedicated : !clientKey && env.VERCEL_ENV !== 'preview')
      && variantKey === 'NOEUL' && agreementVariantKey === 'AGREEMENT'
      && /^[A-Za-z0-9_-]{4,64}$/.test(mid) && /^https:\/\/[a-z0-9.-]+\/v1\/noeul$/i.test(url)
      && /^[a-zA-Z0-9_-]{43,128}$/.test(token)
    : test;
  return { configured, live, mid, clientKey: live ? '' : clientKey, variantKey, agreementVariantKey, url, token };
}
