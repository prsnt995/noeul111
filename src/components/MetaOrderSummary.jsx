import React from 'react';

// A catalog unit can be a two-pair set. Show the quantities the shopper
// selected, and let the existing checkout price the underlying items.
export function MetaOrderSummary({ items, showSubtotal = false }) {
  const total = items.reduce((sum, item) => sum + item.catalogQuantity, 0);
  // A set already has the full set price. All other promotions and shipping
  // are handled by the authoritative quote after the customer signs in.
  const subtotal = items.reduce((sum, item) => sum + item.unit_price * item.catalogQuantity, 0);
  return <section aria-label="선택한 상품">
    <p style={{ margin: '0 0 12px', fontWeight: 600 }}>선택 상품 {items.length}종 · 총 수량 {total}개</p>
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {items.map(item => <li key={item.id} data-product-id={item.variant_id} data-quantity={item.catalogQuantity}
        style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 0', borderTop: '1px solid #dedad7' }}>
        {item.image_url && <img src={item.image_url} alt={item.catalogTitle} width="72" height="90" style={{ objectFit: 'cover' }} />}
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <a href={item.href} style={{ color: 'inherit', fontWeight: 600 }}>{item.catalogTitle}</a>
          <div style={{ marginTop: 6 }}>수량 <strong>{item.catalogQuantity}</strong>개{item.offer?.type === 'mix' && ' (1세트 · 동일 색상 2개)'}</div>
          <div style={{ fontSize: 14 }}>단가 {item.unit_price.toLocaleString('ko-KR')}원</div>
          <div style={{ fontSize: 14, fontWeight: 600 }}>상품금액 {(item.unit_price * item.catalogQuantity).toLocaleString('ko-KR')}원</div>
        </div>
      </li>)}
    </ul>
    {showSubtotal && <div style={{ borderTop: '1px solid #dedad7', paddingTop: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 17, fontWeight: 600 }}>
        <span>상품 소계</span>
        <span>{subtotal.toLocaleString('ko-KR')}원</span>
      </div>
      <div style={{ marginTop: 6, fontSize: 13, color: '#655f5b' }}>쿠폰 및 추가 할인 적용 전 금액입니다.</div>
    </div>}
  </section>;
}
