import { categoryLabelKo } from './storeLabels.js';
import { krwOff, winterRate } from './winter.js';

export function homeCatalog(categories, shortcuts) {
  const seen = new Set();
  const groups = new Map();
  for (const category of categories || []) {
    const items = [];
    for (const p of category.products || []) {
      if (!p?.id || p.is_active === false || !(p.stock > 0) || !(p.price > 0) || seen.has(p.id))
        continue;
      seen.add(p.id);
      items.push(p);
    }
    if (items.length)
      groups.set(category.slug, {
        slug: category.slug,
        label: categoryLabelKo(category.slug, category.name_ko),
        items,
      });
  }
  const order = [...new Set([...shortcuts.map(([key]) => key), ...groups.keys()])];
  const sections = order.map((key) => groups.get(key)).filter(Boolean);
  return { sections, count: seen.size };
}

export function homePrice(p, campaign, code) {
  const base = p.discount_price || p.price;
  return base - krwOff(base, winterRate(p, campaign, code));
}

export function sortHomeItems(items, sort, campaign, code) {
  if (sort === 'recent') {
    return [...items].sort(
      (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0),
    );
  }
  if (sort === 'asc' || sort === 'desc') {
    const direction = sort === 'asc' ? 1 : -1;
    return [...items].sort(
      (a, b) => direction * (homePrice(a, campaign, code) - homePrice(b, campaign, code)),
    );
  }
  return items;
}
