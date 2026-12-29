import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, qs, type FolderResponse } from '../api';
import { useAsync } from '../hooks';
import { useT } from '../i18n';
import { useSettings } from '../settings';
import { WorkCard } from '../components/WorkCard';
import { EmptyBox, ErrorBox, Loading } from '../components/ui';

function folderHref(path: string): string {
  return `/folders${qs({ path })}`;
}

export function FolderPage() {
  const t = useT();
  const { trLang } = useSettings();
  const [searchParams] = useSearchParams();
  const path = searchParams.get('path') || '';
  const data = useAsync<FolderResponse>(
    (signal) => apiRequest<FolderResponse>(`/api/v1/folders${qs({ path })}`, { signal }),
    [path, trLang],
  );

  return (
    <div className="page folder-page">
      <section className="filter-panel" aria-label={t('폴더 탐색')}>
        <nav className="breadcrumbs" aria-label={t('폴더 경로')}>
          {data.data
            ? data.data.breadcrumbs.map((b, i) => {
                const isLast = i === data.data!.breadcrumbs.length - 1;
                return (
                  <span key={`${b.path}-${i}`} className="breadcrumb-item">
                    {i > 0 && (
                      <span className="breadcrumb-sep" aria-hidden="true">
                        /
                      </span>
                    )}
                    {isLast ? (
                      <span className="breadcrumb-current" aria-current="page">
                        {b.name === '전체' ? t('전체') : b.name}
                      </span>
                    ) : (
                      <Link to={folderHref(b.path)} className="breadcrumb-link">
                        {b.name === '전체' ? t('전체') : b.name}
                      </Link>
                    )}
                  </span>
                );
              })
            : !data.loading && data.error && (
                <Link to="/folders" className="breadcrumb-link">
                  {t('← 폴더 탐색 처음으로')}
                </Link>
              )}
        </nav>
        {data.data && (
          <div className="folder-summary muted">
            {t('하위 폴더 {n}개 · 이 폴더 아래 작품 {total}개', {
              n: data.data.folders.length.toLocaleString(),
              total: data.data.total_works.toLocaleString(),
            })}
            {data.data.works.length > 0
              ? ` (${t('현재 위치 {n}개', { n: data.data.works.length.toLocaleString() })})`
              : ''}
          </div>
        )}
      </section>

      {data.loading && !data.data && <Loading label={t('폴더 목록을 불러오는 중…')} />}
      {data.error && <ErrorBox error={data.error} onRetry={data.reload} />}

      {data.data && !data.error && (
        <>
          {data.data.folders.length > 0 && (
            <section aria-label={t('하위 폴더')} className="folder-grid">
              {data.data.folders.map((f) => (
                <Link key={f.path} to={folderHref(f.path)} className="folder-card">
                  <span className="folder-icon" aria-hidden="true">
                    📁
                  </span>
                  <span className="folder-card-body">
                    <strong className="folder-name">{f.name}</strong>
                    <span className="folder-count muted">{t('{n}개', { n: f.work_count.toLocaleString() })}</span>
                  </span>
                </Link>
              ))}
            </section>
          )}

          {data.data.works.length > 0 && (
            <section aria-label={t('이 폴더의 작품')} className="folder-works">
              <h2 className="section-title">{t('이 폴더의 작품')}</h2>
              <div className="card-grid">
                {data.data.works.map((w) => (
                  <WorkCard key={w.id} work={w} />
                ))}
              </div>
            </section>
          )}

          {data.data.folders.length === 0 && data.data.works.length === 0 && (
            <EmptyBox>{t('이 폴더에 표시할 작품이 없습니다.')}</EmptyBox>
          )}
        </>
      )}
    </div>
  );
}
