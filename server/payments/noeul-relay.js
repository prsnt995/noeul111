// Run only on the merchant's managed host. No general-purpose PG proxy.
import { randomUUID } from 'node:crypto';
import { authenticateRelay } from './relay-signature.js';
import { createServer } from 'node:http';
import { createTossClient, PaymentError } from './toss.js';

const reject = (code = 'INVALID_REQUEST', status = 400) => { throw new PaymentError(code, status); };
const positive = n => Number.isSafeInteger(n) && n > 0;
const validOrder = s => typeof s === 'string' && /^NE[A-Z0-9_-]{4,62}$/.test(s);

export function createNoeulRelay(env, provider, claim) {
  const { TOSS_EXPECTED_MID: mid, TOSS_CLIENT_KEY: clientKey, TOSS_RELAY_TOKEN: token, TOSS_SECRET_KEY: secretKey } = env;
  const mode = env.NOEUL_RELAY_MODE ?? 'live';
  const matchingPair = mode === 'test'
    ? /^test_gck_\S+$/.test(clientKey || '') && /^test_gsk_\S+$/.test(secretKey || '')
    : mode === 'live' && /^live_gck_\S+$/.test(clientKey || '') && /^live_gsk_\S+$/.test(secretKey || '');
  if (!matchingPair || !/^[A-Za-z0-9_-]{4,64}$/.test(mid || '') || !/^[a-zA-Z0-9_-]{43,128}$/.test(token || '')) {
    throw new Error('Invalid relay configuration');
  }
  const client = provider || createTossClient({ secretKey, timeoutMs: 22000, redactErrors: true });
  if (typeof claim !== 'function') throw new Error('Replay protection required');

  // A sandbox result must never be able to settle a production order.
  // Only query a random nonexistent reference, never a caller-supplied payment.
  let probe;
  async function checkTestConnection() {
    try { await client.retrieve('NEQA_' + randomUUID().replaceAll('-', '')); }
    catch (error) {
      if (error?.providerStatus === 404 && error?.providerCode === 'NOT_FOUND_PAYMENT') return true;
      throw error;
    }
    reject('UNEXPECTED_TEST_RESULT', 502);
  }

  async function execute(input) {
    const { op, paymentKey, orderId, amount, reason, operationId } = input;
    if (input.mid !== mid) reject('PAYMENT_MID_MISMATCH', 409);
    if (mode === 'test') {
      if (op !== 'widget') reject('TEST_MODE_NO_ORDERS', 409);
      if (!probe || probe.expires < Date.now()) {
        probe = { expires: Date.now() + 60000, ok: checkTestConnection() };
      }
      await probe.ok;
      return { mode, clientKey, scope: mid, variantKey: 'DEFAULT', agreementVariantKey: 'AGREEMENT' };
    }
    if (op === 'widget') {
      return { clientKey, mId: mid, variantKey: 'NOEUL', agreementVariantKey: 'AGREEMENT' };
    }
    if (!['retrieve','confirm','cancel'].includes(op) || typeof paymentKey !== 'string'
        || !/^[a-zA-Z0-9_-]{1,200}$/.test(paymentKey)) reject();
    if (op === 'confirm' && (!validOrder(orderId) || !positive(amount))) reject();
    if (op === 'cancel' && (!positive(amount) || typeof reason !== 'string' || !reason.trim() ||
        reason.length > 200 || typeof operationId !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(operationId))) reject();

    function verify(p, expectedOrder, expectedAmount) {
      if (p?.mId !== mid) reject('PAYMENT_MID_MISMATCH', 409);
      if (!validOrder(p.orderId) || p.paymentKey !== paymentKey || p.currency !== 'KRW' ||
          !positive(p.totalAmount) || (expectedOrder && p.orderId !== expectedOrder) ||
          (expectedAmount && p.totalAmount !== expectedAmount)) reject('PAYMENT_RECONCILIATION_REQUIRED', 409);
      return p;
    }
    // Never submit a mutation if ownership cannot be established before it.
    const before = verify(await client.retrieve(paymentKey));
    let p = before;
    if (op === 'confirm') {
      verify(before, orderId, amount);
      if (before.status === 'IN_PROGRESS') {
        p = verify(await client.confirm({ paymentKey, orderId, amount }), orderId, amount);
      } else if (before.status !== 'DONE') reject('PAYMENT_RECONCILIATION_REQUIRED',409);
    }
    if (op === 'cancel') {
      if (!['DONE','PARTIAL_CANCELED'].includes(before.status) || !positive(before.balanceAmount)
          || before.balanceAmount < amount) reject('PAYMENT_RECONCILIATION_REQUIRED',409);
      p = verify(await client.cancel(paymentKey, reason, amount, paymentKey + ':' + operationId),
        before.orderId, before.totalAmount);
    }
    // Preserve transaction details for NOEUL, omit raw credentials and personal fields.
    const fields = ['mId','orderId','paymentKey','currency','status','method','totalAmount','balanceAmount',
      'lastTransactionKey','isPartialCancelable','version','type','requestedAt','approvedAt','useEscrow',
      'cultureExpense','suppliedAmount','vat','taxFreeAmount','taxExemptionAmount','country','receipt',
      'easyPay','discount','failure','cashReceipt','cashReceipts'];
    const result = Object.fromEntries(fields.filter(k => k in p).map(k => [k, p[k]]));
    if (p.card) {
      const { issuerCode, acquirerCode, installmentPlanMonths, isInterestFree, cardType, ownerType, amount, approveNo } = p.card;
      result.card = { issuerCode, acquirerCode, installmentPlanMonths, isInterestFree, cardType, ownerType, amount, approveNo };
    }
    result.cancels = p.cancels?.map(({ transactionKey, cancelStatus, cancelAmount, refundableAmount, canceledAt,
      taxFreeAmount, taxExemptionAmount, receiptKey, easyPayDiscountAmount }) => ({
      transactionKey, cancelStatus, cancelAmount, refundableAmount, canceledAt, taxFreeAmount,
      taxExemptionAmount, receiptKey, easyPayDiscountAmount,
    }));
    return result;
  }

  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    res.setHeader('content-type','application/json');
    res.setHeader('cache-control','no-store');
    try {
      if (req.method !== 'POST' || req.url !== '/v1/noeul') reject('NOT_FOUND',404);
      if (req.headers.origin || req.headers.authorization) reject('UNAUTHORIZED',401);
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') reject('INVALID_REQUEST',415);
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) reject();
      }
      if (!authenticateRelay(token, req.headers, body, claim)) reject('UNAUTHORIZED',401);
      let input;
      try { input = JSON.parse(body); } catch { reject(); }
      if (!input || typeof input !== 'object') reject();
      res.end(JSON.stringify(await execute(input)));
    } catch (err) {
      res.statusCode = err instanceof PaymentError ? err.status : 503;
      const code = err instanceof PaymentError ? err.code : 'RELAY_UNAVAILABLE';
      if (res.statusCode !== 401) console.error('[relay]', requestId, code, err?.providerCode || '');
      res.end(JSON.stringify({ code, requestId, providerCode: err?.providerCode, providerStatus: err?.providerStatus }));
    }
  });
}
