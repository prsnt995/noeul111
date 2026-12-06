import { adminApi } from './api.js';

export const POSTER_MAX_BYTES = 25 * 1024 * 1024;
export const POSTER_MAX_SECTIONS = 50;
export const POSTER_TARGET_BYTES = 1024 * 1024;
export function posterGeometry(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 40000 || height > 40000 || width * height > 40000000) {
    throw new Error('이미지는 최대 4천만 화소, 한 변 40,000px까지 지원합니다.');
  }
  const outputWidth = Math.min(width, 1600);
  const outputHeight = Math.max(1, Math.round(height * outputWidth / width));
  return { width: outputWidth, height: outputHeight };
}

export async function preparePoster(file, { cancelled = () => false } = {}) {
  if (!file || !/\.(jpe?g|png|webp)$/i.test(file.name) || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > POSTER_MAX_BYTES) {
    throw new Error('25MB 이하의 JPG, PNG, WebP 이미지를 선택하세요.');
  }
  // Reject animated PNG/WebP rather than silently taking their first frame.
  const bytes = new Uint8Array(await file.arrayBuffer());
  const marker = (offset, value) => value.split('').every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  if (file.type === 'image/png') {
    for (let p = 8; p + 12 <= bytes.length;) {
      const n = new DataView(bytes.buffer).getUint32(p);
      if (marker(p + 4, 'acTL')) throw new Error('움직이는 이미지는 지원하지 않습니다.');
      p += n + 12;
    }
  }
  if (file.type === 'image/webp') {
    for (let p = 12; p + 8 <= bytes.length;) {
      const n = new DataView(bytes.buffer).getUint32(p + 4, true);
      if (marker(p, 'ANIM')) throw new Error('움직이는 이미지는 지원하지 않습니다.');
      p += 8 + n + (n % 2);
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.')); img.src = url; });
    const size = posterGeometry(img.naturalWidth, img.naturalHeight);
    const sections = [];
    const encode = async (y, height) => {
      if (cancelled()) throw new Error('업로드가 취소되었습니다.');
      const canvas = document.createElement('canvas');
      canvas.width = size.width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('이미지를 처리할 수 없습니다. 다른 브라우저에서 다시 시도하세요.');
      const ratio = img.naturalHeight / size.height;
      ctx.drawImage(img, 0, y * ratio, img.naturalWidth, height * ratio, 0, 0, size.width, height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.92));
      canvas.width = 0; canvas.height = 0;
      if (!blob) throw new Error('이미지 변환에 실패했습니다.');
      if (blob.size > POSTER_TARGET_BYTES) {
        if (height <= 1) throw new Error('이미지 용량을 줄일 수 없습니다.');
        const half = Math.floor(height / 2);
        await encode(y, half); await encode(y + half, height - half); return;
      }
      if (sections.length >= POSTER_MAX_SECTIONS) throw new Error('이미지가 너무 복잡하거나 깁니다. 두 파일로 나누어 주세요.');
      const ext = blob.type === 'image/webp' ? 'webp' : 'png';
      sections.push({ file: new File([blob], `detail-${sections.length + 1}.${ext}`, { type: blob.type }), width: size.width, height });
    };
    for (let y = 0; y < size.height; y += 1600) await encode(y, Math.min(1600, size.height - y));
    return sections;
  } finally { URL.revokeObjectURL(url); img.src = ''; }
}

// Mutates only this pending upload job, never a product's saved blocks.
export async function uploadPosterSections(sections, { cancelled = () => false, onProgress = () => {}, upload = async file => {
  const body = new FormData(); body.append('images', file);
  const result = await adminApi.post('/admin/upload-multiple', body);
  const row = (result?.uploaded || result?.data || [])[0];
  if (!result?.success || !row?.url || result.failed?.length) throw new Error('업로드 실패. 다시 시도하세요.');
  return row.url;
} } = {}) {
  const pending = sections.filter(s => !s.url);
  let failure;
  onProgress(sections.filter(s => s.url).length, sections.length);
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
    while (pending.length && !cancelled()) {
      const section = pending.shift();
      try { section.url = await upload(section.file); } catch (e) { failure = e; }
      onProgress(sections.filter(s => s.url).length, sections.length);
    }
  }));
  if (cancelled()) throw new Error('업로드가 취소되었습니다.');
  if (failure || sections.some(s => !s.url)) throw failure || new Error('업로드가 완료되지 않았습니다.');
  return sections.map(({ url, width, height }) => ({ url, width, height }));
}
