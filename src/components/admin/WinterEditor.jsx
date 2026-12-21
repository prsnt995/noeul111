import React, { useEffect, useRef, useState } from 'react';
import { Monitor, Smartphone, Upload } from 'lucide-react';
import { Campaign, slots } from '../home/Winter.jsx';
import { adminApi } from '../../utils/api.js';
import { uploadImages, uploadErrorText } from '../../utils/uploadClient.js';
import { useCart } from '../../context/CartContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import '../../styles/winter-editor.css';

const fallback = (slot) => '/images/winter/' + slot.image + '.webp';
const original = (slot) => ({ url: '', x: 50, y: slot.y });
function Preview({ mobile, slide, banners, active }) {
  const holder = useRef(null);
  const [size, setSize] = useState(500);
  useEffect(() => {
    const observer = new window.ResizeObserver(([entry]) => setSize(entry.contentRect.width));
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);
  const width = mobile ? 375 : 1280;
  const scale = mobile ? Math.min(size / width, 0.94) : size / width;
  return (
    <div
      ref={holder}
      className="we-canvas"
      style={{ height: (mobile ? width * 1.15 : width / 2.52) * scale }}
    >
      <div
        className="nw-store"
        inert=""
        style={{
          width,
          transform: 'scale(' + scale + ')',
          transformOrigin: 'top left',
          left: (size - scale * width) / 2,
        }}
      >
        <Campaign slide={slide} active={active} banners={banners} preview />
      </div>
    </div>
  );
}
export function WinterEditor() {
  const { winter } = useCart();
  const { showToast } = useToast();
  const [index, setIndex] = useState(1);
  const [mobile, setMobile] = useState(false);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);
  const [last, setLast] = useState({});
  const [error, setError] = useState('');
  const picker = useRef(null);
  const token = useRef(0);
  const slide = Math.min(2, index);
  const slot = slots[index];
  const banners = { ...winter.banners, ...last };
  const current = draft || banners[slot.key] || original(slot);
  const change = (patch) => setDraft({ ...current, ...patch });
  const revert = () => {
    token.current++;
    setDraft(null);
    setFile(null);
    setError('');
  };
  useEffect(() => {
    const url = draft?.url;
    return () => {
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [draft?.url]);
  useEffect(() => {
    if (!draft) return;
    const guard = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [draft]);
  function select(i) {
    if (i === index || busy) return;
    if (draft && !window.confirm('저장하지 않은 변경사항을 취소하고 다른 사진으로 이동할까요?'))
      return;
    revert();
    setIndex(i);
  }
  async function choose(f) {
    if (!f || busy) return;
    const id = ++token.current;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type) || f.size > 12 * 1024 * 1024) {
      setError('12MB 이하의 JPG, PNG 또는 WebP 파일을 선택해 주세요.');
      return;
    }
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
      if (img.naturalHeight * img.naturalWidth > 48000000) throw Error();
    } catch {
      URL.revokeObjectURL(url);
      setError('사진을 열 수 없습니다. 다른 사진을 선택해 주세요.');
      return;
    }
    if (id !== token.current) {
      URL.revokeObjectURL(url);
      return;
    }
    setFile(f);
    setDraft({ url, x: 50, y: 50 });
    setError('');
  }
  async function save() {
    if (!draft || busy) return;
    token.current++;
    setBusy(true);
    setError('');
    try {
      let url = draft.url;
      if (file) {
        const result = await uploadImages([file], { max: 1 });
        url = result.uploaded[0]?.url;
        if (!url) {
          setError(uploadErrorText(result.failed[0]?.code, 'ko') || '사진 업로드 실패');
          return;
        }
        setFile(null);
        setDraft({ ...draft, url });
      }
      const res = await adminApi.put(`/admin/winter/${slot.key}`, { ...draft, url });
      if (!res.success) throw Error();
      setLast((prev) => ({ ...prev, [slot.key]: res.data }));
      window.dispatchEvent(new Event('noeul-banner-saved'));
      revert();
      showToast('홈 배너에 저장했습니다.', 'success');
    } catch (e) {
      setError(
        e.code === 'STEP_UP_REQUIRED'
          ? '관리자 본인 인증 후 다시 저장해 주세요.'
          : '저장하지 못했습니다. 로그인 상태와 사진을 확인해 주세요.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="winter-editor">
      <div className="we-row">
        <h2>홈 배너 관리</h2>
        <a href={'/?banner=' + (slide + 1)} target="_blank" rel="noopener noreferrer">
          쇼핑몰 보기 ↗
        </a>
      </div>
      <p>사진과 위치를 확인한 후 저장하면 쇼핑몰에 바로 반영됩니다.</p>
      <div className="we-slots">
        {slots.slice(0, 3).map((a, i) => (
          <button
            key={a.key}
            type="button"
            disabled={busy}
            onClick={() => {
              if (i !== slide) select(i);
            }}
            aria-pressed={slide === i}
          >
            <img
              src={banners[a.key]?.url || fallback(a)}
              alt=""
              style={{
                objectPosition: (banners[a.key]?.x ?? 50) + '% ' + (banners[a.key]?.y ?? a.y) + '%',
              }}
            />
            <span>
              <small>배너 0{i + 1}</small>
              <strong>{a.title}</strong>
            </span>
          </button>
        ))}
      </div>
      <div className="we-cols">
        <div className="we-pane">
          <div className="we-row">
            <h3>미리보기</h3>
            <div className="we-switch">
              <button type="button" onClick={() => setMobile(false)} aria-pressed={!mobile}>
                <Monitor size={15} /> 컴퓨터
              </button>
              <button type="button" onClick={() => setMobile(true)} aria-pressed={mobile}>
                <Smartphone size={15} /> 모바일
              </button>
            </div>
          </div>
          <Preview
            active={!!winter.campaign}
            slide={slide}
            mobile={mobile}
            banners={{ ...banners, [slot.key]: current }}
          />
          <div className="we-row">
            <small>
              0{slide + 1} · {slot.title}
            </small>
            <small>{draft ? '저장 전' : current.url ? '등록한 사진' : '기본 사진'}</small>
          </div>
        </div>
        <fieldset className="we-pane" disabled={busy || !winter.loaded}>
          <div className="we-row">
            <h3>배너 사진</h3>
            <button
              type="button"
              className="we-text"
              onClick={() => {
                revert();
                setDraft(original(slot));
              }}
            >
              기본 사진 복원
            </button>
          </div>
          {slide === 2 && (
            <div className="we-switch">
              {[2, 3].map((i) => (
                <button key={i} type="button" aria-pressed={index === i} onClick={() => select(i)}>
                  {i === 2 ? '왼쪽 사진' : '오른쪽 사진'}
                </button>
              ))}
            </div>
          )}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            ref={picker}
            hidden
            onChange={(e) => {
              choose(e.target.files[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="we-pick"
            onClick={() => picker.current.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (winter.loaded) choose(e.dataTransfer.files[0]);
            }}
          >
            <img
              src={current.url || fallback(slot)}
              alt=""
              style={{ objectPosition: current.x + '% ' + current.y + '%' }}
            />
            <span>
              <strong>
                <Upload size={16} /> 사진 변경
              </strong>
              <small>파일을 선택하거나 끌어 놓으세요.</small>
            </span>
          </button>
          <small>JPG, PNG, WebP · 최대 12MB</small>
          <div className="we-row" style={{ marginTop: 18 }}>
            <h3>사진 위치</h3>
            <button type="button" className="we-text" onClick={() => change({ x: 50, y: 50 })}>
              가운데 맞춤
            </button>
          </div>
          {['x', 'y'].map((axis) => (
            <label key={axis} className="we-row">
              {axis === 'x' ? '좌우' : '상하'}
              <input
                type="range"
                min="0"
                max="100"
                value={current[axis]}
                onChange={(e) => change({ [axis]: Number(e.target.value) })}
              />
              <output>{current[axis]}%</output>
            </label>
          ))}
          <small>잘리는 방향으로만 사진 위치가 바뀝니다.</small>
          {(error || !winter.loaded) && (
            <p role="status" className="we-error">
              {error || '배너를 불러오는 중입니다.'}
            </p>
          )}
          <div className="we-actions">
            <button type="button" disabled={!draft} onClick={revert}>
              취소
            </button>
            <button type="button" disabled={!draft} onClick={save}>
              {busy ? '저장 중…' : '변경사항 저장'}
            </button>
          </div>
        </fieldset>
      </div>
    </section>
  );
}
