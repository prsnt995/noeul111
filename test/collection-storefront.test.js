import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CollectionHome } from '../src/components/home/CollectionHome.jsx';

vi.mock('wouter', () => ({ Link: 'a' }));
vi.mock('../src/context/LanguageContext.jsx', () => ({ useLanguage: () => ({ lang: 'ko' }) }));
vi.mock('../src/context/WishlistContext.jsx', () => ({
  useWishlist: () => ({ isWishlisted: () => false, toggleWishlist: vi.fn() }),
}));

const render = (products, slug = 'jackets') =>
  renderToStaticMarkup(createElement(CollectionHome, { categories: [{ slug, products }] }));

describe('collection storefront', () => {
  it('links the displayed photo and store label to the available matching variant', () => {
    const html = render([{
      id: 10, sku: '6', slug: 'cardigan', name_ko: '실제 상품명',
      colors: [{name_ko: 'Navy'}, {name_ko: 'Wine'}],
      media: [{color:'Navy', url:'/hidden.jpg', published:false}, {color:'Wine', url:'/wine.jpg'}],
      variants: [{color:'Navy', stock:5, id:'navy'}, {color:'Wine', stock:1, reserved:1, id:'reserved'},
        {color:'Wine', stock:3, id:'wine'}],
    }]);
    expect(html).toContain('실제 상품명');
    expect(html).toContain('/wine.jpg');
    expect(html).toContain('/product/cardigan?variant=wine');
    expect(html).not.toContain('/hidden.jpg');
  });
  it('shows a clear preview when there is no matching Christmas listing', () => {
    const html = render([{sku:'ordinary', name_ko:'일반 양말'}], 'socks');
    expect(html).toContain('미리보기 상품');
    expect(html).toContain('다른 양말 보기');
    expect(html).not.toContain('/product/');
  });
  it('links a matching set when it becomes available and leaves the other preview intact', () => {
    const html = render([{id:27, sku:'gift-1', name_ko:'크리스마스 양말 세트 A'}], 'socks');
    expect(html).toContain('/product/27');
    expect(html.match(/미리보기 상품/g)).toHaveLength(1);
  });
});
