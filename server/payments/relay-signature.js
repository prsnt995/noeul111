import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const sign = (key, time, nonce, body) => createHmac('sha256', key)
  .update(['noeul-v1', 'POST', '/v1/noeul', time, nonce, body].join('\n')).digest('hex');

export function signedHeaders(key, body, now = Date.now()) {
  const time = String(now);
  const nonce = randomBytes(24).toString('hex');
  return {
    'content-type': 'application/json',
    'x-noeul-time': time,
    'x-noeul-nonce': nonce,
    'x-noeul-signature': sign(key, time, nonce, body),
  };
}

export function authenticateRelay(key, headers, body, claim, now = Date.now()) {
  const time = headers['x-noeul-time'];
  const nonce = headers['x-noeul-nonce'];
  const signature = headers['x-noeul-signature'];
  if (!/^\d{13}$/.test(time || '') || Math.abs(now - Number(time)) > 60000 ||
      !/^[a-f0-9]{48}$/.test(nonce || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(key, time, nonce, body)))) return false;
  return claim(nonce, Number(time) + 60000, now);
}
