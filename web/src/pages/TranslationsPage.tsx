import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useT } from '../i18n';
import {
  AI_TRANSLATION_TYPES,
  FILE_TRANSLATION_KINDS,
  FILE_TRANSLATION_KIND_LABELS,
  LANG_NAMES,
  TRANSLATION_TYPES,
  TRANSLATION_TYPE_LABELS,
  apiRequest,
  apiUpload,
  formatBytes,
  type AiJob,
  type AiJobStartResponse,
  type AiStatus,
  type AiTranslationType,
  type FileTranslationKind,
  type TranslationExportBatch,
  type TranslationExportResponse,
  type TranslationImportApplyResponse,
  type TranslationImportPreview,
  type TranslationSettings,
  type TranslationStats,
  type TranslationType,
} from '../api';
import { useAsync } from '../hooks';
import { useAdminToken } from '../adminToken';
import { useSettings } from '../settings';
import { EmptyBox, ErrorBox, Loading } from '../components/ui';

type Scope = 'untranslated' | 'changed' | 'all';

const SKIP_REASON_LABELS: Record<string, string> = {
  'empty-or-placeholder': '비어 있음/자리표시자',
  'missing-markers': '번역 마커 없음',
  'existing-different': '기존 번역과 다름(덮어쓰기 필요)',
  'work-code-mismatch': '작품 코드 불일치',
  'work-not-found': '작품 없음',
  'tag-not-found': '태그 없음',
  'series-not-found': '시리즈 없음',
  duplicate: '중복 항목',
  'same-as-source': '원문과 동일(원문 그대로 반환)',
  'unknown-type': '알 수 없는 유형',
  'read-error': '파일 읽기 실패',
  'no-entries': '항목 없음',
  'missing-response': 'AI 응답에 없음',
  'too-long': '번역이 너무 김',
  'invalid-format': '형식 오류(마커 포함)',
  'api-error': 'API 오류',
  'rate-limited': '호출 한도 초과',
  'invalid-filename': '파일명 사용 불가 문자(이전 규칙)',
  'extension-changed': '확장자 변경',
  'file-not-found': '파일 없음',
  'source-changed': '원본 파일명 변경됨',
  'model-not-found': '모델 없음',
};

const AI_JOB_STATUS_LABELS: Record<string, string> = {
  running: '진행 중',
  completed: '완료',
  cancelled: '중단됨',
  failed: '실패',
};

const ACTION_LABELS: Record<string, string> = {
  new: '신규',
  update: '갱신',
  unchanged: '변경없음',
};

const IGNORED_REASON_LABELS: Record<string, string> = {
  'unsupported-extension': '지원하지 않는 확장자',
  readme: 'README 제외',
  'readme-or-hidden': 'README/숨김 파일 제외',
  'unsafe-path': '안전하지 않은 경로 제외',
};

function n(v: number): string {
  return Number(v || 0).toLocaleString();
}

function formatReasonCounts(map?: Record<string, number>): string {
  if (!map) return '';
  return Object.entries(map)
    .filter(([, c]) => c > 0)
    .map(([r, c]) => `${SKIP_REASON_LABELS[r] || r} ${n(c)}`)
    .join(' · ');
}

