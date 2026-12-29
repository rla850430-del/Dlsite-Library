import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AGE_LABELS, STATUS_LABELS, TYPE_LABELS, type WorkListItem } from '../api';
import { displayTitle, isBlurred, useSettings } from '../settings';
import { useT } from '../i18n';
import { Placeholder, Stars } from './ui';

export function WorkCard({ work }: { work: WorkListItem }) {
  const s = useSettings();
  const t = useT();
  const [imgFailed, setImgFailed] = useState(false);
  const src = work.thumb_url || work.cover_url;
  const key = `work:${work.id}`;
  const blurred = isBlurred(work.age_rating, key, s);
  const counts = Object.entries(work.media_counts || {})
    .filter(([k]) => k !== 'subtitle')
    .map(([k, v]) => `${t(TYPE_LABELS[k] || k)} ${v}`);
  const dlsiteTags = work.tags.filter((tag) => tag.source === 'dlsite').slice(0, 3);
  const title = displayTitle(work, s.titleMode);

  return (
    <article className="card">
      <Link to={`/works/${work.id}`} className="card-link" aria-label={title}>
        <div className={`card-thumb ${blurred ? 'is-blurred' : ''}`}>
          {src && !imgFailed ? (
            <img
              src={src}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className={blurred ? 'blurred-img' : ''}
            />
          ) : (
            <Placeholder />
          )}
          <span className={`badge badge-type type-${work.primary_type}`}>
            {t(TYPE_LABELS[work.primary_type] || work.primary_type)}
          </span>
          <span className={`badge badge-age age-${work.age_rating}`}>{t(AGE_LABELS[work.age_rating] || work.age_rating)}</span>
          {blurred && (
            <span
              className="blur-overlay"
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                s.reveal(key);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  s.reveal(key);
                }
              }}
            >
              {t('R18 · 클릭하여 표시')}
            </span>
          )}
        </div>
        <div className="card-body">
          <h3 className="card-title">{title}</h3>
          {work.circle && <p className="card-circle">{work.circle.name}</p>}
          {dlsiteTags.length > 0 && (
            <p className="card-tags">
              {dlsiteTags.map((tag) => (
                <span key={tag.id} className="tag-chip" title={tag.name_ko ? tag.name : undefined}>
                  {tag.name_ko || tag.name}
                </span>
              ))}
            </p>
          )}
          <p className="card-meta">
            {work.release_date && <span>{work.release_date}</span>}
            {work.user_state.status !== 'unseen' && (
              <span className="pill">{t(STATUS_LABELS[work.user_state.status] || work.user_state.status)}</span>
            )}
            {work.user_state.rating !== null && <Stars value={work.user_state.rating} />}
          </p>
          {counts.length > 0 && <p className="card-counts">{counts.join(' · ')}</p>}
        </div>
      </Link>
    </article>
  );
}
