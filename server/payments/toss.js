import { signedHeaders } from './relay-signature.js';
import { tossConfig } from './config.js';
import { createHash } from 'node:crypto';

// 공식 API 계약: https://docs.tosspayments.com/reference
// 키나 DB 구현, 가짜 결제 성공을 내장하지 않습니다.
export class PaymentError extends Error {
  constructor(code, status = 503) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new PaymentError(code, status); };
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(value);
const key = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const money = value => Number.isSafeInteger(value) && value > 0;
const digest = value => createHash('sha256').update(value).digest('hex');

// 토스 API 실패 사유를 운영자가 볼 수 있는 곳(앱에서 등록한 sink, 예: DB)에 남긴다.
// 키·카드 정보는 절대 넣지 않는다. 기록 실패가 결제 흐름을 깨면 안 된다.
let errorSink = null;
export function setTossErrorSink(fn) { errorSink = typeof fn === 'function' ? fn : null; }
const reportedFailure = () => Object.assign(new PaymentError('PAYMENT_RECONCILIATION_REQUIRED'), { reported: true });
async function reportTossError(entry) {
  const row = { at: new Date().toISOString(), ...entry };
  console.error('[toss]', JSON.stringify(row));
  if (!errorSink) return;
  try { await errorSink(row); } catch { /* best effort */ }
}

