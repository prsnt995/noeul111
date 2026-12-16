// Run only on the merchant's managed host. No general-purpose PG proxy.
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createTossClient, PaymentError } from './toss.js';

const reject = (code = 'INVALID_REQUEST', status = 400) => { throw new PaymentError(code, status); };
const positive = n => Number.isSafeInteger(n) && n > 0;
const validOrder = s => typeof s === 'string' && /^NE[A-Z0-9_-]{4,62}$/.test(s);

export function createNoeulRelay(env, provider) {
  const { TOSS_EXPECTED_MID: mid, TOSS_CLIENT_KEY: clientKey, TOSS_RELAY_TOKEN: token, TOSS_SECRET_KEY: secretKey } = env;
  if (!/^live_gck_\S+$/.test(clientKey || '') || !/^[A-Za-z0-9_-]{4,64}$/.test(mid || '') || !/^[a-zA-Z0-9_-]{43,128}$/.test(token || '')
      || !/^live_gsk_\S+$/.test(secretKey || '')) throw new Error('Invalid relay configuration');
  const client = provider || createTossClient({ secretKey, timeoutMs: 22000, redactErrors: true });
  const auth = Buffer.from('Bearer ' + token);

  async function execute(input) {
    const { op, paymentKey, orderId, amount, reason, operationId } = input;
    if (input.mid !== mid) reject('PAYMENT_MID_MISMATCH', 409);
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
    const { mId, currency, status, method, totalAmount, balanceAmount, lastTransactionKey, isPartialCancelable } = p;
    const cancels = p.cancels?.map(({ transactionKey, cancelStatus, cancelAmount, refundableAmount }) =>
      ({ transactionKey, cancelStatus, cancelAmount, refundableAmount }));
    return { mId, paymentKey, orderId: p.orderId, currency, status, method, totalAmount, balanceAmount,
      lastTransactionKey, isPartialCancelable, cancels };
  }

  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    res.setHeader('content-type','application/json');
    res.setHeader('cache-control','no-store');
    try {
      if (req.method !== 'POST' || req.url !== '/v1/noeul') reject('NOT_FOUND',404);
      const supplied = Buffer.from(req.headers.authorization || '');
      if (supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) reject('UNAUTHORIZED',401);
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) reject();
      }
      let input;
      try { input = JSON.parse(body); } catch { reject(); }
      if (!input || typeof input !== 'object') reject();
      res.end(JSON.stringify(await execute(input)));
    } catch (err) {
      res.statusCode = err instanceof PaymentError ? err.status : 503;
      res.end(JSON.stringify({ code: err instanceof PaymentError ? err.code : 'RELAY_UNAVAILABLE' }));
    }
  });
}
