import { expect, it, vi } from 'vitest';
import { parseSelection, resolveSelection, rememberSelection, resumeSelection } from '../src/utils/metaCheckout.js';
import { buildLine } from '../src/context/CartContext.jsx';
import { offerSavings } from '../src/utils/offers.js';

const id = 'e44fb17a-1c9d-4a99-967f-addacbcb916e';
const second = '58001e3c-9b89-4479-865d-a4cdc1395d25';
const variant = { id, size: 'XXL', color: 'Cream', length_type: 'Long', stock: 4, reserved: 1 };
const pants = { id: 1, name_ko: '팬츠', slug: 'pants', price: 20000, variants: [variant] };
const socks = { id: 2, name_ko: '1+1 양말 2켤레', slug: 'socks', price: 5000, variants: [{ ...variant, id: second }] };
const select = value => parseSelection('products=' + value);
const resolve = (value, products = [pants, socks]) => resolveSelection(select(value), products, buildLine);

it('uses exact options, quantities, and live prices, keeping Meta order', () => {
  const input = select(second + '%3A1%2C' + id + ':1,' + id.toUpperCase() + ':2&price=1&coupon=WINTER');
  expect(input.coupon).toBe('WINTER');
  const { items } = resolveSelection(input, [pants, socks], buildLine);
  expect(items[1]).toMatchObject({ variant_id: id, size: 'XXL', length_type: 'Long', color_ko: 'Cream', quantity: 3, unit_price: 20000 });
  expect(items[0]).toMatchObject({ variant_id: second, quantity: 2 });
  expect(offerSavings(items)).toBe(5000);
});
it.each(['', 'unknown:1', id, id + ':0', id + ':-2', id + ':1.2', id + ':100', id + ':99,' + id + ':1',
  id + ':1&products=' + id + ':2', id + ':1&coupon=' + 'x'.repeat(65), Array(51).fill(id + ':1').join(',')])(
  'rejects invalid selections (%#)', value => expect(select(value)).toBeNull());
it('never silently substitutes or drops stale, reserved or ambiguous products', () => {
  expect(resolve(id + ':1,' + second + ':1', [pants]).items).toBeUndefined();
  expect(resolve(id + ':4').error).toBeTruthy();
  expect(resolve(second + ':2').href).toBe('/product/socks');
  expect(resolve(id + ':1', [{ ...pants, variants: [{ ...variant, active: false }] }]).error).toBeTruthy();
});
it('restores only validated items once after login and expires abandoned logins', () => {
  const store = new Map();
  vi.stubGlobal('sessionStorage', { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) });
  vi.useFakeTimers();
  try {
    const input = select(id + ':2&redirect=https://example.org&coupon=SALE');
    expect(rememberSelection(input)).toBe(true);
    expect(resumeSelection()).toBe('/checkout/meta?products=' + id + '%3A2&coupon=SALE');
    expect(resumeSelection()).toBeNull();
    rememberSelection(input);
    vi.advanceTimersByTime(16 * 60000);
    expect(resumeSelection()).toBeNull();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