function baseName(p: string): string {
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function fileHref(batch: string, file: string): string {
  return `/api/v1/translations/exports/${encodeURIComponent(batch)}/files/${encodeURIComponent(file)}`;
}

function archiveHref(batch: string): string {
  return `/api/v1/translations/exports/${encodeURIComponent(batch)}/archive`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ko-KR');
}

function batchCountsText(batch: TranslationExportBatch): string {
  const parts = TRANSLATION_TYPES.filter((t) => (batch.counts[t] ?? 0) > 0).map(
    (t) => `${TRANSLATION_TYPE_LABELS[t]} ${(batch.counts[t] ?? 0).toLocaleString()}건`,
  );
  return parts.join(' · ') || '0건';
}

function BatchCard({
  batch,
  initiallyOpen,
  canDelete,
  onDelete,
}: {
  batch: TranslationExportBatch;
  initiallyOpen: boolean;
  canDelete: boolean;
  onDelete: (batch: string) => Promise<boolean>;
}) {
  const t = useT();
  const [open, setOpen] = useState(initiallyOpen);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const counts = TRANSLATION_TYPES.filter((t) => (batch.counts[t] ?? 0) > 0).map(
    (t) => `${TRANSLATION_TYPE_LABELS[t]} ${(batch.counts[t] ?? 0).toLocaleString()}건`,
  );
  const doDelete = async () => {
    setDeleting(true);
    const ok = await onDelete(batch.batch);
    setDeleting(false);
    if (!ok) setConfirming(false);
  };
  return (
    <details
      className="tr-batch"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      id={`batch-${batch.batch}`}
    >
      <summary>
        <strong>{batch.batch}</strong>
        <span className="muted">{formatDate(batch.created_at)}</span>
        <span className="tr-batch-counts">{counts.join(' · ') || '0건'}</span>
        <span className="pill">{formatBytes(batch.total_bytes)}</span>
      </summary>
      <div className="tr-batch-body">
        <div className="tr-batch-actions">
          <a className="btn btn-primary" href={archiveHref(batch.batch)} download>{t("전체 ZIP 다운로드")}</a>
          <a className="btn" href={fileHref(batch.batch, 'manifest.json')} download>
            manifest.json
          </a>
          {!confirming ? (
            <button
              type="button"
              className="btn btn-ghost tr-delete-btn"
              onClick={() => setConfirming(true)}
              disabled={!canDelete}
              title={canDelete ? '이 배치의 서버 저장 폴더와 내보내기 이력을 삭제합니다.' : '관리자 토큰을 입력하면 삭제할 수 있습니다.'}
            >{t("삭제")}</button>
          ) : (
            <span className="tr-delete-confirm" role="group" aria-label={t("내보내기 삭제 확인")}>
              <span>{t("배치 폴더와 이력을 삭제할까요?")}</span>
              <button type="button" className="btn btn-danger" onClick={() => void doDelete()} disabled={deleting}>
                {deleting ? t('삭제 중…') : t('삭제')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={deleting}>{t("취소")}</button>
            </span>
          )}
          <span className="muted tr-folder">서버 저장 폴더: {batch.dir_name}</span>
        </div>
        {TRANSLATION_TYPES.map((t) => {
          const files = batch.files.filter((f) => f.type === t);
          if (files.length === 0) return null;
          return (
            <div className="tr-file-group" key={t}>
              <h4>
                {TRANSLATION_TYPE_LABELS[t]} ({files.length}개 파일)
              </h4>
              <div className="tr-file-links">
                {files.map((f) => (
                  <a
                    key={f.file}
                    className="tr-file-link"
                    href={fileHref(batch.batch, f.file)}
                    download
                    title={`${f.file} · ${f.count.toLocaleString()}건 · ${formatBytes(f.size)}`}
                  >
                    {f.file} <span className="muted">{f.count.toLocaleString()}건</span>
                  </a>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

interface ApplyResult {
  ok: boolean;
  text: string;
  backup?: string | null;
  dbBackup?: string | null;
}

function ImportPanel({
  batches,
  tokenMissing,
  adminHeaders,
  onApplied,
}: {
  batches: TranslationExportBatch[];
  tokenMissing: boolean;
  adminHeaders: Record<string, string>;
  onApplied: () => void;
}) {
  const t = useT();
  const { trLang } = useSettings();
  const [mode, setMode] = useState<'upload' | 'batch'>('upload');
  const [batch, setBatch] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [overwrite, setOverwrite] = useState(false);
  const [backupDb, setBackupDb] = useState(false);
  const [busyAction, setBusyAction] = useState<'preview' | 'apply' | null>(null);
  const [preview, setPreview] = useState<TranslationImportPreview | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  useEffect(() => {
    if (batches.length === 0) {
      if (batch !== '') setBatch('');
      return;
    }
    if (!batch || !batches.some((b) => b.batch === batch)) setBatch(batches[0].batch);
  }, [batches, batch]);

  const resetPreview = () => {
    setPreview(null);
    setMessage(null);
  };

  const switchMode = (m: 'upload' | 'batch') => {
    if (m === mode) return;
    setMode(m);
    resetPreview();
    setApplyResult(null);
  };

  const onFilesChange = (e: ChangeEvent<HTMLInputElement>) => {
    setFiles(Array.from(e.target.files || []));
    resetPreview();
    setApplyResult(null);
  };

  const clearFiles = () => {
    setFiles([]);
    setFileInputKey((k) => k + 1);
    resetPreview();
    setApplyResult(null);
  };

  const canPreview = !busyAction && (mode === 'upload' ? files.length > 0 : Boolean(batch));

  const runPreview = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busyAction) return;
    setApplyResult(null);
    setPreview(null);
    setMessage(null);
    if (mode === 'upload' && files.length === 0) {
      setMessage({ ok: false, text: '업로드할 .md 또는 .zip 파일을 선택하세요.' });
      return;
    }
    if (mode === 'batch' && !batch) {
      setMessage({ ok: false, text: '서버 배치를 선택하세요.' });
      return;
    }
    setBusyAction('preview');
    try {
      let res: TranslationImportPreview;
      if (mode === 'batch') {
        res = await apiRequest<TranslationImportPreview>('/api/v1/translations/import/preview', {
          method: 'POST',
          body: { batch, overwrite, lang: trLang },
        });
      } else {
        const form = new FormData();
        form.append('overwrite', overwrite ? 'true' : 'false');
        form.append('lang', trLang);
        for (const f of files) form.append('files', f, f.name);
        res = await apiUpload<TranslationImportPreview>('/api/v1/translations/import/preview', form);
      }
      setPreview(res);
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message || '미리보기에 실패했습니다.' });
    } finally {
      setBusyAction(null);
    }
  };

  const applyImport = async () => {
    if (!preview || busyAction) return;
    setBusyAction('apply');
    setApplyResult(null);
    setMessage(null);
    try {
      const res = await apiRequest<TranslationImportApplyResponse>('/api/v1/translations/import/apply', {
        method: 'POST',
        headers: adminHeaders,
        body: { preview_id: preview.preview_id, backup_db: backupDb },
      });
      setApplyResult({
        ok: true,
        text: `적용 완료 · ${n(res.applied)}건 반영 (검색 색인 갱신 ${n(res.ftsRebuilt)}작품)`,
        backup: res.backup_file,
        dbBackup: res.db_backup_file,
      });
      setPreview(null);
      setMessage(null);
      onApplied();
    } catch (err) {
      // 실패 시 미리보기를 유지해 토큰 수정 등으로 다시 적용할 수 있게 한다.
      setApplyResult({ ok: false, text: (err as Error).message || '적용에 실패했습니다.' });
    } finally {
      setBusyAction(null);
    }
  };

  const applyDisabled = busyAction !== null || !preview || preview.applicable === 0 || tokenMissing;

  return (
    <section className="panel tr-import" aria-label={t("번역 가져오기")}>
      <h2>{t("번역 가져오기")}</h2>
      <p className="muted tr-import-lead">{t("내보낸 MD 파일을 번역해 편집한 뒤 업로드하거나 서버에 저장된 배치를 골라")}<strong>{t("미리보기")}</strong>로 확인하고{' '}
        <strong>{t("적용")}</strong>{t("합니다. 적용 전 기존 번역은 자동으로 백업되며, 실제 적용은 미리보기에서 확인한 내용 그대로만 실행됩니다.")}</p>

      <form className="tr-form" onSubmit={runPreview}>
        <div className="tr-row" role="radiogroup" aria-label={t("가져올 대상 선택")}>
          <span className="tr-label">{t("가져올 대상")}</span>
          <label className="tr-check">
            <input type="radio" name="tr-import-mode" checked={mode === 'upload'} onChange={() => switchMode('upload')} />
            <span>{t("파일 업로드 (MD/ZIP)")}</span>
          </label>
          <label className="tr-check">
            <input type="radio" name="tr-import-mode" checked={mode === 'batch'} onChange={() => switchMode('batch')} />
            <span>{t("서버 배치 선택")}</span>
          </label>
        </div>

        {mode === 'upload' ? (
          <div className="tr-row tr-upload-row">
            <input
              key={fileInputKey}
              type="file"
              className="tr-file-input"
              multiple
              accept=".md,.zip"
              onChange={onFilesChange}
              aria-label={t("번역 파일 선택")}
            />
            <span className="muted tr-hint">
              {files.length > 0
                ? `${files.length}개 선택: ${files
                    .map((f) => f.name)
                    .slice(0, 6)
                    .join(', ')}${files.length > 6 ? ' …' : ''}`
                : '편집한 MD 파일 여러 개 또는 그 파일들이 든 ZIP 을 선택하세요. (최대 32MB)'}
            </span>
            {files.length > 0 && (
              <button type="button" className="btn btn-ghost" onClick={clearFiles} disabled={busyAction !== null}>{t("선택 해제")}</button>
            )}
          </div>
        ) : (
          <div className="tr-row">
            <label className="tr-batch-select">
              <span className="tr-label">{t("서버 배치")}</span>
              <select
                className="input"
                value={batch}
                onChange={(e) => {
                  setBatch(e.target.value);
                  resetPreview();
                  setApplyResult(null);
                }}
                disabled={batches.length === 0}
                aria-label={t("가져올 서버 배치")}
              >
                {batches.map((b) => (
                  <option key={b.batch} value={b.batch}>
                    {b.batch} · {batchCountsText(b)}
                  </option>
                ))}
              </select>
            </label>
            {batches.length === 0 && <span className="muted tr-hint">{t("서버에 내보낸 배치가 없습니다. 먼저 내보내기를 실행하세요.")}</span>}
          </div>
        )}

        <div className="tr-row">
          <span className="tr-label">{t("옵션")}</span>
          <label
            className="tr-check"
            title={t("기존 번역과 다른 값이면 덮어씁니다(CLI --overwrite). 미지정 시 기존 번역과 다른 항목은 건너뜁니다.")}
          >
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => {
                setOverwrite(e.target.checked);
                resetPreview();
              }}
            />
            <span>{t("기존 번역과 다르면 덮어쓰기")}</span>
          </label>
          <label className="tr-check" title={t("적용 직전에 전체 DB 스냅샷도 backup 폴더에 만듭니다(CLI --backup-db).")}>
            <input type="checkbox" checked={backupDb} onChange={(e) => setBackupDb(e.target.checked)} />
            <span>{t("DB 스냅샷도 백업")}</span>
          </label>
        </div>

        <div className="tr-actions">
          <button type="submit" className="btn btn-primary" disabled={!canPreview}>
            {busyAction === 'preview' ? t('미리보는 중…') : t('미리보기')}
          </button>
          {preview && (
            <button type="button" className="btn btn-ghost" onClick={resetPreview} disabled={busyAction !== null}>{t("미리보기 취소")}</button>
          )}
          <span className="muted tr-hint">{t("미리보기는 DB 를 변경하지 않습니다.")}</span>
        </div>

        {message && (
          <div className={`tr-result ${message.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
            <span>{message.text}</span>
          </div>
        )}

        {preview && (
          <div className="tr-preview" role="region" aria-label={t("가져오기 미리보기")}>
            <div className="tr-preview-head">
              <strong>{t("미리보기 결과")}</strong>
              <span className="muted">
                {preview.source === 'batch'
                  ? `서버 배치 ${preview.batch}`
                  : `업로드 파일 ${n(preview.files_count)}개`}{' '}
                · {preview.overwrite ? '덮어쓰기 허용' : '덮어쓰기 안 함'}
              </span>
            </div>
            <div className="tr-preview-totals">
              <span className="pill">항목 {n(preview.totals.entries)}</span>
              <span className="pill tr-pill-new">신규 {n(preview.totals.new)}</span>
              <span className="pill tr-pill-update">갱신 {n(preview.totals.update)}</span>
              <span className="pill">변경없음 {n(preview.totals.unchanged)}</span>
              <span className="pill">건너뜀 {n(preview.totals.skipped)}</span>
              <span className="pill tr-pill-apply">적용 가능 {n(preview.applicable)}건</span>
            </div>
            <div className="tr-preview-grid">
              {TRANSLATION_TYPES.map((t) => {
                const c = preview.byType[t];
                if (!c || (c.entries === 0 && c.skipped === 0)) return null;
                return (
                  <div className="tr-preview-type" key={t}>
                    <strong>{TRANSLATION_TYPE_LABELS[t]}</strong>
                    <span className="muted">
                      신규 {n(c.new)} · 갱신 {n(c.update)} · 변경없음 {n(c.unchanged)} · 건너뜀 {n(c.skipped)}
                    </span>
                  </div>
                );
              })}
            </div>
            {preview.ignored.length > 0 && (
              <p className="muted tr-hint">
                건너뛴 업로드 항목: {preview.ignored.map((i) => `${i.name} (${IGNORED_REASON_LABELS[i.reason] || i.reason})`).join(', ')}
              </p>
            )}
            {preview.files.some((f) => f.error) && (
              <p className="tr-result tr-result-error">
                읽기 실패: {preview.files.filter((f) => f.error).map((f) => `${f.file} (${f.error})`).join(', ')}
              </p>
            )}
            {preview.actions_total > 0 && (
              <details className="tr-detail">
                <summary>
                  처리 항목 (신규·갱신·변경없음) — 표시 {n(preview.actions.length)}건 / 전체 {n(preview.actions_total)}건
                </summary>
                <ul className="tr-item-list">
                  {preview.actions.slice(0, 50).map((a, i) => (
                    <li key={`${a.type}:${a.id}:${i}`}>
                      <span className="pill">{TRANSLATION_TYPE_LABELS[a.type]}</span>{' '}
                      <span className="tr-item-key">{a.key}</span>{' '}
                      {a.action === 'update' && a.previous !== null && (
                        <>
                          <span className="muted tr-item-prev">{a.previous}</span> →{' '}
                        </>
                      )}
                      {a.action === 'unchanged' ? (
                        <span className="muted">
                          {a.value}
                          {a.refreshSource ? ' (원문 정보만 갱신)' : ''}
                        </span>
                      ) : (
                        <span className="tr-item-value">{a.value}</span>
                      )}{' '}
                      <span className="muted">· {ACTION_LABELS[a.action] || a.action}</span>
                    </li>
                  ))}
                </ul>
                {preview.actions.length > 50 && (
                  <p className="muted tr-hint">… 외 {n(preview.actions.length - 50)}건 (목록은 일부만 표시)</p>
                )}
              </details>
            )}
            {preview.skipped_total > 0 && (
              <details className="tr-detail">
                <summary>건너뛴 항목 {n(preview.skipped_total)}건</summary>
                <div className="tr-reasons">
                  {Object.entries(preview.skipped_by_reason).map(([r, c]) => (
                    <span className="pill" key={r}>
                      {SKIP_REASON_LABELS[r] || r} {n(c)}
                    </span>
                  ))}
                </div>
                <ul className="tr-item-list">
                  {preview.skipped.slice(0, 50).map((s, i) => (
                    <li key={i}>
                      <span className="pill">{s.type ? TRANSLATION_TYPE_LABELS[s.type] : '파일'}</span>{' '}
                      <span className="tr-item-key">{s.type === 'titles' && s.code ? s.code : (s.id ?? (s.file ? baseName(s.file) : '-'))}</span>{' '}
                      <span>{SKIP_REASON_LABELS[s.reason] || s.reason}</span>
                      {s.detail && <span className="muted"> — {s.detail}</span>}
                      {s.file && <span className="muted"> [{baseName(s.file)}]</span>}
                    </li>
                  ))}
                </ul>
                {preview.skipped_total > preview.skipped.length && (
                  <p className="muted tr-hint">… 외 {n(preview.skipped_total - preview.skipped.length)}건</p>
                )}
              </details>
            )}
            <div className="tr-apply-row">
              <button type="button" className="btn btn-primary" onClick={() => void applyImport()} disabled={applyDisabled}>
                {busyAction === 'apply' ? t('적용 중…') : `${t('적용')} (${n(preview.applicable)}${t('건')})`}
              </button>
              <span className="muted tr-hint">
                {preview.applicable === 0
                  ? '적용할 변경 사항이 없습니다.'
                  : tokenMissing
                    ? '관리자 토큰을 입력해야 적용할 수 있습니다.'
                    : `미리보기는 약 ${Math.max(1, Math.round(preview.expires_in_sec / 60))}분 후 만료됩니다. 적용 전 기존 번역은 backup 폴더에 자동 백업됩니다.`}
              </span>
            </div>
          </div>
        )}

        {applyResult && (
          <div className={`tr-result ${applyResult.ok ? 'tr-result-ok' : 'tr-result-error'} tr-apply-result`} role="status">
            <span>
              {applyResult.text}
              {applyResult.backup && (
                <>
                  {' '}
                  · 기존 번역 백업: <code>backup/{applyResult.backup}</code>
                </>
              )}
              {applyResult.dbBackup && (
                <>
                  {' '}
                  · DB 스냅샷: <code>backup/{applyResult.dbBackup}</code>
                </>
              )}
            </span>
          </div>
        )}
      </form>
    </section>
  );
}

function AiTranslatePanel({
  stats,
  tokenMissing,
  adminHeaders,
  onApplied,
}: {
  stats: TranslationStats | null;
  tokenMissing: boolean;
  adminHeaders: Record<string, string>;
  onApplied: () => void;
}) {
  const t = useT();
  const { trLang } = useSettings();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [aiTypes, setAiTypes] = useState<Record<AiTranslationType, boolean>>({
    titles: true,
    tags: true,
    series: true,
    files: false,
  });
  // 파일명 번역 대상 파일 종류(기본: 오디오·영상·자막 / 이미지·문서는 필요할 때만 선택)
  const [fileKinds, setFileKinds] = useState<Record<FileTranslationKind, boolean>>({
    audio: true,
    video: true,
    subtitle: true,
    image: false,
    document: false,
  });
  const [scope, setScope] = useState<'untranslated' | 'changed'>('untranslated');
  const [limit, setLimit] = useState('20');
  const [translateAll, setTranslateAll] = useState(false);
  const [model, setModel] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [job, setJob] = useState<AiJob | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const loadStatus = async (refresh = false) => {
    setStatusLoading(true);
    try {
      const s = await apiRequest<AiStatus>(`/api/v1/translations/ai/status${refresh ? '?refresh=1' : ''}`);
      setStatus(s);
    } catch (err) {
      setStatus({
        available: false,
        reason: (err as Error).message || 'AI 번역 상태를 확인하지 못했습니다.',
        default_model: null,
        default_name: null,
        models: [],
      });
    } finally {
      setStatusLoading(false);
    }
  };

  const attachLatestJob = async () => {
    try {
      const r = await apiRequest<{ items: AiJob[] }>('/api/v1/translations/ai/jobs');
      if (r.items.length > 0) setJob((cur) => cur ?? r.items[0]);
    } catch {
      // 작업 목록 조회 실패는 무시(새 작업 시작은 가능)
    }
  };

  useEffect(() => {
    void loadStatus(false);
    void attachLatestJob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 진행 중인 작업은 1.2초마다 상태를 갱신한다. 종료되면 번역 현황을 새로고침한다.
  const activeJobId = job && job.status === 'running' ? job.id : null;
  useEffect(() => {
    if (!activeJobId) return undefined;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const j = await apiRequest<AiJob>(`/api/v1/translations/ai/jobs/${encodeURIComponent(activeJobId)}`);
        if (stopped) return;
        setJob(j);
        if (j.status !== 'running') {
          onApplied();
          clearInterval(timer);
        }
      } catch (err) {
        if (!stopped) setMessage({ ok: false, text: (err as Error).message || '작업 상태를 확인하지 못했습니다.' });
      }
    }, 1200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobId]);

  const selectedTypes = AI_TRANSLATION_TYPES.filter((t) => aiTypes[t]);
  const selectedFileKinds = FILE_TRANSLATION_KINDS.filter((k) => fileKinds[k]);
  const limitNum = Number(limit);
  const limitValid = Number.isInteger(limitNum) && limitNum >= 1 && limitNum <= 1000;
  const running = job?.status === 'running';
  const filesSelected = selectedTypes.includes('files');
  // 파일명 예상 건수(선택한 파일 종류 합계). 원문 변경 포함이면 미번역 + 원문 변경.
  const fileUntranslated = stats
    ? selectedFileKinds.reduce((sum, k) => sum + (stats.files.by_kind[k]?.untranslated ?? 0), 0)
    : 0;
  const fileChanged = stats
    ? selectedFileKinds.reduce((sum, k) => sum + (stats.files.by_kind[k]?.changed ?? 0), 0)
    : 0;
  const fileEstimate = scope === 'changed' ? fileUntranslated + fileChanged : fileUntranslated;
  // 화면 표시용 예상 대상 건수(미번역 + 범위가 '원문 변경 포함'이면 원문 변경 건수)
  const selectedEstimate = stats
    ? selectedTypes.reduce((sum, t) => {
        if (t === 'files') return sum + (filesSelected ? fileEstimate : 0);
        return sum + (scope === 'changed' ? stats[t].untranslated + stats[t].changed : stats[t].untranslated);
      }, 0)
    : null;

  const start = async () => {
    if (starting || running) return;
    if (selectedTypes.length === 0) {
      setMessage({ ok: false, text: '번역할 유형을 하나 이상 선택하세요.' });
      return;
    }
    if (filesSelected && selectedFileKinds.length === 0) {
      setMessage({ ok: false, text: '파일명 번역 대상 파일 종류를 하나 이상 선택하세요.' });
      return;
    }
    if (!translateAll && !limitValid) {
      setMessage({ ok: false, text: '유형당 건수는 1~1000 사이의 정수여야 합니다.' });
      return;
    }
    setStarting(true);
    setMessage(null);
    try {
      const res = await apiRequest<AiJobStartResponse>('/api/v1/translations/ai/jobs', {
        method: 'POST',
        headers: adminHeaders,
        body: {
          types: selectedTypes,
          scope,
          lang: trLang,
          model: model || null,
          ...(filesSelected ? { file_kinds: selectedFileKinds } : {}),
          ...(translateAll ? { all: true } : { limit: limitNum }),
        },
      });
      setJob(res.job);
    } catch (err) {
      const e = err as { message?: string; status?: number };
      setMessage({ ok: false, text: e.message || 'AI 번역을 시작하지 못했습니다.' });
      if (e.status === 409) {
        // 다른 탭 등에서 이미 실행 중인 작업이 있으면 그 작업에 붙는다.
        try {
          const r = await apiRequest<{ items: AiJob[] }>('/api/v1/translations/ai/jobs');
          const active = r.items.find((j) => j.status === 'running');
          if (active) setJob(active);
        } catch {
          // ignore
        }
      }
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    if (!job || job.status !== 'running' || cancelling) return;
    setCancelling(true);
    try {
      const j = await apiRequest<AiJob>(`/api/v1/translations/ai/jobs/${encodeURIComponent(job.id)}/cancel`, {
        method: 'POST',
        headers: adminHeaders,
        body: {},
      });
      setJob(j);
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message || '작업을 중단하지 못했습니다.' });
    } finally {
      setCancelling(false);
    }
  };

  const pct = job && job.total_items > 0 ? Math.round((job.done_items / job.total_items) * 100) : 0;
  const defaultOption = status ? status.default_name || status.default_model || null : null;

  return (
    <section className="panel tr-import tr-ai" aria-label={t("AI 번역")}>
      <h2>{t("AI 번역")}<span className="muted tr-ai-tag">OpenCode</span>
      </h2>
      <p className="muted tr-import-lead">
        OpenCode CLI(<code>opencode api</code>{t(")로 미번역 항목의 한국어 초안을 만들고, 검증을 통과한 번역을")}<strong>{t("바로 DB에 적용")}</strong>{t("합니다. 적용 전 기존 번역은 자동 백업되며, 결과는 AI 모델 품질에 따라 부정확할 수 있으니 반영 내역을 확인하세요.")}</p>

      {statusLoading && !status && <Loading label={t("AI 번역 상태를 확인하는 중…")} />}

      {status && !status.available && (
        <div className="tr-result tr-result-error" role="status">
          <span>OpenCode를 사용할 수 없습니다. {status.reason || ''}</span>
          <button type="button" className="btn btn-ghost" onClick={() => void loadStatus(true)} disabled={statusLoading}>{t("다시 확인")}</button>
        </div>
      )}

      {status && status.available && (
        <form
          className="tr-form"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div className="tr-row">
            <label className="tr-ai-model-row">
              <span className="tr-label">{t("모델")}</span>
              <select
                className="input tr-ai-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                aria-label={t("AI 번역 모델")}
              >
                <option value="">OpenCode 기본 모델{defaultOption ? ` (${defaultOption})` : ''}</option>
                {status.models
                  .filter((m) => m.id !== status.default_model)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}
                    </option>
                  ))}
              </select>
            </label>
            <button type="button" className="btn btn-ghost" onClick={() => void loadStatus(true)} disabled={statusLoading}>{t("모델 새로고침")}</button>
          </div>
          <div className="tr-row">
            <span className="tr-label">{t('번역 대상 언어')}</span>
            <strong>{LANG_NAMES[trLang]}</strong>
            <span className="muted tr-hint">{t('헤더의 번역 언어 선택기에서 바꿀 수 있습니다. 이 언어로 번역·저장되며, 화면에도 이 언어의 번역이 표시됩니다.')}</span>
          </div>
          <div className="tr-row">
            <span className="tr-label">{t("대상")}</span>
            {AI_TRANSLATION_TYPES.map((typeKey) => {
              const untranslated = typeKey === 'files' ? fileUntranslated : stats ? stats[typeKey].untranslated : null;
              return (
                <label
                  key={typeKey}
                  className="tr-check"
                  title={
                    typeKey === 'files'
                      ? t('파일명에 일본어가 포함된 내부 파일명을 선택한 번역 언어로 번역해 화면에 표시합니다(원본 파일명은 유지).')
                      : undefined
                  }
                >
                  <input
                    type="checkbox"
                    checked={aiTypes[typeKey]}
                    onChange={(e) => setAiTypes({ ...aiTypes, [typeKey]: e.target.checked })}
                  />
                  <span>
                    {t(TRANSLATION_TYPE_LABELS[typeKey])}
                    {stats ? ` (${t('미번역 {n}', { n: untranslated!.toLocaleString() })})` : ''}
                  </span>
                </label>
              );
            })}
          </div>
          {filesSelected && (
            <div className="tr-row">
              <span className="tr-label">{t("파일명 대상")}</span>
              {FILE_TRANSLATION_KINDS.map((k) => {
                const kst = stats?.files.by_kind[k];
                return (
                  <label key={k} className="tr-check" title={`${FILE_TRANSLATION_KIND_LABELS[k]} 파일명 중 일본어가 포함된 파일`}>
                    <input
                      type="checkbox"
                      checked={fileKinds[k]}
                      onChange={(e) => setFileKinds({ ...fileKinds, [k]: e.target.checked })}
                      aria-label={`파일명 번역 대상 ${FILE_TRANSLATION_KIND_LABELS[k]}`}
                    />
                    <span>
                      {FILE_TRANSLATION_KIND_LABELS[k]}
                      {kst ? ` (미번역 ${kst.untranslated.toLocaleString()})` : ''}
                    </span>
                  </label>
                );
              })}
              <span className="muted tr-hint">{t("파일명에 일본어가 포함된 파일만 대상(숫자·영문·한글만 있는 이름은 제외). 원본·다운로드 파일명은 그대로입니다.")}</span>
            </div>
          )}
          <div className="tr-row">
            <span className="tr-label">{t("범위")}</span>
            <label className="tr-check" title={t("아직 번역이 없는 항목만")}>
              <input type="radio" name="tr-ai-scope" checked={scope === 'untranslated'} onChange={() => setScope('untranslated')} />
              <span>{t("미번역만 (기본)")}</span>
            </label>
            <label className="tr-check" title={t("미번역 + 원문이 바뀐 기존 번역(기존 번역 갱신 포함)")}>
              <input type="radio" name="tr-ai-scope" checked={scope === 'changed'} onChange={() => setScope('changed')} />
              <span>{t("원문 변경 포함 (기존 번역 갱신)")}</span>
            </label>
            <label className="tr-chunk">
              <span className="muted">{t("유형당 건수")}</span>
              <input
                className="input tr-chunk-input"
                type="number"
                min={1}
                max={1000}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                disabled={translateAll}
                aria-label={t("유형당 건수")}
              />
            </label>
            <label
              className="tr-check"
              title={t("선택한 유형의 남은 항목을 모두 번역합니다(건수 제한 없음). 호출이 많아 시간이 걸릴 수 있습니다.")}
            >
              <input
                type="checkbox"
                checked={translateAll}
                onChange={(e) => setTranslateAll(e.target.checked)}
                aria-label={t("전체 번역 (남은 항목 모두)")}
              />
              <span>{t("전체 번역 (남은 항목 모두)")}</span>
            </label>
          </div>
          <div className="tr-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={
                starting ||
                running ||
                tokenMissing ||
                selectedTypes.length === 0 ||
                (filesSelected && selectedFileKinds.length === 0) ||
                (!translateAll && !limitValid)
              }
            >
              {starting
                ? '시작하는 중…'
                : running
                  ? 'AI 번역 진행 중…'
                  : translateAll
                    ? 'AI 번역 시작 (남은 항목 전체)'
                    : `AI 번역 시작 (유형당 최대 ${limitValid ? limitNum : 0}건)`}
            </button>
            {running && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancel()}
                disabled={cancelling || Boolean(job?.cancel_requested)}
              >
                {job?.cancel_requested || cancelling ? t('중단 중…') : t('중단')}
              </button>
            )}
            <span className="muted tr-hint">
              {tokenMissing
                ? '관리자 토큰을 입력해야 AI 번역을 시작할 수 있습니다.'
                : translateAll
                  ? `남은 항목${selectedEstimate !== null ? ` 약 ${selectedEstimate.toLocaleString()}건` : ''}을 모두 번역합니다. 호출이 많아 시간이 걸릴 수 있으며 원문은 OpenCode에 설정된 모델 제공자로 전송됩니다.${
                      filesSelected ? ' 파일명은 수만 건이 될 수 있어 매우 오래 걸립니다(대상 종류를 줄이거나 작품 상세의 파일명 번역 권장).' : ''
                    }`
                  : '선택한 항목의 원문이 OpenCode에 설정된 모델 제공자로 전송되며 호출 비용이 발생할 수 있습니다.'}
            </span>
          </div>
        </form>
      )}

      {message && (
        <div className={`tr-result ${message.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
          <span>{message.text}</span>
        </div>
      )}

      {job && (
        <div className="tr-preview tr-ai-job" role="region" aria-label={t("AI 번역 작업")}>
          <div className="tr-preview-head">
            <strong>{t("AI 번역 작업")}</strong>
            <span
              className={`pill ${
                job.status === 'running' ? 'tr-pill-update' : job.status === 'completed' ? 'tr-pill-new' : 'tr-pill-warn'
              }`}
            >
              {AI_JOB_STATUS_LABELS[job.status] || job.status}
            </span>
            <span className="muted">
              {job.id} · {job.model || 'OpenCode 기본 모델'}
              {job.model_source === 'default' && job.model ? ' (기본)' : ''} ·{' '}
              {job.scope === 'changed' ? '원문 변경 포함' : '미번역만'} · {job.all ? '남은 항목 전체' : `유형당 ${job.limit}건`}
              {job.types.includes('files') && job.file_kinds && job.file_kinds.length > 0
                ? ` · 파일명 대상: ${job.file_kinds.map((k) => FILE_TRANSLATION_KIND_LABELS[k] || k).join('·')}`
                : ''}
            </span>
          </div>
          <div className="tr-ai-progress" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </div>
          <div className="tr-preview-totals">
            <span className="pill">
              진행 {n(job.done_items)} / {n(job.total_items)}
            </span>
            <span className="pill tr-pill-new">반영 {n(job.applied)}</span>
            <span className="pill">건너뜀 {n(job.skipped)}</span>
            <span className="pill">실패 {n(job.failed)}</span>
            <span className="pill">검색 색인 갱신 {n(job.fts_rebuilt)}작품</span>
            <span className="pill">
              호출 {n(job.batches_done)} / {n(job.batches_total)}
            </span>
          </div>
          {job.error && (
            <div className="tr-result tr-result-error" role="status">
              <span>{job.error}</span>
            </div>
          )}
          {job.backup_dir && (
            <p className="muted tr-hint">{t("기존 번역 백업:")}<code>backup/{job.backup_dir}</code> ({n(job.backup_files.length)}개 파일)
            </p>
          )}
          {job.errors.length > 0 && (
            <details className="tr-detail">
              <summary>호출 오류 {n(job.errors.length)}건</summary>
              <ul className="tr-item-list">
                {job.errors.map((e, i) => (
                  <li key={i}>
                    {e.type ? `${TRANSLATION_TYPE_LABELS[e.type as TranslationType] || e.type}: ` : ''}
                    {e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {job.applied_items.length > 0 && (
            <details className="tr-detail">
              <summary>
                반영된 항목 — 표시 {n(job.applied_items.length)}건 / 반영 {n(job.applied)}건
              </summary>
              <ul className="tr-item-list">
                {job.applied_items.map((a, i) => (
                  <li key={`${a.type}:${a.id}:${i}`}>
                    <span className="pill">{TRANSLATION_TYPE_LABELS[a.type]}</span>{' '}
                    <span className="tr-item-key">{a.key}</span> <span className="tr-item-value">{a.value}</span>{' '}
                    <span className="muted">
                      · {a.action === 'update' ? '갱신' : a.action === 'new' ? '신규' : '원문 정보 갱신'}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {job.skipped > 0 && (
            <details className="tr-detail">
              <summary>
                건너뛴 항목 {n(job.skipped)}건
                {formatReasonCounts(job.skipped_by_reason) ? ` — ${formatReasonCounts(job.skipped_by_reason)}` : ''}
              </summary>
              {Object.entries(job.skipped_by_reason || {}).some(([, c]) => c > 0) && (
                <div className="tr-reasons">
                  {Object.entries(job.skipped_by_reason || {})
                    .filter(([, c]) => c > 0)
                    .map(([r, c]) => (
                      <span className="pill" key={r} title={t("건너뜀 사유")}>
                        {SKIP_REASON_LABELS[r] || r} {n(c)}
                      </span>
                    ))}
                </div>
              )}
              {job.skipped_items.length > 0 ? (
                <ul className="tr-item-list">
                  {job.skipped_items.map((s, i) => (
                    <li key={i}>
                      <span className="pill">{s.type ? TRANSLATION_TYPE_LABELS[s.type] : '파일'}</span>{' '}
                      <span className="tr-item-key">{s.key || s.id || '-'}</span>{' '}
                      {SKIP_REASON_LABELS[s.reason] || s.reason}
                      {s.detail ? <span className="muted"> — {s.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted tr-hint">{t("표시할 항목이 없습니다(요약만 보관된 작업).")}</p>
              )}
              {job.skipped > job.skipped_items.length && job.skipped_items.length > 0 && (
                <p className="muted tr-hint">… 외 {n(job.skipped - job.skipped_items.length)}건 (목록은 일부만 표시)</p>
              )}
            </details>
          )}
          {job.failed > 0 && (
            <details className="tr-detail">
              <summary>
                실패한 항목 {n(job.failed)}건
                {formatReasonCounts(job.failed_by_reason) ? ` — ${formatReasonCounts(job.failed_by_reason)}` : ''}
              </summary>
              {Object.entries(job.failed_by_reason || {}).some(([, c]) => c > 0) && (
                <div className="tr-reasons">
                  {Object.entries(job.failed_by_reason || {})
                    .filter(([, c]) => c > 0)
                    .map(([r, c]) => (
                      <span className="pill" key={r} title={t("실패 사유")}>
                        {SKIP_REASON_LABELS[r] || r} {n(c)}
                      </span>
                    ))}
                </div>
              )}
              {job.failed_items.length > 0 ? (
                <ul className="tr-item-list">
                  {job.failed_items.map((s, i) => (
                    <li key={i}>
                      <span className="pill">{s.type ? TRANSLATION_TYPE_LABELS[s.type] : '-'}</span>{' '}
                      <span className="tr-item-key">{s.key || s.id || '-'}</span>{' '}
                      {SKIP_REASON_LABELS[s.reason] || s.reason}
                      {s.detail ? <span className="muted"> — {s.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          )}
          {job.finished_at && (
            <p className="muted tr-hint">
              시작 {formatDate(job.created_at)} · 종료 {formatDate(job.finished_at)}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function TranslationsPage() {
  const t = useT();
  const { trLang } = useSettings();
  const stats = useAsync<TranslationStats>(
    (signal) => apiRequest<TranslationStats>('/api/v1/translations/stats', { signal }),
    [trLang],
  );
  const settings = useAsync<TranslationSettings>(
    (signal) => apiRequest<TranslationSettings>('/api/v1/translations/settings', { signal }),
    [],
  );
  const exportsState = useAsync<{ items: TranslationExportBatch[] }>(
    (signal) => apiRequest<{ items: TranslationExportBatch[] }>('/api/v1/translations/exports', { signal }),
    [],
  );

  const [types, setTypes] = useState<Record<TranslationType, boolean>>({ titles: true, tags: true, series: true });
  const [scope, setScope] = useState<Scope>('untranslated');
  const [sinceLastExport, setSinceLastExport] = useState(false);
  const [chunkSize, setChunkSize] = useState('300');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; batch?: string } | null>(null);
  const [deleteMsg, setDeleteMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [token, onTokenChange] = useAdminToken();
  const trimmedToken = token.trim();
  const adminHeaders: Record<string, string> = trimmedToken ? { 'X-Admin-Token': trimmedToken } : {};
  const tokenRequired = settings.data?.token_required === true;
  const tokenMissing = tokenRequired && trimmedToken === '';

  const selectedTypes = TRANSLATION_TYPES.filter((t) => types[t]);
  const chunkNum = Number(chunkSize);
  const chunkValid = Number.isInteger(chunkNum) && chunkNum >= 1 && chunkNum <= 2000;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedTypes.length === 0 || busy) return;
    if (selectedTypes.includes('titles') && !chunkValid) {
      setResult({ ok: false, text: '제목 파일당 건수는 1~2000 사이의 정수여야 합니다.' });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const res = await apiRequest<TranslationExportResponse>('/api/v1/translations/exports', {
        method: 'POST',
        headers: adminHeaders,
        body: {
          types: selectedTypes,
          all: scope === 'all',
          include_changed: scope === 'changed',
          since_last_export: sinceLastExport,
          chunk_size: chunkValid ? chunkNum : 300,
          lang: trLang,
        },
      });
      if (res.created && res.batch) {
        const parts = TRANSLATION_TYPES.filter((t) => (res.counts[t] ?? 0) > 0).map(
          (t) => `${TRANSLATION_TYPE_LABELS[t]} ${(res.counts[t] ?? 0).toLocaleString()}건`,
        );
        setResult({ ok: true, batch: res.batch, text: `내보내기 완료 · ${res.batch} (${parts.join(', ') || '0건'})` });
      } else {
        const parts = selectedTypes.map((t) => `${TRANSLATION_TYPE_LABELS[t]} ${(res.counts[t] ?? 0).toLocaleString()}건`);
        setResult({ ok: true, text: `내보낼 항목이 없습니다. (${parts.join(', ')})` });
      }
      exportsState.reload();
      stats.reload();
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message || '내보내기에 실패했습니다.' });
    } finally {
      setBusy(false);
    }
  };

  const deleteBatch = async (batch: string): Promise<boolean> => {
    setDeleteMsg(null);
    try {
      const res = await apiRequest<{ deleted: boolean; batch: string; folder: string; history_removed: boolean }>(
        `/api/v1/translations/exports/${encodeURIComponent(batch)}`,
        { method: 'DELETE', headers: adminHeaders },
      );
      setDeleteMsg({
        ok: true,
        text: `내보내기 삭제 완료 · ${res.batch} (${res.folder}${res.history_removed ? ', 이력 삭제' : ''})`,
      });
      if (result?.batch === batch) setResult(null);
      exportsState.reload();
      return true;
    } catch (err) {
      setDeleteMsg({ ok: false, text: (err as Error).message || '내보내기 삭제에 실패했습니다.' });
      return false;
    }
  };

  const items = exportsState.data?.items ?? [];
  const markedBatch = result?.batch ?? null;

  return (
    <div className="page translations-page">
      <h1 className="page-title">{t("번역")}</h1>
      <p className="muted page-lead">{t("AI 번역(OpenCode)으로 작품 제목·태그명·시리즈명·파일명의 한국어 번역을 바로 반영하고, 번역 목록을 파일로 내보내거나 편집한 파일을 가져올 수 있습니다. (파일명 번역은 AI 전용이며 작품 상세의")}<strong>{t("파일명 번역")}</strong>{t("버튼으로 작품별로도 실행할 수 있습니다.)")}</p>

      {tokenRequired && (
        <div className="tr-token-box" role="note">
          <label className="tr-token">
            <span className="tr-label">{t("관리자 토큰")}</span>
            <input
              type="password"
              className="input tr-token-input"
              value={token}
              onChange={(e) => onTokenChange(e.target.value)}
              autoComplete="off"
              placeholder="DLIB_ADMIN_TOKEN"
              aria-label={t("관리자 토큰")}
            />
          </label>
          <span className="muted tr-hint">{t("서버에")}<code>DLIB_ADMIN_TOKEN</code>{t("이 설정되어 있어 AI 번역 시작·중단, 내보내기 생성·삭제, 가져오기 적용에 필요합니다. 이 브라우저 탭을 닫으면 지워집니다.")}</span>
        </div>
      )}

      <section aria-label={t("번역 현황")}>
        <h2 className="section-title">{t("번역 현황")}</h2>
        {stats.loading && !stats.data && <Loading label={t("번역 현황을 불러오는 중…")} />}
        {stats.error && <ErrorBox error={stats.error} onRetry={stats.reload} />}
        {stats.data && (
          <div className="tr-stats">
            {([...TRANSLATION_TYPES, 'files'] as const).map((typeKey) => {
              const s = typeKey === 'files' ? stats.data!.files : stats.data![typeKey];
              const pct = s.total > 0 ? Math.round((s.translated / s.total) * 100) : 0;
              return (
                <div className="tr-stat" key={typeKey}>
                  <h3>
                    {t(TRANSLATION_TYPE_LABELS[typeKey])}
                    {typeKey === 'files' && <span className="muted"> {t('(일본어 파일명)')}</span>}
                  </h3>
                  <div className="tr-stat-num">
                    {s.translated.toLocaleString()} <span className="muted">/ {s.total.toLocaleString()}</span>
                    <span className="tr-stat-pct">{pct}%</span>
                  </div>
                  <div className="tr-bar" aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <div className="muted tr-stat-sub">
                    {t('미번역 {u} · 원문 변경 {c}', { u: s.untranslated.toLocaleString(), c: s.changed.toLocaleString() })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <AiTranslatePanel
        stats={stats.data}
        tokenMissing={tokenMissing}
        adminHeaders={adminHeaders}
        onApplied={() => {
          stats.reload();
        }}
      />

      <section className="panel" aria-label={t("내보내기 설정")}>
        <h2>{t("새 내보내기")}</h2>
        <p className="muted tr-hint">
          {t('내보내기·가져오기는 헤더의 번역 언어 선택기에서 고른 언어 기준으로 동작합니다.')} ({t('번역 언어')}:{' '}
          <strong>{LANG_NAMES[trLang]}</strong>)
        </p>
        <form className="tr-form" onSubmit={submit}>
          <div className="tr-row">
            <span className="tr-label">{t("대상")}</span>
            {TRANSLATION_TYPES.map((typeKey) => (
              <label key={typeKey} className="tr-check">
                <input
                  type="checkbox"
                  checked={types[typeKey]}
                  onChange={(e) => setTypes({ ...types, [typeKey]: e.target.checked })}
                />
                <span>{t(TRANSLATION_TYPE_LABELS[typeKey])}</span>
              </label>
            ))}
          </div>
          <div className="tr-row">
            <span className="tr-label">{t("범위")}</span>
            <label className="tr-check" title={t("아직 번역이 없는 항목만 내보냅니다 (기본)")}>
              <input type="radio" name="tr-scope" checked={scope === 'untranslated'} onChange={() => setScope('untranslated')} />
              <span>{t("미번역만 (기본)")}</span>
            </label>
            <label className="tr-check" title={t("미번역 + 원문이 바뀐 기존 번역")}>
              <input type="radio" name="tr-scope" checked={scope === 'changed'} onChange={() => setScope('changed')} />
              <span>{t("원문 변경 포함")}</span>
            </label>
            <label className="tr-check" title={t("번역 여부와 관계없이 전체")}>
              <input type="radio" name="tr-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
              <span>{t("전체 다시 내보내기")}</span>
            </label>
          </div>
          <div className="tr-row">
            <label
              className="tr-check"
              title={t("이전에 내보낸 이력이 있는 항목은 제외합니다. 가져오기 전에 다시 내보내도 중복이 생기지 않습니다.")}
            >
              <input type="checkbox" checked={sinceLastExport} onChange={(e) => setSinceLastExport(e.target.checked)} />
              <span>{t("이미 내보낸 항목 제외")}</span>
            </label>
            <label className="tr-chunk">
              <span className="muted">{t("제목 파일당 건수")}</span>
              <input
                className="input tr-chunk-input"
                type="number"
                min={1}
                max={2000}
                value={chunkSize}
                onChange={(e) => setChunkSize(e.target.value)}
                disabled={!types.titles}
                aria-label={t("제목 파일당 건수")}
              />
            </label>
          </div>
          <div className="tr-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || selectedTypes.length === 0 || (tokenRequired && trimmedToken === '')}>
              {busy ? t('내보내는 중…') : t('내보내기')}
            </button>
            <span className="muted tr-hint">
              {tokenRequired && trimmedToken === ''
                ? '관리자 토큰을 입력해야 내보내기를 실행할 수 있습니다.'
                : '파일은 서버의 번역 데이터 폴더에 저장되며 아래 목록에서 내려받을 수 있습니다.'}
            </span>
          </div>
          {result && (
            <div className={`tr-result ${result.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
              <span>{result.text}</span>
              {result.batch && (
                <a className="btn btn-primary" href={archiveHref(result.batch)} download>{t("전체 ZIP 다운로드")}</a>
              )}
            </div>
          )}
        </form>
      </section>

      <section aria-label={t("내보낸 목록")}>
        <div className="tr-list-head">
          <h2 className="section-title">내보낸 목록 {items.length > 0 ? `(${items.length})` : ''}</h2>
          <button type="button" className="btn btn-ghost" onClick={exportsState.reload} disabled={exportsState.loading}>{t("새로고침")}</button>
        </div>
        {deleteMsg && (
          <div className={`tr-result ${deleteMsg.ok ? 'tr-result-ok' : 'tr-result-error'} tr-delete-result`} role="status">
            <span>{deleteMsg.text}</span>
          </div>
        )}
        {exportsState.loading && !exportsState.data && <Loading label={t("내보낸 목록을 불러오는 중…")} />}
        {exportsState.error && <ErrorBox error={exportsState.error} onRetry={exportsState.reload} />}
        {exportsState.data && items.length === 0 && (
          <EmptyBox>{t("아직 내보낸 번역 목록이 없습니다. 위에서 내보내기를 실행하세요.")}</EmptyBox>
        )}
        {items.map((b, idx) => (
          <BatchCard
            key={b.batch}
            batch={b}
            initiallyOpen={idx === 0 || b.batch === markedBatch}
            canDelete={!tokenMissing}
            onDelete={deleteBatch}
          />
        ))}
      </section>

      <ImportPanel
        batches={items}
        tokenMissing={tokenMissing}
        adminHeaders={adminHeaders}
        onApplied={() => {
          stats.reload();
        }}
      />

      <section className="panel tr-guide" aria-label={t("번역·가져오기 방법")}>
        <h2>{t("번역하고 반영하는 방법")}</h2>
        <ol>
          <li>
            <strong>{t("AI 번역")}</strong>{t("(위쪽 패널)에서 모델·유형·건수를 고르고")}<strong>{t("AI 번역 시작")}</strong>{t("을 누르면 검증을 통과한 번역이 바로 DB에 반영됩니다. 기존 번역은 자동 백업됩니다.")}</li>
          <li>{t("파일로 직접 번역하려면 내보낸 목록에서")}<strong>{t("전체 ZIP 다운로드")}</strong>{t("를 눌러 파일을 내려받아 풉니다. (제목은 300건씩 청크 파일로 나뉩니다.)")}</li>
          <li>
            {t('각 MD 파일에서')} {'<!-- dlib:ko:start -->'} {t('와')} {'<!-- dlib:ko:end -->'} {t('사이에만 선택한 번역 언어의 번역을 입력합니다. 항목 키(')}
            {'<!-- dlib:... -->'}){t('와 마커는 바꾸지 않습니다.')}
          </li>
          <li>{t("아래의")}<strong>{t("번역 가져오기")}</strong>{t("에서 편집한 MD(또는 ZIP)를 업로드하거나 서버 배치를 선택해")}<strong>{t("미리보기")}</strong>{t("로 신규·갱신·건너뜀을 확인한 뒤")}<strong>{t("적용")}</strong>{t("을 누릅니다. 기존 번역은 적용 전에 자동 백업됩니다. 필요 없는 내보내기 배치는 내보낸 목록의")}{' '}
            <strong>{t("삭제")}</strong>{t("로 폴더와 이력을 함께 지울 수 있습니다.")}</li>
        </ol>
        <p className="muted tr-hint">{t("CLI 로도 가져오거나 여러 옵션을 조합할 수 있습니다.")}</p>
        <pre className="tr-cmd">{'node scripts/import-translations.js data/translations/export-<배치>              # 미리보기\nnode scripts/import-translations.js data/translations/export-<배치> --apply      # 반영\nnode scripts/import-translations.js data/translations/export-<배치> --apply --overwrite --backup-db'}</pre>
        <p className="muted tr-note">{t("기본 저장 위치는")}<code>data/translations</code>{t("이며 서버 설정(")}<code>DLIB_TRANSLATIONS_DIR</code>{t(")으로 바꿀 수 있습니다. 태그 6개(ASMR, BSS, OL, SF, SM, VTuber)처럼 번역이 필요 없는 라틴 문자 태그는 같은 값을 그대로 넣어 완료 처리할 수 있습니다. 서클·인물명, 요약, 폴더명은 번역 대상이 아닙니다.")}</p>
      </section>
    </div>
  );
}
