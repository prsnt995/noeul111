import { describe, expect, it } from 'vitest';
import { FREE_SHIPPING, calculateShippingFee, shippingPolicy } from '../src/utils/shipping.js';

describe('domestic delivery', () => {
  const old = { threshold: 9000, fee: 3000, socks_fee: 3000, socks_free_pairs: 3 };
  const variants = ['socks', 'tops'].map(id => ({ id, products: { category: id } }));
  it.each([[1, 0], [2, 0], [3, 0], [0, 1], [1, 1]])('ships %i socks and %i tops free', (socks, tops) => {
    const lines = variants.map(({ id }, i) => ({ variant_id: id, quantity: i ? tops : socks })).filter(l => l.quantity);
    for (const stored of [null, old, FREE_SHIPPING]) {
      expect(calculateShippingFee(lines, variants, shippingPolicy(stored), 6000, 500)).toBe(0);
    }
  });
  it('respects a later admin policy', () => {
    const updated = shippingPolicy({ ...FREE_SHIPPING, ...old });
    expect(calculateShippingFee([{ variant_id: 'socks', quantity: 1 }], variants, updated, 3000, 0)).toBe(3000);
  });
});
