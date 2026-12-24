import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Maximize2 } from 'lucide-react';
import { safeHttpUrl } from '../../utils/imageHelper.js';
import './detailPoster.css';

export function PosterImages({ sections = [], alt = '' }) {
  return (
    <div role="img" aria-label={alt || '상품 상세 이미지'}>
      {sections.map((s, i) => {
        const url = safeHttpUrl(s.url);
        return url ? (
          <img
            key={i}
            src={url}
            alt=""
            width={s.width}
            height={s.height}
            loading="lazy"
            decoding="async"
            style={{
              display: 'block',
              width: '100%',
              height: 'auto',
              margin: 0,
              border: 0,
              borderRadius: 0,
            }}
          />
        ) : null;
      })}
    </div>
  );
}

export function DetailPoster({ block }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sections = Array.isArray(block.sections)
    ? block.sections.filter((s) => safeHttpUrl(s?.url))
    : [];
  if (!sections.length) return null;
  const clipped = !expanded && sections.length > 4;
  return (
    <div className="detail-poster">
      <button
        type="button"
        className="poster-zoom"
        aria-label="확대 보기 · Enlarge"
        onClick={() => setOpen(true)}
      >
        <Maximize2 size={16} />
      </button>
      <PosterImages sections={clipped ? sections.slice(0, 4) : sections} alt={block.alt} />
      {clipped && (
        <button type="button" className="poster-more" onClick={() => setExpanded(true)}>
          상품 상세 더보기 <ChevronDown size={17} aria-hidden="true" />
        </button>
      )}
      {open && <PosterViewer block={block} onClose={() => setOpen(false)} />}
    </div>
  );
}

function PosterViewer({ block, onClose }) {
  const dialog = useRef(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector('button')?.focus();
    const key = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (e.key === 'Tab') {
        const buttons = [...dialog.current.querySelectorAll('button:not(:disabled)')];
        const first = buttons[0],
          last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', key);
      previous?.focus?.();
    };
  }, [onClose]);
  return createPortal(
    <div
      className="poster-viewer"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label="상품 상세 이미지 확대"
    >
      <div className="poster-viewer-toolbar">
        <button type="button" onClick={onClose}>
          닫기 · Close
        </button>
        <button
          type="button"
          disabled={zoom <= 1}
          onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
          aria-label="축소"
        >
          −
        </button>
        <span>{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          disabled={zoom >= 4}
          onClick={() => setZoom((z) => Math.min(4, z + 0.5))}
          aria-label="확대"
        >
          +
        </button>
      </div>
      <div className="poster-viewer-scroll">
        <div
          style={{
            width: `${zoom * 100}%`,
            maxWidth: `${Math.max(880, block.sections?.[0]?.width || 880) * zoom}px`,
            margin: '0 auto',
          }}
        >
          <PosterImages sections={block.sections} alt={block.alt} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
