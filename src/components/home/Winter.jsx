import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import {
  Menu,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Heart,
  Search,
  ShoppingBag,
  User,
  Ticket,
  Snowflake,
  Check,
  ArrowRight,
  Download,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useCart } from '../../context/CartContext.jsx';
import { useWishlist } from '../../context/WishlistContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { api } from '../../utils/api.js';
import { productTitle } from '../../utils/productTitle.js';
import { getPrimaryProductImage, getProductPlaceholder } from '../../utils/imageHelper.js';
import { FIRST_CODE } from '../../utils/firstOrder.js';
import { winterRate } from '../../utils/winter.js';
import { homeCatalog, homePrice, sortHomeItems } from '../../utils/homeCatalog.js';
import '../../styles/winter.css';

const categories = [
  ['knits', '니트·가디건', 44],
  ['jackets', '아우터', 5],
  ['tshirts', '티셔츠', 13],
  ['shirts', '셔츠·블라우스', 6],
  ['jeans', '데님', 31],
  ['pants', '팬츠', 29],
  ['skirts', '스커트', 63],
  ['socks', '양말', 91],
];
const asset = (name) => '/images/winter/' + name + '.webp';
export const slots = [
  { key: 'winter', title: '겨울의 선물', image: 'art0', y: 42 },
  { key: 'cozy', title: '포근한 겹입기', image: 'art2', y: 0 },
  { key: 'denimLeft', title: '매일의 데님', image: 'p31', y: 50 },
  { key: 'denimRight', title: '매일의 데님', image: 'p35', y: 50 },
];
const format = (n) => n.toLocaleString('ko-KR') + '원';
export function useClaim() {
  const [, navigate] = useLocation();
  const { isLoggedIn, user } = useAuth();
  const { appliedCoupon, setAppliedCoupon, winter } = useCart();
  const { showToast } = useToast();
  const submitting = useRef(false);
  const applied = appliedCoupon?.code === FIRST_CODE;
  const claim = async () => {
    if (!winter.campaign || winter.campaign.eligible===false || submitting.current) return;
    if (applied) {
      navigate('/cart');
      return;
    }
    if (!isLoggedIn) {
      try {
        sessionStorage.setItem('first-order-request', String(Date.now()));
      } catch {
        /* Browser storage may be unavailable. */
      }
      showToast('로그인 후 첫 구매 10% 쿠폰을 받을 수 있어요.', 'info');
      navigate('/auth');
      return;
    }
    submitting.current = true;
    try {
      try {
        await api.post('/me/coupons', { code: FIRST_CODE });
      } catch (e) {
        if (e.code !== 'COUPON_ALREADY_CLAIMED') throw e;
        const list = await api.get('/me/coupons', { cache: 'no-store' });
        if (!list.data?.some((c) => (c.coupon_code || c.coupons?.code || c.code) === FIRST_CODE))
          throw e;
      }
      setAppliedCoupon({ code: FIRST_CODE, owner: user.id });
      showToast('첫 구매 10% 쿠폰을 적용했어요. 다른 쿠폰과 중복되지 않아요.', 'success');
    } catch (e) {
      showToast(
        e.code === 'FIRST_ORDER_ONLY' ? '첫 주문에만 사용할 수 있는 쿠폰입니다.' : e.code === 'COUPON_ALREADY_CLAIMED'
          ? '이미 사용한 쿠폰입니다.'
          : '쿠폰을 받지 못했습니다. 잠시 후 다시 시도해 주세요.',
        'error',
      );
    } finally {
      submitting.current = false;
    }
  };
  return { claim, applied, active: !!winter.campaign?.firstOrder && winter.campaign.eligible!==false };
}

