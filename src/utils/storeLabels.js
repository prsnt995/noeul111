// Translate presentation only. Variant IDs, sizes and colour keys stay unchanged.
const colors = new Map(Object.entries({
  Beige: '베이지', Black: '블랙', Brown: '브라운', Charcoal: '차콜',
  Cream: '크림', Grey: '그레이', Gray: '그레이', Ivory: '아이보리',
  Lavender: '라벤더', Mint: '민트', Navy: '네이비', Oatmeal: '오트밀',
  Pink: '핑크', Red: '레드', Sky: '하늘색', White: '화이트', Wine: '와인',
}));
export const colorLabel = value => colors.get(value) || value;
export const LENGTH_TYPES = ['Short', 'Basic', 'Long'];
const lengthNames = new Map([['Short', '숏'], ['Basic', '기본'], ['Long', '롱']]);
export const lengthLabel = value => lengthNames.get(value) || value;
export const orderedLengths = values => LENGTH_TYPES.filter(key => values.includes(key));
export function sizeLabel(size, length) {
  const name = size === 'FREE' ? '프리' : lengthLabel(size);
  return [name, lengthLabel(length)].filter(Boolean).join(' / ');
}
const labels = new Map(Object.entries({
  knits: '니트·가디건', knitwear: '조끼', tshirts: '티셔츠', shirts: '셔츠·블라우스',
  jeans: '데님', pants: '팬츠', skirts: '스커트', jackets: '아우터', hoodies: '후디',
  dresses: '원피스', socks: '양말', underwear: '속옷', accessories: '액세서리', bags: '가방',
}));
export const categoryLabelKo = (slug, fallback = '전체 상품') => labels.get(slug) || fallback;
