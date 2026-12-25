import { productOffer } from './offers.js';
import { metaListing } from './metaListing.js';

const entry = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):([1-9]\d?)$/i;
const pendingKey = 'noeul_meta_pending';

export function parseSelection(search) {
  const params = new URLSearchParams(search);
  const parts = (params.get('products') || '').split(',');
  const coupon = (params.get('coupon') || '').trim();
  if (params.getAll('products').length !== 1 || params.getAll('coupon').length > 1 ||
      parts.length > 50 || coupon.length > 64 || /\p{Cc}/u.test(coupon)) return null;
  const quantities = new Map();
  for (const part of parts) {
    const match = entry.exec(part);
    if (!match) return null;
    const id = match[1].toLowerCase();
    const qty = (quantities.get(id) || 0) + Number(match[2]);
    if (qty > 99) return null;
    quantities.set(id, qty);
  }
  return { quantities, coupon };
}

export function resolveSelection({ quantities }, products, buildLine) {
  const options = new Map();
  for (const product of products) {
    for (const variant of product.variants) options.set(variant.id, { product, variant });
  }
  const items = [];
  const sets = new Set();
  for (const [id, count] of quantities) {
    const found = options.get(id);
    if (!found) return { error: '판매가 종료되었거나 찾을 수 없는 상품이 있습니다.' };
    const { product, variant } = found;
    const href = '/product/' + encodeURIComponent(product.slug);
    // A mix listing sells two pairs for one catalogue price. The store applies
    // its bundle discount once per product, so never silently bill extra sets.
    const mix = productOffer(product)?.type === 'mix';
    if (mix && (sets.has(product.id) || count > 1)) {
      return { error: '1+1 상품을 여러 세트 구매하려면 상품 페이지에서 옵션과 금액을 확인해 주세요.', href };
    }
    if (mix) sets.add(product.id);
    const qty = mix ? 2 : count;
    const { line } = buildLine(product, variant.size, variant.color, qty, variant.length_type);
    if (variant.active === false || line?.variant_id !== id || !(line.max_stock >= qty)) {
      return { error: '선택한 옵션의 재고가 부족합니다. 상품 페이지에서 다시 선택해 주세요.', href };
    }
    items.push({ ...line, href, catalogTitle: metaListing(product, variant).title, catalogQuantity: count });
  }
  return { items };
}

// Save only validated catalogue options on explicit login. The destination
// cannot be supplied by a URL or by session storage.
export function rememberSelection({ quantities, coupon }) {
  const query = new URLSearchParams({ products: [...quantities].map(pair => pair.join(':')).join(',') });
  if (coupon) query.set('coupon', coupon);
  try {
    sessionStorage.setItem(pendingKey, JSON.stringify({ query: query.toString(), at: Date.now() }));
    return true;
  } catch { return false; }
}

export function resumeSelection() {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw) return null;
    sessionStorage.removeItem(pendingKey);
    const { query, at } = JSON.parse(raw);
    const age = Date.now() - at;
    if (age >= 0 && age < 15 * 60000 && typeof query === 'string' && parseSelection(query)) {
      return '/checkout/meta?' + query;
    }
  } catch { /* Continue to the account page when browser storage is unavailable. */ }
  return null;
}