export function WinterHeader({ onOpenSearch, openMenu }) {
  const { isLoggedIn } = useAuth();
  const { totalCount, openCart } = useCart();
  const { wishlistCount } = useWishlist();
  const { active, applied, claim } = useClaim();
  const show = active
    ? applied
      ? '첫 구매 10% 쿠폰 적용 중 · 무료배송'
      : '첫 구매 10% 쿠폰 + 무료배송'
    : '전 상품 무료배송 · 결제 후 1~3영업일 내 출고';
  return (
    <div className="nw-store">
      <div className="nw-head">
        {active ? (
          <button type="button" className="promo" onClick={claim}>
            <Snowflake />
            {show}
            <Snowflake />
          </button>
        ) : (
          <div className="promo" style={{ display: 'grid', placeItems: 'center' }}>
            {show}
          </div>
        )}
        <div className="mast wrap">
          <div className="tools">
            <button type="button" aria-label="전체 메뉴" className="mainmenu" onClick={openMenu}>
              <Menu />
              <span>전체 메뉴</span>
            </button>
          </div>
          <Link href="/" className="word" aria-label="노을 홈">
            NOEUL
          </Link>
          <div className="tools right">
            <button className="tool" onClick={onOpenSearch} aria-label="상품 검색">
              <Search />
            </button>
            <Link
              className="tool"
              href={isLoggedIn ? '/account' : '/auth'}
              aria-label={isLoggedIn ? '마이페이지' : '로그인'}
            >
              <User />
            </Link>
            <Link
              className="tool wish"
              href={isLoggedIn ? '/account?tab=wishlist' : '/auth'}
              aria-label="관심상품"
            >
              <Heart />
              {wishlistCount > 0 && <span className="counter">{wishlistCount}</span>}
            </Link>
            <button className="tool" onClick={openCart} aria-label="장바구니">
              <ShoppingBag />
              <span className="counter">{totalCount}</span>
            </button>
          </div>
        </div>
        <div className="bar">
          <nav className="navrow wrap" aria-label="카테고리">
            <Link className="hot" href="/shop?filter=new">
              신상품
            </Link>
            <Link className="bold" href="/shop">
              전체 상품
            </Link>
            {categories.map(([slug, title], i) => (
              <Link
                key={slug}
                className={
                  ['', '', 'mobhide', 'midhide', 'mobhide', 'tinyhide', 'midhide', 'wideonly'][i]
                }
                href={'/shop?category=' + slug}
              >
                {title}
              </Link>
            ))}
            {active ? (
              <button className="benefit" onClick={claim}>
                <Ticket />
                쿠폰
              </button>
            ) : (
              <Link href="/about">브랜드</Link>
            )}
          </nav>
        </div>
      </div>
    </div>
  );
}

export function Campaign({ slide: s, onSlide, banners, active, applied, claim, preview = false }) {
  const [, navigate] = useLocation();
  const finger = useRef(null);
  const photo = (i, alt = '') => {
    const slot = slots[i],
      f = banners?.[slot.key],
      fallback = asset(slot.image);
    return (
      <img
        src={f?.url || fallback}
        alt={alt}
        style={{ objectPosition: (f?.x ?? 50) + '% ' + (f?.y ?? slot.y) + '%' }}
        onError={(e) => {
          if (e.currentTarget.getAttribute('src') !== fallback) e.currentTarget.src = fallback;
        }}
      />
    );
  };
  const move = (n) => onSlide?.((s + n + 3) % 3);
  const caption = ['노을 겨울 특별전', '새로운 겨울 컬렉션', '데님 기획전'];
  const titles = [
    active ? (
      <>
        첫 구매 <strong>10% 쿠폰</strong> + 무료배송
      </>
    ) : (
      '포근함을 담은 겨울 컬렉션'
    ),
    active ? (
      <>
        포근한 겨울 신상
      </>
    ) : (
      '겨울을 위한 포근한 니트'
    ),
    '매일 입고 싶은 데일리 데님',
  ];
  const action = s === 0 && active;
  const labels = [
    action ? (applied ? '쿠폰 적용 완료' : '쿠폰 받기') : '겨울 상품 보기',
    '신상 보러가기',
    '데님 보러가기',
  ];
  const target = ['/shop?category=knits', '/shop?filter=new', '/shop?category=jeans'][s];
  const side = (dir) => (
    <button
      className="sliver"
      type="button"
      aria-label={dir < 0 ? '이전 배너' : '다음 배너'}
      onClick={() => move(dir)}
    >
      {photo((dir < 0 ? [3, 0, 1] : [1, 2, 0])[s])}
      {dir < 0 ? <ChevronLeft /> : <ChevronRight />}
    </button>
  );
  return (
    <div className="panorama">
      {!preview && side(-1)}
      <section
        className={'campaign c' + s}
        aria-label={slots[s].title}
        onTouchStart={(e) => {
          finger.current = e.touches[0];
        }}
        onTouchEnd={(e) => {
          if (!finger.current) return;
          const x = e.changedTouches[0].clientX - finger.current.clientX,
            y = e.changedTouches[0].clientY - finger.current.clientY;
          finger.current = null;
          if (Math.abs(x) > 45 && Math.abs(x) > 1.5 * Math.abs(y)) move(x < 0 ? 1 : -1);
        }}
      >
        <div className="copy">
          {!s && <img src={asset('art1')} className="wool" alt="" />}
          <div className="topline">
            <Snowflake />
            {caption[s]}
            <Snowflake />
          </div>
          <h1 className="script">
            {slots[s].title}
            <svg aria-hidden="true" className="shimmer" viewBox="0 0 46 50" fill="currentColor">
              <path d="M17 9Q18 28 33 30Q18 32 17 50Q15 32 1 30Q15 28 17 9M37 0Q37 12 46 13Q37 14 37 25Q35 14 28 13Q35 12 37 0" />
            </svg>
          </h1>
          <p className="message">{titles[s]}</p>
          <button
            type="button"
            className="receive"
            onClick={() => {
              if (!preview) {
                if (action) claim();
                else navigate(target);
              }
            }}
          >
            {labels[s]}
            {action ? applied ? <Check /> : <Download /> : <ArrowRight />}
          </button>
        </div>
        <div className="photo">
          {photo(s, slots[s].title)}
          {s === 2 && photo(3, '데님 코디')}
        </div>
        <div className="pager">
          <button type="button" aria-label="이전 배너" onClick={() => move(-1)}>
            <ChevronLeft />
          </button>
          0{s + 1}
          <span> / 03</span>
          <button type="button" aria-label="다음 배너" onClick={() => move(1)}>
            <ChevronRight />
          </button>
        </div>
      </section>
      {!preview && side(1)}
    </div>
  );
}

