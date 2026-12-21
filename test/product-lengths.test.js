import { describe, expect, it } from 'vitest';
import { buildLine } from '../src/context/CartContext.jsx';
import { orderedLengths, lengthLabel, sizeLabel } from '../src/utils/storeLabels.js';

const variants = ['Long', 'Short', 'Basic'].map((length_type, i) => ({
  length_type, id: 'v' + i, color: 'Black', size: 'M', active: true, stock: 20 + i, reserved: 2,
}));
const product = { id: 1, price: 20000, variants, name_ko: '팬츠' };

describe('Korean garment lengths', () => {
  it('displays offered lengths once in Korean, independent of fetch or toggle order', () => {
    expect(orderedLengths(['Long', 'Short', null, 'Basic', 'Long']).map(lengthLabel))
      .toEqual(['숏', '기본', '롱']);
    expect(orderedLengths(['Long', 'Short'])).toEqual(['Short', 'Long']);
    expect(orderedLengths([null])).toEqual([]);
    expect(sizeLabel('M', 'Basic')).toBe('M / 기본');
    expect(sizeLabel('FREE', null)).toBe('프리');
  });
  it('keeps a separate SKU and available quantity per length', () => {
    for (const v of variants) {
      expect(buildLine(product, 'M', 'Black', 1, v.length_type).line).toMatchObject({
        id: v.id, variant_id: v.id, length_type: v.length_type, max_stock: v.stock - 2,
      });
    }
  });
  it('never substitutes a different length for a missing or inactive one', () => {
    expect(buildLine(product, 'M', 'Black').ok).toBe(false);
    const limited = { ...product, variants: [variants[0], { ...variants[2], active: false }] };
    expect(buildLine(limited, 'M', 'Black', 1, 'Basic').ok).toBe(false);
    const regular = { ...product, variants: [{ ...variants[0], length_type: null }] };
    expect(buildLine(regular, 'M', 'Black').ok).toBe(true);
  });
});
