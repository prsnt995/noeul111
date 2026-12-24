// Prefer the order-time selection even if the catalogue changes later.
// A saved null length means there was no separate length to choose.
export function orderOptions(snapshot, variant) {
  return {
    size: snapshot?.size || variant?.size || '',
    color: snapshot?.color || variant?.color || '',
    length_type: snapshot?.length_type !== undefined ? snapshot.length_type : variant?.length_type || null,
  };
}

const colorKey = value => String(value || '').trim().toLowerCase();

// Rows arrive in storefront display order. Never use a photo labelled as
// another colour just because it is the product's cover.
export function optionImage(rows, variantId, color) {
  const key = colorKey(color);
  let sameColor = '';
  let generic = '';
  for (const m of rows || []) {
    if (!m.url || m.published === false) continue;
    const tag = colorKey(m.color);
    if (tag && key && tag !== key) continue;
    if (m.variant_id) {
      if (m.variant_id === variantId) return m.url;
      continue;
    }
    if (tag && tag === key) sameColor ||= m.url;
    if (!tag) generic ||= m.url;
  }
  return sameColor || generic;
}

export function groupOrderMedia(rows) {
  const byProduct = new Map();
  for (const row of rows || []) {
    if (!byProduct.has(row.product_id)) byProduct.set(row.product_id, []);
    byProduct.get(row.product_id).push(row);
  }
  return byProduct;
}