function WinterCard({ product: p }) {
  const { isWishlisted, toggleWishlist } = useWishlist();
  const { winter, appliedCoupon } = useCart();
  const saved = isWishlisted(p.id),
    rate = winterRate(p, winter.campaign, appliedCoupon?.code);
  const base = p.discount_price || p.price;
  const title = productTitle(p) || p.name_ko;
  return (
    <article className="item">
      <Link href={'/product/' + (p.slug || p.id)} className="openitem">
        <span className="thumb">
          <img
            loading="lazy"
            src={getPrimaryProductImage(p)}
            alt={title}
            onError={(e) => {
              if (!e.currentTarget.src.startsWith('data:'))
                e.currentTarget.src = getProductPlaceholder(p);
            }}
          />
          {rate > 0 && <span className="badge">{rate}%</span>}
        </span>
        <span className="palette" aria-hidden="true">
          {p.colors?.slice(0, 8).map((c, i) => (
            <i key={i} className="swatch" style={{ '--tone': c.hex }} />
          ))}
        </span>
        <span className="prodname">{title}</span>
        <span className="prices">
          {rate > 0 && <strong className="inkred">{rate}%</strong>}
          <b>{format(homePrice(p, winter.campaign, appliedCoupon?.code))}</b>
          {(rate > 0 || base < p.price) && <del>{format(p.price)}</del>}
        </span>
      </Link>
      <button
        type="button"
        aria-label={title + ' 관심상품'}
        aria-pressed={saved}
        onClick={() => toggleWishlist(p)}
        className={'love' + (saved ? ' saved' : '')}
      >
        <Heart />
      </button>
    </article>
  );
}

function CategoryHeading({ group }) {
  const { slug, label, items } = group;
  const cover = categories.find(([key]) => key === slug)?.[2];
  const fallback = getPrimaryProductImage(items[0]);
  return (
    <h3 className="browse-title">
      <img
        src={cover ? asset('p' + cover) : fallback}
        loading="lazy"
        alt=""
        onError={(event) => {
          const img = event.currentTarget;
          if (img.getAttribute('src') !== fallback) img.src = fallback;
          else img.hidden = true;
        }}
      />
      {label} <span>{items.length}개</span>
    </h3>
  );
}

const CATEGORY_STEP = 15;

