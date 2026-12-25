import { productOffer } from '../src/utils/offers.js';
import { metaListing } from '../src/utils/metaListing.js';
import { categoryLabelKo, colorLabel } from '../src/utils/storeLabels.js';
import { optionImage } from '../src/utils/orderOptions.js';

const categories = new Map(Object.entries({
  accessories: 5941, hoodies: 212, jackets: 5598, jeans: 204, knitwear: 1831,
  pants: 204, shirts: 212, skirts: 1581, socks: 209, tshirts: 212,
}));
const labels = new Map(Object.entries({
  hoodies: '후디', jackets: '재킷', jeans: '청바지', knitwear: '니트 베스트',
  shirts: '셔츠', accessories: '레그워머',
}));
const header = ['id', 'item_group_id', 'title', 'description', 'availability', 'condition',
  'price', 'link', 'image_link', 'brand', 'google_product_category', 'product_type',
  'gender', 'age_group', 'size', 'color', 'custom_label_0'];
const row = cells => cells.map(value => '"' + String(value).replace(/"/g, '""').replace(/\s+/gu, ' ').trim() + '"').join(',');

export function* catalogRows(product) {
  if (product.is_active === false || !product.slug || !product.id) return;
  const group = product.sku || String(product.id);
  const category = product.categories?.slug;
  const gender = product.gender === 'women' ? 'female' : product.gender === 'men' ? 'male' : 'unisex';
  const description = (product.description_ko || product.description_en || product.name_ko || product.name_en || group)
    .trim().replace(/\s*\r?\n\s*/gu, ' · ').replace(/\s+/gu, ' ').slice(0, 5000);
  const link = 'https://www.noeul.me/product/' + encodeURIComponent(product.slug);
  const images = product.media.filter(m => m.published !== false && /^https:\/\//i.test(m.url));
  const units = productOffer(product)?.type === 'mix' ? 2 : 1;
  for (const v of product.variants) {
    if (!v.id || v.active === false) continue;
    const listing = metaListing(product, v);
    const image = optionImage(images, v.id, v.color) ||
      images.find(m => !m.variant_id && m.color && colorLabel(m.color) === colorLabel(v.color))?.url ||
      images[0]?.url;
    // Use the actual current selling price, including the option surcharge.
    // A cleared promotion must not leave a stale sale_price on incremental updates.
    const price = Number(product.discount_price || product.price) + Number(v.price_delta || 0);
    if (!image || !Number.isSafeInteger(price) || price < 1) continue;
    const available = Number(v.stock) - Number(v.reserved || 0) >= units;
    yield [v.id, group, listing.title, description, available ? 'in stock' : 'out of stock',
      'new', price + ' KRW', link, image, 'NOEUL', categories.get(category) || 1604,
      labels.get(category) || categoryLabelKo(category, '의류'), gender, 'adult', listing.size, listing.color, group];
  }
}

export function catalogCsv(products) {
  const lines = [row(header)];
  const ids = new Set();
  for (const product of products) {
    for (const cells of catalogRows(product)) {
      if (ids.has(cells[0])) throw new Error('Duplicate catalog option');
      ids.add(cells[0]);
      lines.push(row(cells));
    }
  }
  if (!ids.size) throw new Error('No catalog options');
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

// Keyset paging avoids the database row cap as the seller adds more products.
export async function loadCatalog(db, normalize) {
  const products = [];
  let lastId = 0;
  const pageSize = 100;
  for (;;) {
    const { data, error } = await db.from('products')
      .select('id,sku,slug,name_ko,name_en,description_ko,description_en,price,discount_price,gender,offer,categories(slug),product_variants(id,active,size,color,length_type,price_delta,stock,reserved),product_media(url,color,variant_id,sort_order,published)')
      .eq('is_active', true).gt('id', lastId).order('id').limit(pageSize);
    if (error || !data) throw new Error('Catalog read failed');
    products.push(...data.map(normalize));
    if (data.length < pageSize) return products;
    const nextId = data[data.length - 1].id;
    if (!(nextId > lastId)) throw new Error('Catalog paging failed');
    lastId = nextId;
  }
}
