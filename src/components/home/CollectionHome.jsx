import React, { useRef, useState } from 'react';
import { Link } from 'wouter';
import { Heart, X } from 'lucide-react';
import { useWishlist } from '../../context/WishlistContext.jsx';
import { useLanguage } from '../../context/LanguageContext.jsx';
import collections from '../../data/homeCollections.json';
import '../../styles/collection-home.css';

const photo = (id) => '/images/home-collections/' + id + '.jpg';

function CollectionItem({ item, product, english }) {
  const { toggleWishlist, isWishlisted } = useWishlist();
  const dialog = useRef(null);
  const saved = product && isWishlisted(product.id);
  const name = english ? item.en : item.ko;
  const content = (
    <>
      <span className="nc-photo">
        <img loading="lazy" src={photo(item.image)} alt="" />
      </span>
      <span className="nc-name">{name}</span>
      <span className="nc-shade">
        <i style={{ backgroundColor: item.hex }} />
        {item.shade}
      </span>
    </>
  );
  return (
    <article>
      {product ? (
        <Link className="nc-item" href={'/product/' + (product.slug || product.id)}>
          {content}
        </Link>
      ) : (
        <button type="button" className="nc-item" onClick={() => dialog.current.showModal()}>
          {content}
        </button>
      )}
      {product ? (
        <button
          type="button"
          className="nc-heart"
          aria-pressed={saved}
          aria-label={name + (english ? ' wishlist' : ' 위시리스트')}
          onClick={() => toggleWishlist(product)}
        >
          <Heart size={19} strokeWidth={1.6} fill={saved ? 'currentColor' : 'none'} />
        </button>
      ) : (
        <dialog ref={dialog} aria-label={name}>
          <button
            type="button"
            aria-label={english ? 'Close' : '닫기'}
            onClick={() => dialog.current.close()}
          >
            <X />
          </button>
          <img src={photo(item.box || item.image)} alt={name} />
          <h3>{name}</h3>
          <Link
            className="nc-more"
            href={
              item.box ? '/shop?category=socks' : '/shop?search=' + encodeURIComponent(item.query)
            }
          >
            {english ? 'Browse store' : '스토어에서 보기'}
          </Link>
        </dialog>
      )}
    </article>
  );
}

function CollectionRow({ group, catalog, english }) {
  const [expanded, setExpanded] = useState(false);
  const items = group.items
    .map((item) => ({ item, product: catalog.get(item.sku) }))
    .filter(({ item, product }) => !catalog.size || !item.sku || product);
  const title = group.title;
  if (!items.length) return null;
  return (
    <section id={'nc-' + title} aria-labelledby={'title-' + title}>
      <div className="nc-row">
        <h2 id={'title-' + title}>
          {title}
          {!english && <small>{group.label}</small>}
        </h2>
        {items.length > 4 ? (
          <button
            className="nc-more"
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? english
                ? 'Show less'
                : '접기'
              : (english ? 'View all' : '전체보기') + ' (' + items.length + ')'}
          </button>
        ) : (
          <Link
            className="nc-more"
            href={
              title === 'Socks'
                ? '/shop?category=socks'
                : title === 'Pants'
                  ? '/shop?category=pants'
                  : '/shop'
            }
          >
            {english ? 'Browse store' : '스토어에서 보기'}
          </Link>
        )}
      </div>
      <div className="nc-products">
        {(expanded ? items : items.slice(0, 4)).map(({ item, product }) => (
          <CollectionItem key={item.image} item={item} product={product} english={english} />
        ))}
      </div>
    </section>
  );
}

export function CollectionHome({ categories }) {
  const { lang } = useLanguage();
  const english = lang === 'en';
  const catalog = new Map();
  for (const category of categories || []) {
    for (const p of category.products || []) {
      if (p.sku) catalog.set(String(p.sku).trim().toUpperCase(), p);
    }
  }
  const groups = collections.filter(
    (group) => !catalog.size || group.items.some((item) => !item.sku || catalog.has(item.sku)),
  );
  return (
    <main className="nc-home">
      <div className="nc-row">
        <h1>Shop by Category</h1>
        <Link href="/shop" className="nc-more">
          {english ? 'Shop all' : '전체 상품'}
        </Link>
      </div>
      <div className="nc-categories">
        {groups.map((group) => (
          <button
            type="button"
            key={group.title}
            onClick={() => {
              document
                .getElementById('nc-' + group.title)
                ?.scrollIntoView({
                  behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
                    ? 'instant'
                    : 'smooth',
                });
            }}
          >
            <span className="nc-photo">
              <img src={photo(group.cover)} alt="" />
            </span>
            {english ? group.title : group.label}
          </button>
        ))}
      </div>
      {groups.map((group) => (
        <CollectionRow key={group.title} group={group} catalog={catalog} english={english} />
      ))}
    </main>
  );
}
