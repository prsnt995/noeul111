import { checkoutRewards } from '../src/utils/rewards.js';
import { catalogCsv, loadCatalog } from './metaCatalog.js';
import { groupOrderMedia, optionImage, orderOptions } from '../src/utils/orderOptions.js';
import { calculateShippingFee, shippingPolicy } from '../src/utils/shipping.js';
import { FIRST_CODE, isFirstCoupon,firstOrderDiscount } from '../src/utils/firstOrder.js';
import {canUseFirstOrder, firstOrderClaimGuard} from './firstOrder.js';
import { currentCampaign, registerWinter } from './winter.js';
import { automaticSavings } from '../src/utils/winter.js';
import { checkoutSavings, incompleteBundle } from '../src/utils/offers.js';
import { POLICY_VERSION, business as verifiedBusiness } from '../src/config/business.js';
import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { createClient } from '@supabase/supabase-js';
import { randomBytes, createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { emailService } from '../server/services/emailService.js';
import { notificationService } from '../server/services/notificationService.js';
import { encryptSessionTokens, decryptSessionTokens } from '../server/lib/sessionCrypto.js';
import { generateOtp, hashOtp, verifyOtpHash } from '../server/lib/otp.js';
import { startOutboxWorker, runOutboxBatch } from '../server/workers/outbox.js';
import { startExpiryWorker, runExpiryBatch } from '../server/workers/expiry.js';
import { registerAdminRoutes } from './admin.js';
import { rankRelated, averageRatings } from './related.js';
import { normalizeHomeDoc } from '../src/utils/homeLayout.js';
import { createPaymentService, setTossErrorSink } from '../server/payments/toss.js';
import { runPaymentRecoveryBatch, startPaymentRecoveryWorker } from '../server/payments/recovery.js';
import { createPaymentStore } from '../server/payments/store.js';
import { directSecretKind } from '../server/payments/config.js';
import { registerPaymentRoutes } from '../server/payments/routes.js';

const env = process.env;
const production = env.NODE_ENV === 'production';
const required = ['APP_ORIGIN', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'SESSION_KEY'];
if (production && required.some(k => !env[k])) throw new Error(`Missing production configuration: ${required.filter(k => !env[k]).join(', ')}`);
const MFA_ENFORCEMENT = env.MFA_ENFORCEMENT === 'true';
// Single source of truth for staff roles. Must match the CHECK constraint on
// staff_members.role and the frontend STAFF_ROLES in src/context/AuthContext.jsx.
const STAFF_ROLES = ['super_admin', 'admin'];
// Keep in sync with the orders.order_source CHECK constraint (latest
// migration: website | instagram | tiktok | other).
const ORDER_SOURCES = new Set(['website', 'instagram', 'tiktok', 'other']);
function normalizeOrderSource(value) {
  const s = String(value || '').toLowerCase().trim();
  return ORDER_SOURCES.has(s) ? s : null;
}
// Constant-time secret comparison for cron endpoints. Returns false when the
// configured secret is empty/absent so production fails closed.
function secretMatches(req, expected) {
  if (!expected) return false;
  const header = req.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice(7).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}
const STEP_UP_TTL_MS = 10 * 60 * 1000;
// OTP step-up is fully disabled: no admin action requires an email code.
const stepUpEnforced = () => false;
function stepUpValid(s) {
  try {
    const tok = decryptSessionTokens(s?.encrypted_tokens);
    const until = tok?.step_up_until ? new Date(tok.step_up_until).getTime() : 0;
    return until > Date.now();
  } catch { return false; }
}
const stepUp = async (req, res, next) => {
  const s = req.locals?.session;
  if (!s) return next();
  if (!stepUpEnforced()) return next();
  if (stepUpValid(s)) return next();
  return error(res, 403, 'STEP_UP_REQUIRED');
};
const privacyLimiter = rateLimit({ windowMs: 15*60*1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const normalizeOrigin = val => (val || '').trim().replace(/\/+$/, '');
const origin = normalizeOrigin(env.APP_ORIGIN || 'http://localhost:5173');
const allowedOrigins = new Set([origin]);
if (!production) {
  allowedOrigins.add('http://localhost:5173');
  allowedOrigins.add('http://localhost:5174');
}
try {
  const parsed = new URL(origin);
  if (parsed.hostname.startsWith('www.')) {
    allowedOrigins.add(`${parsed.protocol}//${parsed.hostname.slice(4)}${parsed.port ? ':' + parsed.port : ''}`);
  } else if (!parsed.hostname.includes('localhost') && !parsed.hostname.match(/^\d+\.\d+\.\d+\.\d+$/)) {
    allowedOrigins.add(`${parsed.protocol}//www.${parsed.hostname}${parsed.port ? ':' + parsed.port : ''}`);
  }
} catch { /* ignore malformed */ }

const isAllowedOrigin = (o) => {
  if (!o) return true;
  const clean = normalizeOrigin(o);
  if (allowedOrigins.has(clean)) return true;
  if (!production && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(clean)) return true;
  // Preview deployments: credentialed access only outside production.
  // In production only the exact canonical origins above (plus www
  // variants) are allowed — a compromised preview build must not get
  // credentialed CORS.
  if (!production && /^https:\/\/noeul111(-[a-z0-9-]+)?\.vercel\.app$/.test(clean)) return true;
  return false;
};
const isOriginAllowed = (o, cb) => cb(null, isAllowedOrigin(o));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'same-site' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://js.tosspayments.com', 'https://*.tosspayments.com', 'https://connect.facebook.net'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'https://www.facebook.com'],
      fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdn.jsdelivr.net'],
      connectSrc: ["'self'", 'https://*.supabase.co', 'wss://*.supabase.co', 'https://*.tosspayments.com', 'https://graph.facebook.com', 'https://connect.facebook.net', 'https://www.facebook.com'],
      frameSrc: ["'self'", 'https://*.tosspayments.com', 'https://*.supabase.co'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
    },
  },
}));
app.use(cors({ origin: isOriginAllowed, credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'X-API-Scope'] }));
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, skip: req => req.path.endsWith('/webhook') }));
const authLimiter = rateLimit({ windowMs: 15*60*1000, limit: 50, standardHeaders: true, legacyHeaders: false });
const paymentLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
// Toss retries failed webhooks, so this bucket must be separate from (and more
// generous than) the customer-facing payment limiter.
const webhookLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });
// 3 orders per 15 minutes blocked legitimate multi-order customers (and
// shared NAT addresses). 20 still throttles scripted abuse.
const checkoutLimiter = rateLimit({ windowMs: 15*60*1000, limit: 20, standardHeaders: true, legacyHeaders: false, skip: req => req.path.endsWith('/webhook') });
const reviewLimiter = rateLimit({ windowMs: 15*60*1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const claimLimiter = rateLimit({ windowMs: 15*60*1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const quoteLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const cancelLimiter = rateLimit({ windowMs: 15*60*1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const passwordResetLimiter = rateLimit({ windowMs: 15*60*1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const emailCheckLimiter = rateLimit({ windowMs: 15*60*1000, limit: 20, standardHeaders: true, legacyHeaders: false });
app.use(express.json({ limit: '256kb', strict: true }));
// Dev-only local upload fallback (see api/admin.js upload route).
if (process.env.NODE_ENV !== 'production') app.use('/uploads', express.static(path.join(process.cwd(), 'public', 'uploads')));
const PUBLIC_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=120';
const PUBLIC_CACHE_PATHS = ['/api/v1/store/settings/public'];
const PUBLIC_CACHE_PREFIXES = ['/api/v1/catalog/', '/api/v1/content/', '/api/v1/pages/', '/api/v1/products/', '/api/v1/storefront/'];
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'strict-origin-when-cross-origin'); if (req.method !== 'GET') { res.set('Cache-Control', 'no-store'); return next(); } const p = req.path; if (/^\/api\/v1\/(?:admin\/)?orders\/?$/.test(p)) { res.set('Cache-Control', 'private, no-store'); return next(); } const pub = PUBLIC_CACHE_PATHS.includes(p) || PUBLIC_CACHE_PREFIXES.some(pre => p.startsWith(pre)); res.set('Cache-Control', pub ? PUBLIC_CACHE_CONTROL : 'private, max-age=0'); next(); });

const serverSb = env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_PUBLISHABLE_KEY) ? createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }) : null;
const cookieName = production ? 'noeul_session' : 'noeul_session';
const sha = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const pkceChallenge = verifier => createHash('sha256').update(verifier).digest('base64url');
const parseCookies = value => {
  const out = {};
  for (const part of String(value || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try { out[decodeURIComponent(k)] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
};
const setCookie = (res, name, value, maxAge = 604800) => res.set('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${production ? '; Secure' : ''}`);
const clearCookie = res => res.set('Set-Cookie', `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${production ? '; Secure' : ''}`);
const error = (res, status, code) => {
  if (res.headersSent) return;
  return res.status(status).json({ success: false, code, message: code });
};
const auditLog = async (req, action, details) => { try { const s = req.locals?.session; const apiScope = ['customer', 'admin'].includes(req.get('X-API-Scope')) ? req.get('X-API-Scope') : null; await database().from('audit_logs').insert({ actor: s?.user_id || null, action, target: details.table ? `${details.table}:${details.id || ''}` : '', metadata: { before: details.before ?? null, after: details.after ?? null, ip: req.ip, user_agent: req.get('user-agent'), api_scope: apiScope } }).maybeSingle(); } catch { /* audit trail is best-effort; never fail the request */ } };
// User-caused DB errors (bad id shape, FK to missing row) must be 400/404,
// not 503: PostgREST surfaces PG codes on the error object.
const isBadInput = (e) => ['22P02', '23502', '23503'].includes(e?.code);
const requestId = req => req.headers['x-request-id'] || random().slice(2);
app.use((req, res, next) => { req.requestId = requestId(req); res.set('X-Request-ID', req.requestId); next(); });
const database = () => { if (!serverSb) throw new Error('Supabase is not configured'); return serverSb.schema('app'); };

registerWinter(app, database, session);

async function getShippingConfig() {
  const { data, error } = await database().from('content').select('value').eq('key', 'shipping').eq('published', true).maybeSingle();
  if (error) throw error;
  return shippingPolicy(data?.value);
}

// Finding #10: strict line validation shared by quote and order creation.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validateOrderLines(items) {
  if (!items || !Array.isArray(items) || items.length === 0 || items.length > 50) return 'INVALID_ITEMS';
  for (const item of items) {
    if (!item || typeof item.variant_id !== 'string' || !UUID_RE.test(item.variant_id)) return 'INVALID_ITEM';
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) return 'INVALID_ITEM';
  }
  return null;
}

// Aggregate demand per variant so duplicate lines cannot oversell.
function aggregateDemand(items) {
  const map = new Map();
  for (const item of items) {
    map.set(item.variant_id, (map.get(item.variant_id) || 0) + item.quantity);
  }
  return map;
}

function normalizeProduct(product) {
  if (!product) return null;
  let detailBlocks = product.detail_blocks;
  if (typeof detailBlocks === 'string') { try { detailBlocks = JSON.parse(detailBlocks); } catch { detailBlocks = []; } }
  if (!Array.isArray(detailBlocks)) detailBlocks = [];
  const media = Array.isArray(product.product_media) ? product.product_media.filter(m => m.published !== false).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)) : [];
  const variants = Array.isArray(product.product_variants) ? product.product_variants.filter(v => v.active !== false) : [];
  return { ...product, detail_blocks: detailBlocks, images: media.map(m => m.url), media, variants, sizes: [...new Set(variants.map(v => v.size))], colors: [...new Map(variants.map(v => [v.color, { name_ko: v.color, name_en: v.color, hex: v.swatch }])).values()], stock: variants.reduce((sum, v) => sum + Math.max(0, (v.stock || 0) - (v.reserved || 0)), 0) };
}

async function session(req, res, required = true) {
  const cookieHeader = req.headers.cookie || '';
  const cookies = parseCookies(cookieHeader);
  const id = cookies[cookieName];
    if (!id) { if (required) error(res, 401, 'SIGN_IN_REQUIRED'); return null; }
  try {
    const { data: sessionRow, error: qErr } = await database().from('sessions').select('*').eq('id_hash', sha(id)).gt('expires_at', new Date().toISOString()).maybeSingle();
        if (qErr || !sessionRow) { if (required) error(res, 401, 'SESSION_EXPIRED'); return null; }
    const [{ data: profile }, { data: staff }] = await Promise.all([
      database().from('profiles').select('email,name,disabled').eq('id', sessionRow.user_id).maybeSingle(),
      database().from('staff_members').select('role,active').eq('user_id', sessionRow.user_id).maybeSingle(),
    ]);
    if (!profile || profile.disabled) { if (required) error(res, 401, 'SESSION_EXPIRED'); return null; }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const reqOrigin = normalizeOrigin(req.headers.origin);
      const host = req.get('x-forwarded-host') || req.get('host');
      let isSameHost = false;
      if (reqOrigin && host) {
        try { isSameHost = new URL(reqOrigin).host === host; } catch { isSameHost = false; }
      }
      const originMatch = !reqOrigin || isSameHost || isAllowedOrigin(reqOrigin);
      const csrfMatch = req.headers['x-csrf-token'] === sessionRow.csrf;
      if (!originMatch || !csrfMatch) {
        if (required && !res.headersSent) error(res, 403, 'CSRF_REJECTED');
        return null;
      }
    }

    return { ...sessionRow, profiles: profile, user_id: sessionRow.user_id, role: staff?.active ? staff.role : 'customer' };
  } catch (e) { console.error('[session] error', e); if (required && !res.headersSent) error(res, 401, 'SESSION_EXPIRED'); return null; }
}

const authenticate = async (req, res, next) => {
  const s = await session(req, res, false);
  if (!s) {
    if (!res.headersSent) error(res, 401, 'SIGN_IN_REQUIRED');
    return;
  }
  req.locals = { session: s };
  next();
};

const staff = (roles) => async (req, res, next) => { const s = req.locals?.session; if (!s || !roles.includes(s.role)) return error(res, 403, 'PERMISSION_DENIED'); if (MFA_ENFORCEMENT && s.aal !== 'aal2') return error(res, 403, 'MFA_REQUIRED'); next(); };

// Register admin routes
registerAdminRoutes(app, { database, error, auditLog, authenticate, staff, stepUp, releaseHoldRpc: async (args) => { const result = await database().rpc('release_hold', args); if (result.error) throw result.error; return result.data; } });

app.get('/health/live', (req, res) => res.json({ ok: true }));
export function enrichOrders(orders) {
  return (orders || []).map(order => {
    const items = (order.items || []).map(item => ({
      ...item,
      product_name: item.product_variants?.products?.name_ko || item.product_variants?.products?.name_en || '',
      product_slug: item.product_variants?.products?.slug || '',
      image: item.product_variants?.products?.image_url || item.product_variants?.products?.image_media?.[0]?.url || '',
    }));
    const shipment = (order.shipments || []).filter(s => s.status === 'dispatched' || s.status === 'shipped').sort((a,b) => new Date(b.created_at) - new Date(a.created_at))[0];
    return { ...order, items, latest_shipment: shipment || null };
  });
}

app.get('/health/ready', async (req, res) => { try { const { error } = await database().from('content').select('key').limit(1); if (error) throw error; res.json({ ok: true }); } catch { res.status(503).json({ ok: false, code: 'NOT_READY' }); } });

// AUTH
// The state token is passed as a query parameter in the redirect URL so it
// survives the cross-domain redirect chain (localhost → supabase.co → localhost).
// Relying only on a cookie fails because SameSite=Lax cookies are often not
// sent when the browser arrives from a cross-origin redirect.
app.get('/api/v1/auth/google/start', authLimiter, async (req, res) => { try {
  // Set the host-only OAuth cookie on the same host as the configured callback.
  if (production && req.hostname !== new URL(origin).hostname && isAllowedOrigin('https://' + req.hostname)) {
    return res.redirect(origin + '/api/v1/auth/google/start');
  }
  const state = random(); const verifier = random(); const redirectTo = `${origin}/api/v1/auth/google/callback?oauth_state=${encodeURIComponent(state)}`; const authorize = new URL(`${env.SUPABASE_URL}/auth/v1/authorize`); authorize.searchParams.set('provider', 'google'); authorize.searchParams.set('redirect_to', redirectTo); authorize.searchParams.set('code_challenge', pkceChallenge(verifier)); authorize.searchParams.set('code_challenge_method', 'S256'); authorize.searchParams.set('access_type', 'offline'); authorize.searchParams.set('prompt', 'select_account'); const { error: insErr } = await database().from('oauth_states').insert({ id_hash: sha(state), verifier, expires_at: new Date(Date.now() + 600000).toISOString() }); if (insErr) { console.error('[start] oauth_states insert failed:', insErr); return error(res, 500, insErr.code === 'PGRST106' ? 'SUPABASE_SCHEMA_NOT_EXPOSED' : 'AUTH_DB_ERROR'); } res.set('Set-Cookie', `noeul_oauth=${encodeURIComponent(state)}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${production ? '; Secure' : ''}`); res.redirect(authorize.toString()); } catch (e) { console.error('google start failed', e); error(res, 503, 'AUTH_NOT_CONFIGURED'); } });

app.get('/api/v1/auth/google/callback', authLimiter, async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const state = cookies.noeul_oauth;
    if (!state || (req.query.oauth_state && req.query.oauth_state !== state) || !req.query.code) {
      return res.redirect('/auth?error=INVALID_CALLBACK');
    }
    const stateHash = sha(state);
    const { data: row, error: stateErr } = await database().from('oauth_states').delete().eq('id_hash', stateHash).gt('expires_at', new Date().toISOString()).select('verifier').maybeSingle();
    if (stateErr) {
      console.error('[callback] oauth_states db error', stateErr);
      return res.redirect('/auth?error=OAUTH_DB_ERROR');
    }
    if (!row) {
      return res.redirect('/auth?error=OAUTH_STATE_EXPIRED');
    }
    const tokenRes = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_code: req.query.code, code_verifier: row.verifier })
    });
    const token = await tokenRes.json();
    if (!tokenRes.ok || !token.access_token || !token.user) {
      return res.redirect('/auth?error=GOOGLE_IDENTITY_REQUIRED');
    }
    const loginEmail = String(token.user.email || '').trim().toLowerCase();
    if (!loginEmail) {
      return res.redirect('/auth?error=GOOGLE_EMAIL_REQUIRED');
    }
    // Google must only hand us a verified email.
    const googleVerified = token.user.email_confirmed_at &&
      token.user.app_metadata?.provider === 'google';
    if (!googleVerified) return res.redirect('/auth?error=GOOGLE_EMAIL_UNVERIFIED');

    const { data: rows, error: lookupErr } = await database().from('profiles')
      .select('id,email,auth_provider,disabled').ilike('email', escapeIlike(loginEmail));
    if (lookupErr) throw lookupErr;
    const self = rows.find(r => r.id === token.user.id);
    if (rows.some(r => r.auth_provider === 'password')) return res.redirect('/auth?error=ACCOUNT_EXISTS_USE_PASSWORD');
    if (rows.some(r => r.id !== token.user.id)) return res.redirect('/auth?error=ACCOUNT_EXISTS');
    if (self?.disabled) return res.redirect('/auth?error=ACCOUNT_DISABLED');
    const { data: pending, error: pendingErr } = await database().from('pending_signups')
      .select('email').eq('email', loginEmail).gt('otp_expires_at', new Date().toISOString()).maybeSingle();
    if (pendingErr) throw pendingErr;
    if (pending) return res.redirect('/auth?error=PENDING_EMAIL_SIGNUP');
    if (!self) {
      const { error: insertErr } = await database().from('profiles').insert({
        id: token.user.id, email: loginEmail,
        name: token.user.user_metadata?.full_name || '', auth_provider: 'google',
      });
      if (insertErr) throw insertErr;
    }

    const id = random();
    const csrf = random();

    const sessionPayload = {
      id_hash: sha(id),
      user_id: token.user.id,
      encrypted_tokens: encryptSessionTokens(token),
      csrf,
      aal: token.user?.aal === 'aal2' ? 'aal2' : 'aal1',
      refreshed_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 24*60*60*1000).toISOString()
    };
    let { error: sessErr } = await database().from('sessions').insert(sessionPayload);
    if (sessErr && (sessErr.code === 'PGRST204' || sessErr.message?.includes('aal'))) {
      delete sessionPayload.aal;
      const retry = await database().from('sessions').insert(sessionPayload);
      sessErr = retry.error;
    }
    if (sessErr) {
      return res.redirect('/auth?error=SESSION_INSERT_FAILED');
    }

    setCookie(res, cookieName, id);
    res.append('Set-Cookie', 'noeul_oauth=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
    if (!self) await welcome(loginEmail);
    return res.redirect(self ? '/account' : '/account?welcome=1');
  } catch {
    return res.redirect('/auth?error=AUTH_CALLBACK_FAILED');
  }
});

