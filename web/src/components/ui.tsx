import type { ReactNode } from 'react';
import { useT } from '../i18n';

export function Loading({ label }: { label?: string }) {
  const t = useT();
  return (
    <div className="state-box" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label ?? t('불러오는 중…')}</span>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const t = useT();
  return (
    <div className="state-box state-error" role="alert">
      <div>
        <strong>{t('문제가 발생했습니다.')}</strong>
        <p className="state-msg">{error.message}</p>
      </div>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          {t('다시 시도')}
        </button>
      )}
    </div>
  );
}

export function EmptyBox({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="state-box state-empty">
      <div>{children}</div>
      {action}
    </div>
  );
}

export function Placeholder({ className = '' }: { className?: string }) {
  return (
    <div className={`placeholder ${className}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="9" cy="10" r="1.5" />
        <path d="M4 17l5-4 3 2 3-3 5 5" />
      </svg>
    </div>
  );
}

export function Stars({ value, onChange }: { value: number | null; onChange?: (v: number | null) => void }) {
  const t = useT();
  const interactive = Boolean(onChange);
  return (
    <span
      className={`stars ${interactive ? 'stars-interactive' : ''}`}
      aria-label={value ? t('별점 {v}/5', { v: value }) : t('별점 없음')}
    >
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = value !== null && n <= value;
        if (!interactive) {
          return (
            <span key={n} className={filled ? 'star on' : 'star'} aria-hidden="true">
              ★
            </span>
          );
        }
        return (
          <button
            key={n}
            type="button"
            className={filled ? 'star on' : 'star'}
            aria-label={t('{n}점', { n })}
            onClick={() => onChange?.(value === n ? null : n)}
          >
            ★
          </button>
        );
      })}
      {interactive && value !== null && (
        <button type="button" className="link-btn stars-clear" onClick={() => onChange?.(null)}>
          {t('해제')}
        </button>
      )}
    </span>
  );
}
