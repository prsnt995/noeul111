import React, { useEffect, useRef, useState } from 'react';
import { preparePoster, uploadPosterSections } from '../../utils/detailPoster.js';
import { DetailPoster } from '../product/DetailPoster.jsx';

export function DetailPosterEditor({ block, onChange, onPendingChange, uploadsBlocked = false }) {
  const job = useRef(null);
  const mounted = useRef(true);
  const callback = useRef(onPendingChange); callback.current = onPendingChange;
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [mobile, setMobile] = useState(true);
  const changePending = value => { setPending(value); callback.current(value); };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (job.current) job.current.cancelled = true; callback.current(false); }; }, []);
  const run = async current => {
    setRunning(true); setError(''); changePending(true);
    try {
      if (!current.sections) {
        setMessage('이미지 준비 중…');
        current.sections = await preparePoster(current.file, { cancelled: () => current.cancelled });
      }
      const sections = await uploadPosterSections(current.sections, {
        cancelled: () => current.cancelled,
        onProgress: (done, total) => { if (mounted.current && !current.cancelled) setMessage(`업로드 ${done} / ${total}`); },
      });
      if (!mounted.current || current.cancelled) return;
      onChange({ sections });
      job.current = null; changePending(false); setMessage('업로드 완료 — 상품을 저장하면 반영됩니다.');
    } catch (e) {
      if (mounted.current && !current.cancelled) setError(e.message || '업로드에 실패했습니다.');
    } finally { if (mounted.current && (job.current === current || !job.current)) setRunning(false); }
  };
  const cancel = () => {
    if (job.current) job.current.cancelled = true;
    job.current = null; setRunning(false); changePending(false); setError(''); setMessage('업로드 취소 — 기존 이미지는 유지됩니다.');
  };
  return <div className="poster-editor" draggable={false} onDragStart={e => e.stopPropagation()}>
    <p>완성된 상세 페이지를 한 장씩 올리세요. JPG · PNG · WebP, 최대 25MB. 이미지 속 문구는 교체 업로드로 수정합니다.</p>
    <div className="poster-editor-actions">
      <label>디자인 이미지 업로드 <input type="file" accept="image/jpeg,image/png,image/webp" disabled={pending || uploadsBlocked} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = '';
        if (file) { const current = { file, cancelled: false }; job.current = current; run(current); }
      }} /></label>
      {pending && !running && <button type="button" onClick={() => run(job.current)}>실패한 부분 다시 시도</button>}
      {pending && <button type="button" onClick={cancel}>업로드 취소</button>}
    </div>
    <p role="status" aria-live="polite">{message}</p>
    {error && <p role="alert" style={{ color: '#b91c1c' }}>{error} 다시 시도하거나 취소한 후 다른 파일을 선택하세요.</p>}
    <label>이미지 설명 (접근성)<input className="form-input" maxLength={200} value={block.alt || ''} onChange={e => onChange({ alt: e.target.value })} placeholder="예: 리본 양말의 색상, 착용 사진과 소재 안내" /></label>
    <p>중요한 소재·사이즈 정보는 텍스트 블록에도 적어주세요. 작은 글씨는 모바일 미리보기에서 확인하세요.</p>
    {!!block.sections?.length && <>
      <div className="poster-editor-actions"><button type="button" aria-pressed={mobile} onClick={() => setMobile(true)}>모바일 375px</button><button type="button" aria-pressed={!mobile} onClick={() => setMobile(false)}>데스크톱 880px</button></div>
      <div className="poster-preview" style={{ width: mobile ? 375 : 880, maxWidth: '100%' }}><DetailPoster block={block} /></div>
    </>}
  </div>;
}