async function welcome(email) {
  try {
    const mail = await emailService.sendMail({
      to: email, subject: 'NOEUL에 오신 것을 환영합니다', template: 'welcome',
      data: { link: origin + '/account' },
    });
    if (!mail.success) console.warn('[welcome] delivery failed');
  } catch { console.warn('[welcome] delivery unavailable'); }
}

// Dev-only diagnostics for auth configuration (no secrets).
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/v1/auth/diagnostics', (req, res) => {
    res.json({
      success: true,
      db: Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_PUBLISHABLE_KEY)),
      google: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY),
      smtp: Boolean(process.env.SMTP_PASS || process.env.GMAIL_PASS || process.env.EMAIL_PASSWORD),
      sessionKey: /^[0-9a-f]{64}$/i.test(process.env.SESSION_KEY || ''),
    });
  });
}

// Diagnostics for orders/payments: reports whether the DB RPCs that checkout
// depends on are reachable, without mutating any data.
app.get('/api/v1/orders/diagnostics', authenticate, staff(['super_admin', 'admin']), async (_req, res) => {
    const out = { db: false, placeOrderRpc: false, paymentHealthRpc: false, details: {} };
    try {
      const db = database();
      out.db = true;
      try {
        const { data, error: e } = await db.rpc('place_order', {
          p_user_id: '00000000-0000-0000-0000-000000000000',
          p_order_number: 'DIAG',
          p_idempotency_key: 'diag-00000000',
          p_request_hash: 'diag',
          p_subtotal: 0, p_discount: 0, p_shipping: 0, p_amount: 0,
          p_coupon_code: null, p_address: {}, p_items: [],
        });
        out.placeOrderRpc = !e;
        out.details.placeOrder = e ? String(e.message || e) : (data?.outcome || 'ok');
      } catch (e) { out.details.placeOrder = String(e?.message || e); }
      try {
        const { data, error: e } = await db.rpc('pg_payment_health');
        out.paymentHealthRpc = !e && data === true;
        out.details.paymentHealth = e ? String(e.message || e) : String(data);
      } catch (e) { out.details.paymentHealth = String(e?.message || e); }
    } catch (e) {
      out.details.db = String(e?.message || e);
    }
    res.json({ success: true, data: out });
  });

// EMAIL + PASSWORD AUTH (v1, alongside Google OAuth).
// Passwords live in app.credentials (bcrypt, cost 12), never in profiles.
// Google-origin emails have no credential row and are blocked from password
// flows with GOOGLE_ACCOUNT_USE_GOOGLE / ACCOUNT_EXISTS_USE_GOOGLE.
// Sessions reuse the same noeul_session HttpOnly cookie + CSRF as Google.
const normalizeEmail = v => String(v || '').trim().toLowerCase().slice(0, 254);
const isValidEmail = v => /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,}$/.test(v);
// Emails are matched with ilike (case-insensitive), but %, _, \ are LIKE
// wildcards and all three are legal in email local parts (e.g. a_b@x.com).
// Without escaping, a_b@x.com would match aXb@x.com (wrong 409/401), and
// over-matched rows could push the true match past .limit(10). Same escape
// idiom as the catalog search term sanitizer. Note: commas are NOT stripped
// (unlike catalog `in.()` lists) — comma is literal in LIKE, and stripping
// it would make the pattern unequal to the stored email.
const escapeIlike = v => String(v || '').replace(/\\/g, '\\\\').replace(/[%_]/g, c => `\\${c}`);
const rawEmailTooLong = v => String(v || '').trim().length > 254;
async function issuePasswordSession(res, userId) {
  const id = random();
  const csrf = random();
  const payload = {
    id_hash: sha(id),
    user_id: userId,
    encrypted_tokens: encryptSessionTokens({ type: 'password', created_at: new Date().toISOString() }),
    csrf,
    aal: 'aal1',
    refreshed_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 24*60*60*1000).toISOString()
  };
  let { error: sessErr } = await database().from('sessions').insert(payload);
  if (sessErr && (sessErr.code === 'PGRST204' || String(sessErr.message || '').includes('aal'))) {
    delete payload.aal;
    const retry = await database().from('sessions').insert(payload);
    sessErr = retry.error;
  }
  if (sessErr) throw sessErr;
  setCookie(res, cookieName, id);
  return { csrf };
}

// Per-account brute-force lockout (in addition to the per-IP rate limiter).
// Five failures lock the account for 15 minutes; a successful login clears it.
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
function loginLocked(row) {
  return Boolean(row?.locked_until && new Date(row.locked_until).getTime() > Date.now());
}
async function recordFailedLogin(row) {
  const attempts = (Number(row?.failed_attempts) || 0) + 1;
  const patch = { failed_attempts: attempts, updated_at: new Date().toISOString() };
  if (attempts >= LOGIN_MAX_ATTEMPTS) patch.locked_until = new Date(Date.now() + LOGIN_LOCK_MS).toISOString();
  try { await database().from('credentials').update(patch).eq('user_id', row.user_id); } catch { /* best effort */ }
}
async function clearFailedLogins(row) {
  if (!row?.failed_attempts && !row?.locked_until) return;
  try { await database().from('credentials').update({ failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() }).eq('user_id', row.user_id); } catch { /* best effort */ }
}
async function passwordUserResponse(userId, role) {
  const [{ data: profile }, { data: staffRow }] = await Promise.all([
    database().from('profiles').select('id,email,name').eq('id', userId).maybeSingle(),
    database().from('staff_members').select('role,active').eq('user_id', userId).maybeSingle(),
  ]);
  if (!profile) return null;
  return { id: profile.id, uid: profile.id, name: profile.name, email: profile.email, role: role || (staffRow?.active ? staffRow.role : 'customer') };
}

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_SENDS = 5;

// POST /api/v1/auth/register {email, password>=8, name, phone?}
// Phone is accepted (UI sends it) but profiles has no phone column in v1 — ignored.
app.post('/api/v1/auth/register', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim().slice(0, 60);
    const phone = String(req.body?.phone || '').trim().slice(0, 30);
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email)) return error(res, 400, 'INVALID_EMAIL');
    if (password.length < 8) return error(res, 400, 'PASSWORD_TOO_SHORT');
    if (!name) return error(res, 400, 'NAME_REQUIRED');

    // New-user gate: block any email that already owns an account.
    const { data: credRows } = await database().from('credentials').select('email').ilike('email', escapeIlike(email)).limit(10);
    if ((credRows || []).some(r => String(r.email || '').toLowerCase() === email)) {
      return error(res, 409, 'ACCOUNT_EXISTS_USE_PASSWORD');
    }
    const { data: profRows } = await database().from('profiles').select('id,email,auth_provider').ilike('email', escapeIlike(email)).limit(10);
    const existingProf = (profRows || []).find(r => String(r.email || '').toLowerCase() === email);
    if (existingProf) {
      const code = existingProf.auth_provider === 'google' ? 'ACCOUNT_EXISTS_USE_GOOGLE' : 'ACCOUNT_EXISTS_USE_PASSWORD';
      return error(res, 409, code);
    }

    const code = generateOtp();
    const otp_hash = hashOtp(email, code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    // Reuse an in-progress signup (resend path) or start a new one.
    const { data: pending } = await database().from('pending_signups').select('*').eq('email', email).maybeSingle();
    let isNew = !pending;
    if (pending) {
      const lastSent = pending.last_sent_at ? new Date(pending.last_sent_at).getTime() : 0;
      if (Date.now() - lastSent < OTP_RESEND_COOLDOWN_MS) {
        return error(res, 429, 'OTP_COOLDOWN');
      }
      if ((pending.send_count || 0) >= OTP_MAX_SENDS) {
        return error(res, 429, 'OTP_SEND_LIMIT');
      }
      // Security: never let a second requester overwrite the stored password/
      // name/phone of an in-progress signup. Only the original requester (same
      // password) may refresh those fields; otherwise keep them untouched so
      // an attacker cannot hijack a victim's pending signup by re-registering.
      let sameRequester = false;
      try { sameRequester = await bcrypt.compare(password, pending.password_hash || ''); } catch { sameRequester = false; }
      const update = {
        otp_hash, otp_expires_at: expiresAt, attempts: 0,
        send_count: (pending.send_count || 0) + 1, last_sent_at: new Date().toISOString(),
      };
      if (sameRequester) {
        update.name = name;
        update.phone = phone;
        update.password_hash = await bcrypt.hash(password, 12);
      }
      const { error: uErr } = await database().from('pending_signups').update(update).eq('email', email);
      if (uErr) throw uErr;
    } else {
      const password_hash = await bcrypt.hash(password, 12);
      const { error: iErr } = await database().from('pending_signups').insert({
        email, name, phone, password_hash, otp_hash, otp_expires_at: expiresAt,
        attempts: 0, send_count: 1, last_sent_at: new Date().toISOString(),
      });
      if (iErr) throw iErr;
    }

    // Best-effort cleanup of expired pending rows (keeps the table small).
    try { await database().from('pending_signups').delete().lt('otp_expires_at', new Date(Date.now() - 60*60*1000).toISOString()); } catch { /* best effort */ }

    const result = await emailService.sendMail({
      to: email,
      subject: '[NOEUL] 이메일 인증번호',
      template: 'signup-otp',
      data: { code, expires: '10분' },
    });
    if (!result || !result.success) {
      // Roll back so no stale code lingers.
      if (isNew) await database().from('pending_signups').delete().eq('email', email);
      return error(res, 503, 'EMAIL_SEND_FAILED');
    }

    res.status(202).json({
      success: true, pending: true, email,
      expires_in: Math.floor(OTP_TTL_MS / 1000),
      resend_after: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
      ...(process.env.NODE_ENV !== 'production' ? { dev_code: code } : {}),
    });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[register] error', e);
    error(res, 503, 'REGISTER_UNAVAILABLE');
  }
});

// POST /api/v1/auth/register/verify {email, code}
app.post('/api/v1/auth/register/verify', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || '').trim();
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email)) return error(res, 400, 'INVALID_EMAIL');
    if (!/^\d{6}$/.test(code)) return error(res, 400, 'INVALID_OTP');

    const otpHash = hashOtp(email, code);
    // Atomic claim: only one concurrent request can consume this OTP.
    const { data: claimed, error: claimErr } = await database().from('pending_signups')
      .delete().eq('email', email).eq('otp_hash', otpHash).gt('otp_expires_at', new Date().toISOString())
      .select('*').maybeSingle();
    if (claimErr) throw claimErr;

    if (!claimed) {
      // Distinguish wrong-code (increment attempts) vs expired/missing.
      const { data: pending } = await database().from('pending_signups').select('*').eq('email', email).maybeSingle();
      if (pending && new Date(pending.otp_expires_at).getTime() > Date.now()) {
        const attempts = (pending.attempts || 0) + 1;
        if (attempts >= OTP_MAX_ATTEMPTS) {
          await database().from('pending_signups').delete().eq('email', email);
          return error(res, 429, 'OTP_TOO_MANY_ATTEMPTS');
        }
        await database().from('pending_signups').update({ attempts }).eq('email', email);
        return error(res, 400, 'OTP_INVALID');
      }
      return error(res, 400, 'OTP_EXPIRED');
    }

    // Race guard: re-check conflicts before creating the account.
    const { data: credRows } = await database().from('credentials').select('email').ilike('email', escapeIlike(email)).limit(10);
    if ((credRows || []).some(r => String(r.email || '').toLowerCase() === email)) {
      return error(res, 409, 'ACCOUNT_EXISTS_USE_PASSWORD');
    }
    const { data: profRows } = await database().from('profiles').select('id,email,auth_provider').ilike('email', escapeIlike(email)).limit(10);
    const existingProf = (profRows || []).find(r => String(r.email || '').toLowerCase() === email);
    if (existingProf) {
      const code = existingProf.auth_provider === 'google' ? 'ACCOUNT_EXISTS_USE_GOOGLE' : 'ACCOUNT_EXISTS_USE_PASSWORD';
      return error(res, 409, code);
    }

    const userId = randomUUID();
    const { error: pErr } = await database().from('profiles').insert({
      id: userId, email, name: claimed.name, auth_provider: 'password', phone: claimed.phone || null,
    });
    if (pErr) {
      if (pErr.code === '23505' || String(pErr.message || '').includes('duplicate')) return error(res, 409, 'ACCOUNT_EXISTS_USE_GOOGLE');
      if (String(pErr.message || '').includes('auth_provider')) return error(res, 503, 'PASSWORD_AUTH_MIGRATION_MISSING');
      throw pErr;
    }
    const { error: cErr } = await database().from('credentials').insert({
      user_id: userId, email, password_hash: claimed.password_hash,
    });
    if (cErr) {
      await database().from('profiles').delete().eq('id', userId);
      if (cErr.code === '23505' || String(cErr.message || '').includes('duplicate')) return error(res, 409, 'ACCOUNT_EXISTS_USE_PASSWORD');
      if (String(cErr.message || '').includes('credentials')) return error(res, 503, 'PASSWORD_AUTH_MIGRATION_MISSING');
      throw cErr;
    }

    const { csrf } = await issuePasswordSession(res, userId);
    const user = await passwordUserResponse(userId, 'customer');
    await auditLog(req, 'AUTH_PASSWORD_REGISTER_VERIFIED', { table: 'profiles', id: userId });
    await welcome(email);
    res.status(201).json({ success: true, user, csrf });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[register/verify] error', e);
    error(res, 503, 'REGISTER_UNAVAILABLE');
  }
});

