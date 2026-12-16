import { signedHeaders } from '../server/payments/relay-signature.js';
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createPaymentService, createTossClient } from '../server/payments/toss.js';
import { registerPaymentRoutes } from '../server/payments/routes.js';

const input = { orderId: 'order_123', amount: 10000, paymentKey: 'payment_123' };
const payment = { ...input, totalAmount: 10000, currency: 'KRW', status: 'DONE' };
function fixture(overrides = {}) {
  let claimed = false;
  let paid = false;
  const store = {
    prepareAttempt: vi.fn(async () => {}), readAdminPayment: vi.fn(async () => null),
    claimRecoveryBatch: vi.fn(async () => []), deferRecovery: vi.fn(async () => {}),
    readOrder: vi.fn(async (_id, user) => user === 'owner' ? { ...input, status: 'pending_payment', canResume: true, currency: 'KRW', customerKey: 'customer_123' } : null),
    claimConfirmation: vi.fn(async () => { if (paid) return { state: 'paid' }; if (claimed) return { state: 'busy' }; claimed = true; return { state: 'claimed' }; }),
    completeConfirmation: vi.fn(async () => { paid = true; }),
    claimRefund: vi.fn(async () => ({ state: 'claimed', orderId: input.orderId, paymentKey: input.paymentKey, amount: 3000, originalAmount: 10000, balanceBefore: 10000 })),
    completeRefund: vi.fn(async () => {}),
    readPayment: vi.fn(async () => input),
    reconcile: vi.fn(async () => {}), ...overrides,
  };
  const client = { retrieveOrder: vi.fn(async () => payment), confirm: vi.fn(async () => payment), cancel: vi.fn(async () => ({ ...payment, status: 'PARTIAL_CANCELED', balanceAmount: 7000, lastTransactionKey:'cancel-001', cancels:[{transactionKey:'cancel-001',cancelStatus:'DONE',cancelAmount:3000,refundableAmount:7000}] })), retrieve: vi.fn(async () => payment) };
  const env = { TOSS_CLIENT_KEY: 'test_gck_fake', TOSS_SECRET_KEY: 'test_gsk_fake' };
  return { store, client, env, service: createPaymentService({ store, client, env }) };
}
describe('Toss module (mock provider; no actual payments)', () => {
  it('does not enable payments with keys alone or without keys', async () => {
    const { env, store } = fixture();
    expect(createPaymentService({ env, store: null }).configured()).toBe(false);
    const service = createPaymentService({ env: {}, store });
    expect(service.configured()).toBe(false);
    await expect(service.prepare(input.orderId,'owner')).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
  });
  it('does not enable a mixed test/live widget key pair or individual API keys', () => {
    const { store } = fixture();
    expect(createPaymentService({ env: { TOSS_CLIENT_KEY: 'test_gck_a', TOSS_SECRET_KEY: 'live_gsk_b' }, store }).configured()).toBe(false);
    expect(createPaymentService({ env: { TOSS_CLIENT_KEY: 'test_ck_a', TOSS_SECRET_KEY: 'test_sk_b' }, store }).configured()).toBe(false);
  });
  it('prepares authoritative amount and exposes no server secret', async () => {
    const { service } = fixture();
    const prepared = await service.prepare(input.orderId, 'owner');
    expect(prepared.amount).toBe(10000);
    expect(JSON.stringify(prepared)).not.toContain('test_sk');
  });
  it('rejects another owner or tampered amount before contacting Toss', async () => {
    const { service, client } = fixture();
    await expect(service.confirm(input,'attacker')).rejects.toThrow('ORDER_NOT_FOUND');
    await expect(service.confirm({ ...input, amount: 1 },'owner')).rejects.toThrow('AMOUNT_MISMATCH');
    expect(client.confirm).not.toHaveBeenCalled();
  });
  it('only approves once across concurrent requests and completed replays', async () => {
    const { service, client } = fixture();
    const results = await Promise.allSettled([service.confirm(input,'owner'), service.confirm(input,'owner')]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    await expect(service.confirm(input,'owner')).resolves.toEqual({ orderId: input.orderId, status: 'paid' });
    expect(client.confirm).toHaveBeenCalledTimes(1);
  });
  it('keeps a claimed order frozen after provider timeout', async () => {
    const { service, client, store } = fixture();
    client.confirm.mockRejectedValue(new Error('timeout'));
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(client.confirm).toHaveBeenCalledTimes(1);
    expect(store.completeConfirmation).not.toHaveBeenCalled();
  });
  it('does not reapprove after successful charge but failed persistence', async () => {
    const { service, client } = fixture({ completeConfirmation: vi.fn(async () => { throw new Error('db down'); }) });
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(client.confirm).toHaveBeenCalledTimes(1);
  });
  it.each([{ ...payment, totalAmount: 1 }, { ...payment, orderId: 'another' }, { ...payment, status: 'WAITING_FOR_DEPOSIT' }])('rejects invalid/unfinished provider result %#', async result => {
    const { service, client, store } = fixture();
    client.confirm.mockResolvedValue(result);
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(store.completeConfirmation).not.toHaveBeenCalled();
  });
  it('supports partial refunds and requires stable operation IDs', async () => {
    const { service, client } = fixture();
    await expect(service.refund({ orderId: input.orderId, amount: 3000, reason:'반품' })).rejects.toThrow('INVALID_REFUND');
    await expect(service.refund({ orderId: input.orderId, amount: 3000, reason:'반품', operationId:'refund-001' })).resolves.toEqual({ status:'PARTIAL_CANCELED', balanceAmount:7000 });
    expect(client.cancel).toHaveBeenCalledWith(input.paymentKey,'반품',3000,'refund-001');
  });
  it('uses retrieved state rather than forged webhook status', async () => {
    const { service, store } = fixture();
    await service.webhook({ eventType:'PAYMENT_STATUS_CHANGED', data:{ paymentKey:input.paymentKey, status:'CANCELED', totalAmount:1 } });
    expect(store.reconcile).toHaveBeenCalledWith(payment);
  });
  it('retries failed webhook persistence instead of acknowledging success', async () => {
    const { service } = fixture({ reconcile: vi.fn(async () => { throw new Error('DB'); }) });
    const app = express(); app.use(express.json());
    registerPaymentRoutes(app, { service, authenticate:(_q,_s,n)=>n(), staff:()=> (_q,_s,n)=>n(), stepUp:(_q,_s,n)=>n(), limiter:(_q,_s,n)=>n() });
    await request(app).post('/api/v1/payments/toss/webhook').send({ eventType:'PAYMENT_STATUS_CHANGED', data:{paymentKey:input.paymentKey} }).expect(503);
  });
  it('does not contact Toss for an unknown webhook payment', async () => {
    const { service, client } = fixture({ readPayment: vi.fn(async () => null) });
    await expect(service.webhook({ eventType:'PAYMENT_STATUS_CHANGED', data:{ paymentKey:'unknown' } })).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(client.retrieve).not.toHaveBeenCalled();
  });
  it('does not persist a failed or mismatched refund', async () => {
    const { service, client, store } = fixture();
    client.cancel.mockResolvedValue({ ...payment, status:'PARTIAL_CANCELED', balanceAmount:1 });
    await expect(service.refund({ orderId:input.orderId, amount:3000, reason:'반품', operationId:'refund-002' })).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(store.completeRefund).not.toHaveBeenCalled();
  });
  it.each(['PENDING', 'FAILED'])('does not complete a refund with cancelStatus %s', async cancelStatus => {
    const { service, client, store } = fixture();
    client.cancel.mockResolvedValue({ ...payment, status:'PARTIAL_CANCELED',balanceAmount:7000,lastTransactionKey:'cancel-001',cancels:[{transactionKey:'cancel-001',cancelStatus,cancelAmount:3000,refundableAmount:7000}] });
    await expect(service.refund({orderId:input.orderId,amount:3000,reason:'반품',operationId:'refund-001'})).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(store.completeRefund).not.toHaveBeenCalled();
  });
  it('does not contact provider for a disallowed partial cancellation', async () => {
    const {service,client} = fixture({claimRefund:vi.fn(async()=>({state:'claimed',amount:3000,balanceBefore:10000,isPartialCancelable:false}))});
    await expect(service.refund({orderId:input.orderId,amount:3000,reason:'반품',operationId:'refund-001'})).rejects.toThrow();
    expect(client.cancel).not.toHaveBeenCalled();
  });
  it('replays a completed refund without contacting provider again', async () => {
    const result = { status:'PARTIAL_CANCELED', balanceAmount:7000 };
    const { service, client } = fixture({ claimRefund:vi.fn(async () => ({ state:'completed', result })) });
    await expect(service.refund({ orderId:input.orderId, amount:3000, reason:'반품', operationId:'refund-002' })).resolves.toEqual(result);
    expect(client.cancel).not.toHaveBeenCalled();
  });
  it('enforces refund authentication, staff role and step-up before service call', async () => {
    const { service } = fixture();
    const refund = vi.spyOn(service,'refund');
    const app = express(); app.use(express.json());
    registerPaymentRoutes(app, { service,
      authenticate:(req,res,next) => req.get('X-Test-User') ? next() : res.sendStatus(401),
      staff:roles => (req,res,next) => roles.includes(req.get('X-Test-Role')) ? next() : res.sendStatus(403),
      stepUp:(req,res,next) => req.get('X-Test-MFA') === 'aal2' ? next() : res.sendStatus(403),
      limiter:(_q,_s,n) => n(),
    });
    await request(app).post('/api/v1/admin/payments/order_123/refunds').send({}).expect(401);
    await request(app).post('/api/v1/admin/payments/order_123/refunds').set('X-Test-User','owner').send({}).expect(403);
    await request(app).post('/api/v1/admin/payments/order_123/refunds').set('X-Test-User','owner').set('X-Test-Role','admin').send({}).expect(403);
    expect(refund).not.toHaveBeenCalled();
  });
  it('recovers a charge after browser exit without repeating confirmation', async () => {
    const { service, store, client } = fixture();
    store.readOrder.mockResolvedValueOnce({ ...input, recoveryRequired:true })
      .mockResolvedValueOnce({ ...input, status:'paid', recoveryRequired:false, balanceAmount:10000 });
    expect(await service.recover(input.orderId, 'owner')).toEqual({ orderId:input.orderId, status:'paid', balanceAmount:10000, isPartialCancelable:true, recoveryRequired:false, canResume:false });
    expect(store.reconcile).toHaveBeenCalledWith(payment);
    expect(client.confirm).not.toHaveBeenCalled();
  });
  it('can look up a persisted preparation by order ID when callback never arrived', async () => {
    const { service, store, client } = fixture();
    store.readOrder.mockResolvedValue({ orderId:input.orderId, amount:10000, recoveryRequired:true });
    await service.recover(input.orderId,'owner');
    expect(client.retrieveOrder).toHaveBeenCalledWith(input.orderId);
    expect(client.confirm).not.toHaveBeenCalled();
  });
  it('does not release an unresolved lookup or an in-progress payment', async () => {
    const { service, store, client } = fixture();
    store.readOrder.mockResolvedValue({ ...input, recoveryRequired:true });
    client.retrieve.mockRejectedValueOnce(new Error('404'));
    await expect(service.recover(input.orderId,'owner')).rejects.toThrow('404');
    client.retrieve.mockResolvedValue({ ...payment, status:'IN_PROGRESS' });
    await expect(service.recover(input.orderId,'owner')).rejects.toThrow('PAYMENT_RECONCILIATION_REQUIRED');
    expect(store.reconcile).not.toHaveBeenCalled();
  });
  it('does not expose or recover another owner order', async () => {
    const { service, client } = fixture();
    await expect(service.recover(input.orderId,'attacker')).rejects.toThrow('ORDER_NOT_FOUND');
    expect(client.retrieve).not.toHaveBeenCalled();
  });
  it('never prepares an uncertain payment even when its order status is pending', async () => {
    const { service, store } = fixture();
    store.readOrder.mockResolvedValue({ ...input, status:'pending_payment', canResume:true, recoveryRequired:true });
    await expect(service.prepare(input.orderId,'owner')).rejects.toThrow('ORDER_STATE_INVALID');
    expect(store.prepareAttempt).not.toHaveBeenCalled();
  });
  it('puts idempotency and Basic authentication in HTTP headers', async () => {
    const fetchImpl = vi.fn(async () => ({ ok:true, json:async () => payment }));
    const client = createTossClient({ secretKey:'fake-secret', fetchImpl });
    await client.confirm(input);
    await client.cancel(input.paymentKey,'반품',3000,'refund-001');
    const options = fetchImpl.mock.calls[1][1];
    expect(options.headers.Authorization).toBe(`Basic ${Buffer.from('fake-secret:').toString('base64')}`);
    expect(options.headers['Idempotency-Key']).toMatch(/^refund-/);
    expect(JSON.parse(options.body)).toEqual({ cancelReason:'반품', cancelAmount:3000 });
  });
});

describe('NOEUL merchant scope', () => {
  const env = {
    TOSS_WIDGET_VARIANT_KEY: 'NOEUL',
    TOSS_AGREEMENT_VARIANT_KEY: 'AGREEMENT', TOSS_EXPECTED_MID: 'mockNoeul',
    TOSS_RELAY_URL: 'https://example.invalid/v1/noeul', TOSS_RELAY_TOKEN: 'a'.repeat(43),
  };
  it('requires dedicated configuration and never exposes relay credentials', async () => {
    const { store } = fixture({ flagMerchantReview: vi.fn() });
    for (const override of [{ TOSS_WIDGET_VARIANT_KEY: 'DEFAULT' }, { TOSS_EXPECTED_MID: '' },
      { TOSS_SECRET_KEY: 'live_gsk_fixture' }, { TOSS_CLIENT_KEY: 'live_gck_fixture' }, { VERCEL_ENV: 'preview' }, { TOSS_RELAY_TOKEN: '' }]) {
      expect(createPaymentService({ store, env: { ...env, ...override } }).configured()).toBe(false);
    }
    const widget = { clientKey:'live_gck_fixture', mId:env.TOSS_EXPECTED_MID, variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' };
    const client = { widget:vi.fn(async () => widget) };
    const service = createPaymentService({ store, env, client });
    const result = await service.prepare(input.orderId,'owner');
    expect(result.clientKey).toBe(widget.clientKey);
    client.widget.mockResolvedValue({ ...widget, mId:'wrong' });
    expect(await service.available()).toBe(false);
    await expect(service.prepare(input.orderId,'owner')).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
    expect(store.prepareAttempt).toHaveBeenCalledTimes(1);
    expect(result.variantKey).toBe('NOEUL');
    expect(JSON.stringify(result)).not.toContain(env.TOSS_RELAY_TOKEN);
  });
  it.each(['test_gck_old','live_gck_old',''])('uses only the production NOEUL relay with legacy public key %s', async oldKey => {
    const prod = { ...env, TOSS_RELAY_TOKEN:'a'.repeat(64), VERCEL_ENV:'production', TOSS_CLIENT_KEY:oldKey, TOSS_EXPECTED_MID:'noeul5amfn',
      TOSS_RELAY_URL:'https://rozena.co.kr/v1/noeul' };
    const { store } = fixture({ flagMerchantReview:vi.fn() });
    const client = { widget:vi.fn(async () => ({ mId:prod.TOSS_EXPECTED_MID, clientKey:'live_gck_from_relay',
      variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' })) };
    const service = createPaymentService({ env:prod, store, client });
    expect(service.configured()).toBe(true);
    expect((await service.prepare(input.orderId,'owner')).clientKey).toBe('live_gck_from_relay');
    client.widget.mockRejectedValueOnce(new Error('unreachable'));
    expect(await service.available()).toBe(false);
    client.widget.mockResolvedValue({ mode:'test', scope:prod.TOSS_EXPECTED_MID, clientKey:'test_gck_mock' });
    expect(await service.available()).toBe(false);
    await expect(service.prepare(input.orderId,'owner')).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
    for (const override of [{ TOSS_SECRET_KEY:'live_gsk_old' }, { TOSS_SECRET_KEY:'unknown' }, { TOSS_EXPECTED_MID:'another' },
      { TOSS_WIDGET_VARIANT_KEY:'DEFAULT' }, { TOSS_AGREEMENT_VARIANT_KEY:'' }, { TOSS_RELAY_TOKEN:'' },
      { TOSS_RELAY_URL:'https://example.invalid/v1/noeul' }, { VERCEL_ENV:'preview' }]) {
      expect(createPaymentService({ env:{ ...prod, ...override }, store, client }).configured()).toBe(false);
    }
    expect(store.prepareAttempt).toHaveBeenCalledTimes(1);
  });
  it('checks the production checkout route without exposing keys or enabling test orders', async () => {
    const prod = { ...env, VERCEL_ENV:'production', TOSS_CLIENT_KEY:'test_gck_old',
      TOSS_RELAY_URL:'https://rozena.co.kr/v1/noeul', TOSS_RELAY_TOKEN:'a'.repeat(64), TOSS_EXPECTED_MID:'noeul5amfn' };
    const { store } = fixture({ checkReady:vi.fn(async () => true), flagMerchantReview:vi.fn() });
    const widget = vi.fn(async () => ({ mode:'test', scope:prod.TOSS_EXPECTED_MID, clientKey:'test_gck_mock' }));
    const status = async overrides => {
      const app = express();
      const service = createPaymentService({ env:{ ...prod, ...overrides }, store, client:{ widget } });
      const pass = (_req,_res,next) => next();
      registerPaymentRoutes(app, { service, authenticate:pass, staff:()=>pass, stepUp:pass, limiter:pass });
      const r = await request(app).get('/api/v1/payments/toss/config').expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      return r.body.data;
    };
    expect(await status({ TOSS_RELAY_TOKEN:'' })).toEqual({ enabled:false, code:'PAYMENTS_NOT_CONFIGURED' });
    store.checkReady.mockResolvedValueOnce(false);
    expect(await status()).toEqual({ enabled:false, code:'PAYMENTS_UNAVAILABLE' });
    expect(widget).not.toHaveBeenCalled();
    expect(await status()).toEqual({ enabled:false, relayMode:'test' });
    expect(await status({ TOSS_SECRET_KEY:'test_gsk_old' })).toEqual({ enabled:false, relayMode:'test' });
    expect(await status({ TOSS_SECRET_KEY:'test_gsk_old', TOSS_RELAY_TOKEN:'' })).toEqual({ enabled:false, code:'PAYMENTS_NOT_CONFIGURED' });
    widget.mockRejectedValueOnce(new Error('internal'));
    expect(await status()).toEqual({ enabled:false, code:'PAYMENT_WIDGET_UNAVAILABLE' });
    widget.mockResolvedValueOnce({ clientKey:'live_gck_fixture', mId:'noeul5amfn', variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' });
    expect(await status()).toEqual({ enabled:true });
  });
  it('keeps the original direct test pair usable in Preview only, without a relay', async () => {
    const { store, env:keys } = fixture();
    const test = { ...keys, VERCEL_ENV:'preview' };
    const service = createPaymentService({ store, env:test });
    expect((await service.prepare(input.orderId,'owner')).clientKey).toBe(keys.TOSS_CLIENT_KEY);
    expect(createPaymentService({ store, env:{ ...test, TOSS_RELAY_TOKEN:env.TOSS_RELAY_TOKEN } }).configured()).toBe(false);
    expect(createPaymentService({ store, env:{ ...test, VERCEL_ENV:'production' } }).configured()).toBe(false);
  });
  it.each([undefined, 'another'])('freezes all paths for mId=%s', async mId => {
    const { store, client } = fixture({ flagMerchantReview: vi.fn(),
      readAdminPayment: vi.fn(async () => ({ ...input, recoveryRequired: true })) });
    const service = createPaymentService({ env, store, client });
    client.widget = async () => ({ mId:env.TOSS_EXPECTED_MID, clientKey:'live_gck_fixture', variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' });
    client.confirm.mockResolvedValue({ ...payment, mId });
    client.retrieve.mockResolvedValue({ ...payment, mId });
    await expect(service.confirm(input, 'owner')).rejects.toThrow('PAYMENT_MID_MISMATCH');
    await expect(service.recover(input.orderId,null,true)).rejects.toThrow('PAYMENT_MID_MISMATCH');
    await expect(service.webhook({ eventType:'PAYMENT_STATUS_CHANGED',data:input })).rejects.toThrow('PAYMENT_MID_MISMATCH');
    await expect(service.refund({ ...input, amount:3000, operationId:'test-001', reason:'반품' })).rejects.toThrow('PAYMENT_MID_MISMATCH');
    expect(store.flagMerchantReview).toHaveBeenCalledTimes(4);
    expect(client.cancel).not.toHaveBeenCalled();
    expect(store.reconcile).not.toHaveBeenCalled();
    expect(store.completeConfirmation).not.toHaveBeenCalled();
  });
  it('checks sandbox credentials without accessing an existing transaction or taking payment', async () => {
    const { createNoeulRelay } = await import('../server/payments/noeul-relay.js');
    const testEnv = { ...env, NOEUL_RELAY_MODE:'test', TOSS_CLIENT_KEY:'test_gck_fixture', TOSS_SECRET_KEY:'test_gsk_fixture' };
    const { client, store } = fixture({ flagMerchantReview:vi.fn() });
    const create = overrides => createNoeulRelay({ ...testEnv, ...overrides }, client, () => true);
    expect(() => create({ NOEUL_RELAY_MODE:'live' })).toThrow();
    expect(() => create({ NOEUL_RELAY_MODE:'typo' })).toThrow();
    expect(() => create({ TOSS_SECRET_KEY:'live_gsk_fixture' })).toThrow();
    const relay = create({});
    const post = op => {
      const body = JSON.stringify({ op,mid:env.TOSS_EXPECTED_MID,...input });
      return request(relay).post('/v1/noeul').set(signedHeaders(env.TOSS_RELAY_TOKEN,body)).send(body);
    };
    client.retrieve.mockRejectedValue({providerStatus:404,providerCode:'NOT_FOUND_PAYMENT'});
    const {body:widget} = await post('widget').expect(200);
    expect(widget).toMatchObject({ mode:'test', scope:env.TOSS_EXPECTED_MID, variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' });
    await post('widget').expect(200);
    for (const op of ['confirm','retrieve','cancel']) await post(op).expect(409);
    expect(client.retrieve).toHaveBeenCalledTimes(1);
    expect(client.retrieve).toHaveBeenCalledWith(expect.stringMatching(/^NEQA_[0-9a-f]{32}$/));
    client.widget = async () => widget;
    const service = createPaymentService({env,store,client});
    expect(await service.checkoutStatus()).toEqual({enabled:false,relayMode:'test'});
    await expect(service.prepare(input.orderId,'owner')).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
    await expect(service.confirm(input,'owner')).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
    await expect(service.refund({...input,amount:3000,operationId:'refund-001',reason:'반품'})).rejects.toThrow('PAYMENTS_NOT_CONFIGURED');
    for (const fn of [store.prepareAttempt,store.claimConfirmation,store.claimRefund,client.confirm,client.cancel]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
  it('authenticates and verifies the payment before any relay mutation', async () => {
    const { createNoeulRelay } = await import('../server/payments/noeul-relay.js');
    const { client } = fixture();
    const used = new Set();
    const claim = nonce => !used.has(nonce) && Boolean(used.add(nonce));
    const relay = createNoeulRelay({ ...env, TOSS_CLIENT_KEY:'live_gck_fixture', TOSS_SECRET_KEY: 'live_gsk_fixture' }, client, claim);
    const post = (body, headers) => request(relay).post('/v1/noeul').set(headers).send(body);
    const call = (params, token = env.TOSS_RELAY_TOKEN) => {
      const body = JSON.stringify({ ...input, orderId: 'NE123456', mid: env.TOSS_EXPECTED_MID, ...params });
      return post(body, signedHeaders(token, body));
    };
    const body = JSON.stringify({ op:'widget', mid:env.TOSS_EXPECTED_MID });
    const headers = signedHeaders(env.TOSS_RELAY_TOKEN, body);
    await post(body, headers).expect(200);
    await post(body, headers).expect(401);
    await post(body, signedHeaders(env.TOSS_RELAY_TOKEN, body, Date.now()-65000)).expect(401);
    await post(body+' ', signedHeaders(env.TOSS_RELAY_TOKEN, body)).expect(401);
    await post(body, signedHeaders(env.TOSS_RELAY_TOKEN, body)).set('origin','https://www.noeul.me').expect(401);
    await call({op:'retrieve'}, 'bad').expect(401);
    await call({op:'widget'}, 'bad').expect(401);
    await call({op:'widget',mid:'other'}).expect(409);
    const result = await call({op:'widget'}).expect(200);
    expect(result.body).toEqual({ mId:env.TOSS_EXPECTED_MID, clientKey:'live_gck_fixture', variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' });
    await call({op:'other'}).expect(400);
    expect(client.retrieve).not.toHaveBeenCalled();
    const p = { ...payment, mId: env.TOSS_EXPECTED_MID, orderId: 'NE123456', balanceAmount: 10000 };
    client.retrieve.mockResolvedValue({ ...p, mId: 'other' });
    await call({op:'confirm'}).expect(409);
    await call({op:'cancel',reason:'취소',operationId:'refund-001'}).expect(409);
    expect(client.confirm).not.toHaveBeenCalled();
    expect(client.cancel).not.toHaveBeenCalled();
    client.retrieve.mockResolvedValue({ ...p, status:'IN_PROGRESS' });
    client.confirm.mockResolvedValue({ ...p, card:{ number:'redacted', issuerCode:'mock' },
      secret:'redacted', approvedAt:'2026-12-16T00:00:00+09:00', receipt:{ url:'https://example.invalid/receipt' } });
    const response = await call({op:'confirm'}).expect(200);
    expect(response.body.card).toEqual({ issuerCode:'mock' });
    expect(response.body.secret).toBeUndefined();
    expect(response.body.receipt.url).toBe('https://example.invalid/receipt');
    expect(response.body.approvedAt).toBeTruthy();
    client.retrieve.mockResolvedValue(p);
    await call({op:'confirm'}).expect(200);
    expect(client.confirm).toHaveBeenCalledTimes(1);
    client.cancel.mockResolvedValue({ ...p, status:'CANCELED', balanceAmount:0 });
    await call({op:'cancel',reason:'취소',operationId:'refund-001'}).expect(200);
    expect(client.cancel).toHaveBeenCalledTimes(1);
  });
});

it.each(['renderPaymentMethods', 'renderAgreement'])('blocks checkout on %s failure without retrying defaults', async method => {
  const { renderTossWidgets } = await import('../src/pages/tossWidgets.js');
  const widgets = { renderPaymentMethods:vi.fn(), renderAgreement:vi.fn() };
  widgets[method].mockRejectedValue(new Error('widget unavailable'));
  await expect(renderTossWidgets(widgets, { variantKey:'NOEUL', agreementVariantKey:'AGREEMENT' }, [], () => false))
    .rejects.toThrow('widget unavailable');
  expect(widgets[method]).toHaveBeenCalledTimes(1);
  expect(widgets.renderPaymentMethods.mock.calls[0][0].variantKey).toBe('NOEUL');
  if (method === 'renderAgreement') expect(widgets.renderAgreement.mock.calls[0][0].variantKey).toBe('AGREEMENT');
});
