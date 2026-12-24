import React, { useState, useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import { productTitle } from '../../utils/productTitle.js';
import { colorLabel } from '../../utils/storeLabels.js';

const photo = (p, color) => p.media?.find((m) => m.color === color)?.url;
export function ItemPhoto({ item, color, compact = false }) {
  const src = photo(item, color);
  if (src)
    return (
      <img
        loading="lazy"
        src={src}
        alt={compact ? '' : productTitle(item) + ' ' + colorLabel(color)}
      />
    );
  const hue = item.variants.find((v) => v.color === color)?.swatch;
  return (
    <span className="sample">
      {hue && <i style={{ background: hue }} />}
      <b>{colorLabel(color)}</b>
      {!compact && <small>{hue ? '색상 참고용' : '사진 준비 중'}</small>}
    </span>
  );
}
// Laid-flat measurements transcribed from the supplier chart for 8407 only.
const sizes = [
  ['숏', 'F1', 32.5, 53, 30, 29, 27, 99],
  ['숏', 'F2', 33, 54.5, 30, 29, 27, 105],
  ['롱', 'F1', 34, 54.5, 27.5, 29, 24.5, 100],
  ['롱', 'F2', 35, 56, 30, 30.5, 27.5, 105],
];
export function Fit({ choose, close }) {
  const [length, setLength] = useState('숏');
  const [width, setWidth] = useState('');
  const [hip, setHip] = useState('');
  const options = sizes.filter((s) => s[0] === length);
  const distance = (row) => Math.abs(row[2] - Number(width)) + Math.abs(row[3] - Number(hip));
  const ordered = options.slice().sort((a, b) => distance(a) - distance(b));
  const best = ordered[0];
  const valid = width > 0 && hip > 0;
  const near =
    valid &&
    Math.abs(best[2] - width) <= 2 &&
    Math.abs(best[3] - hip) <= 2 &&
    distance(best) < distance(ordered[1]);
  return (
    <>
      <h2>내 바지와 비교하기</h2>
      <p>
        잘 맞는 바지를 바닥에 펼쳐 허리와 힙의 가로 길이를 재어 주세요. 몸 둘레가 아닌 옷의 단면
        기준이에요.
      </p>
      <div className="choices">
        {['숏', '롱'].map((l) => (
          <button key={l} aria-pressed={l === length} onClick={() => setLength(l)}>
            {l} 기장
          </button>
        ))}
      </div>
      <div className="fields">
        {[
          ['허리 단면', width, setWidth, '33'],
          ['힙 단면', hip, setHip, '54.5'],
        ].map(([label, v, set, example]) => (
          <label key={label}>
            {label} (cm)
            <input
              type="number"
              min="1"
              max="150"
              step="0.5"
              inputMode="decimal"
              placeholder={'예) ' + example}
              value={v}
              onChange={(e) => set(e.target.value)}
            />
          </label>
        ))}
      </div>
      <div className="measure" aria-live="polite">
        {near ? (
          <>
            <strong>
              {length} · {best[1]}
            </strong>{' '}
            치수가 가장 가까워요. 허리 {best[2]} cm · 힙 {best[3]} cm
          </>
        ) : valid ? (
          '한 사이즈를 추천하기 어려워요. 아래 실측표를 확인해 주세요.'
        ) : (
          '두 치수를 입력하면 가장 가까운 사이즈를 찾아드려요.'
        )}
      </div>
      <h3>
        상품 실측표 <small>단면 · cm</small>
      </h3>
      <table>
        <thead>
          <tr>
            {['사이즈', '허리', '힙', '허벅지', '밑위', '밑단', '총장'].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sizes.map((row) => (
            <tr key={row[0] + row[1]} className={near && best === row ? 'chosen' : ''}>
              <td>
                {row[0]} {row[1]}
              </td>
              {row.slice(2).map((x, i) => (
                <td key={i}>{x}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="fine">
        상품 상세표 기준이며 측정 방법에 따라 차이가 있을 수 있습니다. 기장은 비교용이며 주문 시에는
        F1 또는 F2만 선택됩니다.
      </p>
      <button className="primary full" onClick={() => (near ? choose(best[1]) : close())}>
        {near ? best[1] + ' 선택하기' : '확인'}
      </button>
    </>
  );
}

export function Sheet({ children, close, title }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      d.close();
      document.body.style.overflow = old;
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="sheet">
        <button className="close" onClick={close} aria-label="닫기">
          <X />
        </button>
        {children}
      </div>
    </dialog>
  );
}
export function Gallery({ p, index, move, zoom = false, onZoom }) {
  const touch = useRef(null);
  const n = p.media.length;
  return (
    <div
      className={'gallery' + (zoom ? ' zoom' : '')}
      onTouchStart={(e) => {
        touch.current = e.touches[0];
      }}
      onTouchEnd={(e) => {
        const t = touch.current;
        if (!t) return;
        const x = e.changedTouches[0].clientX - t.clientX;
        const y = e.changedTouches[0].clientY - t.clientY;
        if (Math.abs(x) > 40 && Math.abs(x) > 1.2 * Math.abs(y))
          move((index + (x > 0 ? n - 1 : 1)) % n);
        touch.current = null;
      }}
    >
      <img
        key={index}
        className="model"
        src={p.media[index].url}
        alt={productTitle(p) + ' ' + (colorLabel(p.media[index].color) || '') + ' ' + (index + 1)}
        fetchPriority="high"
        onClick={onZoom}
      />
      <button
        className="arrow prev"
        aria-label="이전 사진"
        onClick={() => move((index + n - 1) % n)}
      >
        <ChevronLeft />
      </button>
      <button className="arrow next" aria-label="다음 사진" onClick={() => move((index + 1) % n)}>
        <ChevronRight />
      </button>
      <div className="dots">
        {p.media.map((m, i) => (
          <button
            key={m.url}
            aria-label={i + 1 + '번 사진'}
            aria-pressed={index === i}
            onClick={() => move(i)}
          />
        ))}
      </div>
      <button aria-label={zoom ? '축소' : '사진 확대'} className="expand" onClick={onZoom}>
        {zoom ? <X /> : <Maximize2 size={16} />}
      </button>
      <div className="index">
        {index + 1} <i>/</i> {n}
      </div>
    </div>
  );
}