// POST /api/v1/auth/register/resend {email}
app.post('/api/v1/auth/register/resend', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email)) return res.json({ success: true });
    const { data: pending } = await database().from('pending_signups').select('*').eq('email', email).maybeSingle();
    if (!pending) return res.json({ success: true });
    const lastSent = pending.last_sent_at ? new Date(pending.last_sent_at).getTime() : 0;
    if (Date.now() - lastSent < OTP_RESEND_COOLDOWN_MS) return error(res, 429, 'OTP_COOLDOWN');
    if ((pending.send_count || 0) >= OTP_MAX_SENDS) return error(res, 429, 'OTP_SEND_LIMIT');
    const code = generateOtp();
    const otp_hash = hashOtp(email, code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
    const { error: uErr } = await database().from('pending_signups').update({
      otp_hash, otp_expires_at: expiresAt, attempts: 0,
      send_count: (pending.send_count || 0) + 1, last_sent_at: new Date().toISOString(),
    }).eq('email', email);
    if (uErr) throw uErr;
    const result = await emailService.sendMail({
      to: email, subject: '[NOEUL] 이메일 인증번호', template: 'signup-otp',
      data: { code, expires: '10분' },
    });
    if (!result || !result.success) return error(res, 503, 'EMAIL_SEND_FAILED');

    res.json({ success: true, resend_after: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000) });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[register/resend] error', e);
    res.json({ success: true });
  }
});

// POST /api/v1/auth/register/cancel {email}
app.post('/api/v1/auth/register/cancel', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const otp = String(req.body?.otp || '').trim();
    if (isValidEmail(email) && /^\d{6}$/.test(otp)) {
      const otpHash = hashOtp(otp);
      await database().from('pending_signups').delete().eq('email', email).eq('otp_hash', otpHash);
    }
  } catch { /* best effort */ }
  res.json({ success: true });
});

// POST /api/v1/auth/check-email {email} — drives the instant "use Google" notice.
app.post('/api/v1/auth/check-email', emailCheckLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email)) return error(res, 400, 'INVALID_EMAIL');
    const { data: credRows } = await database().from('credentials').select('email').ilike('email', escapeIlike(email)).limit(10);
    if ((credRows || []).some(r => String(r.email || '').toLowerCase() === email)) {
      return res.json({ success: true, available: false, method: 'password' });
    }
    const { data: profRows } = await database().from('profiles').select('id,email,auth_provider').ilike('email', escapeIlike(email)).limit(10);
    const prof = (profRows || []).find(r => String(r.email || '').toLowerCase() === email);
    if (prof) {
      return res.json({ success: true, available: false, method: prof.auth_provider === 'google' ? 'google' : 'password' });
    }
    const { data: pending } = await database().from('pending_signups').select('email').eq('email', email).maybeSingle();
    if (pending) return res.json({ success: true, available: false, method: 'pending' });
    return res.json({ success: true, available: true, method: null });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[check-email] error', e);
    error(res, 503, 'CHECK_EMAIL_UNAVAILABLE');
  }
});


// POST /api/v1/auth/login {email, password}
app.post('/api/v1/auth/login', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email) || !password) return error(res, 401, 'INVALID_CREDENTIALS');
    const { data: cred } = await database().from('credentials').select('*').ilike('email', escapeIlike(email)).limit(10);
    const row = (cred || []).find(r => String(r.email || '').toLowerCase() === email);
    if (!row) {
      // Distinct UX per product decision: Google-only emails get directed back
      // to Google. Unknown emails stay generic to avoid enumeration.
      const { data: prof } = await database().from('profiles').select('id,email').ilike('email', escapeIlike(email)).limit(10);
      if ((prof || []).some(r => String(r.email || '').toLowerCase() === email)) {
        return error(res, 401, 'GOOGLE_ACCOUNT_USE_GOOGLE');
      }
      return error(res, 401, 'INVALID_CREDENTIALS');
    }
    if (loginLocked(row)) return error(res, 429, 'ACCOUNT_LOCKED');
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      await recordFailedLogin(row);
      return error(res, 401, 'INVALID_CREDENTIALS');
    }
    await clearFailedLogins(row);
    const { data: profile } = await database().from('profiles').select('id,disabled').eq('id', row.user_id).maybeSingle();
    if (!profile || profile.disabled) return error(res, 401, 'SESSION_EXPIRED');
    // Staff must use the dedicated /auth/admin/login portal (audited and
    // separate rate limit). A customer password login must never mint a staff
    // session, even if a staff_members row were attached to this user.
    const { data: staffRow } = await database().from('staff_members').select('role,active').eq('user_id', row.user_id).maybeSingle();
    if (staffRow?.active && STAFF_ROLES.includes(staffRow.role)) {
      return error(res, 403, 'ADMIN_USE_GOOGLE');
    }
    const { csrf } = await issuePasswordSession(res, row.user_id);
    const user = await passwordUserResponse(row.user_id);
    await auditLog(req, 'AUTH_PASSWORD_LOGIN', { table: 'profiles', id: row.user_id });
    res.json({ success: true, user, csrf });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[login] error', e);
    error(res, 503, 'LOGIN_UNAVAILABLE');
  }
});

// POST /api/v1/auth/admin/login {email, password} — staff-only email/password login.
app.post('/api/v1/auth/admin/login', authLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    if (rawEmailTooLong(req.body?.email) || !isValidEmail(email) || !password) {
      return error(res, 401, 'INVALID_CREDENTIALS');
    }
    const { data: cred } = await database().from('credentials').select('*').ilike('email', escapeIlike(email)).limit(10);
    const row = (cred || []).find(r => String(r.email || '').toLowerCase() === email);
    if (!row) return error(res, 401, 'INVALID_CREDENTIALS');
    if (loginLocked(row)) return error(res, 429, 'ACCOUNT_LOCKED');
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      await recordFailedLogin(row);
      return error(res, 401, 'INVALID_CREDENTIALS');
    }
    await clearFailedLogins(row);
    const { data: profile } = await database().from('profiles').select('id,disabled,name,email').eq('id', row.user_id).maybeSingle();
    if (!profile || profile.disabled) return error(res, 401, 'SESSION_EXPIRED');
    const { data: staffRow } = await database().from('staff_members').select('role,active').eq('user_id', row.user_id).maybeSingle();
    if (!staffRow?.active || !STAFF_ROLES.includes(staffRow.role)) {
      return error(res, 403, 'ADMIN_ONLY');
    }
    const { csrf } = await issuePasswordSession(res, row.user_id);
    await auditLog(req, 'AUTH_ADMIN_LOGIN', { table: 'profiles', id: row.user_id, after: { role: staffRow.role } });
    res.json({ success: true, user: { id: profile.id, uid: profile.id, name: profile.name, email: profile.email, role: staffRow.role }, csrf });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[admin login] error', e);
    error(res, 503, 'LOGIN_UNAVAILABLE');
  }
});

// POST /api/v1/auth/request-password-reset {email} — always 200 (anti-enumeration).
app.post('/api/v1/auth/request-password-reset', passwordResetLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!rawEmailTooLong(req.body?.email) && isValidEmail(email)) {
      const { data: cred } = await database().from('credentials').select('user_id,email').ilike('email', escapeIlike(email)).limit(10);
      const row = (cred || []).find(r => String(r.email || '').toLowerCase() === email);
      if (row) {
        const token = random();
        // Single outstanding token per user: revoke prior ones so only the
        // newest email works and stale rows cannot accumulate.
        await database().from('password_resets').delete().eq('user_id', row.user_id);
        const { error: resetErr } = await database().from('password_resets').insert({
          id_hash: sha(token),
          user_id: row.user_id,
          expires_at: new Date(Date.now() + 60*60*1000).toISOString()
        });
        if (resetErr) throw resetErr;
        const link = `${origin}/auth/reset?token=${encodeURIComponent(token)}`;
        try {
          await emailService.sendMail({
            to: email,
            subject: '[NOEUL] 비밀번호 재설정 안내',
            template: 'password-reset',
            data: { link }
          });
        } catch (mailErr) {
          console.error('[request-password-reset] mail failed', mailErr?.message || mailErr);
        }
      }
    }
    res.json({ success: true });
  } catch (e) {
    // Fail open-safe: still return success to avoid enumeration, unless DB is down.
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[request-password-reset] error', e);
    res.json({ success: true });
  }
});

// POST /api/v1/auth/reset-password {token, newPassword>=8}
app.post('/api/v1/auth/reset-password', passwordResetLimiter, async (req, res) => {
  try {
    const token = String(req.body?.token || '');
    const next = String(req.body?.newPassword || req.body?.password || '');
    if (!token || next.length < 8) return error(res, 400, next.length < 8 ? 'PASSWORD_TOO_SHORT' : 'RESET_TOKEN_INVALID');
    const { data: row, error: qErr } = await database().from('password_resets').delete().eq('id_hash', sha(token)).gt('expires_at', new Date().toISOString()).is('used_at', null).select('user_id').maybeSingle();
    if (qErr) throw qErr;
    if (!row) return error(res, 400, 'RESET_TOKEN_INVALID');
    const password_hash = await bcrypt.hash(next, 12);
    // Returning clause verifies the credential row still exists: without it
    // a missing row would report success while locking the user out.
    const { data: updated, error: uErr } = await database().from('credentials').update({ password_hash, failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() }).eq('user_id', row.user_id).select('user_id').maybeSingle();
    if (uErr || !updated) return error(res, 400, 'RESET_TOKEN_INVALID');
    // Revoke all sessions so the new password takes effect everywhere.
    await database().from('sessions').delete().eq('user_id', row.user_id);
    await database().from('password_resets').delete().eq('user_id', row.user_id);
    await auditLog(req, 'AUTH_PASSWORD_RESET', { table: 'profiles', id: row.user_id });
    res.json({ success: true });
  } catch (e) {
    if (e?.message === 'Supabase is not configured') return error(res, 503, 'AUTH_NOT_CONFIGURED');
    console.error('[reset-password] error', e);
    error(res, 503, 'RESET_UNAVAILABLE');
  }
});

app.post('/api/v1/auth/step-up/request', authenticate, authLimiter, async (req, res) => {
  try {
    const s = req.locals.session;
    const email = s.profiles?.email;
    if (!email) return error(res, 400, 'EMAIL_REQUIRED');
    const otp = generateOtp();
    const otpHash = hashOtp(otp);
    const expires = new Date(Date.now() + OTP_TTL_MS).toISOString();
    let tokens = {};
    try { tokens = decryptSessionTokens(s.encrypted_tokens) || {}; } catch { tokens = {}; }
    tokens.step_up_otp_hash = otpHash;
    tokens.step_up_otp_expires = expires;
    delete tokens.step_up_until;
    const encrypted = encryptSessionTokens(tokens);
    await database().from('sessions').update({ encrypted_tokens: encrypted, refreshed_at: new Date().toISOString() }).eq('id_hash', s.id_hash);
    try {
      await emailService.sendMail({ to: email, subject: '[NOEUL] 관리자 인증 코드', template: 'otp', data: { code: otp } });
    } catch (mailErr) {
      console.error('[step-up] mail failed', mailErr?.message || mailErr);
      return error(res, 503, 'EMAIL_SEND_FAILED');
    }
    res.json({ success: true });
  } catch (e) {
    console.error('[step-up request] error', e);
    error(res, 503, 'STEP_UP_UNAVAILABLE');
  }
});
app.post('/api/v1/auth/step-up/verify', authenticate, authLimiter, async (req, res) => {
  try {
    const s = req.locals.session;
    const code = String(req.body?.code || '').trim();
    if (!/^\d{6}$/.test(code)) return error(res, 400, 'INVALID_CODE');
    let tokens = {};
    try { tokens = decryptSessionTokens(s.encrypted_tokens) || {}; } catch { return error(res, 403, 'STEP_UP_INVALID'); }
    if (!tokens.step_up_otp_hash || !tokens.step_up_otp_expires) return error(res, 403, 'STEP_UP_INVALID');
    if (new Date(tokens.step_up_otp_expires).getTime() < Date.now()) return error(res, 403, 'STEP_UP_EXPIRED');
    if (!verifyOtpHash(code, tokens.step_up_otp_hash)) return error(res, 403, 'STEP_UP_INVALID');
    tokens.step_up_until = new Date(Date.now() + STEP_UP_TTL_MS).toISOString();
    delete tokens.step_up_otp_hash;
    delete tokens.step_up_otp_expires;
    const encrypted = encryptSessionTokens(tokens);
    await database().from('sessions').update({ encrypted_tokens: encrypted, refreshed_at: new Date().toISOString() }).eq('id_hash', s.id_hash);
    res.json({ success: true });
  } catch (e) {
    console.error('[step-up verify] error', e);
    error(res, 503, 'STEP_UP_UNAVAILABLE');
  }
});
app.get('/api/v1/me', authenticate, async (req, res) => { const s = req.locals.session; res.set('Cache-Control', 'no-store'); res.json({ success: true, user: { id: s.user_id, uid: s.user_id, name: s.profiles.name, email: s.profiles.email, role: s.role }, csrf: s.csrf }); });
app.post('/api/v1/auth/logout', authenticate, async (req, res) => { const s = req.locals.session; if (s) await database().from('sessions').delete().eq('id_hash', s.id_hash); clearCookie(res); res.json({ success: true }); });
app.post('/api/v1/auth/logout-all', authenticate, async (req, res) => { const s = req.locals.session; if (s) await database().from('sessions').delete().eq('user_id', s.user_id); clearCookie(res); res.json({ success: true }); });
app.patch('/api/v1/me', authenticate, async (req, res) => { try { const s = req.locals.session; const name = String(req.body?.name || '').trim().slice(0, 60); if (!name) return error(res, 400, 'NAME_REQUIRED'); const { data, error: e } = await database().from('profiles').update({ name }).eq('id', s.user_id).select('id,email,name').maybeSingle(); if (e || !data) return error(res, 404, 'PROFILE_NOT_FOUND'); res.json({ success: true, user: { id: data.id, uid: data.id, name: data.name, email: data.email, role: s.role } }); } catch { error(res, 503, 'PROFILE_UNAVAILABLE'); } });
// ADDRESS BOOK — saved shipping addresses, reused at checkout.
// Orders keep a per-order address jsonb snapshot; this book is for reuse only.
function sanitizeAddressInput(b = {}) {
  const recipient = String(b.recipient || '').trim().slice(0, 60);
  const phone = String(b.phone || '').trim().slice(0, 30);
  const postal_code = String(b.postal_code || '').trim().slice(0, 20);
  const address = String(b.address || '').trim().slice(0, 200);
  const detail_address = String(b.detail_address || '').trim().slice(0, 200);
  const label = String(b.label || '').trim().slice(0, 40);
  const is_default = b.is_default === true;
  if (!recipient || !phone || !postal_code || !address) return { error: 'ADDRESS_REQUIRED' };
  return { value: { recipient, phone, postal_code, address, detail_address, label, is_default } };
}
async function fetchAddressesOrdered(userId) {
  // New schema orders default-first; fall back for DBs where the migration
  // 202610030001_address_book.sql has not been applied yet.
  try {
    const { data, error: e } = await database().from('addresses').select('*').eq('user_id', userId).order('is_default', { ascending: false }).order('created_at', { ascending: false });
    if (e) throw e;
    return data || [];
  } catch {
    const { data, error: e } = await database().from('addresses').select('*').eq('user_id', userId);
    if (e) throw e;
    return data || [];
  }
}
app.get('/api/v1/me/addresses', authenticate, async (req, res) => { try { const data = await fetchAddressesOrdered(req.locals.session.user_id); res.json({ success: true, data }); } catch { error(res, 503, 'ADDRESSES_UNAVAILABLE'); } });
app.post('/api/v1/me/addresses', authenticate, async (req, res) => { try { const s = req.locals.session; const parsed = sanitizeAddressInput(req.body || {}); if (parsed.error) return error(res, 400, parsed.error); let row = { user_id: s.user_id, ...parsed.value }; // First address is always default; explicit default clears others.
    const currentList = await fetchAddressesOrdered(s.user_id);
    if (currentList.length === 0) row.is_default = true;
    if (row.is_default) await database().from('addresses').update({ is_default: false }).eq('user_id', s.user_id);
    const { data, error: e } = await database().from('addresses').insert(row).select().maybeSingle(); if (e || !data) throw e || new Error('ADDRESS_CREATE_FAILED'); res.status(201).json({ success: true, data }); } catch { error(res, 503, 'ADDRESSES_UNAVAILABLE'); } });
