import { describe, expect, it } from 'vitest';
import { homeCatalog, homePrice, sortHomeItems } from '../src/utils/homeCatalog.js';
import { WINTER_CODE } from '../src/utils/winter.js';

const item = (id, extra = {}) => ({ id, stock: 3, price: 30500, ...extra });
const feed = (products) => homeCatalog([{ slug: 'pants', products }], [['pants']]);

describe('NOEUL homepage categories', () => {
  it('omits hidden, unavailable, invalid and repeated listings', () => {
    const groups = feed([
      item(1),
      item(2, { is_active: false }),
      item(1),
      item(3, { stock: 0 }),
      item(4, { price: null }),
    ]);
    expect(groups.count).toBe(1);
    expect(groups.sections[0].items).toEqual([item(1)]);
  });
  it('keeps the knit shortcut separate from real category sections', () => {
    const cardigan = item(1, { name_ko: '가디건', is_new: true });
    const socks = item(2, { name_ko: '니트 양말' });
    const groups = homeCatalog(
      [
        { slug: 'jackets', products: [cardigan] },
        { slug: 'socks', products: [socks] },
      ],
      [['knits'], ['jackets']],
    );
    expect(groups.count).toBe(2);
    expect(groups.sections.map((s) => s.slug)).toEqual(['jackets', 'socks']);
    expect(groups.sections.flatMap((s) => s.items)).toEqual([cardigan, socks]);
  });
  it('keeps every item in its section in menu order regardless of new status', () => {
    const groups = homeCatalog(
      [
        { slug: 'socks', products: [item(4, { is_new: true }), item(5)] },
        {
          slug: 'pants',
          products: [item(1), item(2, { is_new: true }), item(3, { is_new: true })],
        },
      ],
      [['pants'], ['socks']],
    );
    expect(groups.sections.map((s) => s.items.map((p) => p.id))).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
  });
  it('handles empty catalogs', () => {
    expect(feed([])).toEqual({ count: 0, sections: [] });
  });
  it('sorts by the shown price, applies a single discount and does not mutate the source', () => {
    const a = item(1, { is_new: true, created_at: '2026-12-20' });
    const b = item(2, { discount_price: 30000, created_at: '2026-12-22' });
    const items = [b, a];
    expect(homePrice(a, true)).toBe(28975);
    expect(homePrice(a, true, WINTER_CODE)).toBe(28670);
    expect(homePrice(a, false)).toBe(30500);
    expect(sortHomeItems(items, 'asc', true)).toEqual([a, b]);
    expect(sortHomeItems(items, 'desc', true)).toEqual([b, a]);
    expect(sortHomeItems([a, b], 'recent')).toEqual([b, a]);
    expect(items).toEqual([b, a]);
  });
});
