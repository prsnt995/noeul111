import { FIRST_CODE, FIRST_RATE, firstOrderDiscount } from './firstOrder.js';
import { offerSavings, productOffer } from './offers.js';

export const WINTER_CODE = 'NOEUL6';
export const WINTER_SLOTS = ['winter', 'cozy', 'denimLeft', 'denimRight'];
export const WINTER_KEY = 'winter_banner_';
export function campaignActive(row, now = Date.now()) {
  return (
    row?.code === WINTER_CODE &&
    row.discount_type === 'percentage' &&
    row.amount === 6 &&
    row.minimum === 0 &&
    !row.max_discount &&
    row.used + (row.reserved || 0) < row.limit_count &&
    Date.parse(row.starts_at) <= now &&
    now < Date.parse(row.ends_at)
  );
}
export function winterRate(product, active, code) {
  if (code === FIRST_CODE) return active?.firstOrder && active.eligible !== false ? FIRST_RATE : 0;
  if (!active) return 0;
  if (code === WINTER_CODE) return 6;
  return !active.firstOrder && !code && product?.is_new ? 5 : 0;
}
export const krwOff = (amount, rate) => Math.round((amount * rate) / 100);
export function winterSavings(lines, active, code) {
  if (active?.firstOrder && code === FIRST_CODE && active.eligible !== false)
    return firstOrderDiscount(lines);
  if (!active || (active.firstOrder && !code) || (code && code !== WINTER_CODE)) return 0;
  const applicable = code ? lines : lines.filter((item) => item.is_new);
  const base =
    applicable.reduce((sum, item) => sum + item.unit_price * item.quantity, 0) -
    offerSavings(applicable);
  return krwOff(base, code ? 6 : 5);
}
// A claimed coupon is applied by the order service itself, never a second time here.
export function automaticSavings(lines, variants, active, couponCode) {
  if (!active || active.firstOrder || couponCode) return 0;
  const byID = new Map(variants.map((v) => [v.id, v]));
  return winterSavings(
    lines.map((line) => {
      const v = byID.get(line.variant_id);
      return {
        ...line,
        product_id: v.product_id,
        is_new: v.products.is_new,
        offer: productOffer(v.products),
      };
    }),
    active,
    null,
  );
}
export function bannerValue(input, base, bucket) {
  if (!input || ![input.x, input.y].every((v) => Number.isInteger(v) && v >= 0 && v <= 100))
    return null;
  if (input.url === '') return { url: '', x: input.x, y: input.y };
  try {
    const url = new URL(input.url);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.origin !== new URL(base).origin ||
      !url.pathname.startsWith('/storage/v1/object/public/' + bucket + '/') ||
      url.search ||
      url.hash ||
      !/\.(png|jpe?g|webp|avif|gif)$/i.test(url.pathname)
    )
      return null;
    return { url: url.href, x: input.x, y: input.y };
  } catch {
    return null;
  }
}