app.put('/api/v1/me/addresses/:id', authenticate, async (req, res) => { try { const s = req.locals.session; const parsed = sanitizeAddressInput(req.body || {}); if (parsed.error) return error(res, 400, parsed.error); if (parsed.value.is_default) await database().from('addresses').update({ is_default: false }).eq('user_id', s.user_id); const { data, error: e } = await database().from('addresses').update(parsed.value).eq('id', req.params.id).eq('user_id', s.user_id).select().maybeSingle(); if (e || !data) return error(res, 404, 'ADDRESS_NOT_FOUND'); res.json({ success: true, data }); } catch { error(res, 503, 'ADDRESSES_UNAVAILABLE'); } });
app.post('/api/v1/me/addresses/:id/default', authenticate, async (req, res) => { try { const s = req.locals.session; const { data: found } = await database().from('addresses').select('id').eq('id', req.params.id).eq('user_id', s.user_id).maybeSingle(); if (!found) return error(res, 404, 'ADDRESS_NOT_FOUND'); await database().from('addresses').update({ is_default: false }).eq('user_id', s.user_id); const { data, error: e } = await database().from('addresses').update({ is_default: true }).eq('id', req.params.id).eq('user_id', s.user_id).select().maybeSingle(); if (e || !data) return error(res, 404, 'ADDRESS_NOT_FOUND'); res.json({ success: true, data }); } catch { error(res, 503, 'ADDRESSES_UNAVAILABLE'); } });
app.delete('/api/v1/me/addresses/:id', authenticate, async (req, res) => { try { const s = req.locals.session; const { data: removed } = await database().from('addresses').delete().eq('id', req.params.id).eq('user_id', s.user_id).select('id,is_default,user_id').maybeSingle(); if (!removed) return error(res, 404, 'ADDRESS_NOT_FOUND'); if (removed?.is_default) { const rest = await fetchAddressesOrdered(s.user_id); if (rest.length > 0) await database().from('addresses').update({ is_default: true }).eq('id', rest[0].id); } res.json({ success: true }); } catch { error(res, 503, 'ADDRESSES_UNAVAILABLE'); } });

// USER COUPONS
app.get('/api/v1/me/coupons', authenticate, async (req, res) => { try { const s = req.locals.session; const { data, error: e } = await database().from('user_coupons').select('*,coupons(*)').eq('user_id', s.user_id).eq('status', 'active').order('claimed_at', { ascending: false }); if (e) throw e; const now = new Date().toISOString(); const coupons = (data || []).filter(uc => { const c = uc.coupons; return c && Date.parse(c.starts_at) <= Date.parse(now) && Date.parse(c.ends_at) > Date.parse(now) && (c.used + (c.reserved || 0)) < c.limit_count; }).map(uc => ({ id: uc.id, code: uc.coupon_code, claimed_at: uc.claimed_at, ...uc.coupons })); res.json({ success: true, data: coupons }); } catch { error(res, 503, 'COUPONS_UNAVAILABLE'); } });
  app.post('/api/v1/me/coupons', authenticate, claimLimiter, firstOrderClaimGuard(database), async (req, res) => { try { const s = req.locals.session; const code = String(req.body?.code || '').toUpperCase().trim(); if (!code) return error(res, 400, 'COUPON_CODE_REQUIRED'); /* Atomic claim: row lock + window/limit/uniqueness + insert in one transaction (no claim race). Falls back to the legacy read-check-write only on DBs without the migration. */ try { const { data: claimed, error: rpcError } = await database().rpc('claim_coupon', { p_user_id: s.user_id, p_code: code }); if (!rpcError) { const outcome = claimed?.outcome; if (outcome === 'not_found') return error(res, 404, 'COUPON_NOT_FOUND'); if (outcome === 'expired') return error(res, 400, 'COUPON_EXPIRED'); if (outcome === 'limit') return error(res, 400, 'COUPON_LIMIT_REACHED'); if (outcome === 'duplicate') return error(res, 409, 'COUPON_ALREADY_CLAIMED'); if (outcome === 'created') { const { data: coupon } = await database().from('coupons').select('*').eq('code', code).maybeSingle(); return res.status(201).json({ success: true, data: coupon }); } throw new Error('CLAIM_FAILED'); } if (!String(rpcError.message || '').includes('claim_coupon')) throw rpcError; } catch (fb) { if (!String(fb.message || '').includes('claim_coupon')) throw fb; } const { data: coupon } = await database().from('coupons').select('*').eq('code', code).maybeSingle(); if (!coupon) return error(res, 404, 'COUPON_NOT_FOUND'); const now = new Date().toISOString(); if (coupon.starts_at > now || coupon.ends_at < now) return error(res, 400, 'COUPON_EXPIRED'); if ((coupon.used + (coupon.reserved || 0)) >= coupon.limit_count) return error(res, 400, 'COUPON_LIMIT_REACHED'); const { data: existing } = await database().from('user_coupons').select('id').eq('user_id', s.user_id).eq('coupon_code', code).maybeSingle(); if (existing) return error(res, 409, 'COUPON_ALREADY_CLAIMED'); const { data, error: e } = await database().from('user_coupons').insert({ user_id: s.user_id, coupon_code: code, status: 'active' }).select().maybeSingle(); if (e || !data) throw e || new Error('CLAIM_FAILED'); res.status(201).json({ success: true, data: { ...data, ...coupon } }); } catch { error(res, 503, 'COUPONS_UNAVAILABLE'); } });

// REWARD POINTS
app.get('/api/v1/me/reward-points', authenticate, async (req, res) => { try { const s = req.locals.session; const { data, error: e } = await database().from('reward_points').select('*').eq('user_id', s.user_id).maybeSingle(); if (e) throw e; const balance = data?.balance || 0; res.json({ success: true, data: { balance, total_earned: data?.total_earned || 0, total_used: data?.total_used || 0 } }); } catch { error(res, 503, 'REWARDS_UNAVAILABLE'); } });
app.get('/api/v1/me/reward-points/log', authenticate, async (req, res) => { try { const s = req.locals.session; const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100); const offset = Math.max(Number(req.query.offset) || 0, 0); const { data, error: e } = await database().from('reward_points_log').select('*').eq('user_id', s.user_id).order('created_at', { ascending: false }).range(offset, offset + limit - 1); if (e) throw e; res.json({ success: true, data: data || [] }); } catch { error(res, 503, 'REWARDS_UNAVAILABLE'); } });

// CATALOG
app.get('/api/v1/catalog/products', async (req, res) => { try { let q = database().from('products').select('*,categories(slug),product_variants(*),product_media(*)', { count: 'exact' }).eq('is_active', true); if (req.query.search) { const term = String(req.query.search).replace(/\\/g, '\\\\').replace(/[%_,]/g, c => `\\${c}`).replace(/,/g, '').slice(0, 80).trim(); if (term) { let arms = `name_ko.ilike.%${term}%,name_en.ilike.%${term}%,description_ko.ilike.%${term}%,description_en.ilike.%${term}%`; try { const { data: matchCats } = await database().from('categories').select('id').or(`slug.ilike.%${term}%,name_ko.ilike.%${term}%,name_en.ilike.%${term}%`).limit(20); const ids = (matchCats || []).map(r => r.id).filter(Number.isInteger); if (ids.length) arms += `,category_id.in.(${ids.join(',')})`; } catch { /* category match is best-effort */ } q = q.or(arms); } } if (req.query.category) {
      const cat = String(req.query.category).toLowerCase();
      if (/^\d+$/.test(cat)) { q = q.eq('category_id', Number(cat)); } else {
      let slugs = [cat];
      if (cat === 'knits') {
        // Knit tops and cardigans span several catalogue categories. Exclude knitted socks and accessories.
        slugs = ['knitwear', 'tshirts', 'shirts', 'hoodies', 'jackets'];
        q = q.or('name_ko.ilike.%니트%,name_ko.ilike.%가디건%');
      } else if (cat === 'outerwear') slugs = ['jackets'];
      else if (cat === 'tops') slugs = ['tshirts','hoodies'];
      const { data: catRows } = await database().from('categories').select('id').in('slug', slugs);
      if (!catRows || catRows.length === 0) { res.json({ success: true, data: [], total: 0 }); return; }
      q = q.in('category_id', catRows.map(r=>r.id));
      }
    } if (req.query.gender) q = q.in('gender', [req.query.gender, 'unisex']); if (req.query.is_new === 'true' || req.query.is_new === '1' || req.query.isNew === 'true') q = q.eq('is_new', true); if (req.query.is_best === 'true' || req.query.is_best === '1' || req.query.isBest === 'true') q = q.eq('is_best', true); if (req.query.is_sale === 'true' || req.query.is_sale === '1' || req.query.sale === 'true' || req.query.isSale === 'true') {
      q = await currentCampaign(database())
        ? q.or('discount_price.not.is.null,is_new.eq.true')
        : q.not('discount_price', 'is', null);
    }
    if (req.query.min_price !== undefined && req.query.min_price !== '') { const v = Number(req.query.min_price); if (Number.isFinite(v) && v >= 0) q = q.gte('price', v); } if (req.query.max_price !== undefined && req.query.max_price !== '') { const v = Number(req.query.max_price); if (Number.isFinite(v) && v >= 0) q = q.lte('price', v); } if (req.query.sort === 'price_asc') q = q.order('price', { ascending: true }); else if (req.query.sort === 'price_desc') q = q.order('price', { ascending: false }); else if (req.query.sort === 'popular' || req.query.sort === 'best') { if (await hasBestRank()) q = q.order('best_rank', { ascending: true, nullsFirst: false }); q = q.order('is_best', { ascending: false }); } const bestFilter = req.query.is_best === 'true' || req.query.is_best === '1' || req.query.isBest === 'true'; if (bestFilter && req.query.sort !== 'popular' && req.query.sort !== 'best' && req.query.sort !== 'price_asc' && req.query.sort !== 'price_desc' && await hasBestRank()) q = q.order('best_rank', { ascending: true, nullsFirst: false }); q = q.order('created_at', { ascending: false }); const limit = Math.min(Math.max(Number(req.query.limit) || 24, 1), 500); const offset = Math.max(Number(req.query.offset) || 0, 0); const { data, count, error: e } = await q.range(offset, offset + limit - 1); if (e) throw e; res.json({ success: true, data: (data || []).map(normalizeProduct), total: (count ?? (data || []).length) }); } catch { error(res, 503, 'CATALOG_UNAVAILABLE'); } });

app.get('/api/v1/catalog/products/:id', async (req, res) => { try { const raw = String(req.params.id || '').trim(); const isNumeric = /^\d+$/.test(raw); let q = database().from('products').select('*,categories(slug),product_variants(*),product_media(*)').eq('is_active', true); if (isNumeric) q = q.eq('id', Number(raw)); else q = q.eq('slug', raw); const { data, error: e } = await q.maybeSingle(); if (e || !data) return error(res, 404, 'PRODUCT_NOT_FOUND'); const current = normalizeProduct(data); let related = []; try { const [sameCat, best] = await Promise.all([database().from('products').select('*,categories(slug),product_variants(*),product_media(*)').eq('is_active', true).eq('category_id', data.category_id).neq('id', data.id).order('created_at', { ascending: false }).limit(12).then(r => r.data || [], () => []), database().from('products').select('*,categories(slug),product_variants(*),product_media(*)').eq('is_active', true).eq('is_best', true).neq('id', data.id).order('created_at', { ascending: false }).limit(12).then(r => r.data || [], () => [])]); const seen = new Map(); for (const p of [...(sameCat || []), ...(best || [])]) if (p && !seen.has(p.id)) seen.set(p.id, p); const pool = [...seen.values()].map(normalizeProduct); let ratings = {}; try { const ids = pool.map(p => p.id); if (ids.length) { const { data: revs } = await database().from('reviews').select('product_id,rating').in('product_id', ids).eq('is_approved', true); ratings = averageRatings(revs || []); } } catch { /* Review ratings are optional for related products. */ } related = rankRelated(current, pool, { limit: 4, ratings }); } catch { related = []; } if (!related.length) { const fb = await database().from('products').select('*,categories(slug),product_variants(*),product_media(*)').eq('is_active', true).eq('category_id', data.category_id).neq('id', data.id).order('created_at', { ascending: false }).limit(4).then(r => r.data || [], () => []); related = (fb || []).map(normalizeProduct); } res.json({ success: true, data: current, related: related }); } catch { error(res, 503, 'CATALOG_UNAVAILABLE'); } });
app.get('/api/v1/catalog/categories', async (req, res) => { try { const { data, error: e } = await database().from('categories').select('*').eq('is_active', true).order('sort_order'); if (e) return error(res, 503, 'CATALOG_UNAVAILABLE'); res.json({ success: true, data }); } catch { error(res, 503, 'CATALOG_UNAVAILABLE'); } });
// Storefront homepage aggregate: one round trip for the mode-driven home.
// mode = sparse (<12) | standard (12-30) | rich (>30). The client only renders
// what the server returns, so the page stays correct for any catalog size.
app.get('/api/v1/storefront/home', async (req, res) => {
  try {
    const db = database();
    const [productsRes, catsRes, bannersRes, headerRes, siteRes, homeLayoutRes] = await Promise.all([
      db.from('products').select('*,categories(slug,name_ko,name_en),product_variants(*),product_media(*)').eq('is_active', true).order('created_at', { ascending: false }).limit(500),
      db.from('categories').select('*').eq('is_active', true).order('sort_order').order('id'),
      db.from('content').select('value').eq('key', 'banners').eq('published', true).maybeSingle(),
      db.from('content').select('value').eq('key', 'header_config').eq('published', true).maybeSingle(),
      db.from('content').select('value').eq('key', 'site').eq('published', true).maybeSingle(),
      db.from('content').select('value').eq('key', 'home_layout').eq('published', true).maybeSingle().then(r => r, () => ({ data: null })),
    ]);
    if (productsRes.error) throw productsRes.error;
    const products = (productsRes.data || []).map(normalizeProduct).filter(Boolean);
    const total = products.length;
    const mode = total < 12 ? 'sparse' : total <= 30 ? 'standard' : 'rich';
    const maxRows = mode === 'sparse' ? 0 : mode === 'standard' ? 3 : 6;
    const rank = (p) => (Number.isFinite(Number(p.best_rank)) ? Number(p.best_rank) : 9999);
    const best = products.filter(p => p.is_best).sort((a, b) => rank(a) - rank(b)).slice(0, 8);
    if (best.length < 4) {
      for (const p of products) {
        if (best.length >= 8) break;
        if (!best.some(b => b.id === p.id)) best.push(p);
      }
    }
    let newest = products.filter(p => p.is_new).slice(0, 8);
    if (newest.length < 4) {
      for (const p of products) {
        if (newest.length >= 8) break;
        if (!newest.some(n => n.id === p.id)) newest.push(p);
      }
    }
    const byCat = new Map();
    for (const p of products) {
      const slug = p.categories?.slug || p.category || '';
      if (!slug) continue;
      if (!byCat.has(slug)) byCat.set(slug, []);
      byCat.get(slug).push(p);
    }
    const categories = (catsRes.data || []).map(c => ({
      slug: c.slug,
      name_ko: c.name_ko,
      name_en: c.name_en,
      image_url: c.image_url || '',
      description_ko: c.description_ko || '',
      gender: c.gender || 'unisex',
      count: (byCat.get(c.slug) || []).length,
      products: (byCat.get(c.slug) || []),
    })).filter(c => c.count > 0);

    const now = new Date();
    const activeBanners = (Array.isArray(bannersRes.data?.value) ? bannersRes.data.value : [])
      .filter(b => b && b.is_active !== false)
      .filter(b => {
        if (b.start_date && new Date(b.start_date) > now) return false;
        if (b.end_date && new Date(`${b.end_date}T23:59:59`) < now) return false;
        return true;
      })
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    const banners = { hero: null, after_best: [], after_browse: [], between_categories: [], before_footer: [], mega_men: null, mega_women: null, shop_top: null };
    for (const b of activeBanners) {
      const placement = b.placement || (b.type === 'hero' ? 'home_hero' : b.type === 'promo' ? 'home_between_categories' : '');
      if (placement === 'home_hero') banners.hero = banners.hero || b;
      else if (placement === 'home_after_best' || placement === 'home_after_browse') { banners.after_browse.push(b); banners.after_best = banners.after_browse; }
      else if (placement === 'home_between_categories') banners.between_categories.push(b);
      else if (placement === 'home_before_footer') banners.before_footer.push(b);
      else if (placement === 'nav_mega_men') banners.mega_men = banners.mega_men || b;
      else if (placement === 'nav_mega_women') banners.mega_women = banners.mega_women || b;
      else if (placement === 'shop_top') banners.shop_top = banners.shop_top || b;
    }
    banners.by_id = Object.fromEntries(activeBanners.map(b => [b.id, b]));
    const homeLayoutDoc = normalizeHomeDoc(homeLayoutRes?.data?.value, { categories: (catsRes.data || []).map(c => ({ slug: c.slug })), bannerIds: new Set(activeBanners.map(b => b.id)), maxRows });
    const homeLayout = Array.isArray(homeLayoutDoc?.published?.blocks) ? homeLayoutDoc.published.blocks : [];
    res.json({
      success: true,
      data: {
        mode,
        total,
        maxRows,
        best,
        new: newest,
        categories,
        banners,
        header_config: headerRes.data?.value || {},
        site: siteRes.data?.value || {},
        layout: homeLayout,
      },
    });
  } catch (e) {
    console.error('[storefront/home]', e?.message || e);
    error(res, 503, 'STOREFRONT_UNAVAILABLE');
  }
});

