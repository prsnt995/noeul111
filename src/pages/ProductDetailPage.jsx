import { productTitle, productFeatures } from '../utils/productTitle.js';
import { winterRate, krwOff } from '../utils/winter.js';
import { offerSavings, productOffer } from '../utils/offers.js';
import { categoryLabelKo, colorLabel, sizeLabel } from '../utils/storeLabels.js';
import React, { useState, useEffect, useMemo } from 'react';
import { useRoute, useLocation, Link } from 'wouter';
import { useLanguage } from '../context/LanguageContext.jsx';
import { getOptimizedImageUrl, getProductPlaceholder, getSrcSet } from '../utils/imageHelper.js';
import { api } from '../utils/api.js';
import { useCart } from '../context/CartContext.jsx';
import { useWishlist } from '../context/WishlistContext.jsx';
import { ProductCard } from '../components/common/ProductCard.jsx';
import { SizeGuideModal } from '../components/common/SizeGuideModal.jsx';
import { CommercePolicyNotice } from '../components/common/CommercePolicyNotice.jsx';
import { ProductReviews } from '../components/common/ProductReviews.jsx';
import { DetailContentBand } from '../components/product/DetailContentBand.jsx';
import { Heart,
  Plus,
  Minus,
  Truck,
  RefreshCw,
  Ruler,
  ChevronRight } from 'lucide-react';