export function createTossClient({ secretKey, fetchImpl = fetch, timeoutMs = 55000, redactErrors = false }) {
  const cleanSecret = typeof secretKey === 'string' ? secretKey.trim().replace(/^['"]|['"]$/g, '') : '';
  async function call(path, body, idempotencyKey, op = 'call', orderId = null) {
    if (!cleanSecret) fail('PAYMENTS_NOT_CONFIGURED');
    const controller = new globalThis.AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`https://api.tosspayments.com/v1/payments${path}`, {
        redirect: 'error', method: body ? 'POST' : 'GET', signal: controller.signal,
        headers: { Authorization: `Basic ${Buffer.from(`${cleanSecret}:`).toString('base64')}`,
          'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const result = await response.json();
      // 오류·시간 초과만으로 실제 청구되지 않았다고 판단할 수 없습니다.
      if (!response.ok) {
        // 토스가 돌려준 실제 오류 코드를 남겨야 운영에서 원인을 볼 수 있다.
        await reportTossError({ op, orderId, httpStatus: response.status, code: result?.code || null, message: redactErrors ? undefined : String(result?.message || '').slice(0, 300) });
        const failure = reportedFailure();
        if (redactErrors) {
          failure.providerCode = /^[A-Z0-9_]{1,100}$/.test(result?.code || '') ? result.code : 'TOSS_ERROR';
          failure.providerStatus = response.status;
        }
        throw failure;
      }
      return result;
    } catch (err) {
      if (err?.reported) throw err;
      await reportTossError({ op, orderId, httpStatus: null, code: err?.name || 'REQUEST_FAILED', message: redactErrors ? undefined : String(err?.message || '').slice(0, 300) });
      throw reportedFailure();
    }
    finally { clearTimeout(timeout); }
  }
  return {
    confirm: input => call('/confirm', input, `confirm-${digest(input.orderId)}`, 'confirm', input.orderId),
    retrieveOrder: orderId => call(`/orders/${encodeURIComponent(orderId)}`, undefined, undefined, 'retrieveOrder', orderId),
    retrieve: paymentKey => call(`/${encodeURIComponent(paymentKey)}`, undefined, undefined, 'retrieve'),
    cancel: (paymentKey, reason, amount, operationId) => call(`/${encodeURIComponent(paymentKey)}/cancel`,
      { cancelReason: reason, cancelAmount: amount }, `refund-${digest(operationId)}`, 'cancel'),
  };
}

function relayClient({ url, token, mid }) {
  async function send(op, input) {
    try {
      const body = JSON.stringify({ op, mid, ...input });
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: globalThis.AbortSignal.timeout(op === 'widget' ? 4500 : 55000),
        headers: signedHeaders(token, body), body,
      });
      const result = await response.json();
      if (response.ok) return result;
      await reportTossError({ op, orderId: input.orderId, httpStatus: result?.providerStatus || response.status,
        code: result?.providerCode || result?.code, requestId: result?.requestId });
      if (result?.code === 'PAYMENT_MID_MISMATCH') fail(result.code, 409);
      if ([401,403].includes(response.status)) fail('PAYMENTS_NOT_CONFIGURED');
      throw reportedFailure();
    } catch (err) {
      if (err instanceof PaymentError) throw err;
      await reportTossError({ op, orderId: input.orderId, code: 'RELAY_UNAVAILABLE' });
      throw reportedFailure();
    }
  }
  return {
    widget: () => send('widget', {}),
    confirm: input => send('confirm', input),
    retrieve: paymentKey => send('retrieve', { paymentKey }),
    cancel: (paymentKey, reason, amount, operationId) => send('cancel', { paymentKey, reason, amount, operationId }),
  };
}

// Every external call follows a durable claim; ambiguous responses keep the DB lock.
export function createPaymentService({ env, store, client: injected }) {
  const required = ['readOrder','claimConfirmation','completeConfirmation','claimRefund','completeRefund','readPayment','reconcile','prepareAttempt','readAdminPayment','claimRecoveryBatch','deferRecovery'];
  const config = tossConfig(env);
  const { clientKey, variantKey, agreementVariantKey, live, mid } = config;
  const client = injected || (live ? relayClient(config) : createTossClient({ secretKey: env.TOSS_SECRET_KEY }));
  const configured = () => config.configured && (!mid || typeof store?.flagMerchantReview === 'function')
    && required.every(name => typeof store?.[name] === 'function');
  const storeReady = async () => configured() && (!store.checkReady || await store.checkReady());
  const ready = async () => { if (!await storeReady()) fail('PAYMENTS_NOT_CONFIGURED'); };
  const liveWidgetKey = widget => {
    if (widget?.mId !== mid || widget.variantKey !== variantKey || widget.agreementVariantKey !== agreementVariantKey
      || !/^live_gck_\S+$/.test(widget.clientKey || '')) fail('PAYMENTS_NOT_CONFIGURED');
    return widget.clientKey;
  };
  const widgetKey = async () => live ? liveWidgetKey(await client.widget()) : clientKey;
  const checkoutStatus = async () => {
    if (!configured()) return { enabled:false, code:'PAYMENTS_NOT_CONFIGURED' };
    if (store.checkReady && !await store.checkReady()) return { enabled:false, code:'PAYMENTS_UNAVAILABLE' };
    if (!live) return { enabled:true };
    try {
      const widget = await client.widget();
      if (widget?.mode === 'test' && widget.scope === mid && /^test_gck_\S+$/.test(widget.clientKey || '')) {
        return { enabled:false, relayMode:'test' };
      }
      return { enabled:Boolean(liveWidgetKey(widget)) };
    } catch { return { enabled:false, code:'PAYMENT_WIDGET_UNAVAILABLE' }; }
  };
  const available = async () => (await checkoutStatus()).enabled;
  const guard = known => {
    if (known?.merchantReview) fail('PAYMENT_MID_MISMATCH', 409);
  };
  async function checked(expected, request) {
    try {
      const payment = await request();
      if (mid && payment?.mId !== mid) fail('PAYMENT_MID_MISMATCH', 409);
      verify(payment, { ...expected, paymentKey: expected.paymentKey || payment?.paymentKey });
      return payment;
    } catch (err) {
      if (err?.code === 'PAYMENT_MID_MISMATCH') {
        await reportTossError({ op: 'merchant-review', code: err.code, orderId: expected.orderId });
        await store.flagMerchantReview(expected);
      }
      throw err;
    }
  }
  const verify = (p, expected) => {
    if (!p || p.orderId !== expected.orderId || p.paymentKey !== expected.paymentKey || p.totalAmount !== expected.amount || p.currency !== 'KRW') fail('PAYMENT_RECONCILIATION_REQUIRED');
  };
  return {
    configured,
    available,
    checkoutStatus,
    async prepare(orderId, userId) {
      await ready(); if (!id(orderId)) fail('INVALID_ORDER_ID', 400);
      const order = await store.readOrder(orderId, userId);
      if (!order) fail('ORDER_NOT_FOUND', 404);
      guard(order);
      if (order.status !== 'pending_payment' || order.recoveryRequired || order.canResume !== true) fail('ORDER_STATE_INVALID', 409);
      if (!money(order.amount) || order.currency !== 'KRW' || order.orderId !== orderId || !key(order.customerKey)) fail('ORDER_NOT_READY', 409);
      const widgetClientKey = await widgetKey();
      await store.prepareAttempt(order);
      return { orderId, amount: order.amount, currency: 'KRW', orderName: String(order.orderName || 'NOEUL 주문').slice(0,100),
        customerKey: order.customerKey, clientKey: widgetClientKey, variantKey, agreementVariantKey };
    },
    // 조회 실패는 미결제 증거가 아닙니다. 신규 승인/환불 호출 없이 조회만 수행합니다.
    async recover(orderId, userId, admin = false) {
      await ready();
      const known = admin ? await store.readAdminPayment(orderId) : await store.readOrder(orderId, userId);
      if (!known) fail('ORDER_NOT_FOUND', 404);
      guard(known);
      if (known.recoveryRequired) {
        if (live && !known.paymentKey) fail('PAYMENT_RECONCILIATION_REQUIRED',409);
        const payment = await checked(known, () => known.paymentKey ? client.retrieve(known.paymentKey) : client.retrieveOrder(known.orderId));
        if (!['DONE','CANCELED','PARTIAL_CANCELED','ABORTED','EXPIRED'].includes(payment.status)) fail('PAYMENT_RECONCILIATION_REQUIRED',409);
        await store.reconcile(payment);
      }
      const current = admin ? await store.readAdminPayment(orderId) : await store.readOrder(orderId, userId);
      if (!current) fail('ORDER_NOT_FOUND',404);
      return { orderId: current.orderId, status: current.status, balanceAmount: current.balanceAmount, isPartialCancelable: current.isPartialCancelable !== false,
        recoveryRequired: Boolean(current.recoveryRequired), canResume: current.status === 'pending_payment' && current.canResume === true && !current.recoveryRequired };
    },
    // Admin repair path for rows left behind by a lost confirm response or a
    // disabled recovery worker. It only re-queries the PG; it never charges or
    // refunds. Bounded by `limit` so one click cannot fan out unbounded calls.
    async reconcileStale({ limit = 10, olderThanMinutes = 5 } = {}) {
      await ready();
      if (typeof store.listStalePayments !== 'function') fail('PAYMENTS_NOT_CONFIGURED');
      const rows = await store.listStalePayments({ limit, olderThanMinutes });
      const results = [];
      for (const row of rows) {
        try {
          const state = await this.recover(row.order_id, null, true);
          results.push({ orderId: row.order_id, ok: true, recoveryRequired: Boolean(state.recoveryRequired) });
        } catch (err) {
          results.push({ orderId: row.order_id, ok: false, code: err?.code || 'PAYMENT_RECONCILIATION_REQUIRED' });
        }
      }
      const recovered = results.filter(r => r.ok && !r.recoveryRequired).length;
      return { scanned: rows.length, recovered, pending: results.length - recovered, results };
    },
    // Finish a captured payment that was flagged for manual review. Does not
    // need Toss keys: the money is already captured; only stock/coupon
    // finalization remains.
    async resolveReview(orderId) {
      if (!id(orderId)) fail('INVALID_ORDER_ID', 400);
      if (typeof store.resolveReview !== 'function') fail('PAYMENTS_NOT_CONFIGURED');
      if (mid) guard(await store.readAdminPayment(orderId));
      const result = await store.resolveReview(orderId);
      if (result?.ok === false) fail(result.reason || 'PAYMENT_REVIEW_NOT_APPLICABLE', 409);
      return result || { ok: true };
    },
    async storeHealth() {
      if (typeof store.paymentHealth !== 'function') return { confirmingStale: 0, recoveryRequired: 0, needsReview: 0 };
      return store.paymentHealth();
    },
    async confirm(input, userId) {
      await ready(); const { orderId, amount, paymentKey } = input;
      if (!id(orderId) || !money(amount) || !key(paymentKey)) fail('INVALID_PAYMENT', 400);
      const order = await store.readOrder(orderId, userId);
      if (!order) fail('ORDER_NOT_FOUND', 404);
      guard(order);
      if (order.amount !== amount || order.currency !== 'KRW') fail('AMOUNT_MISMATCH', 400);
      if (live) await widgetKey();
      const claim = await store.claimConfirmation({ orderId, amount, paymentKey, userId });
      if (claim?.state === 'paid') return { orderId, status: 'paid' };
      if (claim?.state !== 'claimed') fail('PAYMENT_RECONCILIATION_REQUIRED', 409);
      let payment = null;
      let step = 'toss-confirm';
      try {
        const expected = { orderId, amount, paymentKey };
        payment = await checked(expected, () => client.confirm(expected));
        // 가상계좌는 별도 입금·만료 계약 구현 전 비활성화합니다. 입금 대기는 성공이 아닙니다.
        step = 'status-not-done';
        if (payment.status !== 'DONE') fail('PAYMENT_RECONCILIATION_REQUIRED');
        step = 'db-complete';
        await store.completeConfirmation({ orderId, amount, paymentKey, userId }, payment);
        return { orderId, status: 'paid' };
      } catch (err) {
        if (['PAYMENT_MID_MISMATCH','PAYMENTS_NOT_CONFIGURED'].includes(err?.code)) throw err;
        // 토스 호출 실패는 call()에서 이미 기록됨. 그 뒤 단계(응답 검증·DB 반영) 실패를 남긴다.
        if (!err?.reported) await reportTossError({ op: 'confirm-flow', orderId, step, httpStatus: null, code: err?.code || err?.name || 'UNKNOWN',
          message: String(err?.message || '').slice(0, 300), tossStatus: payment?.status || null, tossMethod: payment?.method || null });
        fail('PAYMENT_RECONCILIATION_REQUIRED');
      }
    },
    async refund(input) {
      await ready();
      if (!key(input.orderId) || !money(input.amount) || !/^[A-Za-z0-9._:-]{8,200}$/.test(input.operationId || '') || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 200) fail('INVALID_REFUND',400);
      if (mid) guard(await store.readAdminPayment(input.orderId));
      if (live) await widgetKey();
      const claim = await store.claimRefund(input);
      if (claim?.state === 'completed') return claim.result;
      if (claim?.state !== 'claimed') fail('PAYMENT_RECONCILIATION_REQUIRED',409);
      try {
        if (claim.isPartialCancelable === false && input.amount !== claim.balanceBefore) fail('FULL_REFUND_ONLY',409);
        if (claim.amount !== input.amount || !money(claim.balanceBefore) || input.amount > claim.balanceBefore) fail('PAYMENT_RECONCILIATION_REQUIRED');
        const expected = { orderId: claim.orderId, amount: claim.originalAmount, paymentKey: claim.paymentKey };
        if (mid) {
          const before = await checked(expected, () => client.retrieve(claim.paymentKey));
          if (before.balanceAmount !== claim.balanceBefore) fail('PAYMENT_RECONCILIATION_REQUIRED');
        }
        const payment = await checked(expected, () => client.cancel(claim.paymentKey, input.reason, input.amount, input.operationId));
        if (!['CANCELED','PARTIAL_CANCELED'].includes(payment.status) || payment.balanceAmount !== claim.balanceBefore - input.amount) fail('PAYMENT_RECONCILIATION_REQUIRED');
        const cancel = payment.cancels?.find(item => item.transactionKey === payment.lastTransactionKey);
        if (!cancel || cancel.cancelStatus !== 'DONE' || cancel.cancelAmount !== input.amount || cancel.refundableAmount !== payment.balanceAmount) fail('PAYMENT_RECONCILIATION_REQUIRED');
        await store.completeRefund(input, payment);
        return { status: payment.status, balanceAmount: payment.balanceAmount };
      } catch (err) {
        if (['PAYMENT_MID_MISMATCH','PAYMENTS_NOT_CONFIGURED'].includes(err?.code)) throw err;
        console.error('[toss] refund not completed', input.orderId, err?.code || err?.message); fail('PAYMENT_RECONCILIATION_REQUIRED'); }
    },
    async webhook(body) {
      await ready();
      if (body.eventType !== 'PAYMENT_STATUS_CHANGED') return;
      const paymentKey = body.data?.paymentKey;
      if (!key(paymentKey)) fail('INVALID_WEBHOOK',400);
      const known = await store.readPayment(paymentKey);
      // 웹훅 입력의 상태·금액을 믿지 않고 PG에 직접 조회합니다.
      // 모르는 시도나 DB 저장 실패를 성공 응답으로 처리하지 않습니다.
      if (!known) fail('PAYMENT_RECONCILIATION_REQUIRED');
      guard(known);
      const payment = await checked({ ...known, paymentKey }, () => client.retrieve(paymentKey));
      await store.reconcile(payment);
    },
  };
}
