import { FIRST_CODE } from '../utils/firstOrder.js';
import { useWinter } from '../hooks/useWinter.js';
import { WINTER_CODE, winterSavings } from '../utils/winter.js';
import { useAuth } from './AuthContext.jsx';
import { productTitle } from '../utils/productTitle.js';
import { FREE_SHIPPING, shippingPolicy as normalizeShipping } from '../utils/shipping.js';
import { offerSavings, productOffer } from '../utils/offers.js';
import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { useToast } from './ToastContext.jsx';
import { api } from '../utils/api.js';

const CartContext = createContext();

const STORAGE_KEY = 'noeul_cart';
const BUYNOW_KEY = 'noeul_buynow';


function isSocksCartItem(item) {
  const category = String(item?.category || item?.product_category || '').toLowerCase();
  if (category === 'socks' || category === 'sock') return true;
  const name = `${item?.name_ko || ''} ${item?.name_en || ''}`.toLowerCase();
  return name.includes('sock') || name.includes('양말') || name.includes('삭스');
}

// Resolve variant_id from product.variants when available (authoritative stock SKU)
function resolveVariant(product, sizeVal, colorNameKo, colorNameEn, colorRaw, lengthVal) {
  const variants = Array.isArray(product.variants) ? product.variants : Array.isArray(product.product_variants) ? product.product_variants : [];
  if (variants.length === 0) return null;
  const norm = (s) => String(s || '').trim().toUpperCase();
  const colorRawName = typeof colorRaw === 'object' ? (colorRaw.name || colorRaw.name_en || colorRaw.name_ko) : colorRaw;
  // 1. Exact match by size and any color representation
  const lenOk = (x) => norm(x.length_type) === norm(lengthVal);
  const match = variants.find(x => x.active !== false &&
    norm(x.size) === norm(sizeVal) &&
    (norm(x.color) === norm(colorNameKo) || norm(x.color) === norm(colorNameEn) || norm(x.color) === norm(colorRawName)) &&
    lenOk(x)
  );
  if (match) return match;
  // If the store only offers one variant, it is safe to use it. Otherwise a
  // loose size-only/color-only fallback could add a different SKU than the
  // customer selected, so return null and let the caller ask again.
  const active = variants.filter(x => x.active !== false);
  return active.length === 1 && !lengthVal && !active[0].length_type ? active[0] : null;
}

/**
 * Build a single cart line for a product option. Shared by "장바구니 담기" and
 * "바로 구매하기" so both flows validate the variant, price and stock the same
 * way — the only difference is where the resulting line is stored.
 */
export function buildLine(product, size, color, quantity = 1, length = null) {
  if (!product) return { ok: false, message: '상품 정보를 확인할 수 없습니다.' };

  const sizeVal = size || (product.sizes?.[0] || 'FREE');
  const colorObj = color || (product.colors?.[0] || { name_ko: '단일상품', name_en: 'Default' });
  const colorNameKo = typeof colorObj === 'object' ? (colorObj.name_ko || colorObj.name || colorObj.name_en) : colorObj;
  const colorNameEn = typeof colorObj === 'object' ? (colorObj.name_en || colorObj.name || colorObj.name_ko) : colorObj;
  const hex = typeof colorObj === 'object' ? colorObj.hex : undefined;

  const variant = resolveVariant(product, sizeVal, colorNameKo, colorNameEn, colorObj, length);
  const variant_id = variant?.id || variant?.variant_id || null;
  const variant_sku = variant?.sku || product.sku;

  // Products that have variants must resolve to a real SKU. Adding a line
  // without variant_id would only fail later at checkout, so block it here and
  // ask the customer to re-select.
  const hasVariants = (Array.isArray(product.variants) && product.variants.length > 0)
    || (Array.isArray(product.product_variants) && product.product_variants.length > 0);
  if (hasVariants && !variant_id) {
    return { ok: false, message: '선택하신 사이즈/색상/기장 조합을 찾을 수 없습니다. 다시 선택해주세요.' };
  }

  const unitPrice = variant ? Math.max(1, (product.discount_price || product.price || 0) + (variant.price_delta || 0)) : (product.discount_price || product.price);
  const cartItemId = variant_id ? `${variant_id}` : `${product.id}-${sizeVal}-${colorNameKo}`;

  return {
    ok: true,
    line: {
      id: cartItemId,
      variant_id,
      product_id: product.id,
      is_new: !!product.is_new,
      offer: productOffer(product),
      category: product.categories?.slug || product.category || product.subcategory || '',
      sku: variant_sku,
      name_ko: productTitle(product),
      name_en: product.name_en,
      price: product.price,
      discount_price: product.discount_price,
      unit_price: unitPrice,
      image_url: product.media?.find(m => m.color === variant?.color)?.url ||
        (Array.isArray(product.images) ? product.images[0] : (product.image_url || '')),
      size: sizeVal,
      length_type: variant?.length_type || length || null,
      color_ko: colorNameKo,
      color_en: colorNameEn,
      color_hex: hex,
      quantity: Math.max(1, Number(quantity) || 1),
      max_stock: variant ? variant.stock - (variant.reserved || 0) : product.stock ?? 99,
    },
  };
}