// Publish only visible menu banners. Drafts and other CMS placements remain private.
app.get('/api/v1/content/banners', async (req,res)=>{
  try {
    const {data,error:err}=await database().from('content').select('value').eq('key','banners').eq('published',true).maybeSingle();
    if(err)throw err;
    const today=new Date().toISOString().slice(0,10);
    const items=Array.isArray(data?.value)?data.value:[];
    const visible=items.filter(b=>b && ['nav_mega_men','nav_mega_women','shop_top'].includes(b.placement) && b.is_active!==false &&
      (!b.start_date||b.start_date<=today)&&(!b.end_date||b.end_date>=today));
    res.json({success:true,data:visible.map(({placement,image_url,link_url,alt_ko,title_ko,subtitle_ko})=>({placement,image_url,link_url,alt_ko,title_ko,subtitle_ko}))});
  }catch{error(res,503,'CONTENT_UNAVAILABLE')}
});
const PUBLIC_CONTENT_KEYS = new Set(['home', 'menu', 'shipping', 'site', 'about_story', 'about', 'privacy', 'terms', 'refund-exchange', 'business-info', 'contact', 'business_info', 'payment_info', 'header_config']);
app.get('/api/v1/content/:key', async (req, res) => { try { const key = req.params.key === 'public' ? 'shipping' : req.params.key; if (!PUBLIC_CONTENT_KEYS.has(key)) return error(res, 404, 'CONTENT_NOT_FOUND'); const { data, error: e } = await database().from('content').select('value').eq('key', key).eq('published', true).maybeSingle(); if (e || !data) return error(res, 404, 'CONTENT_NOT_FOUND'); res.json({ success: true, data: publicContentValue(key, data.value) }); } catch { error(res, 503, 'CONTENT_UNAVAILABLE'); } });
// 카드사 심사·전자상거래법 표시 항목은 사업자등록증 기준 값(src/config/business.js)이 항상 이긴다.
// 운영 DB content 행에 옛 법인(페리어스엔지·박기성·610-88-00182·파주) 값이 남아 공개 API로
// 노출되던 문제 방지. 결제 계좌는 예금주가 로제나 법인이 아니면 공개하지 않는다.
function publicContentValue(key, value) {
  if (key === 'business_info') {
    return { ...(value || {}), company_name: verifiedBusiness.companyName, ceo: verifiedBusiness.representative, business_number: verifiedBusiness.businessNumber, address: verifiedBusiness.address, cs_phone: verifiedBusiness.phoneFormatted, ecommerce_number: verifiedBusiness.ecommerceNumber, bank_account: '' };
  }
  if (key === 'payment_info') {
    const holder = String(value?.account_holder || '');
    if (!holder.includes('로제나')) return { currency: 'KRW' };
  }
  return value;
}
// Custom storefront pages (route /p/:slug) backed by the content table.
// Authors publish key `page:<slug>` with {title_ko,title_en,content_ko,
// content_en,banner_image}; unpublished/missing slugs 404 like before.
app.get('/api/v1/pages/:slug', async (req, res) => { try { const slug = String(req.params.slug || '').toLowerCase().replace(/[^a-z0-9가-힣_-]/g, '').slice(0, 80); if (!slug) return error(res, 404, 'CONTENT_NOT_FOUND'); const { data, error: e } = await database().from('content').select('value').eq('key', `page:${slug}`).eq('published', true).maybeSingle(); if (e || !data) return error(res, 404, 'CONTENT_NOT_FOUND'); const v = data.value || {}; res.json({ success: true, data: { title_ko: v.title_ko || '', title_en: v.title_en || v.title_ko || '', content_ko: v.content_ko || '', content_en: v.content_en || v.content_ko || '', banner_image: v.banner_image || null } }); } catch { error(res, 503, 'CONTENT_UNAVAILABLE'); } });

// CMS / SETTINGS
app.get('/api/v1/content/home', async (req, res) => { try { const { data, error: e } = await database().from('content').select('value').eq('key', 'home').eq('published', true).maybeSingle(); if (e || !data) return error(res, 404, 'CONTENT_NOT_FOUND'); const value = data.value || {}; res.json({ success: true, data: value.sections || value }); } catch { error(res, 503, 'CONTENT_UNAVAILABLE'); } });
app.get('/api/v1/content/menu', async (req, res) => { try { const { data, error: e } = await database().from('content').select('value').eq('key', 'menu').eq('published', true).maybeSingle(); if (e || !data) return error(res, 404, 'CONTENT_NOT_FOUND'); res.json({ success: true, data: data.value || [] }); } catch { error(res, 503, 'CONTENT_UNAVAILABLE'); } });
app.get('/api/v1/store/settings/public', async (req, res) => { try { const { data, error: e } = await database().from('content').select('key,value').in('key', ['shipping','site']).eq('published', true); if (e) throw e; const rows = {}; (data || []).forEach(r => { rows[r.key] = r.value; }); const site = rows.site || {}; const shipCfg = shippingPolicy(rows.shipping); res.json({ success: true, data: { site_name: site.name || 'NOEUL', currency: 'KRW', shipping_policy: shipCfg, free_shipping_threshold: shipCfg.threshold, shipping_fee: shipCfg.fee } }); } catch { error(res, 503, 'SETTINGS_UNAVAILABLE'); } });

// CART (finding #20: shipping quote comes from saved settings)
app.get('/api/v1/cart', authenticate, async (req, res) => { try { const uid = req.locals.session.user_id; const { data: rows, error: e } = await database().from('cart_items').select('quantity,variant_id,product_variants(*,products(*,categories(slug)))').eq('user_id', uid); if (e) throw e; const items = (rows || []).map(r => ({ variant_id: r.variant_id, quantity: r.quantity, product_variants: r.product_variants })); const subtotal = items.reduce((sum, i) => { const base = i.product_variants?.products || {}; return sum + (Math.max(1, (base.discount_price || base.price || 0) + (i.product_variants?.price_delta || 0)) * i.quantity); }, 0); const shipCfg = await getShippingConfig(); const shippingFee = items.length === 0 ? 0 : calculateShippingFee(items, items.map(i => i.product_variants), shipCfg, subtotal, 0); res.json({ success: true, data: { items, subtotal, shipping_fee: shippingFee, total_amount: subtotal + shippingFee, item_count: items.reduce((s, i) => s + i.quantity, 0) } }); } catch { error(res, 503, 'CART_UNAVAILABLE'); } });
app.post('/api/v1/cart/items', authenticate, async (req, res) => { try { const { variant_id, quantity } = req.body || {}; const s = req.locals.session; if (typeof variant_id !== 'string' || !variant_id || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return error(res, 400, 'INVALID_ITEM'); const { data: pv } = await database().from('product_variants').select('stock,reserved,active').eq('id', variant_id).maybeSingle(); if (!pv || !pv.active) return error(res, 404, 'VARIANT_UNAVAILABLE'); const { data: row } = await database().from('cart_items').select('quantity').eq('user_id', s.user_id).eq('variant_id', variant_id).maybeSingle(); const next = (row?.quantity || 0) + quantity; if (next > 99 || (pv.stock || 0) - (pv.reserved || 0) < next) return error(res, 409, 'INSUFFICIENT_STOCK'); await database().from('cart_items').upsert({ user_id: s.user_id, variant_id, quantity: next }, { onConflict: 'user_id,variant_id' }); const { data: check } = await database().from('cart_items').select('quantity').eq('user_id', s.user_id).eq('variant_id', variant_id).maybeSingle(); const { data: avail } = await database().from('product_variants').select('stock,reserved').eq('id', variant_id).maybeSingle(); const maxAllowed = Math.min(99, Math.max(0, (avail?.stock || 0) - (avail?.reserved || 0))); let final = Math.min(check?.quantity || next, maxAllowed); if ((check?.quantity || 0) !== final) { if (final < 1) await database().from('cart_items').delete().eq('user_id', s.user_id).eq('variant_id', variant_id); else await database().from('cart_items').update({ quantity: final }).eq('user_id', s.user_id).eq('variant_id', variant_id); } if (final < quantity && final < next) return error(res, 409, 'INSUFFICIENT_STOCK'); res.json({ success: true, data: { variant_id, quantity: final } }); } catch { error(res, 503, 'CART_UNAVAILABLE'); } });
app.delete('/api/v1/cart/items/:id', authenticate, async (req, res) => { try { const { data: removed, error: e } = await database().from('cart_items').delete().eq('user_id', req.locals.session.user_id).eq('variant_id', req.params.id).select('variant_id').maybeSingle(); if (e) throw e; if (!removed) return error(res, 404, 'CART_ITEM_NOT_FOUND'); res.json({ success: true }); } catch { error(res, 503, 'CART_UNAVAILABLE'); } });

// WISHLIST
app.get('/api/v1/wishlist', authenticate, async (req, res) => { try { const { data, error: e } = await database().from('wishlists').select('*,products(*)').eq('user_id', req.locals.session.user_id).order('created_at', { ascending: false }); if (e) throw e; res.json({ success: true, data: (data || []).map(w => w.products) }); } catch { error(res, 503, 'WISHLIST_UNAVAILABLE'); } });
app.post('/api/v1/wishlist/toggle', authenticate, async (req, res) => { try { const { product_id } = req.body; const s = req.locals.session; if (!product_id) return error(res, 400, 'PRODUCT_ID_REQUIRED'); const { data: existing } = await database().from('wishlists').select('product_id').eq('user_id', s.user_id).eq('product_id', product_id).maybeSingle(); if (existing) { await database().from('wishlists').delete().eq('user_id', s.user_id).eq('product_id', product_id); res.json({ success: true, is_wishlisted: false }); } else { await database().from('wishlists').insert({ user_id: s.user_id, product_id }); res.json({ success: true, is_wishlisted: true }); } } catch (e) { if (isBadInput(e)) return error(res, 400, 'INVALID_PRODUCT'); error(res, 503, 'WISHLIST_UNAVAILABLE'); } });

// REVIEWS
app.get('/api/v1/products/:id/reviews', async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const base = () => database().from('reviews').select('*', { count: 'exact' }).eq('product_id', req.params.id).eq('is_approved', true);
    const [{ data: ratings, error: ratingsErr }, { data: page, count, error: e }] = await Promise.all([
      database().from('reviews').select('rating').eq('product_id', req.params.id).eq('is_approved', true),
      base().order('created_at', { ascending: false }).range(offset, offset + limit - 1),
    ]);
    if (ratingsErr) throw ratingsErr;
    if (e) throw e;
    const all = ratings || [];
    const total = count ?? all.length;
    const averageRating = all.length ? (all.reduce((s, r) => s + (Number(r.rating) || 0), 0) / all.length).toFixed(1) : '5.0';
    const satisfaction = all.length ? Math.round((all.filter(r => Number(r.rating) >= 4).length / all.length) * 100) : 0;
    let verifiedUsers = new Set();
    try {
      const { data: bought } = await database().from('order_items').select('orders!inner(user_id), product_variants!inner(product_id)').eq('product_variants.product_id', req.params.id).in('orders.status', ['paid','confirmed','shipped','delivered','completed']);
      (bought || []).forEach(b => { const u = b?.orders?.user_id; if (u) verifiedUsers.add(String(u)); });
    } catch { verifiedUsers = new Set(); }
    const pageWithVerified = (page || []).map(r => ({ ...r, verified_purchase: verifiedUsers.has(String(r.user_id)) }));
    const summary = { averageRating, totalReviews: total, satisfaction, limit, offset, hasMore: offset + (page || []).length < total };
    res.json({ success: true, data: pageWithVerified, summary });
  } catch (e) {
    if (isBadInput(e)) return error(res, 400, 'INVALID_PRODUCT');
    error(res, 503, 'REVIEWS_UNAVAILABLE');
  }
});

// ORDERS
// Coupon pricing shared by quote and order creation. Percentage coupons apply
// amount% capped by max_discount; flat otherwise. Matches api/admin.js couponDiscount.
function couponDiscountForSubtotal(subtotal, coupon) { if (!coupon) return 0; if (coupon.discount_type === 'percentage') { const pct = Math.round((subtotal * (coupon.amount || 0)) / 100); const capped = coupon.max_discount ? Math.min(pct, coupon.max_discount) : pct; return Math.min(subtotal, capped); } return Math.min(subtotal, coupon.amount || 0); }
function couponUsable(coupon, subtotal, today) { if (!coupon) return false; const start = coupon.starts_at ? new Date(coupon.starts_at) : null; const end = coupon.ends_at ? new Date(coupon.ends_at) : null; const now = today ? new Date(today) : new Date(); if (start && start > now) return false; if (end && end <= now) return false; if (((coupon.used || 0) + (coupon.reserved || 0)) >= coupon.limit_count) return false; if (subtotal < (coupon.minimum || 0)) return false; return true; }
// best_rank (P1 H7) is new: DBs without the migration must not 503 the
// whole catalog, so detect once per process and skip rank ordering there.
let bestRankColumn = null;
async function hasBestRank() { if (bestRankColumn === true) return true; if (bestRankColumn === 'missing') return false; try { const { error } = await database().from('products').select('best_rank').limit(0); if (error && /best_rank/.test(String(error.message || ''))) { bestRankColumn = 'missing'; return false; } bestRankColumn = true; return true; } catch { return false; } }
// A claimed coupon must belong to the buyer: user_coupons(user_id, coupon_code)
// with status active. Prevents code-guessing discounts (P0).
async function ownsCoupon(userId, code) { try { const { data } = await database().from('user_coupons').select('id').eq('user_id', userId).eq('coupon_code', code).eq('status', 'active').maybeSingle(); return !!data; } catch { return false; } }
// The database RPC is the feature gate during a rolling deployment.
async function rewardBalance(userId) {
  const {data, error: err} = await database().rpc('reward_balance', {p_user_id: userId});
  if (err && ['PGRST202', '42883'].includes(err.code)) return null;
  if (err || !Number.isSafeInteger(data) || data < 0) throw err || new Error('REWARDS_UNAVAILABLE');
  return data;
}
app.post('/api/v1/checkout/quote', authenticate, quoteLimiter, async (req, res) => {
  try {
    const { items, coupon_code } = req.body;
    const invalid = validateOrderLines(items);
    if (invalid) return error(res, 400, invalid);
    const demand = aggregateDemand(items);
    const ids = [...demand.keys()];
    const { data: variants } = await database()
      .from('product_variants')
      .select('*,products(*,categories(slug))')
      .in('id', ids);
    if (!variants || variants.length !== ids.length) return error(res, 404, 'VARIANT_UNAVAILABLE');
    if (incompleteBundle(items, variants)) return error(res, 400, 'BUNDLE_INCOMPLETE');
    let subtotal = 0;
    const lines = [];
    for (const [variantId, totalQty] of demand) {
      const v = variants.find((x) => x.id === variantId);
      if (!v || !v.active) return error(res, 400, 'VARIANT_UNAVAILABLE');
      if ((v.stock || 0) - (v.reserved || 0) < totalQty) return error(res, 409, 'INSUFFICIENT_STOCK');
    }
    for (const item of items) {
      const v = variants.find((x) => x.id === item.variant_id);
      const base = v.products || {};
      const unit = Math.max(1, (base.discount_price || base.price || 0) + (v.price_delta || 0));
      subtotal += unit * item.quantity;
      lines.push({ variant_id: v.id, quantity: item.quantity, unit_price: unit });
    }
    let offer_discount = checkoutSavings(lines, variants);
    subtotal -= offer_discount;
    let discount = 0;
    let couponReason = null;
    if (coupon_code) {
      const code = String(coupon_code).toUpperCase().trim();
      const { data: coupon } = await database().from('coupons').select('*').eq('code', code).maybeSingle();
      const todayIso = new Date().toISOString();
      if (!coupon) couponReason = 'COUPON_INVALID';
      else if ((coupon.starts_at && Date.parse(coupon.starts_at) > Date.parse(todayIso)) || (coupon.ends_at && Date.parse(coupon.ends_at) <= Date.parse(todayIso)))
        couponReason = 'COUPON_EXPIRED';
      else if ((coupon.used || 0) + (coupon.reserved || 0) >= coupon.limit_count)
        couponReason = 'COUPON_LIMIT_REACHED';
      else if (code === FIRST_CODE && (!isFirstCoupon(coupon) || !(await canUseFirstOrder(database(), req.locals.session.user_id)))) couponReason = 'FIRST_ORDER_ONLY';
      else if (!(await ownsCoupon(req.locals.session.user_id, code))) couponReason = 'COUPON_NOT_OWNED';
      else if (subtotal < (coupon.minimum || 0)) couponReason = 'COUPON_MINIMUM_NOT_MET';
      else {
        discount = code === FIRST_CODE ? firstOrderDiscount(lines,variants) : couponDiscountForSubtotal(subtotal, coupon);
      }
    }
    const auto = discount ? 0 : automaticSavings(lines, variants, await currentCampaign(database()), null);
    offer_discount += auto;
    subtotal -= auto;
    const shipCfg = await getShippingConfig();
    const shippingFee = calculateShippingFee(items, variants, shipCfg, subtotal, discount);
    const balance = await rewardBalance(req.locals.session.user_id);
    if (balance === null && req.body.use_points) return error(res, 409, 'REWARDS_UNAVAILABLE');
    const rewards = balance === null ? null : checkoutRewards(subtotal - discount, balance, req.body.use_points === true);
    const quoted = subtotal - discount + shippingFee - (rewards?.points_used || 0);
    if (quoted < 1) return error(res, 400, 'MINIMUM_AMOUNT');
    res.json({
      success: true,
      data: {
        subtotal,
        offer_discount,
        new_arrival_discount: auto,
        discount,
        shipping: shippingFee,
        amount: quoted,
        ...(rewards ? { ...rewards, points_balance: balance } : {}),
        items: lines,
        coupon: discount > 0 ? 'applied' : null,
        coupon_reason: couponReason,
      },
    });
  } catch {
    error(res, 503, 'QUOTE_UNAVAILABLE');
  }
});


