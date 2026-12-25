import { expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { catalogCsv, catalogRows, loadCatalog } from '../api/metaCatalog.js';
import { MetaOrderSummary } from '../src/components/MetaOrderSummary.jsx';
import { buildLine } from '../src/context/CartContext.jsx';
import { resolveSelection, parseSelection } from '../src/utils/metaCheckout.js';

const one = { id: '7c35e65e-def6-48ba-af6c-e785eee3bb2f', size: 'M', color: 'Beige', length_type: 'Short', stock: 5, reserved: 1 };
const two = { ...one, id: 'e44fb17a-1c9d-4a99-967f-addacbcb916e', color: 'Cream', size: 'XXL', length_type: 'Long' };
const product = {
  id: 1, sku: '5502', slug: '5502-arqwcv', price: 41000, name_ko: '플랩 포켓 커브드 팬츠',
  categories: { slug: 'pants' }, description_ko: 'a "quote",\nsecond', gender: 'women',
  variants: [one, two], media: [{ url: 'https://example.org/cover' }, { url: 'https://example.org/cream', color: 'Cream' }],
};
it('keeps the same item ID across regular price, discount, surcharge, sold-out and restocked states', () => {
  const first = (price, discount_price, values) => [...catalogRows({ ...product, price, discount_price, variants: [{ ...one, ...values }] })][0];
  expect(first(41000, null, {}).slice(0, 7)).toEqual([one.id, '5502', '플랩 포켓 커브드 팬츠 - 베이지 / M 숏', 'a "quote", · second', 'in stock', 'new', '41000 KRW']);
  expect(first(42000, 38000, { price_delta: 1000, stock: 1 }).slice(4, 7)).toEqual(['out of stock', 'new', '39000 KRW']);
  expect(first(42000, null, { stock: 2 }).slice(4, 7)).toEqual(['in stock', 'new', '42000 KRW']);
  expect([...catalogRows(product)][1][8]).toBe('https://example.org/cream');
  expect(catalogCsv([product])).toContain('"a ""quote"", · second"');
});
it('excludes unpublished options and rejects duplicate or empty exports', () => {
  expect([...catalogRows({ ...product, is_active: false })]).toHaveLength(0);
  expect([...catalogRows({ ...product, variants: [{ ...one, active: false }] })]).toHaveLength(0);
  expect([...catalogRows({ ...product, media: [{ url: 'https://example.org/p', published: false }] })]).toHaveLength(0);
  expect(() => catalogCsv([])).toThrow();
  expect(() => catalogCsv([product, product])).toThrow();
});
it('keeps a two-pair offer unavailable until a whole set is in stock', () => {
  const mix = { ...product, name_ko: '1+1 양말 2켤레', variants: [{ ...one, stock: 2 }, two] };
  expect([...catalogRows(mix)].map(r => r[4])).toEqual(['out of stock', 'in stock']);
  const { items } = resolveSelection(parseSelection('products=' + two.id + ':1'), [mix], buildLine);
  expect(items[0]).toMatchObject({ catalogQuantity: 1, quantity: 2 });
  const summary = renderToStaticMarkup(React.createElement(MetaOrderSummary, { items, showSubtotal: true }));
  expect(summary).toContain('상품 소계</span><span>41,000원');
  expect(summary).not.toContain('82,000원');
});
it('shows the exact Meta titles and cart quantities to signed-out and signed-in shoppers', () => {
  const sel = parseSelection('products=' + one.id + '%3A3%2C' + two.id + '%3A2&cart_origin=meta_shops');
  const { items } = resolveSelection(sel, [product], buildLine);
  const html = renderToStaticMarkup(React.createElement(MetaOrderSummary, { items }));
  expect(html).toContain('선택 상품 2종 · 총 수량 5개');
  expect(html).toContain('data-quantity="3"');
  expect(html).toContain('data-quantity="2"');
  expect(html).not.toContain('상품 소계');
  const guest = renderToStaticMarkup(React.createElement(MetaOrderSummary, { items, showSubtotal: true }));
  expect(guest).toContain('상품금액 123,000원');
  expect(guest).toContain('상품금액 82,000원');
  expect(guest).toContain('상품 소계</span><span>205,000원');
  for (const row of catalogRows(product)) expect(html).toContain(row[2]);
});
it('reads beyond one page and fails safely if any page is missing', async () => {
  const all = Array.from({ length: 225 }, (_, i) => ({ id: i + 1 }));
  const db = {
    from() { return this; }, select() { return this; }, eq() { return this; }, order() { return this; },
    gt(key, id) { this.after = id; return this; },
    limit(n) { return { data: all.filter(v => v.id > this.after).slice(0, n) }; },
  };
  expect(await loadCatalog(db, p => p)).toEqual(all);
  await expect(loadCatalog({ ...db, limit: () => ({ error: true }) }, p => p)).rejects.toThrow();
});
