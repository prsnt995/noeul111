// The catalogue price for these 1+1 lines covers the two chosen units.
export function productOffer(product) {
  return /^1\+1\s/.test(product?.name_ko || '') && /2(켤레|쌍)$/.test(product.name_ko)
    ? { type: 'mix' } : product?.offer;
}

export function incompleteBundle(lines, variants) {
  const counts = new Map();
  for (const line of lines) {
    const variant = variants.find(v => v.id === line.variant_id);
    if (productOffer(variant?.products)?.type === 'mix') {
      counts.set(variant.product_id, (counts.get(variant.product_id) || 0) + line.quantity);
    }
  }
  return [...counts.values()].some(count => count < 2);
}

export function validOffer(offer) {
  if (offer === null || offer?.type === 'bogo') return true;
  const rates = offer?.rates;
  return offer?.type === 'volume' && Array.isArray(rates) && rates.length === 3 &&
    rates.every((n, i) => Number.isInteger(n) && n > 0 && n < 100 && (!i || n >= rates[i - 1]));
}

// Apply one offer per product across sizes and colours. Round once per product in KRW.
export function offerSavings(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (!line.product_id || !line.offer || (line.offer.type !== 'mix' && !validOffer(line.offer))) continue;
    if (!groups.has(line.product_id)) groups.set(line.product_id, []);
    groups.get(line.product_id).push(line);
  }
  let savings = 0;
  for (const group of groups.values()) {
    const quantity = group.reduce((n, l) => n + l.quantity, 0);
    if (quantity < 2) continue;
    const offer = group[0].offer;
    if (offer.type === 'mix') {
      const prices = group.flatMap(l => Array(l.quantity).fill(l.unit_price)).sort((a, b) => a - b);
      const extra = prices.slice(1, -1).reduce((a, b) => a + b, 0);
      savings += prices[0] + Math.round(extra * Math.min(quantity - 2, 4) * 5 / 100);
    } else if (offer.type === 'volume') {
      const gross = group.reduce((n, l) => n + l.unit_price * l.quantity, 0);
      savings += Math.round(gross * offer.rates[Math.min(quantity, 4) - 2] / 100);
    } else {
      let free = Math.floor(quantity / 2);
      for (const line of group.sort((a, b) => a.unit_price - b.unit_price)) {
        const count = Math.min(free, line.quantity);
        savings += count * line.unit_price;
        free -= count;
      }
    }
  }
  return savings;
}

// Only server-fetched variants supply product identity and offer settings.
export function checkoutSavings(lines, variants) {
  return offerSavings(lines.map(line => {
    const v = variants.find(row => row.id === line.variant_id);
    return { ...line, product_id: v.product_id, offer: productOffer(v.products) };
  }));
}