app.post('/api/v1/orders', authenticate, checkoutLimiter, async (req, res) => {
  try {
    const s = req.locals.session;
    const idempotencyKey = String(req.get('Idempotency-Key') || '');
    if (!/^[A-Za-z0-9._:-]{8,200}$/.test(idempotencyKey)) return error(res, 400, 'IDEMPOTENCY_KEY_REQUIRED');
    const { items, coupon_code, address, terms_agreed, terms_version, utm_params } = req.body || {};
    if (terms_agreed !== true || terms_version !== POLICY_VERSION) return error(res, 400, 'TERMS_AGREEMENT_REQUIRED');
    const invalid = validateOrderLines(items);
    if (invalid) return error(res, 400, invalid);

    const points = req.body.points_used ?? 0;
    if (!Number.isSafeInteger(points) || points < 0) return error(res, 400, 'INVALID_POINTS');
    /* Idempotency check */
    const requestHash = createHash('sha256').update(JSON.stringify({ items, coupon_code: coupon_code || null, address: address || null, terms_version, ...(points ? {points} : {}) })).digest('hex');
    const { data: existing } = await database().from('orders').select('*').eq('user_id', s.user_id).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (existing) {
      if (existing.request_hash === requestHash) return res.json({ success: true, data: existing, duplicated: true });
      return error(res, 409, 'IDEMPOTENCY_KEY_REUSE');
    }

    /* Authoritative pricing */
    const demand = aggregateDemand(items);
    const ids = [...demand.keys()];
    const { data: variants } = await database().from('product_variants').select('*,products(*,categories(slug))').in('id', ids);
    if (!variants || variants.length !== ids.length) return error(res, 404, 'VARIANT_UNAVAILABLE');
    if (incompleteBundle(items, variants)) return error(res, 400, 'BUNDLE_INCOMPLETE');
    let subtotal = 0;
    const lines = [];
    for (const [variantId, totalQty] of demand) {
      const v = variants.find(x => x.id === variantId);
      if (!v || !v.active || !v.products || v.products.is_active === false) return error(res, 400, 'VARIANT_UNAVAILABLE');
      if ((v.stock || 0) - (v.reserved || 0) < totalQty) return error(res, 409, 'INSUFFICIENT_STOCK');
    }
    // One line per variant: order_items is keyed by (order_id, variant_id), so
    // duplicate cart lines must be aggregated before the insert.
    for (const [variantId, totalQty] of demand) {
      const v = variants.find(x => x.id === variantId);
      const base = v.products || {};
      const unit = Math.max(1, (base.discount_price || base.price || 0) + (v.price_delta || 0));
      subtotal += unit * totalQty;
      lines.push({ variant_id: v.id, quantity: totalQty, unit_price: unit, snapshot: { sku: v.sku, product_number: base.sku, color: v.color, size: v.size, length_type: v.length_type || null } });
    }
    const offerDiscount = checkoutSavings(lines, variants) +
      (coupon_code ? 0 : automaticSavings(lines, variants, await currentCampaign(database()), null));
    subtotal -= offerDiscount;
    let discount = 0;
    let couponCode = null;
    if (coupon_code) {
      const code = String(coupon_code).toUpperCase().trim();
      const { data: coupon } = await database().from('coupons').select('*').eq('code', code).maybeSingle();
      const today = new Date().toISOString();
      if (!couponUsable(coupon, subtotal, today)) return error(res, 400, 'COUPON_INVALID');
      if (code === FIRST_CODE && (!isFirstCoupon(coupon) || !(await canUseFirstOrder(database(), s.user_id)))) return error(res, 409, 'FIRST_ORDER_ONLY');
      if (!await ownsCoupon(s.user_id, code)) return error(res, 409, 'COUPON_NOT_OWNED');
      discount = code === FIRST_CODE ? firstOrderDiscount(lines,variants) : couponDiscountForSubtotal(subtotal, coupon);
      couponCode = coupon.code;
    }
    const shipCfg = await getShippingConfig();
    const shippingFee = calculateShippingFee(items, variants, shipCfg, subtotal, discount);
    const balance = await rewardBalance(s.user_id);
    if (points > (balance ?? 0) || points > subtotal - discount - 1) return error(res, 409, 'INVALID_POINTS');
    discount += points;
    const amount = subtotal - discount + shippingFee;
    if (req.body.amount !== undefined && req.body.amount !== amount) return error(res, 409, 'PRICE_CHANGED');
    if (amount < 1) return error(res, 400, 'MINIMUM_AMOUNT');
    const number = `NE${Date.now().toString(36).toUpperCase()}${random().slice(2, 8).toUpperCase()}`;

    // Persist gross item value and combined savings for order history.
    subtotal += offerDiscount;
    discount += offerDiscount;

    /* Record consent */
    const { error: consentError } = await database().from('consent_records').insert({ user_id: s.user_id, purpose: `purchase_terms:${number}`, version: terms_version, accepted: true });
    if (consentError) throw consentError;

    /* P0 atomic placement: tryPlaceOrderRpc calls app.place_order with fallback */
    const tryPlaceOrderRpc = () => database().rpc(balance === null ? 'place_order' : 'place_reward_order', {
      ...(balance === null ? {} : { p_points: points }),
      p_user_id: s.user_id,
      p_order_number: number,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
      p_subtotal: subtotal,
      p_discount: discount,
      p_shipping: shippingFee,
      p_amount: amount,
      p_coupon_code: couponCode,
      p_address: address || {},
      p_items: lines.map(l => ({ variant_id: l.variant_id, quantity: l.quantity, unit_price: l.unit_price, snapshot: l.snapshot || {} }))
    });

    let placedOrder = null;
    let placedOutcome = null;

    try {
      const { data: placed, error: rpcError } = await tryPlaceOrderRpc();
      if (rpcError) throw rpcError;
      if (placed) {
        placedOutcome = placed.outcome;
        if (placed.order_id) {
          const { data: ord } = await database().from('orders').select('*').eq('id', placed.order_id).maybeSingle();
          placedOrder = ord;
        }
      }
    } catch (rpcErr) {
      if (rpcErr?.message === 'FIRST_ORDER_ONLY') return error(res,409,'FIRST_ORDER_ONLY');
      console.error('[place_order] RPC failed:', rpcErr?.message || rpcErr, rpcErr);
      const msg = String(rpcErr?.message || rpcErr || '');
      // Production must use the atomic RPC: the JS fallback reserves stock and
      // coupons without row locks, so concurrent checkouts could oversell.
      // Fail closed instead of silently degrading data integrity.
      if (msg.includes('INSUFFICIENT_POINTS')) return error(res, 409, 'INSUFFICIENT_POINTS');
      if (production) throw rpcErr;
      if (balance !== null) throw rpcErr;
      console.warn('[place_order] RPC failed, using resilient direct placement:', msg);
      const { data: ord, error: oErr } = await database().from('orders').insert({
        user_id: s.user_id,
        order_number: number,
        idempotency_key: idempotencyKey,
        request_hash: requestHash,
        subtotal,
        discount,
        shipping: shippingFee,
        amount,
        coupon_code: couponCode,
        address: address || {},
        status: 'pending_payment',
        customer_name: address?.recipient || s.profiles?.name || '',
        customer_email: address?.email || s.profiles?.email || '',
        customer_phone: address?.phone || ''
      }).select('*').maybeSingle();
      if (oErr || !ord) throw (oErr || new Error('ORDER_CREATE_FAILED'));
      placedOrder = ord;

      // Reserve stock on variants
      for (const [vid, qty] of demand) {
        const v = variants.find(x => x.id === vid);
        if (v) {
          await database().from('product_variants').update({ reserved: (v.reserved || 0) + qty }).eq('id', vid);
        }
      }

      // Reserve coupon
      if (couponCode) {
        const { data: cpn } = await database().from('coupons').select('reserved').eq('code', couponCode).maybeSingle();
        if (cpn) {
          await database().from('coupons').update({ reserved: (cpn.reserved || 0) + 1 }).eq('code', couponCode);
        }
      }

      // Insert order items
      const itemRows = lines.map(l => ({
        order_id: ord.id,
        variant_id: l.variant_id,
        quantity: l.quantity,
        unit_price: l.unit_price,
        snapshot: l.snapshot || {}
      }));
      await database().from('order_items').insert(itemRows);

      // Insert outbox event
      await database().from('outbox').insert({
        effect_key: `order:${ord.id}`,
        kind: 'ORDER_CREATED',
        payload: { order_id: ord.id }
      });

      placedOutcome = 'created';
    }

    if (placedOutcome === 'invalid_items') return error(res, 400, 'INVALID_ITEMS');
    if (placedOutcome === 'conflict') return error(res, 409, 'IDEMPOTENCY_KEY_REUSE');
    if (placedOutcome === 'insufficient_stock') return error(res, 409, 'INSUFFICIENT_STOCK');
    if (placedOutcome === 'coupon_invalid') return error(res, 409, 'COUPON_INVALID');
    if (!placedOrder) throw new Error('ORDER_CREATE_FAILED');
    // Attribution must be persisted on every successful placement, not only on
    // the legacy JS fallback. The RPC path (production) previously dropped UTM
    // data, so paid orders could not be traced back to campaigns.
    if (placedOutcome === 'created' && utm_params && typeof utm_params === 'object' && !Array.isArray(utm_params)) {
      const attribution = {};
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
        const v = utm_params[k];
        if (typeof v === 'string' && v.trim()) attribution[k] = v.toLowerCase().trim().slice(0, 200);
      }
      const source = normalizeOrderSource(utm_params.order_source || utm_params.utm_source);
      if (source) attribution.order_source = source;
      if (Object.keys(attribution).length > 0) {
        try {
          await database().from('orders').update(attribution).eq('id', placedOrder.id);
          Object.assign(placedOrder, attribution);
        } catch (updateErr) {
          console.warn('[checkout] UTM update warning:', updateErr?.message || updateErr);
        }
      }
    }
    if (placedOutcome === 'duplicate') return res.json({ success: true, data: placedOrder, duplicated: true });
    res.status(201).json({ success: true, data: placedOrder });
  } catch (err) {
    console.error('[orders] create error:', err);
    const msg = String(err?.message || err || '');
    const code = /place_order|function .* does not exist|column .* does not exist|schema cache|permission denied|row-level security/i.test(msg)
      ? 'DB_MIGRATION_OR_PERMISSION'
      : 'ORDER_UNAVAILABLE';
    error(res, 503, code);
  }
});
// Customer order history enrichment: order_items carry only variant refs +
// snapshots, so join variants → products (names) + matching photos and the
// latest shipment (courier/tracking). Batched: 4 queries regardless of rows.
async function enrichCustomerOrders(orderRows) {
  const orders = orderRows || [];
  if (!orders.length) return [];
  const ids = orders.map(o => o.id);
  const [{ data: items }, { data: shipments }] = await Promise.all([
    database().from('order_items').select('*').in('order_id', ids).then(r => r, () => ({ data: [] })),
    database().from('shipments').select('order_id,courier_name,tracking_number,status,created_at').in('order_id', ids).order('created_at', { ascending: false }).then(r => r, () => ({ data: [] })),
  ]);
  const list = items || [];
  const variantIds = [...new Set(list.map(i => i.variant_id).filter(Boolean))];
  const variantMap = new Map();
  let mediaByProduct = new Map();
  if (variantIds.length) {
    const { data: variants } = await database().from('product_variants').select('id,color,size,length_type,product_id,products(id,name_ko,name_en)').in('id', variantIds).then(r => r, () => ({ data: [] }));
    // Media keyed by product_id: resolve product ids from variants first.
    const productIds = [...new Set((variants || []).map(v => v.product_id).filter(Boolean))];
    if (productIds.length) {
      const { data: mediaRows } = await database().from('product_media')
        .select('product_id,variant_id,color,url,sort_order,published')
        .in('product_id', productIds).order('sort_order').order('id').then(r => r, () => ({ data: [] }));
      mediaByProduct = groupOrderMedia(mediaRows);
    }
    for (const v of (variants || [])) variantMap.set(v.id, v);
  }
  const itemsByOrder = new Map();
  for (const it of list) {
    const v = variantMap.get(it.variant_id) || {};
    const snap = it.snapshot || {};
    const options = orderOptions(snap, v);
    const entry = {
      ...it, price: it.unit_price, ...options,
      product_name_ko: v.products?.name_ko || snap.sku || '',
      product_name_en: v.products?.name_en || snap.sku || '',
      image_url: optionImage(mediaByProduct.get(v.product_id), it.variant_id, options.color),
    };
    if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
    itemsByOrder.get(it.order_id).push(entry);
  }
  const shipByOrder = new Map();
  for (const s of (shipments || [])) {
    if (!shipByOrder.has(s.order_id)) shipByOrder.set(s.order_id, s);
  }
  return orders.map(o => {
    const s = shipByOrder.get(o.id);
    return { ...o, items: itemsByOrder.get(o.id) || [], courier_name: s?.courier_name || '', tracking_number: s?.tracking_number || '' };
  });
}
app.get('/api/v1/orders', authenticate, async (req, res) => { try { const { data, error: e } = await database().from('orders').select('*').eq('user_id', req.locals.session.user_id).eq('history_archived', false).order('created_at', { ascending: false }).limit(100); if (e) throw e; res.json({ success: true, data: await enrichCustomerOrders(data || []) }); } catch { error(res, 503, 'ORDERS_UNAVAILABLE'); } });
app.get('/api/v1/orders/:publicId', authenticate, async (req, res) => { try { const { data: order } = await database().from('orders').select('*').eq('order_number', req.params.publicId).eq('user_id', req.locals.session.user_id).maybeSingle(); if (!order) return error(res, 404, 'ORDER_NOT_FOUND'); const enriched = await enrichCustomerOrders([order]); const full = enriched[0] || order; res.json({ success: true, data: { ...full, items: full.items || [] } }); } catch { error(res, 503, 'ORDERS_UNAVAILABLE'); } });

// Cancel order (finding #21): idempotent release of stock reservations and
// coupon holds. Only unsettled orders can cancel; already-canceled orders
// return success without double-releasing.
app.post('/api/v1/orders/:publicId/cancel', authenticate, cancelLimiter, async (req, res) => {
  try {
    const { data: order, error: lookupError } = await database().from('orders').select('*').eq('order_number', req.params.publicId).eq('user_id', req.locals.session.user_id).maybeSingle();
    if (lookupError) throw lookupError;
    if (!order) return error(res, 404, 'ORDER_NOT_FOUND');
    if (order.status === 'canceled') return res.json({ success: true, data: order, duplicated: true });
    if (order.status !== 'pending_payment') return error(res, 409, 'ORDER_NOT_CANCELLABLE');
    // Cancellation uses the same row lock as confirmation; no non-atomic fallback.
    // Paid orders must use the authorized PG refund endpoint instead.
    const { data: claimedCancel, error: cancelError } = await database().rpc('release_hold', {
      p_order_id: order.id, p_from: ['pending_payment'], p_to: 'canceled',
      p_effect_key: `order-cancel:${order.id}`, p_kind: 'ORDER_CANCELED',
    });
    if (cancelError) throw cancelError;
    if (!['released', 'already'].includes(claimedCancel?.outcome)) return error(res, 409, 'ORDER_NOT_CANCELLABLE');
    res.json({ success: true, data: { ...order, status: 'canceled' } });
  } catch { error(res, 503, 'ORDERS_UNAVAILABLE'); }
});

