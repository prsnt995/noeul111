import { safeHttpUrl } from './imageHelper.js';

const DETAIL_BLOCK_MAX = 50;
const detailBlockTypes = new Set(['heading', 'text', 'image', 'image_grid', 'divider', 'quote', 'detail_poster']);
export function sanitizeDetailBlocks(raw) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > DETAIL_BLOCK_MAX) return null;
  const clean = [];
  let totalImages = 0;
  const MAX_GRID_IMAGES = 50;
  const MAX_TOTAL_IMAGES = 250;
  for (const b of raw) {
    if (!b || typeof b !== 'object' || !detailBlockTypes.has(b.type)) return null;
    if (b.type === 'heading' || b.type === 'text') {
      const t = b.text;
      const cap = b.type === 'heading' ? 300 : 4000;
      if (!t || typeof t !== 'object') return null;
      const ko = String(t.ko || ''), en = String(t.en || '');
      if (ko.length > cap || en.length > cap) return null;
      clean.push({ type: b.type, text: { ko, en } });
    } else if (b.type === 'divider') {
      clean.push({ type: 'divider' });
    } else if (b.type === 'quote') {
      const t = b.text;
      if (!t || typeof t !== 'object') return null;
      const ko = String(t.ko || ''), en = String(t.en || '');
      if (ko.length > 1000 || en.length > 1000) return null;
      const author = String(b.author || '').slice(0, 100);
      clean.push({ type: 'quote', text: { ko, en }, author });
    } else if (b.type === 'detail_poster') {
      if (!Array.isArray(b.sections) || !b.sections.length || b.sections.length > 50) return null;
      if (totalImages + b.sections.length > MAX_TOTAL_IMAGES) return null;
      totalImages += b.sections.length;
      const sections = [];
      for (const section of b.sections) {
        if (!section || typeof section.url !== 'string' || section.url.length > 500 || !safeHttpUrl(section.url) || section.url.trim().startsWith('//')) return null;
        if (!Number.isInteger(section.width) || section.width < 1 || section.width > 1600 || !Number.isInteger(section.height) || section.height < 1 || section.height > 1600) return null;
        if (sections.length && sections[0].width !== section.width) return null;
        sections.push({ url: section.url, width: section.width, height: section.height });
      }
      clean.push({ type: 'detail_poster', alt: String(b.alt || '').slice(0, 200), sections });
    } else if (b.type === 'image') {
      if (typeof b.url !== 'string' || !b.url || b.url.length > 500) return null;
      if (totalImages + 1 > MAX_TOTAL_IMAGES) return null;
      totalImages += 1;
      const cap = b.caption;
      if (cap !== undefined && (typeof cap !== 'object' || cap === null)) return null;
      const ko = String(cap?.ko || ''), en = String(cap?.en || '');
      if (ko.length > 300 || en.length > 300) return null;
      clean.push({ type: 'image', url: b.url, alt: String(b.alt || '').slice(0, 200), caption: { ko, en } });
    } else {
      const imgs = b.images;
      if (!Array.isArray(imgs) || imgs.length === 0 || imgs.length > MAX_GRID_IMAGES) return null;
      if (totalImages + imgs.length > MAX_TOTAL_IMAGES) return null;
      totalImages += imgs.length;
      const images = [];
      for (const it of imgs) {
        if (!it || typeof it !== 'object' || typeof it.url !== 'string' || !it.url || it.url.length > 500) return null;
        const alt = String(it.alt || '').slice(0, 200);
        const cap = it.caption;
        if (cap !== undefined && (typeof cap !== 'object' || cap === null)) return null;
        const cko = String(cap?.ko || ''), cen = String(cap?.en || '');
        if (cko.length > 300 || cen.length > 300) return null;
        images.push({ url: it.url, alt, caption: { ko: cko, en: cen } });
      }
      clean.push({ type: 'image_grid', images });
    }
  }
  return clean;
}

export function assembleDetailBlock(block, images) {
  if (block.type === 'detail_poster') {
    return { type: 'detail_poster', alt: block.alt || '', sections: (images || []).sort((a, b) => a.sort_order - b.sort_order).map(im => ({ url: im.url, width: im.width, height: im.height })) };
  }
  if (block.type === 'image') {
    return { type: 'image', url: block.url || '', alt: block.alt || '', caption: { ko: block.caption_ko || '', en: block.caption_en || '' } };
  }
  if (block.type === 'image_grid') {
    return {
      type: 'image_grid',
      images: (images || []).sort((a, b) => a.sort_order - b.sort_order).map((im) => ({
        url: im.url, alt: im.alt || '', caption: { ko: im.caption_ko || '', en: im.caption_en || '' },
      })),
    };
  }
  if (block.type === 'quote') {
    return { type: 'quote', text: { ko: block.text_ko || '', en: block.text_en || '' }, author: block.author || '' };
  }
  if (block.type === 'divider') {
    return { type: 'divider' };
  }
  return { type: block.type, text: { ko: block.text_ko || '', en: block.text_en || '' } };
}
