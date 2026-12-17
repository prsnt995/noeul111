import React, { useState, useEffect } from 'react';
import '../../styles/cookie-notice.css';

export function CookieConsentBanner() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    try {
      setVisible(!localStorage.getItem('cookie-consent-dismissed'));
    } catch {
      setVisible(true);
    }
  }, []);
  const accept = () => {
    try {
      localStorage.setItem('cookie-consent-dismissed', 'true');
    } catch {
      // Storage may be blocked. Still allow dismissal for this page.
    }
    setVisible(false);
  };
  if (!visible) return null;
  return (
    <aside className="noeul-cookie" aria-label="쿠키·저장소 안내">
      <div>
        로그인 유지와 장바구니 저장에 쿠키와 브라우저 저장소를 사용합니다.{' '}
        <a href="/cookies">자세히 보기</a>
      </div>
      <button type="button" onClick={accept}>
        확인
      </button>
    </aside>
  );
}