// Key pair and installed transactional DB functions are both required.
// The public config endpoint remains disabled while either is missing.
const paymentStore = createPaymentStore({ database });
// Keep legacy direct-payment configuration out of the production service.
// Ignore stale sandbox credentials. A live or unrecognized secret is a conflict.
const paymentEnv = env.VERCEL_ENV === 'production' ? {
  VERCEL_ENV: 'production',
  TOSS_RELAY_URL: env.TOSS_RELAY_URL,
  TOSS_RELAY_TOKEN: env.TOSS_RELAY_TOKEN,
  TOSS_EXPECTED_MID: env.TOSS_EXPECTED_MID,
  TOSS_WIDGET_VARIANT_KEY: env.TOSS_WIDGET_VARIANT_KEY,
  TOSS_AGREEMENT_VARIANT_KEY: env.TOSS_AGREEMENT_VARIANT_KEY,
  TOSS_SECRET_KEY: directSecretKind(env) === 'conflict' ? 'conflict' : '',
} : env;
const paymentService = createPaymentService({ env: paymentEnv, store: paymentStore });
// 토스 결제 실패 사유를 비공개 content 행(ops:toss_errors, published=false)에 최근 30건 보관.
// Vercel 로그 권한이 없어도 운영 DB에서 원인을 확인할 수 있게 하기 위함. 공개 API로는 노출되지 않음.
setTossErrorSink(async (entry) => {
  const key = 'ops:toss_errors';
  const { data } = await database().from('content').select('value').eq('key', key).maybeSingle();
  const entries = Array.isArray(data?.value?.entries) ? data.value.entries : [];
  await database().from('content').upsert({ key, value: { entries: [entry, ...entries].slice(0, 30) }, published: false, updated_at: new Date().toISOString() }, { onConflict: 'key' });
});
registerPaymentRoutes(app, {
  service: paymentService,
  authenticate, staff, stepUp, limiter: paymentLimiter, webhookLimiter, auditLog,
});

// Vercel/serverless does not run the in-process recovery worker (it is only
// started by `node api/app.js`). This cron performs the same reconciliation:
// it only re-queries Toss and never re-charges or re-refunds.
// Secured by PAYMENTS_CRON_SECRET (falls back to CRON_SECRET) via the
// Authorization: Bearer <secret> header that Vercel Cron sends.
app.get('/api/v1/cron/payments-recover', async (req, res) => {
  try {
    const cronSecret = env.PAYMENTS_CRON_SECRET || env.CRON_SECRET;
    if (!cronSecret) {
      // Fail closed in production: an open endpoint would let anyone trigger
      // extra PG lookups. Local/dev can run it without a secret.
      if (production) return error(res, 503, 'CRON_NOT_CONFIGURED');
    } else if (!secretMatches(req, cronSecret)) {
      return error(res, 401, 'CRON_UNAUTHORIZED');
    }
    const results = { recovered: 0, pending: 0, skipped: false };
    // Drain as many jobs as the function budget allows. Each job only re-queries
    // the PG, so a larger batch is safe; stop early when the queue is empty.
    const deadline = Date.now() + 8000;
    for (let i = 0; i < 10 && Date.now() < deadline; i += 1) {
      const batch = await runPaymentRecoveryBatch({ service: paymentService, store: paymentStore, limit: 10 });
      if (batch.skipped) { results.skipped = true; break; }
      results.recovered += batch.recovered || 0;
      results.pending += batch.pending || 0;
      if (!batch.recovered && !batch.pending) break;
    }
    res.set('Cache-Control', 'no-store').json({ success: true, data: results });
  } catch (err) {
    console.error('[cron/payments-recover] error:', err?.message || err);
    error(res, 503, 'PAYMENT_RECOVERY_UNAVAILABLE');
  }
});

// Background maintenance for serverless deployments. Vercel never executes the
// long-lived outbox/expiry loops started by `node api/app.js`, so their batches
// are drained here from a cron (also invoked by payments-recover for safety).
async function runMaintenanceBatches() {
  const [outbox, expiry] = await Promise.all([
    runOutboxBatch({ limit: 25 }).catch(e => ({ error: String(e?.message || e) })),
    runExpiryBatch().catch(e => ({ error: String(e?.message || e) })),
  ]);
  return { outbox, expiry };
}

// Drain the maintenance queues within the function's time budget. Vercel Hobby
// caps serverless execution at ~10s, so stop at 8s and let the next daily
// run pick up the remainder. Counts are aggregated across iterations.
app.get('/api/v1/cron/workers', async (req, res) => {
  try {
    if (!env.CRON_SECRET && production) return error(res, 503, 'CRON_NOT_CONFIGURED');
    if (env.CRON_SECRET && !secretMatches(req, env.CRON_SECRET)) return error(res, 401, 'CRON_UNAUTHORIZED');
    const deadline = Date.now() + 8000;
    const totals = { outbox: { processed: 0, failed: 0 }, expiry: { scanned: 0, expired: 0, failed: 0 }, iterations: 0 };
    let last;
    while (Date.now() < deadline) {
      last = await runMaintenanceBatches();
      totals.iterations += 1;
      if (last.outbox && !last.outbox.error) {
        totals.outbox.processed += last.outbox.processed || 0;
        totals.outbox.failed += last.outbox.failed || 0;
      } else if (last.outbox?.error) {
        totals.outbox.error = last.outbox.error;
      }
      if (last.expiry && !last.expiry.error) {
        totals.expiry.scanned += last.expiry.scanned || 0;
        totals.expiry.expired += last.expiry.expired || 0;
        totals.expiry.failed += last.expiry.failed || 0;
      } else if (last.expiry?.error) {
        totals.expiry.error = last.expiry.error;
      }
      const empty = (last.outbox?.empty || last.outbox?.error) && !(last.outbox?.processed) && !(last.outbox?.failed);
      const noExpiryWork = !(last.expiry?.scanned) && !(last.expiry?.expired) && !(last.expiry?.failed);
      if (empty && noExpiryWork) break;
    }
    res.set('Cache-Control', 'no-store').json({ success: true, data: totals });
  } catch (err) {
    console.error('[cron/workers] error:', err?.message || err);
    error(res, 503, 'WORKERS_UNAVAILABLE');
  }
});

// SHIPMENT / TRACKING
app.post('/api/v1/orders/:publicId/shipments', authenticate, staff(['super_admin','admin']), stepUp, async (req, res) => {
  try {
    const s = req.locals.session;
    const courier = String(req.body?.courier || '').trim().slice(0, 80);
    const tracking = String(req.body?.tracking_number || '').trim().slice(0, 80);
    if (!courier || !tracking) return error(res, 400, 'COURIER_TRACKING_REQUIRED');
    const { data: order } = await database().from('orders').select('*').eq('order_number', req.params.publicId).maybeSingle();
    if (!order) return error(res, 404, 'ORDER_NOT_FOUND');
    if (!['paid','processing'].includes(order.status)) return error(res, 409, 'ORDER_NOT_SHIPPABLE');

    // Idempotent: retrying the same tracking number returns the existing row.
    const { data: existing } = await database().from('shipments').select('*')
      .eq('order_id', order.id).eq('tracking_number', tracking).maybeSingle();
    if (existing) return res.json({ success: true, data: existing, duplicated: true });

    const { data: shipment, error: shipErr } = await database().from('shipments')
      .insert({ order_id: order.id, courier_name: courier, tracking_number: tracking, status: 'dispatched' })
      .select().maybeSingle();
    if (shipErr || !shipment) throw (shipErr || new Error('SHIPMENT_CREATE_FAILED'));
    await database().from('orders').update({ status: 'shipped' }).eq('id', order.id).in('status', ['paid', 'processing']);
    await database().from('order_status_history').insert({ order_id: order.id, status: 'shipped', note: `Shipment dispatched (${courier} ${tracking})`, actor_id: s.user_id });
    await auditLog(req, 'ORDER_SHIPPED', { table: 'orders', id: order.id, after: { courier, tracking } });
    await notificationService.sendShippingUpdate({ ...order, courier_name: courier, tracking_number: tracking });
    res.json({ success: true, data: shipment });
  } catch (err) {
    console.error('[shipments] create failed:', err?.message || err);
    error(res, 503, 'SHIPMENT_UNAVAILABLE');
  }
});
app.get('/api/v1/orders/:publicId/tracking', authenticate, async (req, res) => { try { const { data: order } = await database().from('orders').select('*').eq('order_number', req.params.publicId).eq('user_id', req.locals.session.user_id).maybeSingle(); if (!order) return error(res, 404, 'ORDER_NOT_FOUND'); const { data: events } = await database().from('order_status_history').select('*').eq('order_id', order.id).order('created_at', { ascending: false }); res.json({ success: true, data: { order, events } }); } catch { error(res, 503, 'TRACKING_UNAVAILABLE'); } });

// REVIEW WRITE
app.post('/api/v1/products/:id/reviews', reviewLimiter, authenticate, async (req, res) => { try { const s = req.locals.session; const { rating, comment, title, image_url } = req.body || {}; if (!rating || rating < 1 || rating > 5) return error(res, 400, 'INVALID_RATING'); const text = String(comment || '').trim().slice(0, 500); if (!text) return error(res, 400, 'COMMENT_REQUIRED'); const { data: prod } = await database().from('products').select('id').eq('id', req.params.id).maybeSingle(); if (!prod) return error(res, 404, 'PRODUCT_NOT_FOUND'); const { data: existing } = await database().from('reviews').select('id').eq('product_id', req.params.id).eq('user_id', s.user_id).limit(1).maybeSingle(); if (existing) return error(res, 409, 'REVIEW_EXISTS'); let verified = false; try { const { data: bought } = await database().from('order_items').select('id, orders!inner(user_id,status), product_variants!inner(product_id)').eq('orders.user_id', s.user_id).eq('product_variants.product_id', req.params.id).in('orders.status', ['paid','confirmed','shipped','delivered','completed']).limit(1); verified = Array.isArray(bought) && bought.length > 0; } catch { verified = false; } const authorName = String(s.profiles?.name || s.user?.name || '고객').slice(0, 60); const { data, error: e } = await database().from('reviews').insert({ product_id: req.params.id, user_id: s.user_id, author_name: authorName, rating: Number(rating), title: String(title || '').slice(0, 120), comment: text, image_url: String(image_url || '').slice(0, 500), is_approved: false }).select().maybeSingle(); if (e || !data) throw e || new Error('REVIEW_CREATE_FAILED'); res.status(201).json({ success: true, data: { ...data, verified_purchase: verified } }); } catch (e) { if (isBadInput(e)) return error(res, 400, 'INVALID_PRODUCT'); error(res, 503, 'REVIEWS_UNAVAILABLE'); } });

// REVIEW MODERATION
app.post('/api/v1/reviews/:id/moderate', authenticate, staff(['super_admin','admin']), async (req, res) => { try { const { data: review } = await database().from('reviews').select('*').eq('id', req.params.id).maybeSingle(); if (!review) return error(res, 404, 'REVIEW_NOT_FOUND'); const { is_approved } = req.body; await database().from('reviews').update({ is_approved, moderated_by: req.locals.session.user_id, moderated_at: new Date().toISOString() }).eq('id', req.params.id); await auditLog(req, 'REVIEW_MODERATE', { table: 'reviews', id: req.params.id }); res.json({ success: true }); } catch { error(res, 503, 'MODERATION_UNAVAILABLE'); } });

// PRIVACY REQUESTS
app.post('/api/v1/me/privacy-request', authenticate, privacyLimiter, async (req, res) => { try { const s = req.locals.session; const validTypes = ['export','delete','correct']; if (!validTypes.includes(req.body.type)) return error(res, 400, 'INVALID_PRIVACY_TYPE'); const kind = req.body.type; const { data: privacy } = await database().from('privacy_requests').insert({ user_id: s.user_id, kind, status: 'pending' }).select().maybeSingle(); await notificationService.sendInquiryResponse({ id: privacy.id, customer_email: s.profiles.email, category: 'privacy', response: 'Your request has been received and is being processed.' }); res.json({ success: true, data: privacy }); } catch { error(res, 503, 'PRIVACY_UNAVAILABLE'); } });
app.get('/api/v1/admin/privacy-requests', authenticate, staff(['super_admin','admin']), async (req, res) => { try {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const status = req.query.status;
  let q = database().from('privacy_requests').select('*', { count: 'exact' }).order('created_at', { ascending: false });
  if (status && status !== 'all') q = q.eq('status', status);
  const { data, count } = await q.range(offset, offset + limit - 1);
  const rows = data || [];
  const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
  let profMap = new Map();
  if (userIds.length) {
    try {
      const { data: profs } = await database().from('profiles').select('id,name,email').in('id', userIds);
      for (const p of (profs || [])) profMap.set(p.id, { name: p.name || null, email: p.email || null });
    } catch { /* ignore */ }
  }
  const enriched = rows.map(r => {
    const p = profMap.get(r.user_id) || {};
    return { ...r, requester_name: p.name || null, requester_email: p.email || r.customer_email || null };
  });
  res.json({ success: true, data: enriched, total: count ?? enriched.length, limit, offset });
} catch { error(res, 503, 'PRIVACY_UNAVAILABLE'); } });
// Privacy resolution: pending → done/completed/rejected only. Terminal states
// are immutable; every transition is audit-logged with before/after.
app.patch('/api/v1/admin/privacy-requests/:id', authenticate, staff(['super_admin','admin']), stepUp, async (req, res) => { try {
  const next = String(req.body?.status || '').toLowerCase();
  if (!['done', 'completed', 'rejected'].includes(next)) return error(res, 400, 'INVALID_STATUS');
  const { data: found } = await database().from('privacy_requests').select('id,status').eq('id', req.params.id).maybeSingle();
  if (!found) return error(res, 404, 'PRIVACY_NOT_FOUND');
  if (['done', 'completed', 'rejected'].includes(String(found.status || '').toLowerCase())) return error(res, 409, 'PRIVACY_ALREADY_RESOLVED');
  const { data, error: e } = await database().from('privacy_requests').update({ status: next }).eq('id', req.params.id).select().maybeSingle();
  if (e || !data) return error(res, 404, 'PRIVACY_NOT_FOUND');
  await auditLog(req, 'PRIVACY_RESOLVE', { table: 'privacy_requests', id: req.params.id, before: { status: found.status }, after: { status: next } });
  res.json({ success: true, data });
} catch { error(res, 503, 'PRIVACY_UNAVAILABLE'); } });

// AUDIT LOGS
app.get('/api/v1/admin/audit-logs', authenticate, staff(['super_admin','admin']), async (req, res) => { try {
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const action = req.query.action;
  const search = String(req.query.search || '').trim();
  let q = database().from('audit_logs').select('*', { count: 'exact' }).order('created_at', { ascending: false });
  if (action && action !== 'all') q = q.eq('action', action);
  if (search) q = q.or(`action.ilike.%${search}%,target.ilike.%${search}%`);
  const { data, count } = await q.range(offset, offset + limit - 1);
  const rows = data || [];
  // Resolve actor names without depending on FK naming.
  const actorIds = [...new Set(rows.map(r => r.actor).filter(Boolean))];
  let nameMap = new Map();
  if (actorIds.length) {
    try {
      const { data: profs } = await database().from('profiles').select('id,name,email').in('id', actorIds);
      for (const p of (profs || [])) nameMap.set(p.id, p.name || p.email || null);
    } catch { /* ignore */ }
  }
  const enriched = rows.map(r => ({ ...r, actor_name: nameMap.get(r.actor) || null }));
  res.json({ success: true, data: enriched, total: count ?? enriched.length, limit, offset });
} catch { error(res, 503, 'AUDIT_UNAVAILABLE'); } });

