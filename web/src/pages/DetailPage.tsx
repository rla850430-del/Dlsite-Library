import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AGE_LABELS,
  apiRequest,
  formatBytes,
  ROLE_LABELS,
  TYPE_LABELS,
  type Asset,
  type MediaFile,
  type TranslationSettings,
  type WorkDetail,
  type WorkRefetchResponse,
  type WorkTranslateFilesResponse,
} from '../api';
import { useAsync } from '../hooks';
import { useAdminToken } from '../adminToken';
import { displayFileName, displayTitle, isBlurred, useSettings, type TitleMode } from '../settings';
import { AudioPlayer } from '../components/AudioPlayer';
import { VideoPlayer } from '../components/VideoPlayer';
import { ImageGallery } from '../components/ImageGallery';
import { Lightbox, type LightboxImage } from '../components/Lightbox';
import { StateEditor } from '../components/StateEditor';
import { ErrorBox, Loading, Placeholder } from '../components/ui';
import { usePlayback } from '../playback';

const KIND_ORDER = ['audio', 'video', 'image', 'document', 'subtitle', 'archive', 'executable', 'other'];

function orderedKinds(media: Record<string, MediaFile[]>): string[] {
  const present = Object.keys(media).filter((k) => (media[k] || []).length > 0);
  return [
    ...KIND_ORDER.filter((k) => present.includes(k)),
    ...present.filter((k) => !KIND_ORDER.includes(k)).sort(),
  ];
}