export function ProductDetailPage() {
  const [, params] = useRoute('/product/:id');
  const [, setLocation] = useLocation();
  const { t, formatKRW } = useLanguage();
  const { addToCart, openCart, startBuyNow, winter, appliedCoupon } = useCart();
  const { isWishlisted, toggleWishlist } = useWishlist();

  const [product, setProduct] = useState(null);
  const [related, setRelated] = useState([]);
  const [loading, setLoading] = useState(true);

  // Slider & interaction states
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [selectedSize, setSelectedSize] = useState('');
  const [selectedColor, setSelectedColor] = useState(null);
  const [selectedLength, setSelectedLength] = useState('');
  const [pickedFirst, setPickedFirst] = useState(false);
  const [picks, setPicks] = useState(['']);
  const [secondId, setSecondId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [activeTab, setActiveTab] = useState('details');
  const [sizeGuideOpen, setSizeGuideOpen] = useState(false);

  // 1. Fetch the canonical product — API supports both numeric id and slug.
  // No fixture fallback: failures render not-found explicitly (audit #24).
  useEffect(() => {
    let cancelled = false;
    async function loadProduct() {
      if (!params?.id) return;
      setLoading(true);
      // Clear all selection state up-front so nothing stale survives an ID change.
      setSelectedImageIndex(0);
      setSelectedSize('');
      setSelectedColor(null);
      setSelectedLength('');
      setPickedFirst(false); setPicks(['']);
      setSecondId('');
      setQuantity(1);
      setRelated([]);
      try {
        const data = await api.get(`/catalog/products/${encodeURIComponent(params.id)}`);
        if (cancelled) return;
        if (data.success && data.data) {
          setProduct(data.data);
          setRelated(data.related || []);
          // Read the requested variant before the URL sync effect runs.
          const requested = new URLSearchParams(window.location.search).get('variant');
          const options = data.data.variants || data.data.product_variants || [];
          const chosen = options.find(v => requested && String(v.id) === requested && v.active !== false);
          const colors = data.data.colors || [];
          const selected = chosen && colors.find(c => (c.name_ko || c.name || c.name_en || c) === chosen.color);
          setSelectedSize(chosen?.size || data.data.sizes?.[0] || '');
          setSelectedLength(chosen?.length_type || '');
          setSelectedColor(selected || colors[0] || null);
          return;
        }
        throw new Error('not found');
      } catch {
        if (cancelled) return;
        setProduct(null);
        setRelated([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadProduct();
    window.scrollTo(0, 0);
    return () => { cancelled = true; };
  }, [params?.id]);

  // SEO: inject Product JSON-LD + fix canonical to the slug URL (audit P1-8).
  useEffect(() => {
    if (!product) return;
    document.title = productTitle(product) + ' | NOEUL';
    const origin = 'https://www.noeul.me';
    const slug = product.slug || params?.id;
    const url = `${origin}/product/${encodeURIComponent(slug)}`;
    // Canonical
    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement('link'); canonical.rel = 'canonical'; document.head.appendChild(canonical); }
    canonical.href = url;
    // OG/Twitter URL
    const setMeta = (sel, content) => {
      const el = document.querySelector(sel);
      if (el) el.setAttribute('content', content);
    };
    setMeta('meta[property="og:title"]', productTitle(product) + ' | NOEUL');
    setMeta('meta[property="og:description"]', (product.description_ko || '').slice(0, 160));
    setMeta('meta[property="og:url"]', url);
    setMeta('meta[property="og:image"]', product.images?.[0] || `${origin}/images/og-default.jpg`);
    setMeta('meta[name="twitter:title"]', productTitle(product) + ' | NOEUL');
    setMeta('meta[name="twitter:description"]', (product.description_ko || '').slice(0, 160));
    // JSON-LD
    const id = 'jsonld-product';
    let script = document.getElementById(id);
    if (!script) { script = document.createElement('script'); script.id = id; script.type = 'application/ld+json'; document.head.appendChild(script); }
    script.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: productTitle(product),
      description: product.description_ko || '',
      image: Array.isArray(product.images) ? product.images : [],
      sku: product.sku,
      brand: { '@type': 'Brand', name: 'NOEUL' },
      offers: {
        '@type': 'Offer',
        priceCurrency: 'KRW',
        price: product.discount_price || product.price,
        availability: (product.variants || []).some(v => (v.stock || 0) - (v.reserved || 0) > 0)
          ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url,
      },
    });
    return () => {
      const s = document.getElementById(id);
      if (s) s.remove();
    };
  }, [product]);

  // Normalized product images array (all 5, e.g., 2 blue + 3 green)
  const images = (() => {
    if (!product) return [];
    let list = [];
    if (Array.isArray(product.images)) list = product.images.filter(Boolean);
    else if (typeof product.images === 'string') {
      try {
        list = JSON.parse(product.images);
      } catch { /* Use the single product image if the image list is malformed. */ }
      if (list.length === 0 && product.images) list = [product.images];
    }
    if (list.length === 0 && product.image_url) list = [product.image_url];
    if (list.length === 0) {
      list = [getProductPlaceholder(product)];
    }
    return list;
  })();

  // Reorder plan: show all 5 but move selected color's images first (e.g., blue 2 first, green 3 after)
  const orderedImages = useMemo(() => {
    if (!product || !selectedColor) return images;
    const colorName = selectedColor.name_en || selectedColor.name || selectedColor.name_ko;
    const media = product.media || product.product_media || [];
    const colorUrls = media.filter(m => m.color === colorName).map(m => m.url);
    if (colorUrls.length === 0) return images;
    const others = images.filter(url => !colorUrls.includes(url));
    return [...colorUrls, ...others];
  }, [images, selectedColor, product]);

  useEffect(() => {
    // When color changes, reset to first image of that color (reordered position 0)
    setSelectedImageIndex(0);
  }, [selectedColor]);

  const sizes = product && Array.isArray(product.sizes) ? product.sizes : ['FREE'];
  const colors = product && Array.isArray(product.colors) ? product.colors : [];
  const details = product?.details || {};
  const isWish = product ? isWishlisted(product.id) : false;
  const productName = productTitle(product);
  const categoryKey = product?.categories?.slug || product?.category || product?.subcategory || 'all';
  const genderKey = ['men', 'women'].includes(product?.gender) ? product.gender : 'all';
  const variants = product ? (Array.isArray(product.variants) ? product.variants : Array.isArray(product.product_variants) ? product.product_variants : []) : [];
  // Price/URL may fall back to any same-color variant (older products), but
  // availability must match the exact color+size combo — unoffered combos
  // (no variant row) are never purchasable.
  const getVariant = (colorObj, sizeVal, lengthVal = selectedLength) => {
    const cName = colorObj?.name_ko || colorObj?.name || colorObj?.name_en || colorObj;
    const len = lengthVal || null;
    // Strict match only: never fall back to a different color/size/length variant,
// otherwise price/stock would be shown for an option the customer did not pick.
const exact = variants.find(v => v.color === cName && v.size === sizeVal && (v.length_type || null) === len);
if (exact) return exact;
// Only relax length when the product has no length options at all.
if (!len && !variants.some(v => v.length_type)) {
  return variants.find(v => v.color === cName && v.size === sizeVal) || null;
}
return null;
  };
  const currentVariant = getVariant(selectedColor, selectedSize);
  const lengthOptions = [...new Set(variants.map((v) => v.length_type).filter(Boolean))];
  useEffect(() => {
    if (lengthOptions.length > 0 && !lengthOptions.includes(selectedLength)) {
      setSelectedLength(lengthOptions[0]);
    } else if (lengthOptions.length === 0 && selectedLength) {
      setSelectedLength('');
    }
  }, [lengthOptions, selectedLength]);
  const basePrice = product ? (product.discount_price || product.price) : 0;
  const finalPrice = currentVariant ? Math.max(1, basePrice + (currentVariant.price_delta || 0)) : basePrice;
  const isVariantAvailable = (colorObj, sizeVal, lengthVal = selectedLength) => {
    const cName = colorObj?.name_ko || colorObj?.name || colorObj?.name_en || colorObj;
    const sz = sizeVal ?? selectedSize;
    const len = lengthVal || null;
    const v = variants.find(x => x.color === cName && x.size === sz && (x.length_type || null) === len && x.active !== false);
    if (!v) return false;
    const stock = (v.stock ?? 0);
    const reserved = (v.reserved ?? 0);
    return (stock - reserved) > 0;
  };

  // Sync variant to URL ?variant=uuid for shareable links
  useEffect(() => {
    if (!currentVariant?.id) return;
    const url = new URL(window.location.href);
    url.searchParams.set('variant', currentVariant.id);
    window.history.replaceState({}, '', url.toString());
  }, [currentVariant?.id]);

  // Show slug in URL instead of numeric id for SEO / shareability
  useEffect(() => {
    if (!product?.slug) return;
    const raw = String(params?.id || '');
    if (/^\d+$/.test(raw) && raw !== String(product.slug)) {
      const url = new URL(window.location.href);
      url.pathname = `/product/${product.slug}`;
      window.history.replaceState({}, '', url.toString());
    }
  }, [product?.slug, product?.id]);

  // Material extraction
  const productMaterial =
    product?.material_ko || product?.material ||
    details.fabric_ko ||
    details.fabric ||
    '상품 상세 및 제품 라벨을 확인해주세요.';

  const currentMainImage = orderedImages[selectedImageIndex] || orderedImages[0] || images[0];

  if (loading) {
    return (
      <div className="container" style={{ textAlign: 'center', padding: '120px 0', color: 'var(--text-muted)' }}>
        <p>{t('product.loading_details')}</p>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="container" style={{ textAlign: 'center', padding: '120px 0' }}>
        <h2>{t('product.not_found')}</h2>
        <Link href="/shop" className="btn-primary" style={{ marginTop: '20px' }}>
          {t('cart.continue_shopping')}
        </Link>
      </div>
    );
  }



  const offer = productOffer(product);
  const mix = offer?.type === 'mix';
  const choices = picks.map(id => variants.find(v => v.id === id && v.active !== false));
  const missing = mix && (!pickedFirst || choices.some(v => !v));
  const availableFor = (v, index) => stockLeft(v) > choices.filter((c, i) => i !== index && c?.id === v.id).length +
    Number(pickedFirst && currentVariant?.id === v.id);
  const pair = offer?.type === 'bogo';
  const stockLeft = v => (v?.stock || 0) - (v?.reserved || 0);
  const options = pair ? variants.filter(v => v.active !== false && stockLeft(v) >= (v.id === currentVariant?.id ? 2 : 1)) : [];
  const second = options.find(v => v.id === secondId) || options.find(v => v.id === currentVariant?.id) || options[0];
  const limit = pair ? (second?.id === currentVariant?.id
    ? Math.floor(stockLeft(currentVariant) / 2)
    : Math.min(stockLeft(currentVariant), stockLeft(second))) : stockLeft(currentVariant);
  const selection = mix ? choices : second;
  const preview = [{ product_id: product.id, offer, unit_price: finalPrice, quantity }];
  if (second) preview.push({ product_id: product.id, offer, unit_price: Math.max(1, basePrice + (second.price_delta || 0)), quantity });
  if (mix) choices.forEach(v => preview.push({ product_id: product.id, offer, quantity: 1, unit_price: Math.max(1, basePrice + (v?.price_delta || 0)) }));
  const gross = preview.reduce((sum, line) => sum + line.quantity * line.unit_price, 0);
  const rate = winterRate(product,winter.campaign,appliedCoupon?.code);
  const bundleSavings=offerSavings(preview);
  const savings = bundleSavings + krwOff(gross - bundleSavings,rate);

  const unavailable = missing || (mix && choices.some((v, i) => !availableFor(v, i))) || !isVariantAvailable(selectedColor, selectedSize) || product.stock <= 0 || quantity > limit;
  const handleAddToCart = () => {
    if (unavailable) return;
    if (addToCart(product, selectedSize, selectedColor, quantity, selectedLength, selection) !== false) {
      openCart();
    }
  };

  // Buy Now must never mutate the cart: it starts a one-off checkout for the
  // selected option only (same model as Shopify/Amazon/Coupang "바로구매").
  const handleBuyNow = () => {
    if (unavailable) return;
    if (!startBuyNow(product, selectedSize, selectedColor, quantity, selectedLength, selection)) return;
    setLocation('/checkout?mode=buynow');
  };

  return (
    <div style={{ backgroundColor: '#ffffff', minHeight: '90vh', padding: '32px 0 80px' }}>
      <div className="container">
        {/* Breadcrumb Navigation */}
        <div
          style={{
            fontSize: '0.8125rem',
            color: '#8c8984',
            marginBottom: '28px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <Link href="/" style={{ textDecoration: 'none', color: '#8c8984' }}>홈</Link>
          <ChevronRight size={12} />
          <Link
            href={`/shop?gender=${genderKey}`}
            style={{ textDecoration: 'none', color: '#8c8984', textTransform: 'uppercase' }}
          >
            {genderKey === 'women' ? '여성' : genderKey === 'men' ? '남성' : '전체'}
          </Link>
          <ChevronRight size={12} />
          <Link
            href={`/shop?gender=${genderKey}&category=${encodeURIComponent(categoryKey)}`}
            style={{ textDecoration: 'none', color: '#8c8984', textTransform: 'capitalize' }}
          >
            {categoryLabelKo(categoryKey)}
          </Link>
          <ChevronRight size={12} />
          <span style={{ color: '#18181b', fontWeight: 500 }}>{productName}</span>
        </div>

        {/* Main Product Showcase Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
            gap: '56px',
            alignItems: 'start',
            marginBottom: '80px',
          }}
        >
          {/* =========================================================
              LEFT: STATIC PRODUCT IMAGE & THUMBNAIL SELECTOR
              ========================================================= */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Main Product Image Frame */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                aspectRatio: '3 / 4',
                backgroundColor: '#f7f7f8',
                borderRadius: '4px',
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
                boxSizing: 'border-box',
              }}
            >
              <img
                src={getOptimizedImageUrl(currentMainImage, 1200, product?.updated_at)}
                srcSet={getSrcSet(currentMainImage, [640, 1200], product?.updated_at)}
                sizes="(max-width: 800px) calc(100vw - 32px), 560px"
                alt={productName}
                loading="eager"
                fetchPriority="high"
                decoding="async"
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            </div>

            {/* Clickable Thumbnails — shows all 5 but reordered by color (e.g., 2 blue first when blue selected) */}
            {orderedImages.length > 1 && (
              <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '4px' }}>
                {orderedImages.map((img, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedImageIndex(idx)}
                    aria-label={`View image ${idx + 1}`}
                    style={{
                      width: '68px',
                      height: '84px',
                      borderRadius: '3px',
                      overflow: 'hidden',
                      backgroundColor: '#f7f7f8',
                      border: selectedImageIndex === idx ? '2px solid #18181b' : '1px solid #e4e4e7',
                      opacity: selectedImageIndex === idx ? 1 : 0.65,
                      padding: '4px',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                      flexShrink: 0,
                    }}
                  >
                    <img
                      src={getOptimizedImageUrl(img, 240, product?.updated_at)}
                      loading="lazy"
                      decoding="async"
                      alt={`Thumbnail ${idx + 1}`}
                      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* =========================================================
              RIGHT: PRODUCT DETAILS, SIZES, ACTIONS
              ========================================================= */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
            {/* Category tag & Wishlist */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span
                style={{
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  color: '#8c8984',
                }}
              >
                NOEUL &nbsp; / &nbsp; {categoryLabelKo(categoryKey)}
              </span>

              <button
                type="button"
                onClick={() => toggleWishlist(product)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: isWish ? '#ef4444' : '#71717a',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '0.8125rem',
                }}
              >
                <Heart size={18} fill={isWish ? '#ef4444' : 'none'} />
                <span>{isWish ? t('product.saved') : t('nav.wishlist')}</span>
              </button>
            </div>

            {/* Product Name */}
            <div>
              <h1 style={{ fontSize: 'clamp(1.35rem, 2vw, 1.7rem)', fontWeight: 500, letterSpacing: '-0.035em', lineHeight: 1.4, wordBreak: 'keep-all', margin: 0 }}>
                {productName}
              </h1>
              {productFeatures(product) && <p style={{ margin: '8px 0 0', color: '#716960', fontSize: 14 }}>{productFeatures(product)}</p>}
            </div>

            {/* Price */}
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
              <span style={{ fontSize: '1.5rem', fontWeight: 700, color: '#18181b' }}>
                {rate>0 && <b style={{color:'#a5233c'}}>{rate}% </b>}{formatKRW(finalPrice-krwOff(finalPrice,rate))}
              </span>

              {(rate>0 || product.discount_price) && (
                <span style={{ fontSize: '1rem', color: '#a1a1aa', textDecoration: 'line-through' }}>
                  {formatKRW(rate ? finalPrice : product.price)}
                </span>
              )}

              {product.discount_rate > 0 && (
                <span style={{ fontSize: '1.125rem', fontWeight: 700, color: '#ef4444' }}>
                  {product.discount_rate}% OFF
                </span>
              )}
            </div>

            {/* Key Short Specs (Color • Material) */}
            <div
              style={{
                padding: '12px 14px',
                backgroundColor: '#fafafa',
                border: '1px solid #f0f0f1',
                borderRadius: '4px',
                fontSize: '0.8125rem',
                color: '#52525b',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
            >
              <div>
                <strong style={{ color: '#18181b' }}>{t('product.material')}:</strong>{' '}
                {productMaterial}
              </div>
              <div>
                <strong style={{ color: '#18181b' }}>{t('product.color_label')}:</strong>{' '}
                {mix && !pickedFirst ? '—' : colorLabel(selectedColor?.name_ko || selectedColor?.name_en || product.color || '—')}
              </div>
            </div>

            {/* Color Swatch Selector */}
            {colors.length > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: '#18181b' }}>
                    {mix ? '01 · 첫 번째 색상 선택' : t('product.select_color')}
                  </span>
                  <span style={{ fontSize: '0.8125rem', color: '#71717a' }}>
                    {mix && !pickedFirst ? '선택 필수' : selectedColor ? colorLabel(selectedColor.name_ko || selectedColor.name || selectedColor.name_en || '') : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap:'wrap' }}>
                  {colors.map((c, idx) => {
                    const isSelected = (!mix || pickedFirst) && !!selectedColor && selectedColor === c;
                    const available = isVariantAvailable(c, selectedSize);
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!available}
                        aria-pressed={isSelected} onClick={() => { if(available) { setSelectedColor(c); setPickedFirst(true); } }}
                        title={`${colorLabel(c.name_ko || c.name || c.name_en)}${!available ? ' (품절)' : ''}${getVariant(c, selectedSize)?.price_delta ? ` +${formatKRW(getVariant(c, selectedSize).price_delta)}` : ''}`}
                        aria-label={`${colorLabel(c.name_ko || c.name || c.name_en)}${!available ? ' 품절' : ''}`}
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          backgroundColor: c.hex || '#111',
                          border: isSelected ? '2px solid #18181b' : '1px solid rgba(0,0,0,0.15)',
                          outline: isSelected ? '2px solid #18181b' : 'none',
                          outlineOffset: '2px',
                          cursor: available ? 'pointer' : 'not-allowed',
                          opacity: available ? 1 : 0.35,
                          position:'relative',
                        }}
                      >
                        {!available && <span style={{position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', fontSize:14, color:'#991b1b'}}>×</span>}
                      </button>
                    );
                  })}
                </div>
                {currentVariant?.price_delta ? <span style={{fontSize:'0.75rem', color:'#52525b', marginTop:6, display:'inline-block'}}>{currentVariant.price_delta>0?`+${formatKRW(currentVariant.price_delta)}`:`${formatKRW(currentVariant.price_delta)}`} (옵션 추가금)</span> : null}
              </div>
            )}

            {/* Available Sizes & Size Selector */}
            {sizes.length > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: '#18181b' }}>
                    사이즈 선택
                  </span>
                  <button
                    type="button"
                    onClick={() => setSizeGuideOpen(true)}
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                      color: '#71717a',
                      textDecoration: 'underline',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    <Ruler size={13} />
                    <span>사이즈 가이드</span>
                  </button>
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {sizes.map((sz) => {
                    const isSelected = selectedSize === sz;
                    const available = isVariantAvailable(selectedColor, sz);
                    return (
                      <button
                        key={sz}
                        type="button"
                        disabled={!available}
                        onClick={() => { if(available) setSelectedSize(sz); }}
                        aria-disabled={!available}
                        aria-pressed={isSelected}
                        title={!available ? '품절' : ''}
                        style={{
                          minWidth: '54px',
                          padding: '8px 14px',
                          fontSize: '0.8125rem',
                          fontWeight: isSelected ? 700 : 500,
                          borderRadius: '2px',
                          border: isSelected ? '1.5px solid #18181b' : '1px solid #e4e4e7',
                          backgroundColor: !available ? '#f4f4f5' : isSelected ? '#18181b' : '#ffffff',
                          color: !available ? '#a1a1aa' : isSelected ? '#ffffff' : '#18181b',
                          cursor: available ? 'pointer' : 'not-allowed',
                          opacity: available ? 1 : 0.6,
                          textDecoration: available ? 'none' : 'line-through',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {sizeLabel(sz)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {lengthOptions.length > 0 && (
              <div>
                <span style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#18181b', marginBottom: '8px' }}>
                  길이 타입
                </span>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {lengthOptions.map((lt) => {
                    const isSelected = selectedLength === lt;
                    const available = isVariantAvailable(selectedColor, selectedSize, lt);
                    return (
                      <button
                        key={lt}
                        type="button"
                        disabled={!available}
                        onClick={() => { if (available) setSelectedLength(lt); }}
                        style={{
                          minWidth: '54px',
                          padding: '8px 14px',
                          fontSize: '0.8125rem',
                          fontWeight: isSelected ? 700 : 500,
                          borderRadius: '2px',
                          border: isSelected ? '1.5px solid #18181b' : '1px solid #e4e4e7',
                          backgroundColor: !available ? '#f4f4f5' : isSelected ? '#18181b' : '#ffffff',
                          color: !available ? '#a1a1aa' : isSelected ? '#ffffff' : '#18181b',
                          cursor: available ? 'pointer' : 'not-allowed',
                          opacity: available ? 1 : 0.6,
                        }}
                      >
                        {lt}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {mix && <section style={{ background: '#f8f5f1', padding: 16, borderRadius: 6 }}>
              {picks.map((id, i) => <React.Fragment key={i}>
                <label style={{ display: 'grid', gap: 6, marginBottom: 12, fontSize: 14 }}>
                  <b>{i === 0 ? '02 · 두 번째 색상 선택  /  프리' : '추가 ' + i + ' · 색상 선택'}</b>
                  <select value={id} required style={{ width: '100%', padding: 12, background: 'white', border: '1px solid #d8d2cd', borderRadius: 4 }}
                    onChange={e => setPicks(picks.map((old, k) => k === i ? e.target.value : old))}>
                    <option value="">색상을 선택해 주세요</option>
                    {variants.filter(v => v.active !== false).map(v => <option key={v.id} value={v.id} disabled={!availableFor(v, i)}>
                      {[v.color, v.size, v.length_type].filter(Boolean).join(' / ')}{!availableFor(v, i) && ' (재고 부족)'}
                    </option>)}
                  </select>
                </label>
                {i === 0 && <>
                  <p style={{ fontSize: 13 }}>추가 상품에만 할인 적용 · 상품별 1개 무료</p>
                  <div style={{ display: 'flex', gap: 4, margin: '10px 0 16px' }}>
                    {[0,1,2,3,4].map(k => <button type="button" key={k} aria-pressed={picks.length === k + 1}
                      onClick={() => setPicks(Array.from({length:k+1}, (_, j) => picks[j] || ''))}
                      style={{ flex:1, padding:'10px 0', border:'1px solid #ded7d2', borderRadius:4, fontSize:13, background:picks.length === k+1 ? '#763746':'white', color:picks.length === k+1 ? 'white':'#25211f' }}>
                      {k ? '+' + k : '기본'}<br/><b>{k ? k*5 + '%' : '1+1'}</b>
                    </button>)}
                  </div>
                </>}
              </React.Fragment>)}
              {missing && <small role="status">각 상품의 색상을 선택해 주세요.</small>}
            </section>}
            {offer && !mix && <section style={{ background: '#f7f6f3', padding: 16, borderRadius: 6, fontSize: 14 }}>
              {pair ? <>
                <label htmlFor="second-option"><strong>1+1 · 두 번째 상품 선택</strong></label>
                <select id="second-option" value={second?.id || ''} disabled={!second}
                  onChange={e => { setSecondId(e.target.value); setQuantity(1); }}
                  style={{ display: 'block', width: '100%', margin: '12px 0', padding: 10, background: 'white', border: '1px solid #ccc' }}>
                  {!second && <option value="">선택 가능한 옵션 없음</option>}
                  {options.map(v => <option key={v.id} value={v.id}>
                    {[v.color, v.size, v.length_type].filter(Boolean).join(' / ')} · {formatKRW(Math.max(1, basePrice + (v.price_delta || 0)))}
                  </option>)}
                </select>
                <small>2개당 가격이 낮은 상품 1개가 무료입니다.</small>
              </> : <>
                <strong>수량별 할인</strong>
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                  {offer.rates.map((rate, i) => <button key={i} type="button" disabled={limit < i + 2}
                    onClick={() => setQuantity(i + 2)}
                    aria-pressed={Math.min(quantity, 4) === i + 2}
                    style={{ flex: 1, padding: 10, border: '1px solid #ddd', borderRadius: 4,
                      background: Math.min(quantity, 4) === i + 2 ? '#18181b' : 'white',
                      color: limit < i + 2 ? '#aaa' : Math.min(quantity, 4) === i + 2 ? 'white' : '#18181b' }}>
                    {i + 2}개{i === 2 && '+'}<br/><b>{rate}%</b>
                  </button>)}
                </div>
              </>}
            </section>}
            {/* Quantity Selector */}
            {!mix && <div>
              <span style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#18181b', marginBottom: '8px' }}>
                {pair ? "세트 수량 (1세트 = 2개)" : "수량"}
              </span>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  border: '1px solid #e4e4e7',
                  borderRadius: '3px',
                  backgroundColor: '#ffffff',
                }}
              >
                <button
                  type="button"
                  onClick={() => setQuantity(Math.max(1, quantity - 1))}
                  style={{ padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', color: '#52525b' }}
                >
                  <Minus size={14} />
                </button>
                <span style={{ padding: '0 12px', fontWeight: 600, minWidth: '32px', textAlign: 'center', fontSize: '0.875rem' }}>
                  {quantity}
                </span>
                <button
                  type="button"
                  onClick={() => setQuantity(Math.min(quantity + 1, Math.max(1, limit)))}
                  style={{ padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', color: '#52525b' }}
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>}

            {offer && quantity <= limit && <div aria-live="polite" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span>총 {mix ? 1 + picks.length : quantity * (pair ? 2 : 1)}개</span>
              <span>{savings > 0 && <del style={{ color: '#777', marginRight: 10 }}>{formatKRW(gross)}</del>}
                <strong style={{ fontSize: 20 }}>{formatKRW(gross - savings)}</strong></span>
            </div>}
            {/* Variant-aware out of stock warning */}
            {unavailable && !missing && (
              <div
                style={{
                  backgroundColor: '#fee2e2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  padding: '12px 16px',
                  borderRadius: '4px',
                  fontSize: '0.8125rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <span>{limit > 0 ? '선택한 옵션의 재고에 맞게 수량을 줄여주세요.' : '선택한 옵션은 현재 일시 품절 상태입니다.'}</span>
              </div>
            )}

            {/* Action Buttons: Add to Cart & Buy Now */}
            <div style={{ display: 'flex', gap: '10px', marginTop: '12px' }}>
              <button
                type="button"
                disabled={unavailable}
                onClick={handleAddToCart}
                style={{
                  flex: 1,
                  padding: '14px',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  backgroundColor: unavailable ? '#f4f4f5' : '#ffffff',
                  color: unavailable ? '#a1a1aa' : '#18181b',
                  border: unavailable ? '1px solid #d4d4d8' : '1.5px solid #18181b',
                  borderRadius: '2px',
                  cursor: unavailable ? 'not-allowed' : 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                {unavailable
                  ? '품절'
                  : '장바구니 담기'}
              </button>

              <button
                type="button"
                disabled={unavailable}
                onClick={handleBuyNow}
                style={{
                  flex: 1,
                  padding: '14px',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  backgroundColor: unavailable ? '#e4e4e7' : '#18181b',
                  color: unavailable ? '#a1a1aa' : '#ffffff',
                  border: unavailable ? '1px solid #d4d4d8' : '1.5px solid #18181b',
                  borderRadius: '2px',
                  cursor: unavailable ? 'not-allowed' : 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                {unavailable
                  ? '품절'
                  : '바로 구매하기'}
              </button>
            </div>

            {/* Shipping & Return Policy Highlights */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                paddingTop: '16px',
                borderTop: '1px solid #f0f0f1',
                fontSize: '0.8125rem',
                color: '#52525b',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Truck size={16} color="#18181b" />
                <span>
                  <strong>배송 정보:</strong> 전 상품 무료배송 (결제 후 1~3영업일 내 출고)
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <RefreshCw size={16} color="#18181b" />
                <span>
                  <strong>교환 및 반품:</strong> 수령 후 7일 이내 청약철회 가능. 상세 조건은 반품 안내를 확인해주세요.
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* =========================================================
            PRODUCT INFORMATION TABS (Description, Material, Shipping, Reviews)
            ========================================================= */}
        <div style={{ borderTop: '1px solid #e4e4e7', paddingTop: '36px', marginBottom: (product?.detail_blocks || []).length ? '24px' : '80px' }}>
          <div style={{ display: 'flex', gap: '28px', borderBottom: '1px solid #f0f0f1', marginBottom: '28px' }}>
            <button
              type="button"
              onClick={() => setActiveTab('details')}
              style={{
                paddingBottom: '12px',
                fontSize: '0.9375rem',
                fontWeight: activeTab === 'details' ? 700 : 500,
                color: activeTab === 'details' ? '#18181b' : '#71717a',
                borderBottom: activeTab === 'details' ? '2px solid #18181b' : '2px solid transparent',
                background: 'none',
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                cursor: 'pointer',
              }}
            >
              상품 상세 설명
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('fabric')}
              style={{
                paddingBottom: '12px',
                fontSize: '0.9375rem',
                fontWeight: activeTab === 'fabric' ? 700 : 500,
                color: activeTab === 'fabric' ? '#18181b' : '#71717a',
                borderBottom: activeTab === 'fabric' ? '2px solid #18181b' : '2px solid transparent',
                background: 'none',
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                cursor: 'pointer',
              }}
            >
              소재 및 관리
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('shipping')}
              style={{
                paddingBottom: '12px',
                fontSize: '0.9375rem',
                fontWeight: activeTab === 'shipping' ? 700 : 500,
                color: activeTab === 'shipping' ? '#18181b' : '#71717a',
                borderBottom: activeTab === 'shipping' ? '2px solid #18181b' : '2px solid transparent',
                background: 'none',
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                cursor: 'pointer',
              }}
            >
              배송 & 교환/반품 안내
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('reviews')}
              style={{
                paddingBottom: '12px',
                fontSize: '0.9375rem',
                fontWeight: activeTab === 'reviews' ? 700 : 500,
                color: activeTab === 'reviews' ? '#18181b' : '#71717a',
                borderBottom: activeTab === 'reviews' ? '2px solid #18181b' : '2px solid transparent',
                background: 'none',
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                cursor: 'pointer',
              }}
            >
              고객 리뷰
            </button>
          </div>

          {/* Tab Content Display */}
          <div style={{ maxWidth: '820px', lineHeight: 1.8, fontSize: '0.9375rem', color: '#3f3f46' }}>
            {activeTab === 'details' && (
              <div>
                <p style={{ marginBottom: '16px' }}>
                  {product.description_ko || product.description || ''}
                </p>
                <div style={{ backgroundColor: '#fcfcfc', border: '1px solid #f0f0f1', padding: '16px 20px', borderRadius: '4px' }}>
                  <p style={{ margin: '4px 0' }}>• <strong>SKU:</strong> {product.sku}</p>
                  <p style={{ margin: '4px 0' }}>• <strong>성별:</strong> {product.gender === 'women' ? '여성' : product.gender === 'men' ? '남성' : '남녀공용'}</p>
                  {(details.origin || product.origin) && <p style={{ margin: '4px 0' }}>• <strong>원산지:</strong> {details.origin || product.origin}</p>}
                </div>
              </div>
            )}

            {activeTab === 'fabric' && (
              <div>
                <h4 style={{ fontWeight: 700, color: '#18181b', marginBottom: '8px' }}>
                  소재 구성
                </h4>
                <p style={{ marginBottom: '16px' }}>{productMaterial}</p>
                <h4 style={{ fontWeight: 700, color: '#18181b', marginBottom: '8px' }}>
                  세탁 및 취급 주의사항
                </h4>
                <p>
                  {details.care_ko || details.care || '제품 라벨에 표시된 세탁·취급 방법을 따라주세요.'}
                </p>
              </div>
            )}

            {activeTab === 'shipping' && <CommercePolicyNotice />}

            {activeTab === 'reviews' && (
              <ProductReviews productId={product.id} />
            )}
          </div>
        </div>

        {/* Rich content band (admin-managed detail_blocks) — below tabs */}
        <DetailContentBand blocks={product?.detail_blocks || []} />

        {/* Related Products Recommendation */}
        {related.length > 0 && (
          <div>
            <div style={{ marginBottom: '24px' }}>
              <span style={{ fontSize: '0.6875rem', fontWeight: 600, letterSpacing: '0.12em', color: '#8c8984', textTransform: 'uppercase' }}>
                추천 코디
              </span>
              <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: '#18181b', marginTop: '2px' }}>
                함께 매치하기 좋은 상품
              </h2>
            </div>
            <div className="noeul-product-grid">
              {related.map((rel) => (
                <ProductCard key={rel.id} product={rel} variant="overlay" />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Size Guide Modal */}
      <SizeGuideModal
        isOpen={sizeGuideOpen}
        onClose={() => setSizeGuideOpen(false)}
        categorySlug={product.category || product.subcategory}
      />
    </div>
  );
}
