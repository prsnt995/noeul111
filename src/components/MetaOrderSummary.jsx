import React from 'react';

// A catalog unit can be a two-pair set. Show the quantities the shopper
// selected, and let the existing checkout price the underlying items.
export function MetaOrderSummary({ items }) {
  const total = items.reduce((sum, item) => sum + item.catalogQuantity, 0);
  return <section aria-label="선택한 상품">
    <p style={{ margin: '0 0 12px', fontWeight: 600 }}>선택 상품 {items.length}종 · 총 수량 {total}개</p>
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {items.map(item => <li key={item.id} data-product-id={item.variant_id} data-quantity={item.catalogQuantity}
        style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 0', borderTop: '1px solid #dedad7' }}>
        {item.image_url && <img src={item.image_url} alt={item.catalogTitle} width="72" height="90" style={{ objectFit: 'cover' }} />}
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <a href={item.href} style={{ color: 'inherit', fontWeight: 600 }}>{item.catalogTitle}</a>
          <div style={{ marginTop: 6 }}>수량 <strong>{item.catalogQuantity}</strong>개{item.offer?.type === 'mix' && ' (1세트 · 동일 색상 2개)'}</div>
          <div style={{ fontSize: 14 }}>판매가 {item.unit_price.toLocaleString('ko-KR')}원</div>
        </div>
      </li>)}
    </ul>
  </section>;
}
