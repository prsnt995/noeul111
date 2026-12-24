import { describe, expect, it } from 'vitest';
import { buildLine } from '../src/context/CartContext.jsx';
import { groupOrderMedia, optionImage, orderOptions } from '../src/utils/orderOptions.js';
import { renderTemplate } from '../server/services/emailService.js';

const variant = { id: 'long', color: 'Black', size: 'M', length_type: 'Long', stock: 2, active: true };
const media = [
  { product_id: 1, color: 'Cream', url: 'cream.jpg' },
  { product_id: 1, color: 'Black', url: 'draft.jpg', published: false },
  { product_id: 1, color: 'Black', url: 'black.jpg' },
  { product_id: 2, color: 'Cream', url: 'other.jpg' },
];

describe('ordered options', () => {
  it('preserves the original options after a catalogue edit and fills missing legacy fields', () => {
    const saved = { color: 'Cream', size: 'XL', length_type: 'Short' };
    expect(orderOptions(saved, variant)).toEqual(saved);
    expect(orderOptions({ length_type: null }, variant)).toEqual({ color: 'Black', size: 'M', length_type: null });
    expect(orderOptions({}, variant)).toEqual({ color: 'Black', size: 'M', length_type: 'Long' });
  });
  it('uses the purchased colour within each product, ignoring unpublished photos', () => {
    const photos = groupOrderMedia(media);
    expect(optionImage(photos.get(1), 'long', 'BLACK')).toBe('black.jpg');
    expect(optionImage(photos.get(2), 'short', 'Cream')).toBe('other.jpg');
    expect(optionImage(photos.get(2), 'long', 'Black')).toBe('');
    expect(optionImage([...media, { url: 'generic.jpg' }], 'short', 'Red')).toBe('generic.jpg');
    const specific = [...media, { variant_id: 'long', color: 'Black', url: 'long.jpg' }];
    expect(optionImage(specific, 'long', 'Black')).toBe('long.jpg');
    expect(optionImage(specific, 'short', 'Black')).toBe('black.jpg');
  });
  it('refuses a different size or colour even if just one variant is available', () => {
    const product = { price: 100, variants: [{ ...variant, length_type: null }], media };
    expect(buildLine(product, 'S', 'Black').ok).toBe(false);
    expect(buildLine(product, 'M', 'Cream').ok).toBe(false);
    expect(buildLine(product, 'M', 'Black').line.image_url).toBe('black.jpg');
  });
  it('distinguishes similar items in HTML and text confirmations and escapes HTML', () => {
    const item = { name: '팬츠 <A>', size: 'XL', color: 'Cream', length_type: 'Short', quantity: 1 };
    const email = renderTemplate('order-confirmation', {
      items: [item, { ...item, length_type: 'Long', quantity: 2 }, { name: '니트', quantity: 1 }],
    });
    for (const part of [email.html, email.text]) {
      expect(part).toContain('XL / 숏 / 크림 × 1');
      expect(part).toContain('XL / 롱 / 크림 × 2');
      expect(part).toContain('니트 × 1');
    }
    expect(email.html).toContain('팬츠 &lt;A&gt;');
    expect(email.html).not.toContain('<A>');
  });
});