// Buy-now is a one-off purchase intent: it must never touch the cart, and it
// must survive a checkout refresh (but not a browser restart).
function readBuyNow() {
  try {
    const raw = sessionStorage.getItem(BUYNOW_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && parsed.variant_id ? parsed : null;
  } catch { return null; }
}

export function CartProvider({ children }) {
  const [items, setItems] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      const parsed = stored ? JSON.parse(stored) : [];
      // Migration: drop pre-variant_id entries (old schema v1 -> v2)
      if (Array.isArray(parsed) && parsed.some(i => !i.variant_id)) {
        localStorage.removeItem(STORAGE_KEY);
        return [];
      }
      return Array.isArray(parsed) ? parsed.map(item => ({ ...item, offer: productOffer(item) })) : [];
    } catch {
      return [];
    }
  });

  const [buyNowItem, setBuyNowItem] = useState(readBuyNow);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [shippingPolicy, setShippingPolicy] = useState(FREE_SHIPPING);
  // Coupon applied on the cart page. Kept in context (and sessionStorage) so
  // checkout can send the same code; previously the discount preview was lost
  // as soon as the customer navigated to checkout.
  const [appliedCoupon, setAppliedCoupon] = useState(() => {
    try {
      const raw = sessionStorage.getItem('noeul_coupon');
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && parsed.code ? parsed : null;
    } catch { return null; }
  });
  const { showToast } = useToast();
  const {user,loading:authLoading}=useAuth();
  const winter=useWinter(user?.id);
  // Stored carts can predate a catalogue price change. Refresh only products
  // already in the cart, keeping the buyer's quantities and exact variants.
  const storedIds = React.useRef([...new Set(items.map(line => line.product_id))]);
  useEffect(() => {
    if (!winter.loaded || !storedIds.current.length) return;
    let stopped = false;
    const pending = [...storedIds.current];
    async function refresh() {
      while (!stopped && pending.length) {
        const id = pending.shift();
        try {
          const reply = await api.get('/catalog/products/' + encodeURIComponent(id), {cache:'no-store'});
          if (stopped || !reply?.data) continue;
          const product = reply.data;
          setItems(rows => rows.map(line => {
            if (line.product_id !== product.id) return line;
            const v = product.variants?.find(v => v.id === line.variant_id && v.active !== false);
            if (!v) return line;
            const result = buildLine(product, v.size, v.color, line.quantity, v.length_type);
            return result.ok && result.line.variant_id === line.variant_id ? result.line : line;
          }));
        } catch { /* Checkout will still validate prices and stock. */ }
      }
    }
    void refresh();
    return () => { stopped = true; };
  }, [winter.loaded, winter.campaign?.firstOrder]);
  const campaignCode=appliedCoupon?.code;
  useEffect(()=>{
    if((campaignCode===WINTER_CODE || campaignCode===FIRST_CODE) && ((winter.loaded&&!winter.campaign) ||
        (campaignCode===FIRST_CODE && winter.campaign?.eligible===false) ||
        (!authLoading&&(!user||appliedCoupon?.owner && appliedCoupon.owner!==user.id)))) setAppliedCoupon(null);
  },[winter,authLoading,user,campaignCode,appliedCoupon?.owner]);


  useEffect(() => {
    try {
      if (appliedCoupon?.code) sessionStorage.setItem('noeul_coupon', JSON.stringify(appliedCoupon));
      else sessionStorage.removeItem('noeul_coupon');
    } catch { /* storage unavailable */ }
  }, [appliedCoupon]);

  useEffect(() => {
    try {
      if (buyNowItem) sessionStorage.setItem(BUYNOW_KEY, JSON.stringify(buyNowItem));
      else sessionStorage.removeItem(BUYNOW_KEY);
    } catch { /* storage unavailable */ }
  }, [buyNowItem]);

  useEffect(() => {
    let active = true;
    api.get('/store/settings/public')
      .then((r) => {
        if (active && r?.success) {
          setShippingPolicy(normalizeShipping(r.data?.shipping_policy));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); } catch { /* storage unavailable */ }
  }, [items]);

  const openCart = () => setIsCartOpen(true);
  const closeCart = () => setIsCartOpen(false);

  function preparePurchase(product, size, color, quantity, length, second, inCart, outfits = []) {
    const first = buildLine(product, size, color, quantity, length);
    if (!first.ok) return first;
    const line = first.line;
    const picks = Array.isArray(second) ? second : [second].filter(Boolean);
    if (productOffer(product)?.type === 'mix' && !picks.length) {
      return { ok: false, message: '상품 페이지에서 두 가지 색상을 선택해 주세요.' };
    }
    const parts = [line];
    for (const v of picks) {
      const extra = buildLine(product, v.size, v.color, quantity, v.length_type);
      if (!extra.ok) return extra;
      if (extra.line.variant_id !== v.id) return { ok: false, message: '옵션을 다시 선택해 주세요.' };
      const match = parts.find(p => p.id === extra.line.id);
      if (match) match.quantity += extra.line.quantity;
      else parts.push(extra.line);
    }
    // Validate the entire outfit before writing any cart or buy-now lines.
    for (const { product: other, variant } of outfits) {
      if (!variant || !other?.is_active || productOffer(other) ||
          parts.some(part => part.product_id === other.id)) {
        return { ok: false, message: '함께 담을 상품의 옵션을 다시 선택해 주세요.' };
      }
      const result = buildLine(other, variant.size, variant.color, 1, variant.length_type);
      if (!result.ok || result.line.variant_id !== variant.id) {
        return { ok: false, message: '함께 담을 상품의 옵션을 다시 선택해 주세요.' };
      }
      parts.push(result.line);
    }
    line.extras = parts.slice(1);
    for (const part of parts) {
      const existing = inCart ? items.find(i => i.id === part.id)?.quantity || 0 : 0;
      if (existing + part.quantity > part.max_stock) {
        return { ok: false, message: '선택한 옵션의 재고가 부족합니다. 수량을 확인해주세요.' };
      }
    }
    return first;
  }

  // Add Item to Cart — now stores variant_id for backend checkout compatibility
  const addToCart = (product, size, color, quantity = 1, length = null, second = null, outfits = []) => {
    const { ok, line, message } = preparePurchase(product, size, color, quantity, length, second, true, outfits);
    if (!ok) {
      showToast(message, 'error');
      return false;
    }

    const { extras, ...first } = line;
    setItems(prev => {
      const next = prev.map(item => item.product_id === product.id ? { ...item, offer: productOffer(product) } : item);
      for (const part of [first, ...extras]) {
        const index = next.findIndex(item => item.id === part.id);
        if (index < 0) next.push(part);
        else next[index] = { ...part, quantity: next[index].quantity + part.quantity };
      }
      return next;
    });

    const prodName = productTitle(product) || '상품';
    showToast(`[${prodName}] 상품이 장바구니에 담겼습니다.`, 'success');
    return true;
  };

  // Buy Now: build a one-off line without mutating the cart.
  const startBuyNow = (product, size, color, quantity = 1, length = null, second = null, outfits = []) => {
    const { ok, line, message } = preparePurchase(product, size, color, quantity, length, second, false, outfits);
    if (!ok) {
      showToast(message, 'error');
      return false;
    }
    setBuyNowItem(line);
    return true;
  };

  const clearBuyNow = () => setBuyNowItem(null);

  // Remove Item
  const removeFromCart = (cartItemId) => {
    setItems((prev) => prev.filter((item) => item.id !== cartItemId));
  };

  // Update Quantity
  const updateQuantity = (cartItemId, newQty) => {
    if (newQty <= 0) {
      removeFromCart(cartItemId);
      return;
    }
    setItems((prev) =>
      prev.map((item) => {
        if (item.id === cartItemId) {
          const clampedQty = Math.min(newQty, item.max_stock ?? 99);
          return { ...item, quantity: clampedQty };
        }
        return item;
      })
    );
  };

  // Clear Cart
  const clearCart = () => {
    setItems([]);
    setAppliedCoupon(null);
    setBuyNowItem(null);
  };
  const clearAppliedCoupon = () => setAppliedCoupon(null);

  // Computations
  const incompleteSet = items.find(line => line.offer?.type === 'mix' &&
    items.reduce((count, other) => count + (line.product_id === other.product_id ? other.quantity : 0), 0) < 2);
  const newSavings = winterSavings(items, winter.campaign, campaignCode || null);
  const campaignCoupon = [FIRST_CODE,WINTER_CODE].includes(campaignCode) ? newSavings : 0;
  const savings = useMemo(() => offerSavings(items), [items]) + (campaignCode ? 0 : newSavings);
  const subtotal = useMemo(() => {
    return items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0) - savings;
  }, [items, savings]);

  const totalCount = useMemo(() => {
    return items.reduce((sum, item) => sum + item.quantity, 0);
  }, [items]);

  const shippingFee = useMemo(() => {
    if (items.length === 0) return 0;
    const sockQty = items.reduce((sum, item) => (isSocksCartItem(item) ? sum + (item.quantity || 0) : sum), 0);
    const hasOther = items.some((item) => !isSocksCartItem(item));
    if (!hasOther) {
      const threshold = shippingPolicy.socks_free_pairs || 1;
      return (sockQty >= 1 && sockQty < threshold) ? (shippingPolicy.socks_fee || 0) : 0;
    }
    const net = subtotal - campaignCoupon;
    return net >= (shippingPolicy.threshold || 0) ? 0 : (shippingPolicy.fee || 0);
  }, [items, subtotal, shippingPolicy, campaignCoupon]);

  const totalAmount = useMemo(() => {
    return subtotal + shippingFee;
  }, [subtotal, shippingFee]);

  const hasOtherItems = useMemo(() => items.some((item) => !isSocksCartItem(item)), [items]);
  const freeShippingRemaining = useMemo(() => {
    if (!hasOtherItems || !shippingPolicy.threshold) return 0;
    return Math.max(0, shippingPolicy.threshold - subtotal);
  }, [hasOtherItems, shippingPolicy.threshold, subtotal]);

  const freeShippingProgress = useMemo(() => {
    if (!hasOtherItems || !shippingPolicy.threshold) return 100;
    return Math.min(100, Math.round((subtotal / shippingPolicy.threshold) * 100));
  }, [hasOtherItems, shippingPolicy.threshold, subtotal]);

  return (
    <CartContext.Provider
      value={{
        items,
        totalCount,
        winter,
        campaignCoupon,
        savings,
        subtotal,
        shippingFee,
        totalAmount,
        freeShippingRemaining,
        freeShippingProgress,
        incompleteSet,
        freeShippingThreshold: shippingPolicy.threshold,
        isCartOpen,
        openCart,
        closeCart,
        addToCart,
        startBuyNow,
        buyNowItem,
        clearBuyNow,
        removeFromCart,
        updateQuantity,
        clearCart,
        appliedCoupon,
        setAppliedCoupon,
        clearAppliedCoupon,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
