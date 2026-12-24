import { productTitle, productFeatures } from '../utils/productTitle.js';
import { winterRate, krwOff, winterSavings } from '../utils/winter.js';
import { offerSavings, productOffer } from '../utils/offers.js';
import { colorLabel, sizeLabel, lengthLabel, orderedLengths } from '../utils/storeLabels.js';
import React, { useState, useEffect, useMemo } from 'react';
import { useRoute, useLocation, Link } from 'wouter';
import { useLanguage } from '../context/LanguageContext.jsx';
import { getProductPlaceholder } from '../utils/imageHelper.js';
import { api } from '../utils/api.js';
import { useCart } from '../context/CartContext.jsx';
import { useWishlist } from '../context/WishlistContext.jsx';
import { ProductCard } from '../components/common/ProductCard.jsx';
import { Fit, Gallery, ItemPhoto, Sheet } from '../components/product/ShoppingTools.jsx';
import { useClaim } from '../components/home/Winter.jsx';
import { Ticket, Download } from 'lucide-react';
import { useToast } from '../context/ToastContext.jsx';
import '../components/product/shopping.css';
import { CommercePolicyNotice } from '../components/common/CommercePolicyNotice.jsx';
import { ProductReviews } from '../components/common/ProductReviews.jsx';
import { DetailContentBand } from '../components/product/DetailContentBand.jsx';
import {
  Heart,
  Plus,
  Minus,
  Truck,
  RefreshCw,
  Check,
  ChevronDown,
  Share2,
  ArrowLeft,
  ShoppingBag,
  House,
  Ruler,
  ChevronRight,
} from 'lucide-react';

