import { colorLabel, lengthLabel } from './storeLabels.js';

// The same listing is used in Commerce Manager and on the order summary.
export function metaListing(product, variant) {
  const color = variant.color === 'Sky' ? '스카이블루' : colorLabel(variant.color) || '기본';
  const size = [variant.size || 'FREE', lengthLabel(variant.length_type)].filter(Boolean).join(' ');
  const name = (product.name_ko || product.name_en || product.sku || '').trim();
  const suffix = ' - ' + color + ' / ' + size;
  return { color, size, title: name.slice(0, Math.max(0, 150 - suffix.length)) + suffix };
}
