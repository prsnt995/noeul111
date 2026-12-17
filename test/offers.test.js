import { expect, it } from 'vitest';
import { checkoutSavings, offerSavings, validOffer } from '../src/utils/offers.js';

const volume = { type: 'volume', rates: [10, 20, 30] };
const bogo = { type: 'bogo' };
const line = (quantity, offer = volume, unit_price = 10000, product_id = 'top') =>
  ({ quantity, offer, unit_price, product_id });

it.each([[1, 0], [2, 2000], [3, 6000], [4, 12000], [5, 15000]])('prices %i pieces', (qty, savings) => {
  expect(offerSavings([line(qty)])).toBe(savings);
});

it('groups different options of the same product only', () => {
  expect(offerSavings([line(1), line(1, volume, 12000), line(1, volume, 9000, 'hat')])).toBe(2200);
  expect(offerSavings([line(3, bogo), line(2, bogo, 8000)])).toBe(16000);
  expect(offerSavings([line(2, bogo)])).toBe(10000);
});

it('uses database offers for quote and order even if a line claims another offer', () => {
  const variants = [{ id: 'a', product_id: 'top', products: { offer: volume } }];
  const item = { ...line(1, bogo), variant_id: 'a' };
  expect(checkoutSavings([item, item], variants)).toBe(2000);
  expect(checkoutSavings([{ ...item, quantity: 2 }], variants)).toBe(2000);
});

it('validates admin rates and rounds to whole won', () => {
  for (const rates of [[1], [10, 5, 20], [1, 10, 100], [0, 2, 3], [1, 2.5, 3]]) {
    expect(validOffer({ type: 'volume', rates })).toBe(false);
  }
  expect(offerSavings([line(2, { type: 'volume', rates: [15, 25, 35] }, 9999)])).toBe(3000);
  expect(offerSavings([line(4, null)])).toBe(0);
});
