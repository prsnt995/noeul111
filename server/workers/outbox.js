import { getAdminClient, sleep, newLeaseToken, alertOps } from './client.js';
import { notificationService } from '../services/notificationService.js';
import { orderOptions } from '../../src/utils/orderOptions.js';

let workerRunning = false;

// Transactional-outbox dispatcher over app.outbox (migration 001).
// Lease protocol: claim with a conditional update on lease_until so two
// workers can never process the same event. Handlers are idempotent by
// effect_key; at-least-once delivery yields one business effect.
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 5;
const backoffMs = attempts => Math.min(1000 * 2 ** attempts, 300_000);

async function fetchOrder(supabase, orderId) {
  const { data } = await supabase.from('orders').select('*').eq('id', orderId).maybeSingle();
  return data || null;
}

async function fetchOrderItems(supabase, orderId) {
  const { data, error } = await supabase
    .from('order_items')
    .select('quantity,unit_price,snapshot,product_variants(sku,color,size,length_type,products(name_ko,name_en))')
    .eq('order_id', orderId);
  if (error) throw error;
  return (data || []).map(item => ({
    name: item.product_variants?.products?.name_ko
      || item.product_variants?.products?.name_en
      || item.snapshot?.sku
      || '상품',
    sku: item.snapshot?.sku || item.product_variants?.sku || '',
    ...orderOptions(item.snapshot, item.product_variants),
    quantity: item.quantity,
    unit_price: item.unit_price,
  }));
}

// A failed send must fail the event so the outbox retries it. Returning
// `success:false` without throwing used to mark undelivered mail as done.
async function sendOrThrow(promise) {
  const result = await promise;
  if (!result || !result.success) throw new Error(result?.error || 'NOTIFICATION_FAILED');
  return result;
}

async function dispatch(supabase, event) {
  const payload = typeof event.payload === 'string' ? JSON.parse(event.payload || '{}') : (event.payload || {});
  const order = payload.order_id ? await fetchOrder(supabase, payload.order_id) : null;
  switch (event.kind) {
    case 'ORDER_CREATED': {
      if (!order) throw new Error('ORDER_NOT_FOUND');
      const items = await fetchOrderItems(supabase, order.id);
      await sendOrThrow(notificationService.sendOrderConfirmation({ ...order, items }));
      break;
    }
    case 'ORDER_CANCELED':
    case 'ORDER_EXPIRED':
      if (!order) throw new Error('ORDER_NOT_FOUND');
      await sendOrThrow(notificationService.sendCancellationNotification({ ...order, cancel_reason: event.kind === 'ORDER_EXPIRED' ? '결제 기한 만료' : (order.cancel_reason || '고객 요청') }));
      break;
    case 'PAYMENT_CONFIRMED':
      if (!order) throw new Error('ORDER_NOT_FOUND');
      await sendOrThrow(notificationService.sendPaymentNotification(order));
      break;
    // A captured payment whose stock/coupon finalization was deferred. The
    // admin console shows the row; this event only raises an ops alert.
    case 'PAYMENT_NEEDS_REVIEW':
      await alertOps('payment.needs_review', {
        order_id: payload.order_id || null,
        reason: payload.reason || null,
      });
      break;
     default: {
        await supabase.from('outbox').update({ dead_at: new Date().toISOString(), last_error: `Unknown outbox kind: ${event.kind}`, lease_until: null, lease_token: null }).eq('id', event.id);
        await alertOps('outbox.dead_letter', { kind: event.kind, effect_key: event.effect_key, error: `Unknown outbox kind: ${event.kind}` });
      }
   }
 }

// Process at most `limit` due events once. Exported so serverless deployments
// can drain the queue from a cron endpoint instead of a long-lived loop.
export async function runOutboxBatch({ supabase = getAdminClient(), limit = 10 } = {}) {
  if (!supabase) return { processed: 0, failed: 0, empty: true, skipped: true };
  const now = new Date().toISOString();
  const { data: events, error: fetchErr } = await supabase
    .from('outbox')
    .select('*')
    .is('done_at', null)
    .is('dead_at', null)
    .lte('available_at', now)
    .or(`lease_until.is.null,lease_until.lt.${now}`)
    .order('available_at', { ascending: true })
    .limit(limit);
  if (fetchErr) {
    console.error('[outbox] fetch failed:', fetchErr.message || fetchErr);
    throw fetchErr;
  }
  if (!events || events.length === 0) return { processed: 0, failed: 0, empty: true };

  let processed = 0;
  let failed = 0;
  for (const event of events) {
    const token = newLeaseToken();
    const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
    const { data: claimed, error: claimErr } = await supabase
      .from('outbox')
      .update({ lease_until: leaseUntil, lease_token: token })
      .eq('id', event.id)
      .is('done_at', null)
      .or(`lease_until.is.null,lease_until.lt.${now}`)
      .select('id')
      .maybeSingle();
    if (claimErr) {
      console.error('[outbox] lease claim failed:', claimErr.message || claimErr);
      throw claimErr;
    }
    if (!claimed) continue;

     try {
       await dispatch(supabase, event);
       const { error: doneErr } = await supabase.from('outbox').update({ done_at: new Date().toISOString(), last_error: null, lease_until: null, lease_token: null }).eq('id', event.id);
       if (doneErr) console.error('[outbox] done update failed:', doneErr.message || doneErr);
       processed += 1;
     } catch (err) {
      failed += 1;
      const attempts = (event.attempts || 0) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await supabase.from('outbox').update({ dead_at: new Date().toISOString(), last_error: String(err?.message || err) }).eq('id', event.id);
        await alertOps('outbox.dead_letter', { kind: event.kind, effect_key: event.effect_key, error: String(err?.message || err) });
      } else {
        await supabase.from('outbox').update({ attempts, last_error: String(err?.message || err), available_at: new Date(Date.now() + backoffMs(attempts)).toISOString(), lease_until: null, lease_token: null }).eq('id', event.id);
      }
    }
  }
  return { processed, failed, empty: false };
}

export async function startOutboxWorker() {
  const supabase = getAdminClient();
  if (!supabase) { console.log('[Outbox] Supabase not configured. Worker skipped.'); return; }
  if (workerRunning) { console.log('[Outbox] Worker already running.'); return; }
  workerRunning = true;
  console.log('[Outbox] Worker started.');

  while (workerRunning) {
    try {
      const result = await runOutboxBatch({ supabase });
      if (result.empty) { await sleep(5000); continue; }
    } catch (err) {
      console.error('[Outbox] Worker error:', err.message);
    }
    await sleep(3000);
  }
}

export function stopOutboxWorker() { workerRunning = false; console.log('[Outbox] Worker stopped.'); }
export { workerRunning };
