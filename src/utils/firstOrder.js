import { offerSavings, productOffer } from './offers.js';

export const FIRST_CODE = 'NOEUL10';
export const FIRST_RATE = 10;

// Round once per item, then apply the same product offers to both baskets.
// This preserves the intended KRW price even for multiples and 1+1 sets.
export function firstOrderDiscount(lines, variants) {
  const basket = variants
    ? lines.map((line) => {
        const v = variants.find((row) => row.id === line.variant_id);
        return { ...line, product_id: v.product_id, offer: productOffer(v.products) };
      })
    : lines;
  const net = (rows) =>
    rows.reduce((sum, row) => sum + row.unit_price * row.quantity, 0) - offerSavings(rows);
  const discounted = basket.map((row) => ({
    ...row,
    unit_price: row.unit_price - Math.round((row.unit_price * FIRST_RATE) / 100),
  }));
  return Math.max(0, net(basket) - net(discounted));
}
export const isFirstCoupon = (c) =>
  c?.code === FIRST_CODE &&
  c.discount_type === 'percentage' &&
  c.amount === FIRST_RATE &&
  !c.minimum &&
  !c.max_discount;
