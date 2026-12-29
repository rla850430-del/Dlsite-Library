import { useCallback, useEffect, useRef, useState } from 'react';
import { saveProgress, type MediaFile } from '../api';
import { useT } from '../i18n';
import { displayFileName } from '../settings';
import { Placeholder } from './ui';

// 이미지 파일 뷰어: 썸네일 그리드 + 라이트박스(키보드/터치/프리로드/페이지 진행률 저장)
export function ImageGallery({ files }: { files: MediaFile[] }) {
  const t = useT();
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [failedIds, setFailedIds] = useState<Set<number>>(new Set());
  const touchX = useRef<number | null>(null);
  const current = openIdx !== null ? files[openIdx] : null;

  const go = useCallback(
    (next: number) => {
      if (files.length === 0) return;
      const i = (next + files.length) % files.length;
      setOpenIdx(i);
    },
    [files.length],
  );

  const close = useCallback(() => setOpenIdx(null), []);

  // 페이지(파일) 전환 시 진행률 저장
  useEffect(() => {
    if (openIdx === null) return;
    const f = files[openIdx];
    if (!f || f.is_missing) return;
    void saveProgress(f.id, { page_index: openIdx, page_total: files.length }, false);
  }, [openIdx, files]);

  // 인접 이미지 프리로드
  useEffect(() => {
    if (openIdx === null || files.length < 2) return;
    for (const d of [-1, 1]) {
      const f = files[(openIdx + d + files.length) % files.length];
      if (f) {
        const img = new Image();
        img.src = f.stream_url;
      }
    }
  }, [openIdx, files]);

  useEffect(() => {
    if (openIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') go((openIdx ?? 0) - 1);
      else if (e.key === 'ArrowRight') go((openIdx ?? 0) + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openIdx, go, close]);

  if (files.length === 0) return <p className="muted">{t('이미지 파일이 없습니다.')}</p>;

  return (
    <div className="image-gallery">
      <div className="image-grid">
        {files.map((f, i) => {
          const failed = failedIds.has(f.id);
          const resume = f.progress && !f.progress.is_completed && f.progress.page_index > 0;
          return (
            <button
              type="button"
              key={f.id}
              className="image-thumb"
              onClick={() => setOpenIdx(i)}
              title={displayFileName(f)}
              aria-label={t('{n}번째 이미지 {name} 크게 보기', { n: i + 1, name: displayFileName(f) })}
            >
              {failed || f.is_missing ? (
                <Placeholder />
              ) : (
                <img
                  src={f.stream_url}
                  alt={displayFileName(f)}
                  loading="lazy"
                  decoding="async"
                  onError={() =>
                    setFailedIds((prev) => {
                      const next = new Set(prev);
                      next.add(f.id);
                      return next;
                    })
                  }
                />
              )}
              <span className="image-index">{i + 1}</span>
              {resume && <span className="image-resume">{t('이어보기 {n}쪽', { n: f.progress!.page_index + 1 })}</span>}
            </button>
          );
        })}
      </div>

      {current && openIdx !== null && (
        <div
          className="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={t('이미지 뷰어')}
          onClick={close}
          onTouchStart={(e) => {
            touchX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchX.current === null) return;
            const dx = (e.changedTouches[0]?.clientX ?? touchX.current) - touchX.current;
            touchX.current = null;
            if (Math.abs(dx) > 50 && files.length > 1) go(openIdx + (dx < 0 ? 1 : -1));
          }}
        >
          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span title={current.file_name_ko ? current.file_name : undefined}>
              {openIdx + 1} / {files.length} · {displayFileName(current)}
            </span>
            <span className="lightbox-actions">
              <a className="btn" href={current.download_url} download onClick={(e) => e.stopPropagation()}>
                {t('다운로드')}
              </a>
              <button type="button" className="btn" onClick={close} aria-label={t('닫기')}>
                {t('닫기 (ESC)')}
              </button>
            </span>
          </div>
          <div className="lightbox-stage" onClick={(e) => e.stopPropagation()}>
            {files.length > 1 && (
              <button type="button" className="lightbox-nav prev" aria-label={t('이전 이미지')} onClick={() => go(openIdx - 1)}>
                ‹
              </button>
            )}
            <div className="lightbox-media">
              <img src={current.stream_url} alt={displayFileName(current)} />
            </div>
            {files.length > 1 && (
              <button type="button" className="lightbox-nav next" aria-label={t('다음 이미지')} onClick={() => go(openIdx + 1)}>
                ›
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
