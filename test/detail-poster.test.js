import { describe, expect, it } from 'vitest';
import { posterGeometry, uploadPosterSections } from '../src/utils/detailPoster.js';
import { sanitizeDetailBlocks, assembleDetailBlock } from '../src/utils/detailBlocks.js';

const section = (i = 0) => ({ url: `/uploads/${i}.webp`, width: 860, height: 1600 });
const poster = () => ({ type: 'detail_poster', alt: '리본 양말', sections: [section()] });
describe('Designed product detail images', () => {
  it('keeps the reference image width and bounds large inputs', () => {
    expect(posterGeometry(860, 16749)).toEqual({ width: 860, height: 16749 });
    expect(posterGeometry(3200, 10000)).toEqual({ width: 1600, height: 5000 });
    for (const [w, h] of [[0, 100], [2000, 30000], [1, 40001]]) expect(() => posterGeometry(w, h)).toThrow();
  });
  it('validates poster dimensions, URL schemes and section limits', () => {
    const block = poster();
    expect(sanitizeDetailBlocks([block])).toEqual([block]);
    for (const patch of [{ width: 0 }, { height: 1601 }, { width: 1.2 }, { url: 'javascript:alert(1)' }, { url: '//evil.example/a' }]) {
      expect(sanitizeDetailBlocks([{ ...block, sections: [{ ...section(), ...patch }] }])).toBeNull();
    }
    expect(sanitizeDetailBlocks([{ ...block, sections: [] }])).toBeNull();
    expect(sanitizeDetailBlocks([{ ...block, sections: Array.from({ length: 51 }, section) }])).toBeNull();
    const full = { ...block, sections: Array.from({ length: 50 }, (_, i) => section(i)) };
    expect(sanitizeDetailBlocks(Array(6).fill(full))).toBeNull();
  });
  it('reassembles ordered poster sections without losing dimensions or alt', () => {
    const block = assembleDetailBlock({ type: 'detail_poster', alt: '양말' }, [{ ...section(2), sort_order: 1 }, { ...section(1), sort_order: 0 }]);
    expect(block).toEqual({ type: 'detail_poster', alt: '양말', sections: [section(1), section(2)] });
    expect(sanitizeDetailBlocks([block])).toEqual([block]);
  });
  it('preserves existing content types including quotes and dividers', () => {
    const blocks = [{ type: 'heading', text: { ko: '제목', en: '' } }, { type: 'text', text: { ko: '설명', en: '' } }, { type: 'divider' }, { type: 'quote', text: { ko: '인용', en: '' }, author: '' }, { type: 'image', url: '/a.jpg', alt: '', caption: { ko: '', en: '' } }, { type: 'image_grid', images: [{ url: '/b.jpg', alt: '', caption: { ko: '', en: '' } }] }];
    expect(sanitizeDetailBlocks(blocks)).toEqual(blocks);
  });
  it('retries only failures and preserves order despite concurrent completion', async () => {
    const sections = [0, 1, 2, 3].map(i => ({ file: i, width: 860, height: 1600 }));
    const calls = [];
    let fail = true;
    const upload = async i => {
      calls.push(i);
      await new Promise(resolve => setTimeout(resolve, (4 - i) * 2));
      if (i === 1 && fail) throw new Error('offline');
      return `/uploads/${i}.webp`;
    };
    await expect(uploadPosterSections(sections, { upload })).rejects.toThrow('offline');
    fail = false;
    expect(await uploadPosterSections(sections, { upload })).toEqual([0, 1, 2, 3].map(section));
    expect(calls.filter(i => i === 1)).toHaveLength(2);
    expect(calls.filter(i => i !== 1)).toHaveLength(3);
  });
  it('never publishes a cancelled job', async () => {
    let cancelled = false;
    const sections = [{ file: 0, width: 860, height: 1600 }];
    await expect(uploadPosterSections(sections, { cancelled: () => cancelled, upload: async () => { cancelled = true; return '/a.webp'; } })).rejects.toThrow('취소');
  });
});