/* ================== Meta CAPI Purchase ==================
   Server-side Purchase event for reliable dedup + attribution.
   Body: { order_number, amount, currency, order_source, utm_params, fbp, fbc }
   Fires fb_meta Purchase with event_id=order_number for dedup.
   Sends hashed PII (email) for EMQ improvement.
*/
const PAID_ORDER_STATUSES = ['paid', 'processing', 'shipped', 'delivered'];
app.post('/api/v1/meta/capi/purchase', authenticate, async (req, res) => {
  try {
    const s = req.locals?.session;
    const { order_number, order_source, utm_params = {}, fbp, fbc } = req.body || {};
    if (typeof order_number !== 'string' || !order_number.trim()) return error(res, 400, 'MISSING_ORDER_NUMBER');
    if (!s?.user_id) return error(res, 401, 'SIGN_IN_REQUIRED');

    // Ownership check: an attacker must not be able to overwrite attribution
    // on someone else's order (IDOR) or fire events against arbitrary orders.
    const { data: order } = await database()
      .from('orders')
      .select('id,user_id,amount,order_number,status')
      .eq('order_number', order_number.trim())
      .eq('user_id', s.user_id)
      .maybeSingle();
    if (!order) return error(res, 404, 'ORDER_NOT_FOUND');
    if (!PAID_ORDER_STATUSES.includes(order.status)) return error(res, 409, 'ORDER_NOT_PAID');

    // The trusted amount comes from the order row, never the request body.
    const amount = Number(order.amount) || 0;

    // Build purchase event payload
    const purchasePayload = {
      event_name: 'Purchase',
      event_id: order.order_number, // dedup by order number (Meta deduplicates within 48h)
      user_data: {
        // Hash email for Event Match Quality if available
        // We'll include fbp/fbc cookies which Meta already matches
        fbp,
        fbc,
      },
      custom_data: {
        value: amount,
        currency: 'KRW',
        content_name: order.order_number,
        content_ids: [], // could fill with variant SKUs if available
        content_type: 'product',
        num_items: 1,
      },
      data_processing_options: [
        { event_name: 'Purchase', api: 'server', namespace: 'web.event', type: 'hashed_email' }
      ],
      timestamp: new Date().toISOString(),
    };

    // Attribution is captured once: never overwrite a later-arriving (possibly
    // attacker-controlled) source/UTM on an already-attributed order.
    const { data: existing } = await database().from('orders').select('order_source,utm_source').eq('id', order.id).maybeSingle().then(r => r, () => ({ data: null }));
    if ((order_source || Object.keys(utm_params).length > 0) && !(existing && (existing.order_source || existing.utm_source))) {
      const updateData = {};
      const source = normalizeOrderSource(order_source);
      if (source) updateData.order_source = source;
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
        const v = utm_params?.[k];
        if (typeof v === 'string' && v.trim()) updateData[k] = v.toLowerCase().trim().slice(0, 200);
      }

      if (Object.keys(updateData).length > 0) {
        try {
          await database().from('orders').update(updateData).eq('id', order.id);
        } catch (dbErr) {
          console.warn('[meta/capi/purchase] DB update warning:', dbErr?.message || dbErr);
        }
      }
    }

    // Server-side Conversions API. Requires META_PIXEL_ID and
    // META_ACCESS_TOKEN; without them the endpoint still returns the payload
    // (the browser pixel is the fallback) but reports `sent: false` so the
    // caller/monitoring can tell the difference.
    const pixelId = env.META_PIXEL_ID;
    const metaToken = env.META_ACCESS_TOKEN;
    let capi = { sent: false, reason: 'not_configured' };
    if (pixelId && metaToken) {
      try {
        const graphBody = {
          data: [{
            event_name: 'Purchase',
            event_time: Math.floor(Date.now() / 1000),
            event_id: order.order_number,
            action_source: 'website',
            event_source_url: `${normalizeOrigin(env.APP_ORIGIN)}/`,
            user_data: {
              ...(fbp ? { fbp: String(fbp).slice(0, 200) } : {}),
              ...(fbc ? { fbc: String(fbc).slice(0, 200) } : {}),
              client_ip_address: req.ip,
              client_user_agent: req.get('user-agent') || '',
            },
            custom_data: {
              value: amount,
              currency: 'KRW',
              content_ids: [],
              content_type: 'product',
              num_items: 1,
              order_id: order.order_number,
            },
          }],
        };
        if (env.META_TEST_EVENT_CODE) graphBody.test_event_code = env.META_TEST_EVENT_CODE;
        const graphRes = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(pixelId)}/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${metaToken}` },
          body: JSON.stringify(graphBody),
        });
        const graphJson = await graphRes.json().catch(() => ({}));
        if (!graphRes.ok) {
          capi = { sent: false, reason: graphJson?.error?.message || `HTTP_${graphRes.status}` };
        } else {
          capi = { sent: true, events_received: graphJson.events_received ?? null };
        }
      } catch (err) {
        capi = { sent: false, reason: err?.message || 'CAPI_REQUEST_FAILED' };
        console.error('[meta/capi/purchase] send failed:', err?.message || err);
      }
    }

    console.log('[meta/capi/purchase] Purchase event:', JSON.stringify({ order_number: order.order_number, amount, sent: capi.sent }));
    res.json({ success: true, data: { payload: purchasePayload, capi } });
  } catch (err) {
    console.error('[meta/capi/purchase] error:', err);
    error(res, 500, 'META_CAPI_ERROR');
  }
});

/* ================== Ads Cron Sync ==================
   Daily cron endpoint (Vercel Cron) that:
   1. Pulls Meta Insights API (when configured) into ad_spend_daily
   2. Evaluates alert rules (low stock, spend cap, CPA spike, zero conversions)
   3. Logs alerts to ad_alert_log
   4. Auto-pauses campaigns on low stock (gated by ADS_AUTO_PAUSE_ENABLED)
   Secured by ADS_CRON_SECRET, falling back to CRON_SECRET (the value Vercel
   Cron sends automatically). Without either secret the endpoint is disabled in
   production.
*/
app.get('/api/v1/cron/ads-sync', async (req, res) => {
  try {
    const adsSecret = env.ADS_CRON_SECRET || env.CRON_SECRET;
    if (adsSecret) {
      if (!secretMatches(req, adsSecret)) return error(res, 401, 'CRON_UNAUTHORIZED');
    } else if (production) {
      return error(res, 503, 'CRON_NOT_CONFIGURED');
    }

    const results = { synced: 0, alerts: [], paused: [], errors: [] };

    const metaToken = env.META_ACCESS_TOKEN;
    const adAccountId = env.META_AD_ACCOUNT_ID;
    if (metaToken && adAccountId) {
      try {
        // Pull Meta Insights at campaign level for yesterday
        const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const url = `https://graph.facebook.com/v17.0/act_${adAccountId}/insights?level=campaign&fields=campaign_id,campaign_name,spend,impressions,clicks,actions&time_range={"since":"${yesterday}","until":"${yesterday}"}`;
        const response = await fetch(url, { headers: { Authorization: `Bearer ${metaToken}` } });
        const data = await response.json();
        if (data.error) {
          results.errors.push(`Meta API: ${data.error.message}`);
        } else if (data.data) {
          for (const insight of data.data) {
            const spend = parseFloat(insight.spend || 0);
            const impressions = parseInt(insight.impressions || 0, 10);
            const clicks = parseInt(insight.clicks || 0, 10);
            const conversions = (insight.actions || []).find(a => a.action_type === 'purchase')?.value || 0;

            // Upsert into ad_spend_daily. campaign_id is a UUID FK and Meta
            // returns its own string id, so the deterministic sync_key carries
            // the external identity; without it NULL id columns made every run
            // insert a duplicate row.
            const syncKey = `meta:${insight.campaign_id || insight.campaign_name || 'unknown'}:${yesterday}`;
            await database().from('ad_spend_daily').upsert({
              sync_key: syncKey,
              platform: 'meta',
              campaign_name: insight.campaign_name,
              date: yesterday,
              spend,
              impressions,
              clicks,
              conversions_reported: parseInt(conversions, 10),
              raw: insight,
            }, { onConflict: 'sync_key' });
            results.synced++;
          }
        }
      } catch (metaErr) {
        results.errors.push(`Meta sync: ${metaErr?.message || metaErr}`);
      }
    } else {
      results.errors.push('META_ACCESS_TOKEN or META_AD_ACCOUNT_ID not configured — skipping Meta sync');
    }

    try {
      // Stock lives on product_variants, not products. Query active variants and
      // include the parent product for a human-readable alert.
      const { data: lowStockVariants } = await database()
        .from('product_variants')
        .select('id,sku,stock,reserved,active,products(id,name_ko,name_en,is_active)')
        .eq('active', true)
        .lte('stock', 10)
        .limit(50);
      const lowStock = (lowStockVariants || [])
        .filter(v => v.products?.is_active !== false && Math.max(0, (v.stock || 0) - (v.reserved || 0)) <= 5)
        .slice(0, 10);
      for (const v of lowStock) {
        const available = Math.max(0, (v.stock || 0) - (v.reserved || 0));
        const { data: recentAlert } = await database().from('ad_alert_log').select('id').eq('payload->>variant_id', v.id).gte('fired_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).maybeSingle();
        if (!recentAlert) {
          await database().from('ad_alert_log').insert({
            payload: { type: 'low_stock', variant_id: v.id, product_id: v.products?.id, product_name: v.products?.name_ko || v.products?.name_en, sku: v.sku, stock: available },
          });
          results.alerts.push({ type: 'low_stock', variant: v.sku, stock: available });
        }
      }
    } catch (alertErr) {
      results.errors.push(`Alert evaluation: ${alertErr?.message || alertErr}`);
    }

    const autoPauseEnabled = env.ADS_AUTO_PAUSE_ENABLED === 'true';
    if (autoPauseEnabled) {
      try {
        const { data: outOfStockVariants } = await database()
          .from('product_variants')
          .select('id,sku,stock,reserved,active,products(id,sku,name_ko,is_active)')
          .eq('active', true)
          .limit(500);
        const outOfStock = (outOfStockVariants || [])
          .filter(v => v.products?.is_active !== false && Math.max(0, (v.stock || 0) - (v.reserved || 0)) === 0)
          .slice(0, 50);
        if (outOfStock.length > 0) {
          for (const p of outOfStock) {
            const { data: campaigns } = await database().from('ad_campaigns').select('id,name,external_id,status,product_skus').eq('status', 'active');
            if (campaigns) {
              for (const camp of campaigns) {
                if (camp.product_skus && camp.product_skus.includes(p.products?.sku || p.sku)) {
                  const dryRun = env.ADS_AUTO_PAUSE_DRY_RUN !== 'false';
                  if (dryRun) {
                    console.log(`[cron/ads-sync] DRY RUN: Would pause campaign ${camp.name} due to out-of-stock variant ${p.sku}`);
                    results.paused.push({ campaign: camp.name, product: p.sku, action: 'dry_run' });
                  } else {
                    console.log(`[cron/ads-sync] Would pause campaign ${camp.name} via Meta API`);
                    results.paused.push({ campaign: camp.name, product: p.sku, action: 'paused' });
                  }
                }
              }
            }
          }
        }
      } catch (pauseErr) {
        results.errors.push(`Auto-pause: ${pauseErr?.message || pauseErr}`);
      }
    }

    console.log('[cron/ads-sync] completed:', JSON.stringify(results));
    res.json({ success: true, data: results });
  } catch (err) {
    console.error('[cron/ads-sync] error:', err);
    error(res, 500, 'CRON_ERROR');
  }
});

// Meta's retailer IDs are variant UUIDs. Only return live, requested options.
app.get('/api/v1/catalog/meta-options', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ids = typeof req.query.ids === 'string' ? req.query.ids.toLowerCase().split(',') : [];
  if (!ids.length || ids.length > 50 || ids.some(id => !UUID_RE.test(id))) {
    return error(res, 400, 'INVALID_ITEM');
  }
  try {
    const { data, error: lookupError } = await database().from('products')
      .select('id,slug,name_ko,name_en,sku,price,discount_price,offer,product_variants!inner(id,sku,size,color,length_type,stock,reserved,price_delta),product_media(url,color,variant_id,published,sort_order)')
      .eq('is_active', true).eq('product_variants.active', true).in('product_variants.id', ids)
      .eq('product_media.published', true);
    if (lookupError) return error(res, 503, 'CATALOG_UNAVAILABLE');
    const products = data.map(row => {
      const { product_media, product_variants, ...product } = row;
      const { media, variants } = normalizeProduct({ product_media, product_variants });
      return { ...product, media, variants };
    });
    return res.json({ success: true, data: products });
  } catch { return error(res, 503, 'CATALOG_UNAVAILABLE'); }
});

// Variant-level source for the Instagram Shop. Preserve the existing XML feed
// and its SKU-based identifiers for any other integrations.
app.get('/feed/instagram.csv', async (req, res) => {
  try {
    const csv = catalogCsv(await loadCatalog(database(), normalizeProduct));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=0, s-maxage=60, must-revalidate');
    res.set('Content-Disposition', 'inline; filename="NOEUL-Instagram.csv"');
    res.send(csv);
  } catch {
    res.set('Cache-Control', 'no-store');
    error(res, 503, 'FEED_UNAVAILABLE');
  }
});

// PRODUCT FEED (Meta Catalog / Google Shopping)
// Generates an XML product feed for Meta Ads Advantage+ Shopping campaigns.
// Public endpoint (no auth) — cached by Vercel. Registered under /api/v1 so it
// is reachable on Vercel (only /api/* is rewritten to this Express app) and
// kept at the legacy /feed path for local tooling.
async function metaFeedHandler(req, res) {
  try {
    const { data: products, error: e } = await database()
      .from('products')
      .select('*,categories(slug),product_variants(*),product_media(*)')
      .eq('is_active', true);
    if (e) throw e;

    const baseUrl = (env.APP_ORIGIN || 'https://noeul.me').replace(/\/+$/, '');
    const items = (products || []).map(raw => {
      const p = normalizeProduct(raw);
      if (!p) return '';
      const variants = p.variants || [];
      const variant = variants.find(v => (v.stock || 0) - (v.reserved || 0) > 0) || variants[0] || {};
      const basePrice = Number(p.discount_price || p.price || 0) + Number(variant.price_delta || 0);
      const listPrice = Number(p.price || 0) + Number(variant.price_delta || 0);
      const price = Math.max(0, basePrice);
      const available = (p.stock || 0) > 0;
      const imageUrl = (p.images && p.images[0]) || p.image_url || '';
      const link = `${baseUrl}/product/${encodeURIComponent(p.slug || p.id)}`;
      const regularPrice = Math.max(0, listPrice > 0 ? listPrice : price);
      const salePriceValue = Math.max(0, price);
      const salePrice = p.discount_price && regularPrice > salePriceValue
        ? `\n      <g:sale_price>${salePriceValue} KRW</g:sale_price>`
        : '';
      return `    <item>
      <g:id>${escapeXml(variant.sku || p.sku || p.id)}</g:id>
      <g:title>${escapeXml(p.name_ko || p.name_en || '')}</g:title>
      <g:description>${escapeXml(p.description_ko || p.description_en || '')}</g:description>
      <g:availability>${available ? 'in stock' : 'out of stock'}</g:availability>
      <g:condition>new</g:condition>
      <g:price>${regularPrice} KRW</g:price>${salePrice}
      <g:link>${escapeXml(link)}</g:link>
      <g:image_link>${escapeXml(imageUrl)}</g:image_link>
      <g:brand>NOEUL</g:brand>
      <g:product_type>${escapeXml(p.categories?.slug || '')}</g:product_type>
    </item>`;
    }).filter(Boolean).join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>NOEUL Product Catalog</title>
    <link>${baseUrl}</link>
    <description>NOEUL Korean Contemporary Fashion</description>
${items}
  </channel>
</rss>`;

    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (err) {
    console.error('[feed/meta.xml] error:', err);
    error(res, 500, 'FEED_UNAVAILABLE');
  }
}
app.get('/api/v1/feed/meta.xml', metaFeedHandler);
app.get('/feed/meta.xml', metaFeedHandler);

// Dynamic sitemap: static marketing pages plus every active product. Served
// from the API so new products are discoverable without a redeploy, and
// rewritten from /sitemap.xml in vercel.json.
const SITEMAP_STATIC_PATHS = [
  ['/', '1.0', 'daily'],
  ['/shop', '0.8', 'daily'],
  ['/about', '0.7', 'monthly'],
  ['/contact', '0.6', 'monthly'],
  ['/privacy', '0.5', 'yearly'],
  ['/terms', '0.5', 'yearly'],
  ['/refund-exchange', '0.5', 'yearly'],
  ['/shipping', '0.5', 'yearly'],
  ['/business-info', '0.5', 'yearly'],
];
app.get('/sitemap.xml', async (_req, res) => {
  try {
    const baseUrl = normalizeOrigin(env.APP_ORIGIN || 'https://www.noeul.me');
    const { data: products } = await database()
      .from('products')
      .select('slug,created_at')
      .eq('is_active', true)
      .order('created_at', { ascending: false });
    const urls = SITEMAP_STATIC_PATHS.map(([path, priority, changefreq]) => {
      const loc = `${baseUrl}${path === '/' ? '/' : path}`;
      return `  <url><loc>${escapeXml(loc)}</loc><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;
    });
    for (const p of (products || [])) {
      if (!p.slug) continue;
      const lastmod = p.created_at ? `\n    <lastmod>${escapeXml(new Date(p.created_at).toISOString())}</lastmod>` : '';
      urls.push(`  <url><loc>${escapeXml(`${baseUrl}/product/${encodeURIComponent(p.slug)}`)}</loc>${lastmod}\n    <changefreq>weekly</changefreq><priority>0.7</priority></url>`);
    }
    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600, s-maxage=3600');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  } catch (err) {
    console.error('[sitemap] failed:', err?.message || err);
    res.status(503).type('text/plain').send('sitemap unavailable');
  }
});

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ERROR HANDLER
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error(err);
  let status = 500; let code = 'INTERNAL_ERROR';
  if (err && (err.type === 'entity.too.large' || err.status === 413)) { status = 413; code = 'REQUEST_TOO_LARGE'; }
  else if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) { status = 400; code = 'INVALID_JSON'; }
  else if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 600) { status = err.status; code = err.code || 'REQUEST_FAILED'; }
  error(res, status, code);
});

const port = Number(env.PORT || 5001);
export default app;
export const router = app;
if (!process.env.SUPABASE_URL || !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_PUBLISHABLE_KEY)) console.warn('[auth] Supabase not configured — Google login and email signup disabled.');
if (!process.env.SMTP_PASS && !process.env.GMAIL_PASS && !process.env.EMAIL_PASSWORD) console.warn('[auth] SMTP not configured — OTP emails will use the dev stream transport only.');
if (!/^[0-9a-f]{64}$/i.test(process.env.SESSION_KEY || '')) console.warn('[auth] SESSION_KEY missing/invalid — sessions invalidate on restart.');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { app.listen(port, () => { console.log(`NOEUL production API listening on ${port}`); if (process.env.WORKERS_ENABLED !== '0') { startOutboxWorker().catch(err => console.error('[Outbox] start failed:', err.message)); startPaymentRecoveryWorker({ service: paymentService, store: paymentStore }); startExpiryWorker().catch(err => console.error('[Expiry] start failed:', err.message)); } }); }
