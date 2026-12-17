// Ignore pre-rollout fees until a new policy is explicitly saved in admin.
export const FREE_SHIPPING = Object.freeze({ version: 2, threshold: 0, fee: 0, socks_fee: 0, socks_free_pairs: 1 });

export function shippingPolicy(value) {
  if (value?.version !== FREE_SHIPPING.version) return FREE_SHIPPING;
  const { threshold, fee, socks_fee, socks_free_pairs } = value;
  if (![threshold, fee, socks_fee, socks_free_pairs].every(n => Number.isSafeInteger(n) && n >= 0)) return FREE_SHIPPING;
  return { version: FREE_SHIPPING.version, threshold, fee, socks_fee, socks_free_pairs };
}

function isSocksProduct(product) {
  const slug = String(product?.categories?.slug || product?.category || product?.category_slug || '').toLowerCase();
  if (slug === 'socks' || slug === 'sock') return true;
  const name = `${product?.name_ko || ''} ${product?.name_en || ''} ${product?.name || ''}`.toLowerCase();
  return name.includes('sock') || name.includes('양말') || name.includes('삭스');
}

export function calculateShippingFee(lines, variants, cfg, subtotal, discount) {
  if (!Array.isArray(lines) || lines.length === 0) return 0;
  const c = cfg || FREE_SHIPPING;
  let sockQty = 0;
  let hasOther = false;
  for (const line of lines) {
    const variant = (variants || []).find(v => v.id === line.variant_id);
    const product = variant?.products || {};
    if (isSocksProduct(product)) sockQty += Number(line.quantity || 0);
    else hasOther = true;
  }
  if (!hasOther) {
    return (sockQty >= 1 && sockQty < (c.socks_free_pairs || 1)) ? (c.socks_fee || 0) : 0;
  }
  // Mixed / other products: general rule.
  const net = (subtotal || 0) - (discount || 0);
  return net >= (c.threshold || 0) ? 0 : (c.fee || 0);
}