export function DetailPage() {
  const { workId } = useParams();
  const idNum = Number(workId);
  const valid = Number.isInteger(idNum) && idNum > 0;
  const s = useSettings();
  const playback = usePlayback();
  const detail = useAsync<WorkDetail>(
    (signal) => (valid ? apiRequest<WorkDetail>(`/api/v1/works/${idNum}`, { signal }) : Promise.reject(new Error('올바르지 않은 작품 번호입니다.'))),
    [idNum],
  );
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<string | null>(null);

  // 작품별 DLsite 메타 재수집(관리자 토큰이 설정된 서버에서는 토큰 필요 — 관리/번역 페이지에서 입력한 값을 공유)
  const [token] = useAdminToken();
  const trimmedToken = token.trim();
  const adminHeaders: Record<string, string> = trimmedToken ? { 'X-Admin-Token': trimmedToken } : {};
  const adminSettings = useAsync<TranslationSettings>(
    (signal) => apiRequest<TranslationSettings>('/api/v1/translations/settings', { signal }),
    [],
  );
  const tokenMissing = adminSettings.data?.token_required === true && trimmedToken === '';
  const [refetchBusy, setRefetchBusy] = useState(false);
  const [refetchMsg, setRefetchMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 작품별 파일명 번역(내부 파일명 중 일본어가 포함된 파일명만 OpenCode 로 번역해 표시, 원본 파일명은 유지)
  const [fileTransBusy, setFileTransBusy] = useState(false);
  const [fileTransMsg, setFileTransMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const translateFiles = async () => {
    if (fileTransBusy || !valid) return;
    setFileTransBusy(true);
    setFileTransMsg(null);
    try {
      const res = await apiRequest<WorkTranslateFilesResponse>(`/api/v1/works/${idNum}/translate-files`, {
        method: 'POST',
        headers: adminHeaders,
        body: {},
      });
      const text =
        res.total === 0
          ? res.message || '번역할 파일명이 없습니다.'
          : res.message ||
            `파일명 ${res.translated}개 번역·적용 (건너뜀 ${res.skipped}, 실패 ${res.failed}${res.remaining ? `, 남은 ${res.remaining}` : ''})`;
      setFileTransMsg({ ok: res.translated > 0 || res.total === 0, text });
      if (res.translated > 0) detail.reload();
    } catch (err) {
      setFileTransMsg({ ok: false, text: (err as Error).message || '파일명 번역에 실패했습니다.' });
    } finally {
      setFileTransBusy(false);
    }
  };
  const refetchMeta = async () => {
    if (refetchBusy || !valid) return;
    setRefetchBusy(true);
    setRefetchMsg(null);
    try {
      const res = await apiRequest<WorkRefetchResponse>(`/api/v1/works/${idNum}/refetch`, {
        method: 'POST',
        headers: adminHeaders,
      });
      if (res.fetch_status === 'ok') {
        setRefetchMsg({ ok: true, text: 'DLsite 메타·자산을 다시 수집했습니다.' });
      } else {
        setRefetchMsg({
          ok: false,
          text: `재수집 결과: ${res.fetch_status}${res.http_status ? ` (HTTP ${res.http_status})` : ''}${res.message ? ` — ${res.message}` : ''}`,
        });
      }
      detail.reload();
    } catch (err) {
      setRefetchMsg({ ok: false, text: (err as Error).message || '재수집에 실패했습니다.' });
    } finally {
      setRefetchBusy(false);
    }
  };

  const work = detail.data;
  const assets = work?.assets ?? [];

  const lightboxImages: LightboxImage[] = useMemo(() => {
    if (!work) return [];
    return assets
      .filter((a) => a.asset_kind === 'cover' || a.asset_kind === 'sample')
      .map((a) => {
        const key = `asset:${a.id}`;
        return {
          url: a.url,
          label: a.asset_kind === 'cover' ? '커버' : '샘플',
          width: a.width,
          height: a.height,
          blur: isBlurred(work.age_rating, key, s),
          onReveal: () => s.reveal(key),
        };
      });
  }, [work, assets, s]);

  if (detail.loading && !work) {
    return (
      <div className="page">
        <Loading label="작품 정보를 불러오는 중…" />
      </div>
    );
  }
  if (detail.error || !work) {
    return (
      <div className="page">
        <p>
          <Link to="/" className="btn btn-ghost">
            ← 목록으로
          </Link>
        </p>
        <ErrorBox error={detail.error || new Error('작품을 찾을 수 없습니다.')} onRetry={detail.reload} />
      </div>
    );
  }

  const kinds = orderedKinds(work.media_files || {});
  // 이 작품의 오디오/영상이 재생 중이면 해당 탭을 기본으로 보여준다(미니 플레이어에서 돌아왔을 때 전체 플레이어로 이어짐)
  const playingKind = playback.kind && playback.workId === work.id && kinds.includes(playback.kind) ? playback.kind : null;
  const currentKind = activeTab && kinds.includes(activeTab) ? activeTab : (playingKind ?? kinds[0] ?? null);
  const coverAsset = assets.find((a) => a.asset_kind === 'cover') || assets.find((a) => a.asset_kind === 'thumb') || null;
  const samples = assets.filter((a) => a.asset_kind === 'sample');
  const subtitles = work.media_files.subtitle || [];

  const coverKey = coverAsset ? `asset:${coverAsset.id}` : '';
  const coverBlurred = isBlurred(work.age_rating, coverKey, s);

  const peopleByRole = new Map<string, { id: number; name: string }[]>();
  for (const p of work.people) {
    if (!peopleByRole.has(p.role)) peopleByRole.set(p.role, []);
    peopleByRole.get(p.role)!.push({ id: p.id, name: p.name });
  }

  const primaryTitle = displayTitle(work, s.titleMode);
  const titleVariants: { mode: TitleMode; label: string; value: string }[] = [
    { mode: 'folder', label: '폴더명', value: work.folder_name || '' },
    { mode: 'dlsite', label: 'DLsite 원제', value: work.title },
    { mode: 'ko', label: '한국어 제목', value: work.title_ko ? displayTitle(work, 'ko') : '' },
  ];
  const altTitles = titleVariants.filter((v) => v.value !== '' && v.value !== primaryTitle);

  const openLightboxForAsset = (assetId: number) => {
    const list = assets.filter((a) => a.asset_kind === 'cover' || a.asset_kind === 'sample');
    const i = list.findIndex((a) => a.id === assetId);
    setLightboxIndex(i >= 0 ? i : 0);
  };

  return (
    <div className="page detail-page">
      <div className="detail-nav">
        <Link to="/" className="btn btn-ghost">
          ← 목록으로
        </Link>
      </div>

      <section className="detail-hero">
        <div className={`detail-cover ${coverBlurred ? 'is-blurred' : ''}`}>
          {coverAsset ? (
            <button
              type="button"
              className="cover-button"
              onClick={() => openLightboxForAsset(coverAsset.id)}
              aria-label="커버 크게 보기"
            >
              <img src={coverAsset.url} alt={work.title} className={coverBlurred ? 'blurred-img' : ''} />
            </button>
          ) : (
            <Placeholder />
          )}
          {coverBlurred && coverAsset && (
            <button type="button" className="blur-overlay" onClick={() => s.reveal(coverKey)}>
              R18 · 클릭하여 표시
            </button>
          )}
        </div>

        <div className="detail-info">
          <h1 className="detail-title">{primaryTitle}</h1>
          {altTitles.map((v) => (
            <p key={v.mode} className="muted detail-alt-title">
              <span className="detail-alt-label">{v.label}</span> {v.value}
            </p>
          ))}
          {work.title_kana && s.titleMode === 'dlsite' && <p className="muted">{work.title_kana}</p>}
          <p className="detail-badges">
            <span className="pill">{work.work_code}</span>
            <span className={`badge badge-type type-${work.primary_type}`}>{TYPE_LABELS[work.primary_type] || work.primary_type}</span>
            <span className={`badge badge-age age-${work.age_rating}`}>{AGE_LABELS[work.age_rating] || work.age_rating}</span>
            {work.release_date && <span className="pill">{work.release_date}</span>}
          </p>
          <dl className="detail-meta">
            {work.circle && (
              <>
                <dt>서클</dt>
                <dd>
                  <Link to={`/?circle_id=${work.circle.id}`} state={{ circleName: work.circle.name }}>
                    {work.circle.name}
                  </Link>
                </dd>
              </>
            )}
            {work.series && (
              <>
                <dt>시리즈</dt>
                <dd title={work.series.name_ko ? work.series.name : undefined}>
                  {work.series.name_ko || work.series.name}
                </dd>
              </>
            )}
            {work.meta_status !== 'ok' && (
              <>
                <dt>메타</dt>
                <dd className="muted">DLsite 메타 없음 ({work.meta_status})</dd>
              </>
            )}
          </dl>

          <div className="detail-refetch">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void refetchMeta()}
              disabled={refetchBusy || tokenMissing}
              title="DLsite 에서 이 작품의 메타데이터와 자산을 다시 수집합니다(요청 간 1.2초 규칙 적용)."
            >
              {refetchBusy ? '재수집 중…' : 'DLsite 메타 재수집'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void translateFiles()}
              disabled={fileTransBusy || tokenMissing}
              title="이 작품 파일명 중 일본어가 포함된 파일명을 OpenCode 로 번역해 화면에 한국어로 표시합니다. 원본 파일명·다운로드 이름은 그대로이며, 이미 번역된 파일명은 건너뜁니다."
            >
              {fileTransBusy ? '파일명 번역 중…' : '파일명 번역'}
            </button>
            {tokenMissing && (
              <span className="muted detail-refetch-msg">
                관리자 토큰이 필요합니다. <Link to="/admin">관리</Link> 페이지에서 입력하세요.
              </span>
            )}
            {refetchMsg && (
              <span className={`detail-refetch-msg ${refetchMsg.ok ? 'ok' : 'err'}`} role="status">
                {refetchMsg.text}
              </span>
            )}
            {fileTransMsg && (
              <span className={`detail-refetch-msg ${fileTransMsg.ok ? 'ok' : 'err'}`} role="status">
                {fileTransMsg.text}
              </span>
            )}
          </div>

          {work.summary && <p className="detail-summary">{work.summary}</p>}

          {work.tags.length > 0 && (
            <div className="detail-tags">
              {work.tags.map((t) => (
                <Link
                  key={t.id}
                  to={`/?tags_all=${t.id}`}
                  className={t.source === 'user' ? 'tag-link tag-user' : 'tag-link'}
                  title={t.name_ko ? `원문: ${t.name}` : t.source === 'user' ? '사용자 태그로 검색' : 'DLsite 태그로 검색'}
                >
                  {t.name_ko || t.name}
                </Link>
              ))}
            </div>
          )}

          {peopleByRole.size > 0 && (
            <div className="detail-people">
              {[...peopleByRole.entries()].map(([role, people]) => (
                <p key={role}>
                  <span className="role-label">{ROLE_LABELS[role] || role}</span>
                  {people.map((p, i) => (
                    <span key={p.id}>
                      {i > 0 ? ', ' : ''}
                      <Link to={`/?person_id=${p.id}&role=${role}`}>{p.name}</Link>
                    </span>
                  ))}
                </p>
              ))}
            </div>
          )}
        </div>
      </section>

      {samples.length > 0 && (
        <section className="panel">
          <h2>샘플 이미지</h2>
          <div className="sample-grid">
            {samples.map((a: Asset) => {
              const key = `asset:${a.id}`;
              const blurred = isBlurred(work.age_rating, key, s);
              return (
                <div key={a.id} className={`sample-item ${blurred ? 'is-blurred' : ''}`}>
                  <button type="button" onClick={() => openLightboxForAsset(a.id)} aria-label="샘플 크게 보기">
                    <img src={a.url} alt="샘플" loading="lazy" className={blurred ? 'blurred-img' : ''} />
                  </button>
                  {blurred && (
                    <button type="button" className="blur-overlay" onClick={() => s.reveal(key)}>
                      R18 · 클릭하여 표시
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <StateEditor work={work} onUpdated={(d) => detail.setData(d)} />

      <section className="panel">
        <h2>파일</h2>
        {kinds.length === 0 ? (
          <p className="muted">파일이 없습니다.</p>
        ) : (
          <>
            <div className="tabs" role="tablist">
              {kinds.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={k === currentKind}
                  className={k === currentKind ? 'tab active' : 'tab'}
                  onClick={() => setActiveTab(k)}
                >
                  {TYPE_LABELS[k] || k} <span className="tab-count">{(work.media_files[k] || []).length}</span>
                </button>
              ))}
            </div>
            <div className="tab-panel" role="tabpanel">
              {currentKind === 'audio' && (
                <AudioPlayer
                  key={`audio-${work.id}`}
                  workId={work.id}
                  workTitle={primaryTitle}
                  files={work.media_files.audio || []}
                  subtitles={subtitles}
                />
              )}
              {currentKind === 'video' && (
                <VideoPlayer
                  key={`video-${work.id}`}
                  workId={work.id}
                  workTitle={primaryTitle}
                  files={work.media_files.video || []}
                  subtitles={subtitles}
                />
              )}
              {currentKind === 'image' && <ImageGallery key={`image-${work.id}`} files={work.media_files.image || []} />}
              {currentKind && !['audio', 'video', 'image'].includes(currentKind) && (
                <FileList files={work.media_files[currentKind] || []} kind={currentKind} />
              )}
            </div>
          </>
        )}
      </section>

      {lightboxIndex !== null && lightboxImages.length > 0 && (
        <Lightbox
          images={lightboxImages}
          index={Math.min(lightboxIndex, lightboxImages.length - 1)}
          onIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
}

function FileList({ files, kind }: { files: MediaFile[]; kind: string }) {
  const openable = kind === 'document' || kind === 'subtitle';
  return (
    <ul className="file-list">
      {files.map((f) => (
        <li key={f.id}>
          <div className="file-main">
            <span className="file-name" title={f.file_name_ko ? f.file_name : undefined}>
              {displayFileName(f)}
            </span>
            <span className="muted">
              {formatBytes(f.size_bytes)}
              {f.duration_sec ? ` · ${Math.round(f.duration_sec)}초` : ''}
              {f.is_missing ? ' · 파일 없음' : ''}
            </span>
          </div>
          <div className="file-actions">
            {openable && !f.is_missing && (
              <a
                className="btn"
                href={kind === 'subtitle' ? f.subtitle_url || `/api/v1/files/${f.id}/subtitle?format=vtt` : f.stream_url}
                target="_blank"
                rel="noreferrer"
              >
                새 탭에서 열기
              </a>
            )}
            <a className="btn" href={f.download_url} download>
              다운로드
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}
