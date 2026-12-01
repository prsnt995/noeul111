import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { business } from '../src/config/business.js';

// 토스페이먼츠 "API 키 접근 정책"은 대한민국 IP만 허용한다(토스 기본 보안 정책).
// Vercel 함수가 미국(iad1)에서 돌면 결제 승인(confirm)이 403 API_KEY_ACCESS_DENIED로
// 전부 실패하고 주문이 '결제 확인 중'에 멈춘다(2026-11-12 ~ 12-01 장애 원인).
// 이 테스트가 깨졌다면 vercel.json의 "regions": ["icn1"]를 지우지 말 것.
describe('Toss approval must run from Korea', () => {
  it('pins Vercel functions to Seoul (icn1)', () => {
    const cfg = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    expect(cfg.regions).toEqual(['icn1']);
  });
});

// 카드사 심사는 푸터 사업자 정보를 사업자등록증과 1:1로 대조한다.
describe('Business info matches the registration certificate', () => {
  it('keeps the verified legal fields', () => {
    expect(business.companyName).toBe('주식회사 로제나');
    expect(business.representative).toBe('김종성');
    expect(business.businessNumber).toBe('548-87-03441');
    expect(business.address).toBe('인천광역시 남동구 논고개로123번길 45, 609호(논현동, 태성프라자)');
    expect(business.ecommerceNumber).toBe('제2026-인천남동구-1275호');
    expect(business.phoneFormatted).toBe('032-422-7131');
  });
});