function HomeCategory({ group, sort }) {
  const { winter, appliedCoupon } = useCart();
  const [limit, setLimit] = useState(CATEGORY_STEP);
  const total = group.items.length;
  const visible = sortHomeItems(group.items, sort, winter.campaign, appliedCoupon?.code).slice(
    0,
    limit,
  );
  const gridId = 'browse-' + group.slug;
  return (
    <section className="browse-category" aria-label={group.label}>
      <CategoryHeading group={group} />
      <div className="grid" id={gridId}>
        {visible.map((p) => (
          <WinterCard key={p.id} product={p} />
        ))}
      </div>
      <span className="nw-sr" role="status">
        {group.label} {total}개 중 {visible.length}개 표시
      </span>
      {visible.length < total && (
        <button
          type="button"
          className="browse-more"
          aria-controls={gridId}
          aria-label={group.label + ' 더보기'}
          onClick={() => setLimit((previous) => previous + CATEGORY_STEP)}
        >
          더보기{' '}
          <span>
            {visible.length} / {total}
          </span>
          <ChevronDown aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function HomeCatalog({ catalog, target }) {
  const [sort, setSort] = useState('default');
  const { sections, count } = catalog;
  return (
    <section
      ref={target}
      tabIndex={-1}
      aria-labelledby="browse-heading"
      className="wrap listing nw-browse"
    >
      <div className="sectionhead">
        <h2 id="browse-heading">전체 상품</h2>
      </div>
      <div className="browse-info">
        <span>
          전체 <b>{count.toLocaleString('ko-KR')}</b>개
        </span>
        <label>
          <select
            aria-label="상품 정렬"
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            <option value="default">추천순</option>
            <option value="recent">신상품순</option>
            <option value="asc">낮은 가격순</option>
            <option value="desc">높은 가격순</option>
          </select>
          <ChevronDown aria-hidden="true" />
        </label>
      </div>
      <div id="browse-items">
        {sections.map((group) => (
          <HomeCategory key={group.slug} group={group} sort={sort} />
        ))}
      </div>
    </section>
  );
}

export function WinterHome({ data, loading }) {
  const { winter } = useCart();
  const { claim, applied, active } = useClaim();
  const [slide, setSlide] = useState(() =>
    [1, 2, 3].indexOf(Number(new URLSearchParams(window.location.search).get('banner'))) > -1
      ? Number(new URLSearchParams(window.location.search).get('banner')) - 1
      : 0,
  );
  const target = useRef(null);
  const products =
    data?.categories?.flatMap((c) => c.products || []).filter((p) => p.is_active !== false) || [];
  const select = (ids, fill) => {
    const pool = ids.map((id) => products.find((p) => p.name_ko === id)).concat(fill, products);
    return Array.from(
      new Map(
        pool
          .filter((p) => p?.stock > 0 && p.is_active !== false && p.price > 0)
          .map((p) => [p.id, p]),
      ).values(),
    );
  };
  const picks = select(
    [
      '여성 배색 스트라이프 라운드 긴팔 니트',
      '여성 뒷밴딩 핀턱 스트레이트 슬랙스',
      '여성 케이블 카라 니트 집업',
      '여성 인디고 롤업 스티치 와이드 청바지',
    ],
    data?.best || [],
  ).slice(0, 4);
  const catalog = homeCatalog(data?.categories, categories);
  const browse = (event) => {
    if (!target.current || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    requestAnimationFrame(() => {
      target.current?.focus({ preventScroll: true });
      target.current?.scrollIntoView({ block: 'start' });
    });
  };
  const grid = (list, title, desc, link) =>
    list.length > 0 && (
      <section className="wrap listing">
        <div className="sectionhead">
          <h2>{title}</h2>
          <p>{desc}</p>
          <a className="see" href={link} onClick={browse}>
            전체보기 <ChevronRight />
          </a>
        </div>
        <div className="grid">
          {list.map((p) => (
            <WinterCard key={p.id} product={p} />
          ))}
        </div>
      </section>
    );
  return (
    <div className="nw-store">
      <Campaign
        slide={slide}
        onSlide={setSlide}
        banners={winter.banners}
        active={active}
        applied={applied}
        claim={claim}
      />
      {loading && !data && (
        <p className="nw-loading" role="status">
          상품을 불러오는 중입니다.
        </p>
      )}
      {!loading && !products.length && (
        <p className="nw-loading">
          <Link href="/shop">전체 상품 보러가기 →</Link>
        </p>
      )}
      {catalog.count > 0 && <HomeCatalog catalog={catalog} target={target} />}
      {active && (
        <button className="midbanner" type="button" onClick={claim}>
          <em>첫 구매 혜택</em>
          <span>다른 쿠폰과 중복 적용되지 않습니다 · 계정당 1회</span>
          <b>
            <Ticket />
            {applied ? '10% 쿠폰 적용 중' : '10% 할인 쿠폰'}
            <ChevronRight />
          </b>
        </button>
      )}
      {grid(picks, '이번 주 추천', '함께 입기 좋은 겨울 아이템', '/shop')}
    </div>
  );
}

export function ResumeWinterCoupon() {
  const { isLoggedIn } = useAuth();
  const { claim, active } = useClaim();
  useEffect(() => {
    if (!isLoggedIn || !active) return;
    try {
      const stamp = Number(sessionStorage.getItem('first-order-request'));
      if (!stamp) return;
      sessionStorage.removeItem('first-order-request');
      if (Date.now() - stamp < 15 * 60 * 1000) claim();
    } catch {
      /* Browser storage may be unavailable. */
    }
  }, [isLoggedIn, active]);
  return null;
}
