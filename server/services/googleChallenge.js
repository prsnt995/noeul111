import { randomBytes, createHash } from 'node:crypto';
import { generateOtp, hashOtp, verifyOtpHash } from '../lib/otp.js';
import { encryptSessionTokens, decryptSessionTokens } from '../lib/sessionCrypto.js';
import { emailService } from './emailService.js';

// Short-lived, encrypted continuations, separate from PKCE state keys.
const key = nonce => 'google-otp:' + createHash('sha256').update(nonce).digest('hex');
const expires = () => new Date(Date.now() + 600000).toISOString();

async function save(db, nonce, challenge, expiry) {
  const { error } = await db.from('oauth_states').insert({
    id_hash: key(nonce), verifier: encryptSessionTokens(challenge), expires_at: expiry,
  });
  if (error) throw error;
}

export async function startChallenge(db, token) {
  const nonce = randomBytes(32).toString('base64url');
  const code = generateOtp();
  await db.from('oauth_states').delete().lt('expires_at', new Date().toISOString());
  await save(db, nonce, { token, hash: hashOtp(nonce, code), remaining: 5 }, expires());
  try {
    const result = await emailService.sendMail({
      to: token.user.email, subject: '[NOEUL] Google 로그인 인증번호',
      template: 'google-otp', data: { code },
    });
    if (result.success && result.transport !== 'stream') return nonce;
  } catch { /* revoke unusable challenges */ }
  await db.from('oauth_states').delete().eq('id_hash', key(nonce));
  return null;
}

export async function verifyChallenge(db, nonce, code) {
  if (!nonce) return { error: 'OTP_EXPIRED' };
  if (!/^\d{6}$/.test(code)) return { error: 'OTP_INVALID' };
  // Delete first so parallel requests cannot consume the same code twice.
  const { data, error } = await db.from('oauth_states').delete()
    .eq('id_hash', key(nonce)).gt('expires_at', new Date().toISOString())
    .select('verifier,expires_at').maybeSingle();
  if (error) throw error;
  if (!data) return { error: 'OTP_EXPIRED' };
  const challenge = decryptSessionTokens(data.verifier);
  if (verifyOtpHash(nonce, code, challenge.hash)) return { token: challenge.token };
  if (--challenge.remaining <= 0) return { error: 'OTP_TOO_MANY_ATTEMPTS' };
  await save(db, nonce, challenge, data.expires_at);
  return { error: 'OTP_INVALID' };
}
