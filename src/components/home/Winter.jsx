import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import {
  Menu,
  ChevronLeft,
  ChevronRight,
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
import { WINTER_CODE, krwOff, winterRate } from '../../utils/winter.js';
import '../../styles/winter.css';

const categories = [
  ['knitwear', '니트·가디건', 44],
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
function useClaim() {
  const [, navigate] = useLocation();
  const { isLoggedIn, user } = useAuth();
  const { appliedCoupon, setAppliedCoupon, winter } = useCart();
  const { showToast } = useToast();
  const submitting = useRef(false);
  const applied = appliedCoupon?.code === WINTER_CODE;
  const claim = async () => {
    if (!winter.campaign || submitting.current) return;
    if (applied) {
      navigate('/cart');
      return;
    }
    if (!isLoggedIn) {
      try {
        sessionStorage.setItem('winter-request', String(Date.now()));
      } catch {
        /* Browser storage may be unavailable. */
      }
      showToast('로그인 후 6% 쿠폰을 받을 수 있어요.', 'info');
      navigate('/auth');
      return;
    }
    submitting.current = true;
    try {
      try {
        await api.post('/me/coupons', { code: WINTER_CODE });
      } catch (e) {
        if (e.code !== 'COUPON_ALREADY_CLAIMED') throw e;
        const list = await api.get('/me/coupons', { cache: 'no-store' });
        if (!list.data?.some((c) => (c.coupon_code || c.coupons?.code || c.code) === WINTER_CODE))
          throw e;
      }
      setAppliedCoupon({ code: WINTER_CODE, owner: user.id });
      showToast('전 상품 6% 쿠폰이 적용되었습니다. 신상 할인과 중복되지 않아요.', 'success');
    } catch (e) {
      showToast(
        e.code === 'COUPON_ALREADY_CLAIMED'
          ? '이미 사용한 쿠폰입니다.'
          : '쿠폰을 받지 못했습니다. 잠시 후 다시 시도해 주세요.',
        'error',
      );
    } finally {
      submitting.current = false;
    }
  };
  return { claim, applied, active: !!winter.campaign };
}

export function WinterHeader({ onOpenSearch, openMenu }) {
  const { isLoggedIn } = useAuth();
  const { totalCount, openCart } = useCart();
  const { wishlistCount } = useWishlist();
  const { active, applied, claim } = useClaim();
  const show = active
    ? applied
      ? '전 상품 6% 쿠폰 적용 중 · 무료배송'
      : '겨울 특별전  전 상품 6% 할인 + 무료배송'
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
              {active ? '신상 5%' : '신상품'}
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
        전 상품 <strong>6% 할인</strong> + 무료배송
      </>
    ) : (
      '포근함을 담은 겨울 컬렉션'
    ),
    active ? (
      <>
        포근한 겨울 신상 <strong>5% 할인</strong>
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
  const target = ['/shop?category=knitwear', '/shop?filter=new', '/shop?category=jeans'][s];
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
          <b>{format(base - krwOff(base, rate))}</b>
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
export function WinterHome({ data, loading }) {
  const { winter } = useCart();
  const { claim, applied, active } = useClaim();
  const [slide, setSlide] = useState(() =>
    [1, 2, 3].indexOf(Number(new URLSearchParams(window.location.search).get('banner'))) > -1
      ? Number(new URLSearchParams(window.location.search).get('banner')) - 1
      : 0,
  );
  const products = data?.categories?.flatMap((c) => c.products || []) || [];
  const select = (ids, fill, exclude = []) => {
    const pool = ids.map((id) => products.find((p) => p.name_ko === id)).concat(fill, products);
    return Array.from(
      new Map(
        pool.filter((p) => p?.stock > 0 && !exclude.includes(p.id)).map((p) => [p.id, p]),
      ).values(),
    );
  };
  const fresh = select(
    [
      '여성 케이블 자수 슬림핏 라운드 니트 가디건',
      '여성 페이드 워싱 와이드 롱 데님 청바지',
      '여성 라운드 케이블 니트',
      '여성 코듀로이 쓰리버튼 싱글 재킷',
      '여성 브이넥 케이블 버튼 니트 베스트',
      '여성 인디고 웨스턴 투포켓 데님 셔츠',
      '여성 베이직 무지 라운드넥 오버핏 맨투맨',
      '여성 사이드 버튼 핀턱 플레어 롱스커트',
    ],
    data?.new || [],
  )
    .filter((p) => p.is_new)
    .slice(0, 8);
  const picks = select(
    [
      '여성 배색 스트라이프 라운드 긴팔 니트',
      '여성 뒷밴딩 핀턱 스트레이트 슬랙스',
      '여성 케이블 카라 니트 집업',
      '여성 인디고 롤업 스티치 와이드 청바지',
    ],
    data?.best || [],
    fresh.map((p) => p.id),
  ).slice(0, 4);
  const grid = (list, title, desc, link) =>
    list.length > 0 && (
      <section className="wrap listing">
        <div className="sectionhead">
          <h2>{title}</h2>
          <p>{desc}</p>
          <Link className="see" href={link}>
            전체보기 <ChevronRight />
          </Link>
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
      <div className="shortcuts">
        {categories.map(([slug, label, id]) => (
          <Link key={slug} href={'/shop?category=' + slug}>
            <span className="round">
              <img src={asset('p' + id)} alt="" />
            </span>
            {label}
          </Link>
        ))}
      </div>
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
      {grid(
        fresh,
        '신상품',
        active ? (
          <span>
            새로 입고된 상품, <b className="inkred">{applied ? '6% 쿠폰 적용 중' : '5% 할인'}</b>
          </span>
        ) : (
          '새로 입고된 상품을 만나보세요.'
        ),
        '/shop?filter=new',
      )}
      {active && (
        <button className="midbanner" type="button" onClick={claim}>
          <em>겨울 특별전</em>
          <span>신상 할인과 중복 적용되지 않습니다 · 계정당 1회</span>
          <b>
            <Ticket />
            {applied ? '6% 쿠폰 적용 중' : '6% 할인 쿠폰'}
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
      const stamp = Number(sessionStorage.getItem('winter-request'));
      if (!stamp) return;
      sessionStorage.removeItem('winter-request');
      if (Date.now() - stamp < 15 * 60 * 1000) claim();
    } catch {
      /* Browser storage may be unavailable. */
    }
  }, [isLoggedIn, active]);
  return null;
}
