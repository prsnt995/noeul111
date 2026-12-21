import { describe, it, expect } from 'vitest';
import {
  automaticSavings,
  winterSavings,
  winterRate,
  krwOff,
  WINTER_CODE,
  campaignActive,
  bannerValue,
} from '../src/utils/winter.js';
import { checkoutSavings } from '../src/utils/offers.js';
const sample = {
  code: WINTER_CODE,
  amount: 6,
  discount_type: 'percentage',
  minimum: 0,
  max_discount: null,
  used: 0,
  reserved: 0,
  limit_count: 1000,
  starts_at: '2026-12-21T07:00:00Z',
  ends_at: '2026-12-28T07:00:00Z',
};
const variants = [
  { id: 'a', product_id: 'a1', products: { is_new: true } },
  { id: 'b', product_id: 'b1', products: { is_new: false } },
];
const lines = [
  { variant_id: 'a', unit_price: 38000, quantity: 2 },
  { variant_id: 'b', unit_price: 12000, quantity: 1 },
];
describe('Korean store seasonal offers', () => {
  it('activates at the start, closing after exactly seven days', () => {
    expect(campaignActive(sample, Date.parse(sample.starts_at) - 1)).toBe(false);
    expect(campaignActive(sample, Date.parse(sample.starts_at))).toBe(true);
    expect(campaignActive(sample, Date.parse(sample.ends_at))).toBe(false);
    expect(
      campaignActive({ ...sample, used: 999, reserved: 1 }, Date.parse(sample.starts_at)),
    ).toBe(false);
  });
  it('quotes the new items only, or the claimed coupon on the whole basket', () => {
    expect(automaticSavings(lines, variants, true, null)).toBe(3800);
    expect(automaticSavings(lines, variants, true, WINTER_CODE)).toBe(0);
    expect(automaticSavings(lines, variants, false, null)).toBe(0);
    const basket = lines.map((l, i) => ({ ...l, is_new: variants[i].products.is_new }));
    expect(winterSavings(basket, true, WINTER_CODE)).toBe(5280);
    expect(winterSavings(basket, true, null)).toBe(3800);
    expect(winterSavings(basket, false, WINTER_CODE)).toBe(0);
    expect(winterRate({ is_new: true }, true, WINTER_CODE)).toBe(6);
    expect(winterRate({ is_new: true }, true, null)).toBe(5);
    expect(38000 - krwOff(38000, 6)).toBe(35720);
  });
  it('respects the existing price for the two pieces of a 1+1 product', () => {
    const v = [{ ...variants[0], products: { name_ko: '1+1 골지 양말 2켤레', is_new: true } }];
    expect(checkoutSavings([lines[0]], v)).toBe(38000);
    expect(automaticSavings([lines[0]], v, true, null)).toBe(1900);
    expect(automaticSavings([lines[0]], v, true, WINTER_CODE)).toBe(0);
    expect(
      winterSavings([{ ...lines[0], product_id: 'a1', offer: { type: 'mix' } }], true, WINTER_CODE),
    ).toBe(2280);
  });
  it('accepts a configured media URL or a reset and validates the crop', () => {
    const base = 'https://store.supabase.co',
      bucket = 'product-media';
    const a = {
      url: base + '/storage/v1/object/public/product-media/products/test.webp',
      x: 0,
      y: 87,
    };
    expect(bannerValue(a, base, bucket)).toEqual(a);
    expect(bannerValue({ ...a, url: '' }, base, bucket)?.url).toBe('');
    expect(bannerValue({ ...a, y: 101 }, base, bucket)).toBeNull();
    expect(bannerValue({ ...a, url: 'https://example.com/image.jpg' }, base, bucket)).toBeNull();
  });
});
