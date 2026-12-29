import { useEffect, useRef } from 'react';
import { useT } from '../i18n';

export interface LightboxImage {
  url: string;
  label?: string;
  width?: number | null;
  height?: number | null;
  blur?: boolean;
  revealKey?: string;
  onReveal?: () => void;
}

export function Lightbox({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: LightboxImage[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const touchX = useRef<number | null>(null);
  const current = images[index];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') onIndex((index - 1 + images.length) % images.length);
      else if (e.key === 'ArrowRight') onIndex((index + 1) % images.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, images.length, onClose, onIndex]);

  // 인접 이미지 프리로드
  useEffect(() => {
    for (const d of [-1, 1]) {
      const img = images[(index + d + images.length) % images.length];
      if (img) {
        const pre = new Image();
        pre.src = img.url;
      }
    }
  }, [images, index]);

  if (!current) return null;

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t('이미지 크게 보기')}
      onClick={onClose}
      onTouchStart={(e) => {
        touchX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = (e.changedTouches[0]?.clientX ?? touchX.current) - touchX.current;
        touchX.current = null;
        if (Math.abs(dx) > 50 && images.length > 1) {
          onIndex((index + (dx < 0 ? 1 : -1) + images.length) % images.length);
        }
      }}
    >
      <div className="lightbox-bar" onClick={stop}>
        <span>
          {index + 1} / {images.length}
          {current.label ? ` · ${current.label}` : ''}
        </span>
        <button type="button" className="btn" onClick={onClose} aria-label={t('닫기')}>
          {t('닫기 (ESC)')}
        </button>
      </div>
      <div className="lightbox-stage" onClick={stop}>
        {images.length > 1 && (
          <button
            type="button"
            className="lightbox-nav prev"
            aria-label={t('이전 이미지')}
            onClick={() => onIndex((index - 1 + images.length) % images.length)}
          >
            ‹
          </button>
        )}
        <div className={`lightbox-media ${current.blur ? 'is-blurred' : ''}`}>
          <img src={current.url} alt={current.label || t('이미지')} className={current.blur ? 'blurred-img' : ''} />
          {current.blur && (
            <button
              type="button"
              className="blur-overlay"
              onClick={() => {
                if (current.onReveal) current.onReveal();
              }}
            >
              {t('R18 · 클릭하여 표시')}
            </button>
          )}
        </div>
        {images.length > 1 && (
          <button
            type="button"
            className="lightbox-nav next"
            aria-label={t('다음 이미지')}
            onClick={() => onIndex((index + 1) % images.length)}
          >
            ›
          </button>
        )}
      </div>
    </div>
  );
}
