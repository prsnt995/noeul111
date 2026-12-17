import { expect, it } from 'vitest';
import { checkoutSavings, incompleteBundle, productOffer } from '../src/utils/offers.js';
import { checkoutRewards } from '../src/utils/rewards.js';
import { productTitle, productFeatures } from '../src/utils/productTitle.js';
const products = { name_ko: '1+1 여성 테리 오버니삭스 2켤레', offer: { type:'volume', rates:[10,20,30] } };
const variants = ['grey','white','black'].map(id => ({ id, product_id: 1, products }));
const line = (variant_id,quantity) => ({variant_id,quantity,unit_price:8000});
it.each([[2,8000],[3,15600],[4,22400],[5,28400],[6,33600]])('prices %i selected pairs', (qty, price) => {
  const lines = [line('grey',1),line('white',qty-1)];
  expect(qty*8000-checkoutSavings(lines,variants)).toBe(price);
  expect(incompleteBundle(lines,variants)).toBe(false);
});
it('requires both selections for a set', () => {
  expect(incompleteBundle([line('grey',1)],variants)).toBe(true);
  expect(incompleteBundle([line('white',2)],variants)).toBe(false);
  expect(productOffer({name_ko:'여성 가디건'})).toBeUndefined();
});
it('separates fit and details from the title',()=>{
  const item={name_ko:'여성 케이블 자수 슬림핏 라운드 니트 가디건'};
  expect(productTitle(item)).toBe('케이블 니트 가디건');
  expect(productFeatures(item)).toBe('슬림핏 · 라운드넥 · 자수');
});
it('awards once per order after redemption',()=>{
  expect(checkoutRewards(49999,0,false).points_earned).toBe(0);
  expect(checkoutRewards(50000,0,false).points_earned).toBe(900);
  expect(checkoutRewards(100000,0,false).points_earned).toBe(900);
  expect(checkoutRewards(50000,900,true)).toEqual({points_used:900,points_earned:0});
  expect(checkoutRewards(800,900,true).points_used).toBe(799);
});