const free = (v) => (v?.stock || 0) - (v?.reserved || 0);
const money = (n) => n.toLocaleString('ko-KR') + '원';
const nameOf = (c) => c?.name_ko || c?.name || c?.name_en || c;
const priceOf = (p, v) => Math.max(1, (p.discount_price || p.price) + (v?.price_delta || 0));
const sizeOrder = ['FREE', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL', 'F1', 'F2'];
const complementary = {
  pants: ['tshirts', 'knitwear'],
  jeans: ['shirts', 'tshirts'],
  skirts: ['knitwear', 'shirts'],
  socks: ['skirts', 'jeans'],
  accessories: ['jackets', 'knitwear'],
  jackets: ['knitwear', 'jeans'],
  shirts: ['pants', 'skirts'],
  hoodies: ['jeans', 'pants'],
  knitwear: ['pants', 'jeans'],
  tshirts: ['jeans', 'skirts'],
};

export function ProductDetailPage() {
  const [, params] = useRoute('/product/:id');
  const [, setLocation] = useLocation();
  const { t, formatKRW } = useLanguage();
  const { showToast } = useToast();
  const {
    totalCount,
    clearAppliedCoupon,
    addToCart,
    openCart,
    startBuyNow,
    winter,
    appliedCoupon,
  } = useCart();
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

  const [sheet, setSheet] = useState('');
  const [sizeChosen, setSizeChosen] = useState(false);
  const [matches, setMatches] = useState([]);
  const [extra, setExtra] = useState({});
  const close = () => setSheet('');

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
      setPickedFirst(false);
      setPicks(['']);
      setSecondId('');
      setQuantity(1);
      setRelated([]);
      setSheet('');
      setSizeChosen(false);
      setMatches([]);
      setExtra({});
      try {
        const data = await api.get(`/catalog/products/${encodeURIComponent(params.id)}`);
        if (cancelled) return;
        if (data.success && data.data) {
          setProduct(data.data);
          setRelated(data.related || []);
          // Read the requested variant before the URL sync effect runs.
          const requested = new URLSearchParams(window.location.search).get('variant');
          const options = data.data.variants || data.data.product_variants || [];
          const offered = options.filter((v) => v.active !== false);
          const chosen =
            offered.find((v) => requested && String(v.id) === requested) ||
            offered.find((v) => v.color === data.data.media?.[0]?.color && free(v) > 0) ||
            offered.find((v) => (v.stock || 0) > (v.reserved || 0)) ||
            offered[0];
          const colors = data.data.colors || [];
          const selected =
            chosen && colors.find((c) => (c.name_ko || c.name || c.name_en || c) === chosen.color);
          setSelectedImageIndex(
            Math.max(0, data.data.media?.findIndex((m) => m.color === chosen?.color) ?? 0),
          );
          setSizeChosen(!!(requested && chosen?.id === requested) || data.data.sizes?.length === 1);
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
    return () => {
      cancelled = true;
    };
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
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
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
    if (!script) {
      script = document.createElement('script');
      script.id = id;
      script.type = 'application/ld+json';
      document.head.appendChild(script);
    }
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
        availability: (product.variants || []).some((v) => (v.stock || 0) - (v.reserved || 0) > 0)
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
        url,
      },
    });
    return () => {
      const s = document.getElementById(id);
      if (s) s.remove();
    };
  }, [product]);

  const colors = product && Array.isArray(product.colors) ? product.colors : [];
  const details = product?.details || {};
  const isWish = product ? isWishlisted(product.id) : false;
  const productName = productTitle(product);
  const categoryKey =
    product?.categories?.slug || product?.category || product?.subcategory || 'all';
  const variants = product
    ? Array.isArray(product.variants)
      ? product.variants
      : Array.isArray(product.product_variants)
        ? product.product_variants
        : []
    : [];
  // A different length has a separate SKU, price and stock.
  const getVariant = (colorObj, sizeVal, lengthVal = selectedLength) => {
    const name = colorObj?.name_ko || colorObj?.name || colorObj?.name_en || colorObj;
    return (
      variants.find(
        (v) =>
          v.active !== false &&
          v.color === name &&
          v.size === sizeVal &&
          (v.length_type || null) === (lengthVal || null),
      ) || null
    );
  };
  const currentVariant = getVariant(selectedColor, selectedSize);
  const lengthOptions = orderedLengths(
    variants.filter((v) => v.active !== false).map((v) => v.length_type),
  );
  const basePrice = product ? product.discount_price || product.price : 0;
  const finalPrice = currentVariant
    ? Math.max(1, basePrice + (currentVariant.price_delta || 0))
    : basePrice;
  const isVariantAvailable = (colorObj, sizeVal, lengthVal = selectedLength) => {
    const variant = getVariant(colorObj, sizeVal ?? selectedSize, lengthVal);
    return (variant?.stock || 0) > (variant?.reserved || 0);
  };

  // Sync variant to URL ?variant=uuid for shareable links
  useEffect(() => {
    if (!currentVariant?.id || !sizeChosen) return;
    const url = new URL(window.location.href);
    url.searchParams.set('variant', currentVariant.id);
    window.history.replaceState({}, '', url.toString());
  }, [currentVariant?.id, sizeChosen]);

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
    product?.material_ko ||
    product?.material ||
    details.fabric_ko ||
    details.fabric ||
    '상품 상세 및 제품 라벨을 확인해주세요.';

  const { active, claim, applied } = useClaim();

  const sizes = useMemo(
    () =>
      [...(product?.sizes || [])].sort(
        (a, b) =>
          sizeOrder.indexOf(a) - sizeOrder.indexOf(b) ||
          a.localeCompare(b, 'ko', { numeric: true }),
      ),
    [product],
  );
  useEffect(() => {
    if (!product || loading) return;
    let current = true;
    const groups = complementary[categoryKey] || ['jeans', 'tshirts'];
    Promise.all(
      groups.map(async (category) => {
        try {
          const response = await api.get(
            '/catalog/products?category=' + category + '&limit=6&sort=popular',
          );
          const eligible = (response.data || []).filter(
            (row) =>
              row.id !== product.id &&
              row.is_active &&
              !productOffer(row) &&
              row.media?.length &&
              row.variants?.some((v) => v.active !== false && free(v) > 0),
          );
          return (
            eligible.find((row) => ['hoddi-rdlhpf', '6-e5uknh'].includes(row.slug)) || eligible[0]
          );
        } catch {
          return null;
        }
      }),
    ).then((list) => {
      if (current)
        setMatches(
          list.filter((item, i) => item && list.findIndex((m) => m?.id === item.id) === i),
        );
    });
    return () => {
      current = false;
    };
  }, [product, categoryKey, loading]);

  if (loading) {
    return (
      <div
        className="container"
        style={{ textAlign: 'center', padding: '120px 0', color: 'var(--text-muted)' }}
      >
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
  const choices = picks.map((id) => variants.find((v) => v.id === id && v.active !== false));
  const missing = mix && (!pickedFirst || choices.some((v) => !v));
  const availableFor = (v, index) =>
    stockLeft(v) >
    choices.filter((c, i) => i !== index && c?.id === v.id).length +
      Number(pickedFirst && currentVariant?.id === v.id);
  const pair = offer?.type === 'bogo';
  const stockLeft = (v) => (v?.stock || 0) - (v?.reserved || 0);
  const options = pair
    ? variants.filter(
        (v) => v.active !== false && stockLeft(v) >= (v.id === currentVariant?.id ? 2 : 1),
      )
    : [];
  const second =
    options.find((v) => v.id === secondId) ||
    options.find((v) => v.id === currentVariant?.id) ||
    options[0];
  const limit = pair
    ? second?.id === currentVariant?.id
      ? Math.floor(stockLeft(currentVariant) / 2)
      : Math.min(stockLeft(currentVariant), stockLeft(second))
    : stockLeft(currentVariant);
  const selection = mix ? choices : second;
  const preview = [{ product_id: product.id, offer, unit_price: finalPrice, quantity }];
  if (second)
    preview.push({
      product_id: product.id,
      offer,
      unit_price: Math.max(1, basePrice + (second.price_delta || 0)),
      quantity,
    });
  if (mix)
    choices.forEach((v) =>
      preview.push({
        product_id: product.id,
        offer,
        quantity: 1,
        unit_price: Math.max(1, basePrice + (v?.price_delta || 0)),
      }),
    );
  const gross = preview.reduce((sum, line) => sum + line.quantity * line.unit_price, 0);
  const rate = winterRate(product, winter.campaign, appliedCoupon?.code);
  const outfits = matches
    .map((m) => ({ product: m, variant: m.variants.find((v) => v.id === extra[m.id]) }))
    .filter((item) => item.variant);
  const lines = [
    ...preview.map((row) => ({ ...row, is_new: product.is_new })),
    ...outfits.map(({ product: m, variant: v }) => ({
      product_id: m.id,
      is_new: m.is_new,
      unit_price: priceOf(m, v),
      quantity: 1,
    })),
  ];
  const total =
    gross +
    outfits.reduce((n, line) => n + priceOf(line.product, line.variant), 0) -
    offerSavings(lines) -
    winterSavings(lines, winter.campaign, appliedCoupon?.code);
  const soldOut = !variants.some((v) => v.active !== false && free(v) > 0);
  const unavailable =
    !sizeChosen ||
    missing ||
    (mix && choices.some((v, i) => !availableFor(v, i))) ||
    !isVariantAvailable(selectedColor, selectedSize) ||
    product.stock <= 0 ||
    quantity > limit ||
    (pair && !second);
  const handleAddToCart = () => {
    if (unavailable) {
      setSheet('add');
      return;
    }
    if (
      addToCart(
        product,
        selectedSize,
        selectedColor,
        quantity,
        selectedLength,
        selection,
        outfits,
      ) !== false
    ) {
      close();
      setExtra({});
      setQuantity(1);
      openCart();
    }
  };
  const handleBuyNow = () => {
    if (unavailable) {
      setSheet('buy');
      return;
    }
    const orderOptions = [selectedSize, selectedColor, quantity, selectedLength, selection, outfits];
    if (!startBuyNow(product, ...orderOptions)) return;
    close();
    setLocation('/checkout?mode=buynow');
  };

  const media = product.media?.length
    ? product.media
    : [{ url: product.images?.[0] || getProductPlaceholder(product) }];
  const move = (i) => {
    setSelectedImageIndex(i);
    const c = colors.find((c) => nameOf(c) === media[i].color);
    if (c && !mix && c !== selectedColor && isVariantAvailable(c, selectedSize))
      setSelectedColor(c);
  };
  const chooseColor = (c) => {
    const v = variants.find((v) => v.active !== false && free(v) > 0 && v.color === nameOf(c));
    if (!v) return;
    if (!isVariantAvailable(c, selectedSize)) {
      setSelectedLength(v.length_type || '');
      setSelectedSize(v.size);
      setSizeChosen(sizes.length === 1);
    }
    setSelectedColor(c);
    setPickedFirst(true);
    const i = media.findIndex((m) => m.color === nameOf(c));
    if (i >= 0) setSelectedImageIndex(i);
  };
  const pickSize = (s) => {
    setSelectedSize(s);
    setSizeChosen(true);
  };
  const gallery = (zoom) => (
    <Gallery
      p={{ ...product, media }}
      index={Math.min(media.length - 1, selectedImageIndex)}
      move={move}
      zoom={zoom}
      onZoom={zoom ? close : () => setSheet('zoom')}
    />
  );
  const hasChart =
    product.slug === '8407--svjub' &&
    sizes.includes('F1') &&
    sizes.includes('F2') &&
    !lengthOptions.length;
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ url, title: productName });
      else {
        await navigator.clipboard.writeText(url);
        showToast('링크를 복사했어요.', 'success');
      }
    } catch (e) {
      if (e.name !== 'AbortError') setSheet('share');
    }
  };
  const optionsUI = (
    <div className="options">
      <div className="row">
        <b>
          {mix ? '01 · 첫 번째 색상' : '색상'}{' '}
          <em>{mix && !pickedFirst ? '선택 필수' : colorLabel(nameOf(selectedColor))}</em>
        </b>
        <span className="minor">{colors.length} colors</span>
      </div>
      <div className="colors">
        {colors.map((c) => {
          const color = nameOf(c);
          const selected = (!mix || pickedFirst) && selectedColor === c;
          const thumb = media.find((m) => m.color === color)?.url;
          return (
            <button
              type="button"
              key={color}
              aria-label={colorLabel(color)}
              title={colorLabel(color)}
              disabled={
                !variants.some((v) => v.active !== false && v.color === color && free(v) > 0)
              }
              aria-pressed={selected}
              onClick={() => chooseColor(c)}
            >
              {thumb ? (
                <img alt="" src={thumb} />
              ) : (
                <span className="tone">
                  <i style={{ backgroundColor: c.hex }} />
                  {colorLabel(color)}
                </span>
              )}
              {selected && <Check size={13} />}
            </button>
          );
        })}
      </div>
      <div className="row">
        <b>사이즈</b>
        <button className="ruler" onClick={() => setSheet('fit')}>
          <Ruler size={16} />
          {hasChart ? '내 사이즈 찾기' : '사이즈 가이드'}
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="choices variants">
        {sizes.map((sz) => {
          const matching = variants.find(
            (v) =>
              v.active !== false &&
              v.color === nameOf(selectedColor) &&
              v.size === sz &&
              free(v) > 0,
          );
          return (
            <button
              key={sz}
              disabled={!matching}
              aria-pressed={sizeChosen && selectedSize === sz}
              onClick={() => {
                if (!isVariantAvailable(selectedColor, sz))
                  setSelectedLength(matching.length_type || '');
                pickSize(sz);
              }}
            >
              {sizeLabel(sz)}
              {sizeChosen && selectedSize === sz && <Check size={14} />}
            </button>
          );
        })}
      </div>
      {lengthOptions.length > 0 && (
        <>
          <b>기장 선택</b>
          <div className="choices variants">
            {lengthOptions.map((lt) => (
              <button
                key={lt}
                aria-pressed={lt === selectedLength}
                disabled={!isVariantAvailable(selectedColor, selectedSize, lt)}
                onClick={() => setSelectedLength(lt)}
              >
                {lengthLabel(lt)}
              </button>
            ))}
          </div>
        </>
      )}
      {mix && (
        <section style={{ background: '#f8f5f1', padding: 16, borderRadius: 6 }}>
          {picks.map((id, i) => (
            <React.Fragment key={i}>
              <label style={{ display: 'grid', gap: 6, marginBottom: 12, fontSize: 14 }}>
                <b>
                  {i === 0
                    ? lengthOptions.length
                      ? '02 · 두 번째 색상 / 기장 선택'
                      : '02 · 두 번째 색상 선택  /  프리'
                    : '추가 ' + i + ' · 색상 선택'}
                </b>
                <select
                  value={id}
                  required
                  style={{
                    width: '100%',
                    padding: 12,
                    background: 'white',
                    border: '1px solid #d8d2cd',
                    borderRadius: 4,
                  }}
                  onChange={(e) =>
                    setPicks(picks.map((old, k) => (k === i ? e.target.value : old)))
                  }
                >
                  <option value="">색상을 선택해 주세요</option>
                  {variants
                    .filter((v) => v.active !== false)
                    .map((v) => (
                      <option key={v.id} value={v.id} disabled={!availableFor(v, i)}>
                        {[colorLabel(v.color), sizeLabel(v.size, v.length_type)]
                          .filter(Boolean)
                          .join(' / ')}
                        {!availableFor(v, i) && ' (재고 부족)'}
                      </option>
                    ))}
                </select>
              </label>
              {i === 0 && (
                <>
                  <p style={{ fontSize: 13 }}>추가 상품에만 할인 적용 · 상품별 1개 무료</p>
                  <div style={{ display: 'flex', gap: 4, margin: '10px 0 16px' }}>
                    {[0, 1, 2, 3, 4].map((k) => (
                      <button
                        type="button"
                        key={k}
                        aria-pressed={picks.length === k + 1}
                        onClick={() =>
                          setPicks(Array.from({ length: k + 1 }, (_, j) => picks[j] || ''))
                        }
                        style={{
                          flex: 1,
                          padding: '10px 0',
                          border: '1px solid #ded7d2',
                          borderRadius: 4,
                          fontSize: 13,
                          background: picks.length === k + 1 ? '#763746' : 'white',
                          color: picks.length === k + 1 ? 'white' : '#25211f',
                        }}
                      >
                        {k ? '+' + k : '기본'}
                        <br />
                        <b>{k ? k * 5 + '%' : '1+1'}</b>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </React.Fragment>
          ))}
          {missing && <small role="status">각 상품의 색상을 선택해 주세요.</small>}
        </section>
      )}
      {offer && !mix && (
        <section style={{ background: '#f7f6f3', padding: 16, borderRadius: 6, fontSize: 14 }}>
          {pair ? (
            <>
              <label htmlFor="second-option">
                <strong>1+1 · 두 번째 상품 선택</strong>
              </label>
              <select
                id="second-option"
                value={second?.id || ''}
                disabled={!second}
                onChange={(e) => {
                  setSecondId(e.target.value);
                  setQuantity(1);
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  margin: '12px 0',
                  padding: 10,
                  background: 'white',
                  border: '1px solid #ccc',
                }}
              >
                {!second && <option value="">선택 가능한 옵션 없음</option>}
                {options.map((v) => (
                  <option key={v.id} value={v.id}>
                    {[colorLabel(v.color), sizeLabel(v.size, v.length_type)]
                      .filter(Boolean)
                      .join(' / ')}{' '}
                    · {formatKRW(Math.max(1, basePrice + (v.price_delta || 0)))}
                  </option>
                ))}
              </select>
              <small>2개당 가격이 낮은 상품 1개가 무료입니다.</small>
            </>
          ) : (
            <>
              <strong>수량별 할인</strong>
              <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                {offer.rates.map((rate, i) => (
                  <button
                    key={i}
                    type="button"
                    disabled={limit < i + 2}
                    onClick={() => setQuantity(i + 2)}
                    aria-pressed={Math.min(quantity, 4) === i + 2}
                    style={{
                      flex: 1,
                      padding: 10,
                      border: '1px solid #ddd',
                      borderRadius: 4,
                      background: Math.min(quantity, 4) === i + 2 ? '#18181b' : 'white',
                      color:
                        limit < i + 2
                          ? '#aaa'
                          : Math.min(quantity, 4) === i + 2
                            ? 'white'
                            : '#18181b',
                    }}
                  >
                    {i + 2}개{i === 2 && '+'}
                    <br />
                    <b>{rate}%</b>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {!mix && (
        <div className="row quantity">
          <b>{pair ? '세트 수량 (1세트 = 2개)' : '수량'}</b>
          <div className="step">
            <button
              disabled={quantity <= 1}
              onClick={() => setQuantity(quantity - 1)}
              aria-label="수량 줄이기"
            >
              <Minus size={14} />
            </button>
            {quantity}
            <button
              disabled={quantity >= limit}
              onClick={() => setQuantity(quantity + 1)}
              aria-label="수량 늘리기"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      )}
      {!!offer && (
        <div className="row settotal">
          <span>
            총 {mix ? 1 + picks.length : quantity * (pair ? 2 : 1)}개
            {outfits.length > 0 ? ' + 코디 상품' : ''}
          </span>
          <b>{money(total)}</b>
        </div>
      )}
      {!mix && quantity > limit && (
        <p role="status">{limit ? '재고에 맞게 수량을 줄여주세요.' : '일시 품절입니다.'}</p>
      )}
    </div>
  );
  const offerPrice = finalPrice - krwOff(finalPrice, 10);
  const features = productFeatures(product) || (hasChart ? '와이드핏 · 기모' : '');
  return (
    <>
      <div className="noeul-pdp">
        <div className="pdp-mobile">
          <div className="strip">
            <Truck size={15} />전 상품 무료배송 <i /> 1~3영업일 내 출고
          </div>
          <div className="phone-nav">
            <div>
              <Link
                href={'/shop?category=' + encodeURIComponent(categoryKey)}
                aria-label="상품 목록"
              >
                <ArrowLeft />
              </Link>
              <Link href="/" aria-label="홈">
                <House size={20} />
              </Link>
            </div>
            <Link className="wordmark" href="/">
              NOEUL
            </Link>
            <div>
              <button aria-label="공유하기" onClick={share}>
                <Share2 size={20} />
              </button>
              <button className="bag" aria-label="장바구니 보기" onClick={openCart}>
                <ShoppingBag size={22} />
                {totalCount > 0 && <sup>{totalCount}</sup>}
              </button>
            </div>
          </div>
        </div>
        <div className="pdp-grid">
          <div className="photos">
            {gallery(false)}
            {media.length > 1 && (
              <div className="thumbs">
                {media.map((m, i) => (
                  <button
                    key={m.url}
                    aria-pressed={i === selectedImageIndex}
                    aria-label={'사진 보기 ' + (i + 1)}
                    onClick={() => move(i)}
                  >
                    <img alt="" src={m.url} />
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="panel">
            <div className="intro">
              <div className="row">
                {features && <span className="meta soft">{features}</span>}
                <button aria-label="상품 링크 공유" className="desktop-share" onClick={share}>
                  <Share2 size={19} />
                </button>
              </div>
              <h1>{productName}</h1>
              <div className="prices">
                {rate > 0 && <strong>{rate}%</strong>}
                <b>{money(finalPrice - krwOff(finalPrice, rate))}</b>
                {(rate > 0 || product.discount_price > 0) && (
                  <del>{money(rate ? finalPrice : product.price)}</del>
                )}
                {applied && <small>쿠폰가</small>}
              </div>
              {active && !soldOut && (
                <>
                  <button
                    className="couponline"
                    aria-pressed={applied}
                    onClick={applied ? clearAppliedCoupon : claim}
                  >
                    <Ticket size={18} />
                    <span>
                      첫 구매 {applied ? '쿠폰 적용' : '쿠폰가'}{' '}
                      <strong>{money(offerPrice)}</strong>
                    </span>
                    <b>
                      {applied ? '해제' : '10% 받기'}
                      {applied ? <Check size={15} /> : <Download size={15} />}
                    </b>
                  </button>
                  <p className="coupon-note">
                    첫 주문에만 사용 가능 · 다른 쿠폰과 중복 적용되지 않아요.
                  </p>
                </>
              )}
            </div>
            {optionsUI}
            <div className="description">
              <div className="row">
                <b>
                  <Truck size={18} />
                  무료배송
                </b>
                <Link href="/shipping">
                  결제 후 1~3영업일 내 출고 <ChevronRight size={14} />
                </Link>
              </div>
              <div className="row">
                <b>
                  <RefreshCw size={17} />
                  교환·반품
                </b>
                <Link href="/refund-exchange">
                  수령 후 7일 이내 <ChevronRight size={14} />
                </Link>
              </div>
            </div>
            <div className="dock">
              <button
                className="heart"
                aria-label="관심상품"
                aria-pressed={isWish}
                onClick={() => toggleWishlist(product)}
              >
                <Heart fill={isWish ? 'currentColor' : 'none'} />
              </button>
              <button className="outline" disabled={soldOut} onClick={handleAddToCart}>
                장바구니
              </button>
              <button className="primary" disabled={soldOut} onClick={handleBuyNow}>
                {soldOut ? '품절' : (unavailable ? '' : money(total) + ' · ') + '바로 구매'}
              </button>
            </div>
          </div>
        </div>
        <div className="pdp-content">
          {!!matches.length && (
            <section className="look">
              <h2>함께 입으면 좋은 상품</h2>
              <p className="sub">원하는 아이템을 골라 한 번에 담아보세요.</p>
              <div className="wear">
                {matches.map((m) => {
                  const id = extra[m.id] || '';
                  const available = m.variants.filter((v) => v.active !== false && free(v) > 0);
                  const selected = available.find((v) => v.id === id);
                  const color = selected?.color || m.media[0].color;
                  const price = priceOf(m, selected);
                  return (
                    <div key={m.id}>
                      <Link href={'/product/' + (m.slug || m.id)}>
                        <ItemPhoto item={m} color={color} />
                        <span>{productTitle(m)}</span>
                        <b>
                          {money(
                            price -
                              krwOff(price, winterRate(m, winter.campaign, appliedCoupon?.code)),
                          )}
                        </b>
                      </Link>
                      <label>
                        <select
                          aria-label={productTitle(m) + ' 추가'}
                          value={id}
                          onChange={(e) => setExtra({ ...extra, [m.id]: e.target.value })}
                        >
                          <option value="">{id ? '추가 취소' : '＋ 옵션 선택'}</option>
                          {available.map((v) => (
                            <option key={v.id} value={v.id}>
                              {colorLabel(v.color)} · {sizeLabel(v.size, v.length_type)}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={15} />
                      </label>
                    </div>
                  );
                })}
              </div>
              {outfits.length > 0 && (
                <button className="full primary" disabled={soldOut} onClick={handleAddToCart}>
                  총 {outfits.length + 1}종 함께 담기 · {money(total)}
                </button>
              )}
            </section>
          )}
          <details className="info">
            <summary>
              상품 정보 및 소재
              <ChevronDown />
            </summary>
            <p>{product.description_ko}</p>
            <p>소재 · {productMaterial}</p>
            {(details.origin || product.origin) && (
              <p>원산지 · {details.origin || product.origin}</p>
            )}
          </details>
          <DetailContentBand key={product.id} blocks={product.detail_blocks || []} />
          <details className="info">
            <summary>
              배송 및 교환·반품
              <ChevronDown />
            </summary>
            <CommercePolicyNotice />
          </details>
          <details className="info">
            <summary>
              구매 후기
              <ChevronDown />
            </summary>
            <ProductReviews key={product.id} productId={product.id} />
          </details>
        </div>
        {sheet && (
          <Sheet
            key={sheet}
            title={
              { fit: '사이즈 가이드', zoom: '사진 확대', share: '공유하기' }[sheet] || '옵션 선택'
            }
            close={close}
          >
            {sheet === 'zoom' && gallery(true)}
            {sheet === 'share' && (
              <>
                <h2>상품 링크 공유</h2>
                <input readOnly onClick={(e) => e.target.select()} value={window.location.href} />
              </>
            )}
            {sheet === 'fit' &&
              (hasChart ? (
                <Fit
                  choose={(s) => {
                    if (isVariantAvailable(selectedColor, s)) {
                      pickSize(s);
                      close();
                    } else {
                      close();
                      showToast('해당 사이즈는 품절입니다.', 'error');
                    }
                  }}
                  close={close}
                />
              ) : (
                <>
                  <h2>사이즈 가이드</h2>
                  <p>{productName}</p>
                  <p className="size-copy">
                    {product.description_ko
                      ?.split('\n')
                      .filter((l) => /사이즈|기장|cm|mm/.test(l))
                      .join('\n') || '상품 상세 이미지의 사이즈 정보를 확인해 주세요.'}
                  </p>
                  <div className="choices variants">
                    {sizes.map((s) => (
                      <button
                        key={s}
                        disabled={!isVariantAvailable(selectedColor, s)}
                        aria-pressed={sizeChosen && selectedSize === s}
                        onClick={() => {
                          pickSize(s);
                          close();
                        }}
                      >
                        {sizeLabel(s)}
                      </button>
                    ))}
                  </div>
                  <button
                    className="outline full"
                    onClick={() => {
                      close();
                      document
                        .querySelector('.noeul-pdp .detail-content-band')
                        ?.scrollIntoView({ block: 'start' });
                    }}
                  >
                    상품 상세 보기
                    <ChevronDown size={15} />
                  </button>
                </>
              ))}
            {['add', 'buy'].includes(sheet) && (
              <>
                <h2>옵션 선택</h2>
                <p>{productName}</p>
                {optionsUI}
                <button
                  className="full primary"
                  disabled={unavailable}
                  onClick={sheet === 'add' ? handleAddToCart : handleBuyNow}
                >
                  {unavailable
                    ? '옵션을 선택해 주세요'
                    : (sheet === 'add' ? '장바구니 담기' : '바로 구매') + ' · ' + money(total)}
                </button>
              </>
            )}
          </Sheet>
        )}
      </div>

      <div className="container pdp-related">
        {/* Related Products Recommendation */}
        {related.length > 0 && (
          <div>
            <div style={{ marginBottom: '24px' }}>
              <span
                style={{
                  fontSize: '0.6875rem',
                  fontWeight: 600,
                  letterSpacing: '0.12em',
                  color: '#8c8984',
                  textTransform: 'uppercase',
                }}
              >
                추천 코디
              </span>
              <h2
                style={{ fontSize: '1.5rem', fontWeight: 600, color: '#18181b', marginTop: '2px' }}
              >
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
    </>
  );
}
