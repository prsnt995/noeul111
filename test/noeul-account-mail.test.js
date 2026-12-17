import { afterEach, expect, it, vi } from 'vitest';
import { startChallenge, verifyChallenge } from '../server/services/googleChallenge.js';
import { emailService, renderTemplate } from '../server/services/emailService.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function setup() {
  const rows = new Map();
  const db = {
    from() { return this; },
    insert(row) { rows.set(row.id_hash, row); return {}; },
    delete() { return this; },
    lt() { return this; },
    eq(_, id) { this.id = id; this.row = rows.get(id); rows.delete(id); return this; },
    gt(_, time) { this.time = time; return this; },
    select() { return this; },
    maybeSingle() {
      const row = this.row;
      if (!row || row.expires_at <= this.time) return {};

      return { data: row };
    },
  };
  const send = vi.spyOn(emailService, 'sendMail').mockResolvedValue({ success: true, transport: 'resend' });
  return { db, rows, send, token: { user: { email: 'signup@example.com' } } };
}

it('binds a Google code to its browser and consumes it exactly once', async () => {
  const { db, token, send } = setup();
  const nonce = await startChallenge(db, token);
  const code = send.mock.calls[0][0].data.code;
  expect(code).toMatch(/^\d{6}$/);
  expect((await verifyChallenge(db, 'other', code)).error).toBe('OTP_EXPIRED');
  expect((await verifyChallenge(db, nonce, code)).token).toEqual(token);
  expect((await verifyChallenge(db, nonce, code)).error).toBe('OTP_EXPIRED');
});

it('rejects expired codes, locks after five errors and revokes failed deliveries', async () => {
  vi.useFakeTimers();
  const { db, rows, send, token } = setup();
  send.mockResolvedValueOnce({ success: false });
  expect(await startChallenge(db, token)).toBeNull();
  expect(rows.size).toBe(0);
  const nonce = await startChallenge(db, token);
  const code = send.mock.calls[1][0].data.code;
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 5; i++) {
    expect((await verifyChallenge(db, nonce, wrong)).error).toBe(i < 5 ? 'OTP_INVALID' : 'OTP_TOO_MANY_ATTEMPTS');
  }
  expect((await verifyChallenge(db, nonce, code)).error).toBe('OTP_EXPIRED');
  const next = await startChallenge(db, token);
  vi.advanceTimersByTime(600001);
  expect((await verifyChallenge(db, next, send.mock.calls[2][0].data.code)).error).toBe('OTP_EXPIRED');
});

it('uses the correct hosted template, passes a per-request URL and handles rejection', async () => {
  vi.stubEnv('RESEND_API_KEY', 'test');
  vi.stubEnv('RESEND_FROM', 'test@example.com');
  vi.stubEnv('RESEND_USE_TEMPLATES', '1');
  const post = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'queued' }) });
  vi.stubGlobal('fetch', post);
  const link = 'https://www.noeul.me/auth/reset?token=example';
  const send = template => emailService.sendMail({ to: 'user@example.com', template, data: { link, code: '012345' } });
  expect((await send('password-reset')).queued).toBe(true);
  await send('welcome');
  await send('google-otp');
  const bodies = post.mock.calls.map(call => JSON.parse(call[1].body));
  expect(bodies[0].template.variables.RESET_URL).toBe(link);
  expect(bodies[1].template.id).not.toBe(bodies[0].template.id);
  expect(bodies[2].html).toContain('012345');
  expect(renderTemplate('welcome', { link: '/account' }).html).toContain('/account');
  post.mockResolvedValueOnce({ ok: false });
  expect((await send('signup-otp')).success).toBe(false);
});
it('defers Google profile and session creation until verification and welcomes only once', async () => {
  const { default: request } = await import('supertest');
  vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'mock');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'mock');
  vi.stubEnv('WORKERS_ENABLED', '0');
  const states = new Map();
  const profiles = [];
  const sessions = [];
  const send = vi.spyOn(emailService, 'sendMail').mockResolvedValue({ success: true, transport: 'smtp' });
  vi.stubGlobal('fetch', async (url, init) => {
    const u = new URL(url);
    const json = data => globalThis.Response.json(data);
    if (u.pathname === '/auth/v1/token') return json({
      access_token: 'fake', user: { id: 'user1', email: 'user@example.com', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } },
    });
    const body = init.body && JSON.parse(init.body);
    if (u.pathname.endsWith('/oauth_states')) {
      if (body) states.set(body.id_hash, body);
      if (init.method === 'DELETE' && u.searchParams.has('id_hash')) {
        const key = u.searchParams.get('id_hash').slice(3);
        const row = states.get(key);
        states.delete(key);
        return json(row || null);
      }
    } else if (u.pathname.endsWith('/profiles')) {
      if (!body) return json(profiles);
      profiles.push(body);
    } else if (u.pathname.endsWith('/pending_signups')) return json([]);
    else if (u.pathname.endsWith('/sessions')) sessions.push(body);
    else throw new Error('Unexpected request');
    return json(null);
  });
  const { default: app } = await import('../api/app.js');
  for (const first of [true, false]) {
    const agent = request.agent(app);
    const start = await agent.get('/api/v1/auth/google/start').expect(302);
    const callback = new URL(new URL(start.headers.location).searchParams.get('redirect_to'));
    const result = await agent.get(callback.pathname + callback.search + '&code=fake').expect(302);
    expect(result.headers.location).toBe('/auth?google_otp=1');
    expect(profiles.length).toBe(first ? 0 : 1);
    expect(sessions.length).toBe(first ? 0 : 1);
    const mail = send.mock.calls.at(-1)[0];
    expect(mail.template).toBe('google-otp');
    const verified = await agent.post('/api/v1/auth/google/verify').send({ code: mail.data.code }).expect(200);
    expect(verified.body.created).toBe(first);
    expect(verified.headers['set-cookie'].join(' ')).toContain('noeul_session=');
  }
  expect(profiles).toHaveLength(1);
  expect(sessions).toHaveLength(2);
  expect(send.mock.calls.filter(([m]) => m.template === 'welcome')).toHaveLength(1);
});

it('uses Gmail TLS for the configured Gmail mailbox and preserves the Google recipient', async () => {
  vi.stubEnv('SMTP_HOST', '0.0.0.0');
  vi.stubEnv('SMTP_PORT', '587');
  vi.stubEnv('SMTP_USER', ' sender@gmail,com\n');
  vi.stubEnv('SMTP_PASS', 'aaaa bbbb cccc dddd\n');
  vi.stubEnv('EMAIL_FROM', '');
  vi.stubEnv('RESEND_API_KEY', '');
  const { default: nodemailer } = await import('nodemailer');
  const sendMail = vi.fn().mockResolvedValue({ messageId: 'mock' });
  const transport = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail });
  await emailService.sendMail({ to: 'customer@example.com', template: 'google-otp', data: { code: '123456' } });
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({
    host: 'smtp.gmail.com', port: 465, secure: true, requireTLS: true,
    auth: { user: 'sender@gmail.com', pass: 'aaaabbbbccccdddd' },
  }));
  expect(sendMail.mock.calls[0][0].to).toBe('customer@example.com');
  expect(sendMail.mock.calls[0][0].from).toContain('sender@gmail.com');
});

