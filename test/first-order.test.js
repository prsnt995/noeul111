import { describe, expect, it, vi } from 'vitest';
import { FIRST_CODE, firstOrderDiscount } from '../src/utils/firstOrder.js';
import { winterSavings, winterRate, automaticSavings } from '../src/utils/winter.js';
import { canUseFirstOrder, firstOrderClaimGuard } from '../api/firstOrder.js';
import { currentCampaign } from '../api/winter.js';
import { checkoutSavings } from '../src/utils/offers.js';

const active = { firstOrder: true, eligible: true };
const trousers = { product_id: 427, unit_price: 18333, quantity: 1, is_new: true };
const asDb = (rows) => {
  const builder = {
    from: vi.fn(() => builder),
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    or: vi.fn(() => builder),
    limit: vi.fn(async () => rows),
    maybeSingle: vi.fn(async () => rows),
  };
  return builder;
};
describe('First purchase pricing', () => {
  it('reproduces each KRW target including multiple units', () => {
    for (let price = 3100; price <= 43000; price += 100) {
      const unit_price = Math.round(price / 0.9);
      for (const quantity of [1, 2, 7]) {
        const discount = firstOrderDiscount([{ ...trousers, unit_price, quantity }]);
        expect(quantity * unit_price - discount).toBe(price * quantity);
      }
    }
  });
  it('keeps the two-colour set and the full basket at the same price on the server and in the cart', () => {
    const variants = [
      { id: 'a', product_id: 1, products: { name_ko: '1+1 양말 2켤레' } },
      { id: 'b', product_id: 1, products: { name_ko: '1+1 양말 2켤레' } },
      { id: 'c', product_id: 427, products: {} },
    ];
    const lines = variants.map((v) => ({
      variant_id: v.id,
      quantity: v.id === 'c' ? 2 : 1,
      unit_price: v.id === 'c' ? 18333 : 15000,
    }));
    const cart = lines.map((l, i) => ({
      ...l,
      product_id: variants[i].product_id,
      offer: i === 2 ? null : { type: 'mix' },
    }));
    const total =
      lines.reduce((s, l) => s + l.quantity * l.unit_price, 0) - checkoutSavings(lines, variants);
    expect(total - firstOrderDiscount(lines, variants)).toBe(33000 + 13500);
    expect(total - winterSavings(cart, active, FIRST_CODE)).toBe(46500);
    expect(automaticSavings(lines, variants, active, null)).toBe(0);
  });
  it('does not apply the old 5% promotion or show the coupon on subsequent orders', () => {
    expect(winterRate(trousers, active, FIRST_CODE)).toBe(10);
    expect(winterRate(trousers, active, null)).toBe(0);
    expect(winterRate(trousers, { ...active, eligible: false }, FIRST_CODE)).toBe(0);
    expect(winterSavings([trousers], active, null)).toBe(0);
    expect(winterSavings([trousers], { ...active, eligible: false }, FIRST_CODE)).toBe(0);
  });
  it('checks configuration and availability', async () => {
    const row = {
      code: FIRST_CODE,
      amount: 10,
      discount_type: 'percentage',
      minimum: 0,
      used: 0,
      reserved: 0,
      limit_count: 2,
      starts_at: '2025-01-01',
      ends_at: '2099-01-01',
    };
    expect(await currentCampaign(asDb({ data: row }))).toMatchObject({ firstOrder: true });
    for (const change of [
      { amount: 20 },
      { used: 1, reserved: 1 },
      { max_discount: 1200 },
      { minimum: 1000 },
    ]) {
      expect(await currentCampaign(asDb({ data: { ...row, ...change } }))).toBeNull();
    }
  });
  it('checks the order history of the signed-in buyer and fails closed', async () => {
    const clean = asDb({ data: [] });
    expect(await canUseFirstOrder(clean, 'buyer')).toBe(true);
    expect(clean.eq).toHaveBeenCalledWith('user_id', 'buyer');
    expect(clean.or).toHaveBeenCalledWith('status.not.in.(expired,canceled),paid_at.not.is.null');
    for (const [rows, status] of [
      [{ data: [{ id: 'placed' }] }, 409],
      [{ error: new Error('offline') }, 503],
    ]) {
      const next = vi.fn();
      const res = { status: vi.fn(() => res), json: vi.fn() };
      await firstOrderClaimGuard(() => asDb(rows))(
        { body: { code: ' noeul10 ' }, locals: { session: { user_id: 'buyer' } } },
        res,
        next,
      );
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(status);
    }
  });
});
