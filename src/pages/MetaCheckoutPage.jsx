import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useAuth } from '../context/AuthContext.jsx';
import { buildLine } from '../context/CartContext.jsx';
import { api } from '../utils/api.js';
import { colorLabel, sizeLabel } from '../utils/storeLabels.js';
import { parseSelection, rememberSelection, resolveSelection } from '../utils/metaCheckout.js';
import { CheckoutPage } from './CheckoutPage.jsx';

export function MetaCheckoutPage() {
  const search = useSearch();
  return <Selection key={search} search={search} />;
}

function Selection({ search }) {
  const { isLoggedIn, loading } = useAuth();
  const [, navigate] = useLocation();
  const selection = useMemo(() => parseSelection(search), [search]);
  const [result, setResult] = useState(null);
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    if (!selection) return;
    let active = true;
    const ids = [...selection.quantities.keys()].join(',');
    api.get('/catalog/meta-options?ids=' + encodeURIComponent(ids), { cache: 'no-store' })
      .then(({ data }) => { if (active) setResult(resolveSelection(selection, data, buildLine)); })
      .catch(() => { if (active) setResult({ error: '상품 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' }); });
    return () => { active = false; };
  }, [selection]);

  const wrap = body => <main className="page-container" style={{ margin: '2rem auto', maxWidth: 600, padding: '1.25rem', lineHeight: 1.65, wordBreak: 'keep-all' }}>
    <small style={{ letterSpacing: '0.12em' }}>NOEUL · INSTAGRAM</small>
    <h1 style={{ fontSize: 24, margin: '8px 0 20px' }}>주문 상품 확인</h1>
    {body}
  </main>;
  if (!selection || result?.error) return wrap(<>
    <p role="alert">{result?.error || '상품 옵션이 포함된 링크를 다시 열어 주세요.'}</p>
    <Link href={result?.href || '/'} style={{ textDecoration: 'underline' }}>{result?.href ? '상품 다시 선택하기' : '쇼핑 계속하기'}</Link>
  </>);
  if (!result || loading) return wrap(<p role="status">상품과 재고를 확인하고 있습니다…</p>);
  if (isLoggedIn) return <CheckoutPage metaItems={result.items} metaCoupon={selection.coupon} />;

  return wrap(<>
    {result.items.map(i => <Link key={i.id} href={i.href} style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 0', borderTop: '1px solid #dedad7' }}>
      {i.image_url && <img src={i.image_url} alt="" width="80" height="100" style={{ objectFit: 'cover' }} />}
      <div>
        <strong>{i.name_ko || i.name_en}</strong>
        <div>{colorLabel(i.color_ko)} · {sizeLabel(i.size, i.length_type)} · {i.offer?.type === 'mix' ? '1세트 (동일 색상 2개)' : i.quantity + '개'}</div>
      </div>
    </Link>)}
    {selection.coupon && <p style={{ overflowWrap: 'anywhere' }}>쿠폰 · {selection.coupon} (로그인 후 적용 여부 확인)</p>}
    <p style={{ fontSize: 14, margin: '16px 0' }}>로그인 후 결제 금액과 배송지를 확인해 주세요. 기존 장바구니는 그대로 유지됩니다.</p>
    <button type="button" onClick={() => rememberSelection(selection) ? navigate('/auth') : setStorageError(true)}
      style={{ width: '100%', padding: 16, fontSize: 16, background: '#231f1e', color: 'white', border: 0, cursor: 'pointer' }}>로그인 후 주문 계속하기</button>
    {storageError && <p role="alert">브라우저 저장 기능을 허용하거나 <Link href="/auth">로그인</Link> 후 이 링크를 다시 열어 주세요.</p>}
  </>);
}
