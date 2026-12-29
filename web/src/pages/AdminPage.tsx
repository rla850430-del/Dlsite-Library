import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { Link } from 'react-router-dom';
import {
  apiRequest,
  type AdminFetchLog,
  type AdminFetchLogsResponse,
  type AdminJob,
  type AdminJobsResponse,
  type AdminRoot,
  type AdminRootsResponse,
  type PortChangeResponse,
  type ServerSettingsResponse,
  type StatsResponse,
  type TranslationSettings,
} from '../api';
import { useAsync } from '../hooks';
import { useAdminToken } from '../adminToken';
import { EmptyBox, ErrorBox, Loading } from '../components/ui';

const JOB_TYPE_LABELS: Record<string, string> = {
  scan: '스캔',
  fetch_meta: '메타 수집',
  build_thumbs: '썸네일 생성',
  rebuild_fts: '검색 색인 재구축',
};

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: '대기',
  running: '진행 중',
  completed: '완료',
  failed: '실패',
  cancelled: '중단됨',
};

const ALL_LOG_STATUSES = ['ok', 'error', 'not_found', 'deleted', 'rate_limited'];
const LOG_STATUS_LABELS: Record<string, string> = {
  ok: '성공',
  error: '오류',
  not_found: '없음',
  deleted: '삭제됨',
  rate_limited: '요청 제한(429/403)',
};
const STAGE_LABELS: Record<string, string> = {
  scan: '스캔',
  dlsite_fetch: 'DLsite 수집',
  asset_download: '자산 다운로드',
  probe: '프로브',
};

type LogFilter = 'failures' | 'all' | (typeof ALL_LOG_STATUSES)[number];

function fmtDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ko-KR');
}

export function AdminPage() {
  const t = useT();
  const [token, setToken] = useAdminToken();
  const trimmedToken = token.trim();
  const adminHeaders: Record<string, string> = trimmedToken ? { 'X-Admin-Token': trimmedToken } : {};

  const settings = useAsync<TranslationSettings>(
    (signal) => apiRequest<TranslationSettings>('/api/v1/translations/settings', { signal }),
    [],
  );
  const tokenRequired = settings.data?.token_required === true;
  const tokenMissing = tokenRequired && trimmedToken === '';

  const stats = useAsync<StatsResponse>((signal) => apiRequest<StatsResponse>('/api/v1/stats', { signal }), []);
  const serverSettings = useAsync<ServerSettingsResponse>(
    (signal) => apiRequest<ServerSettingsResponse>('/api/v1/admin/server-settings', { signal }),
    [],
  );
  const [portInput, setPortInput] = useState('');
  const [portBusy, setPortBusy] = useState(false);
  const [portResult, setPortResult] = useState<{ ok: boolean; text: string; newUrl?: string } | null>(null);
  // 현재 포트를 입력칸에 한 번만 채워 둔다(사용자가 입력한 값은 덮어쓰지 않음).
  useEffect(() => {
    const p = serverSettings.data?.port;
    if (p != null) setPortInput((v) => (v === '' ? String(p) : v));
  }, [serverSettings.data]);
  const roots = useAsync<AdminRootsResponse>(
    (signal) => apiRequest<AdminRootsResponse>('/api/v1/admin/roots', { signal }),
    [],
  );
  const jobs = useAsync<AdminJobsResponse>(
    (signal) => apiRequest<AdminJobsResponse>('/api/v1/admin/jobs?limit=10', { signal }),
    [],
  );
  const [scanRootId, setScanRootId] = useState('');
  const [newRootName, setNewRootName] = useState('');
  const [newRootPath, setNewRootPath] = useState('');
  const [rootBusy, setRootBusy] = useState<string | null>(null);
  const [rootMsg, setRootMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Windows 기본 폴더 선택 창(서버 PC 화면에 열림) 호출 상태와 스캔 폴더 삭제 확인 상태
  const [picking, setPicking] = useState(false);
  const [confirmRootId, setConfirmRootId] = useState<number | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>('failures');
  const logs = useAsync<AdminFetchLogsResponse>((signal) => {
    const status =
      logFilter === 'failures' ? '' : logFilter === 'all' ? ALL_LOG_STATUSES.join(',') : logFilter;
    return apiRequest<AdminFetchLogsResponse>(
      `/api/v1/admin/fetch-logs?limit=50${status ? `&status=${encodeURIComponent(status)}` : ''}`,
      { signal },
    );
  }, [logFilter]);

  const [onlyNew, setOnlyNew] = useState(false);
  const [starting, setStarting] = useState<'scan' | 'meta' | 'meta_only' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // 중단 요청을 보낸 작업 ID (실제로 cancelled 가 될 때까지 '중단 중…' 표시)
  const [cancellingJobId, setCancellingJobId] = useState<number | null>(null);

  const jobItems = jobs.data?.items ?? [];
  const rootItems = roots.data?.items ?? [];
  const hasRunning = jobItems.some((j) => j.status === 'queued' || j.status === 'running');
  const wasRunningRef = useRef(false);

  // 스캔 대상 폴더가 목록에서 사라졌으면 '활성 폴더 모두'로 되돌린다
  useEffect(() => {
    if (scanRootId && roots.data && !rootItems.some((r) => String(r.id) === scanRootId)) setScanRootId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots.data, scanRootId]);

  // 진행 중인 작업이 있으면 1.5초마다 작업 목록·현황을 갱신하고, 끝나면 로그·폴더별 작품 수를 새로고침한다.
  useEffect(() => {
    if (!hasRunning) {
      setCancellingJobId(null);
      if (wasRunningRef.current) {
        wasRunningRef.current = false;
        stats.reload();
        logs.reload();
        roots.reload();
      }
      return undefined;
    }
    wasRunningRef.current = true;
    const timer = setInterval(() => {
      jobs.reload();
      stats.reload();
    }, 1500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRunning]);

  // 서버 PC 화면에 Windows 기본 폴더 선택 창을 띄운다(브라우저가 아니라 서버 PC 에서 보임).
  const pickFolderViaExplorer = async () => {
    if (picking) return;
    if (tokenMissing) {
      setRootMsg({ ok: false, text: '서버 PC 의 폴더 선택 창을 열려면 관리자 토큰을 입력하세요.' });
      return;
    }
    setPicking(true);
    setRootMsg({ ok: true, text: '서버 PC 화면에 Windows 폴더 선택 창이 열렸습니다. 폴더를 선택해 주세요…' });
    try {
      const res = await apiRequest<{ selected: boolean; path: string | null }>('/api/v1/admin/fs/pick', {
        method: 'POST',
        headers: adminHeaders,
        body: { title: '스캔할 폴더 선택' },
      });
      if (res.selected && res.path) {
        setNewRootPath(res.path);
        if (!newRootName.trim()) {
          const base = res.path.split(/[\\/]/).filter(Boolean).pop();
          if (base) setNewRootName(base);
        }
        setRootMsg({ ok: true, text: `폴더를 선택했습니다: ${res.path}` });
      } else {
        setRootMsg(null);
      }
    } catch (err) {
      setRootMsg({ ok: false, text: (err as Error).message || '폴더 선택 창을 열지 못했습니다.' });
    } finally {
      setPicking(false);
    }
  };

  // 스캔 폴더 삭제(등록만 제거, 원본 폴더·파일은 유지).
  // 작품이 연결된 폴더는 force=true 로 다시 호출해 작품 행(진행률·별점·메모·번역 포함)까지 함께 삭제한다.
  const deleteRoot = async (root: AdminRoot, force = false) => {
    if (rootBusy) return;
    setRootBusy(`delete-${root.id}`);
    setRootMsg(null);
    try {
      const res = await apiRequest<{ deleted: boolean; id: number; name: string; deleted_works: number }>(
        `/api/v1/admin/roots/${root.id}${force ? '?force=true' : ''}`,
        { method: 'DELETE', headers: adminHeaders },
      );
      setRootMsg({
        ok: true,
        text:
          res.deleted_works > 0
            ? `스캔 폴더와 연결된 작품 ${res.deleted_works.toLocaleString()}개를 삭제했습니다: ${res.name} (#${res.id})`
            : `스캔 폴더를 삭제했습니다: ${res.name} (#${res.id})`,
      });
      setConfirmRootId(null);
      roots.reload();
    } catch (err) {
      setRootMsg({ ok: false, text: (err as Error).message || '스캔 폴더를 삭제하지 못했습니다.' });
    } finally {
      setRootBusy(null);
    }
  };

  const addRoot = async () => {
    if (rootBusy) return;
    const basePath = newRootPath.trim();
    if (!basePath) {
      setRootMsg({ ok: false, text: '추가할 폴더의 절대 경로를 입력하세요.' });
      return;
    }
    setRootBusy('add');
    setRootMsg(null);
    try {
      const res = await apiRequest<{ root: AdminRoot }>('/api/v1/admin/roots', {
        method: 'POST',
        headers: adminHeaders,
        body: { base_path: basePath, ...(newRootName.trim() ? { name: newRootName.trim() } : {}) },
      });
      setRootMsg({ ok: true, text: `스캔 폴더를 추가했습니다: ${res.root.name} (#${res.root.id}) — ${res.root.base_path}` });
      setNewRootName('');
      setNewRootPath('');
      roots.reload();
    } catch (err) {
      setRootMsg({ ok: false, text: (err as Error).message || '스캔 폴더를 추가하지 못했습니다.' });
    } finally {
      setRootBusy(null);
    }
  };

  const toggleRoot = async (root: AdminRoot) => {
    if (rootBusy) return;
    setRootBusy(`toggle-${root.id}`);
    setRootMsg(null);
    try {
      const res = await apiRequest<{ root: AdminRoot }>(`/api/v1/admin/roots/${root.id}`, {
        method: 'PATCH',
        headers: adminHeaders,
        body: { is_active: !root.is_active },
      });
      setRootMsg({
        ok: true,
        text: `${res.root.name}: ${res.root.is_active ? '기본 스캔에 포함했습니다.' : '기본 스캔에서 제외했습니다.'}`,
      });
      roots.reload();
    } catch (err) {
      setRootMsg({ ok: false, text: (err as Error).message || '스캔 폴더 설정을 변경하지 못했습니다.' });
    } finally {
      setRootBusy(null);
    }
  };

  // kind: 'scan' 파일 스캔만 / 'meta' 스캔 + 메타·자산 수집 / 'meta_only' 메타 미수집(pending·error)만 수집
  const runScan = async (kind: 'scan' | 'meta' | 'meta_only') => {
    if (starting) return;
    setStarting(kind);
    setMessage(null);
    try {
      const body =
        kind === 'meta_only'
          ? { fetch_meta: true, meta_only: true, ...(scanRootId ? { root_id: Number(scanRootId) } : {}) }
          : {
              fetch_meta: kind === 'meta',
              ...(onlyNew ? { only_new: true } : {}),
              ...(scanRootId ? { root_id: Number(scanRootId) } : {}),
            };
      const res = await apiRequest<{ job_id: number }>('/api/v1/admin/scan', {
        method: 'POST',
        headers: adminHeaders,
        body,
      });
      const label =
        kind === 'meta_only'
          ? '메타 미수집만 수집'
          : kind === 'meta'
            ? onlyNew
              ? '새 작품만 스캔 + DLsite 메타·자산 수집'
              : '스캔 + DLsite 메타·자산 수집'
            : onlyNew
              ? '새 작품만 파일 스캔'
              : '파일 스캔';
      setMessage({ ok: true, text: `${label} 작업을 시작했습니다 (job #${res.job_id}).` });
      jobs.reload();
      stats.reload();
      roots.reload();
    } catch (err) {
      const e = err as { message?: string; status?: number };
      setMessage({ ok: false, text: e.message || '작업을 시작하지 못했습니다.' });
      if (e.status === 409) jobs.reload();
    } finally {
      setStarting(null);
    }
  };

  const cancelJob = async (job: AdminJob) => {
    if (cancellingJobId !== null) return;
    setCancellingJobId(job.id);
    setMessage(null);
    try {
      await apiRequest<{ job_id: number; cancel_requested: boolean }>(`/api/v1/admin/jobs/${job.id}/cancel`, {
        method: 'POST',
        headers: adminHeaders,
      });
      setMessage({
        ok: true,
        text: `작업 #${job.id} 중단을 요청했습니다. 진행 중인 작품을 마친 뒤 중단되며, 남은 작품은 다음 실행에서 이어서 처리합니다.`,
      });
      jobs.reload();
      stats.reload();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message || '작업을 중단하지 못했습니다.' });
      setCancellingJobId(null);
      jobs.reload();
    }
  };

  // 서버 포트 변경: config.json 에 저장 후 서버가 새 포트로 자동 재시작된다(진행 중 작업이 있으면 서버가 409 로 거부).
  const changePort = async () => {
    if (portBusy) return;
    const nextPort = Number(portInput.trim());
    if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
      setPortResult({ ok: false, text: t('포트는 1~65535 사이의 정수여야 합니다.') });
      return;
    }
    const currentPort = serverSettings.data?.port ?? null;
    if (currentPort === nextPort) {
      setPortResult({ ok: true, text: t('현재 포트와 같아 변경하지 않았습니다.') });
      return;
    }
    const newUrl = new URL(window.location.href);
    newUrl.port = String(nextPort);
    setPortBusy(true);
    setPortResult(null);
    try {
      const res = await apiRequest<PortChangeResponse>('/api/v1/admin/server-settings/port', {
        method: 'POST',
        headers: adminHeaders,
        body: { port: nextPort },
      });
      if (!res.changed) {
        setPortResult({ ok: true, text: t('현재 포트와 같아 변경하지 않았습니다.') });
        return;
      }
      if (res.restart_scheduled) {
        setPortResult({
          ok: true,
          text: t('포트를 {port}로 변경했습니다. 서버가 새 포트에서 다시 시작됩니다. 잠시 후 아래 주소로 접속하세요.', {
            port: String(res.port),
          }),
          newUrl: newUrl.toString(),
        });
      } else {
        setPortResult({
          ok: true,
          text: res.message || t('설정 파일에 저장했습니다. 서버를 수동으로 재시작하면 새 포트로 동작합니다.'),
          newUrl: newUrl.toString(),
        });
      }
    } catch (err) {
      setPortResult({ ok: false, text: (err as Error).message || t('포트를 변경하지 못했습니다.') });
    } finally {
      setPortBusy(false);
    }
  };

  return (
    <div className="page admin-page">
      <h1 className="page-title">{t("관리")}</h1>
      <p className="muted page-lead">{t("폴더 스캔과 DLsite 메타데이터·자산 수집을 실행하고, 진행률과 실패 로그를 확인합니다.")}</p>

      {tokenRequired && (
        <div className="tr-token-box" role="note">
          <label className="tr-token">
            <span className="tr-label">{t("관리자 토큰")}</span>
            <input
              type="password"
              className="input tr-token-input"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              placeholder="DLIB_ADMIN_TOKEN"
              aria-label={t("관리자 토큰")}
            />
          </label>
          <span className="muted tr-hint">{t("서버에")}<code>DLIB_ADMIN_TOKEN</code>{t("이 설정되어 있어 스캔 시작·작품별 메타 재수집에 필요합니다. 이 브라우저 탭을 닫으면 지워집니다.")}</span>
        </div>
      )}

      <section aria-label={t("수집 현황")}>
        <h2 className="section-title">{t("수집 현황")}</h2>
        {stats.loading && !stats.data && <Loading label={t("현황을 불러오는 중…")} />}
        {stats.error && <ErrorBox error={stats.error} onRetry={stats.reload} />}
        {stats.data && (
          <div className="adm-stats">
            <div className="adm-stat">
              <h3>{t("작품")}</h3>
              <div className="adm-num">{stats.data.works_total.toLocaleString()}</div>
              <div className="muted">{t('누락 {n}', { n: stats.data.missing_works.toLocaleString() })}</div>
            </div>
            <div className="adm-stat">
              <h3>{t("DLsite 메타 수집")}</h3>
              <div className="adm-num">
                {stats.data.meta.ok.toLocaleString()} <span className="muted">/ {stats.data.works_total.toLocaleString()}</span>
              </div>
              <div className="muted">
                {t('대기 {p} · 없음 {nf} · 오류 {e} · 삭제 {d}', {
                  p: stats.data.meta.pending.toLocaleString(),
                  nf: stats.data.meta.not_found.toLocaleString(),
                  e: stats.data.meta.error.toLocaleString(),
                  d: stats.data.meta.deleted.toLocaleString(),
                })}
              </div>
            </div>
            <div className="adm-stat">
              <h3>{t("파일")}</h3>
              <div className="adm-num">{stats.data.media_files_total.toLocaleString()}</div>
              <div className="muted">{t('누락 {n}', { n: stats.data.media_files_missing.toLocaleString() })}</div>
            </div>
            <div className="adm-stat">
              <h3>{t("에셋 (커버·샘플·썸네일)")}</h3>
              <div className="adm-num">{stats.data.assets_total.toLocaleString()}</div>
              <div className="muted">{t("자산 캐시 폴더는 스캔 폴더 목록에서 제외됩니다")}</div>
            </div>
            <div className="adm-stat">
              <h3>{t("마지막 스캔 완료")}</h3>
              <div className="adm-sm">{fmtDate(stats.data.last_scan_at)}</div>
              <div className="muted">{t("수집은 실행할 때만 동작합니다(예약 없음)")}</div>
            </div>
          </div>
        )}
      </section>

      <section className="panel" aria-label={t('서버 설정')}>
        <h2>{t('서버 설정')}</h2>
        <p className="muted admin-lead">
          {t('서버가 사용하는 HTTP 포트를 바꿉니다. 변경하면 config.json 에 저장되고 서버가 새 포트로 자동 재시작되며, 현재 페이지 연결이 끊깁니다. 진행 중인 스캔·AI 번역 작업이 있으면 변경할 수 없습니다. Windows 방화벽 규칙도 새 포트로 갱신됩니다(서버 PC 에 UAC 확인 창이 뜰 수 있음).')}
        </p>
        {serverSettings.loading && !serverSettings.data && <Loading label={t('서버 설정을 불러오는 중…')} />}
        {serverSettings.error && <ErrorBox error={serverSettings.error} onRetry={serverSettings.reload} />}
        {serverSettings.data && (
          <>
            <form
              className="adm-port-form"
              onSubmit={(e) => {
                e.preventDefault();
                void changePort();
              }}
            >
              <label className="adm-port-field">
                <span className="tr-label">{t('현재 포트')}</span>
                <strong className="adm-port-current">{serverSettings.data.port ?? '-'}</strong>
              </label>
              <label className="adm-port-field">
                <span className="tr-label">{t('새 포트')}</span>
                <input
                  type="number"
                  className="input adm-port-input"
                  min={1}
                  max={65535}
                  step={1}
                  inputMode="numeric"
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value)}
                  disabled={portBusy || tokenMissing || !serverSettings.data.can_change_port}
                  aria-label={t('새 포트')}
                />
              </label>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  portBusy ||
                  tokenMissing ||
                  !serverSettings.data.can_change_port ||
                  portInput.trim() === '' ||
                  Number(portInput) === serverSettings.data.port
                }
              >
                {portBusy ? t('변경 중…') : t('포트 변경 및 재시작')}
              </button>
            </form>
            {!serverSettings.data.can_change_port && (
              <p className="muted tr-hint">{t('이 실행 방식에서는 설정 파일(config.json)에 포트를 저장할 수 없습니다.')}</p>
            )}
            {tokenMissing && <p className="muted tr-hint">{t('관리자 토큰을 입력해야 포트를 변경할 수 있습니다.')}</p>}
            {portResult && (
              <div className={`tr-result ${portResult.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
                <span>{portResult.text}</span>
                {portResult.newUrl && (
                  <a className="btn btn-ghost adm-port-link" href={portResult.newUrl}>
                    {t('새 주소 열기')}: {portResult.newUrl}
                  </a>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel" aria-label={t("스캔 폴더")}>
        <div className="tr-list-head">
          <h2>{t("스캔 폴더")}</h2>
          <button type="button" className="btn btn-ghost" onClick={roots.reload} disabled={roots.loading}>{t("새로고침")}</button>
        </div>
        <p className="muted admin-lead">{t("작품 폴더들이 들어 있는 서버 PC 의 폴더를")}<strong>{t("폴더 찾아보기")}</strong>{t("로 추가합니다. 서버 PC 화면에")}<strong>{t("Windows 폴더 선택 창(탐색기)")}</strong>{t("이 열리며, 선택한 경로가 채워집니다. 폴더명에")}<code>RJ/VJ/BJ</code>{t("코드가 있으면(앞뒤에 글자가 붙어 있어도) 그 코드로 작품을 찾고 메타데이터를 수집합니다. 추가한 폴더는 기본 스캔 대상(활성)에 포함됩니다.")}<strong>{t("삭제")}</strong>{t("는 스캔 목록에서 등록을 지우는 것이며(원본 폴더·파일은 유지), 작품이 연결된 폴더는 확인 후 그 작품과 진행률·별점·메모·번역까지 함께 삭제합니다. 잠시 빼 두려면")}<strong>{t("기본 스캔에서 제외")}</strong>{t("를 사용합니다. 자산 캐시 폴더는 이 목록에 표시되지 않습니다.")}</p>
        <form
          className="adm-root-form"
          onSubmit={(e) => {
            e.preventDefault();
            void addRoot();
          }}
        >
          <input
            className="input adm-root-name"
            value={newRootName}
            onChange={(e) => setNewRootName(e.target.value)}
            placeholder={t("이름 (선택)")}
            aria-label={t("폴더 이름")}
            maxLength={100}
          />
          <input
            className="input adm-root-path-input"
            value={newRootPath}
            readOnly
            onClick={() => void pickFolderViaExplorer()}
            placeholder={t("폴더를 선택하세요 (Windows 탐색기)")}
            aria-label={t("폴더 경로")}
            title={t("클릭하면 서버 PC 화면에 Windows 폴더 선택 창이 열립니다")}
          />
          <button
            type="button"
            className="btn"
            onClick={() => void pickFolderViaExplorer()}
            disabled={rootBusy !== null || tokenMissing || picking}
          >
            {picking ? t('선택 창 여는 중…') : t('폴더 찾아보기')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={rootBusy !== null || tokenMissing || picking || newRootPath.trim() === ''}>
            {rootBusy === 'add' ? t('추가하는 중…') : t('폴더 추가')}
          </button>
          {tokenMissing && <span className="muted tr-hint">{t("관리자 토큰을 입력해야 폴더를 찾아 추가할 수 있습니다.")}</span>}
        </form>
        {rootMsg && (
          <div className={`tr-result ${rootMsg.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
            <span>{rootMsg.text}</span>
          </div>
        )}
        {roots.loading && !roots.data && <Loading label={t("스캔 폴더 목록을 불러오는 중…")} />}
        {roots.error && <ErrorBox error={roots.error} onRetry={roots.reload} />}
        {roots.data && rootItems.length === 0 && <EmptyBox>{t("등록된 스캔 폴더가 없습니다.")}</EmptyBox>}
        {rootItems.length > 0 && (
          <div className="adm-root-list">
            {rootItems.map((r) => (
              <div className="adm-root" key={r.id}>
                <div className="adm-root-line">
                  <strong>
                    #{r.id} {r.name}
                  </strong>
                  <span className={`pill ${r.is_active ? 'tr-pill-new' : ''}`}>{r.is_active ? t('기본 스캔 포함') : t('기본 스캔 제외')}</span>
                  {!r.exists && <span className="pill tr-pill-warn">{t("폴더 없음")}</span>}
                  <span className="muted">작품 {r.work_count.toLocaleString()}개</span>
                  <button
                    type="button"
                    className="btn btn-ghost adm-root-toggle"
                    onClick={() => void toggleRoot(r)}
                    disabled={rootBusy !== null || tokenMissing}
                  >
                    {rootBusy === `toggle-${r.id}` ? t('변경 중…') : r.is_active ? t('기본 스캔에서 제외') : t('기본 스캔에 포함')}
                  </button>
                  {confirmRootId === r.id ? (
                    <span className="adm-root-confirm" role="group" aria-label={t("스캔 폴더 삭제 확인")}>
                      {r.work_count > 0 ? (
                        <>
                          <span className="adm-root-confirm-warn">
                            {t('작품 {n}개와 진행률·별점·메모·번역도 함께 삭제됩니다. 원본 폴더·파일은 유지됩니다.', { n: r.work_count.toLocaleString() })}
                          </span>
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void deleteRoot(r, true)}
                            disabled={rootBusy !== null}
                          >
                            {rootBusy === `delete-${r.id}` ? t('삭제 중…') : t('작품 {n}개째 삭제', { n: r.work_count.toLocaleString() })}
                          </button>
                        </>
                      ) : (
                        <>
                          <span>{t("삭제할까요?")}</span>
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void deleteRoot(r)}
                            disabled={rootBusy !== null}
                          >
                            {rootBusy === `delete-${r.id}` ? t('삭제 중…') : t('삭제')}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => setConfirmRootId(null)}
                        disabled={rootBusy !== null}
                      >{t("취소")}</button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost adm-root-delete"
                      onClick={() => setConfirmRootId(r.id)}
                      disabled={rootBusy !== null || tokenMissing}
                      title={
                        r.work_count > 0
                          ? `목록에서 삭제합니다. 연결된 작품 ${r.work_count.toLocaleString()}개도 함께 삭제되며(원본 폴더·파일은 유지), 확인 창이 한 번 더 표시됩니다.`
                          : '스캔 폴더를 목록에서 삭제합니다. 폴더 자체는 지우지 않습니다.'
                      }
                    >{t("삭제")}</button>
                  )}
                </div>
                <code className="adm-root-path">{r.base_path}</code>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel" aria-label={t("스캔과 메타 수집")}>
        <h2>{t("스캔 · 메타데이터 수집")}</h2>
        <p className="muted admin-lead">
          <strong>{t("파일 스캔만")}</strong>은 폴더 구조와 파일 목록만 동기화합니다(DLsite 요청 없음).{' '}
          <strong>{t("스캔 + 메타·자산 수집")}</strong>{t("은 파일 스캔 후 DLsite에서 작품 메타데이터(제목·서클·태그·시리즈·인물)와 커버·샘플·썸네일을 수집합니다.")}<strong>{t("메타 미수집만 수집")}</strong>{t("은 파일을 다시 스캔하지 않고 메타가 대기(pending)·오류(error)인 작품만 DLsite에서 수집합니다(이미 수집된 ok·not_found·deleted 는 건너뜀).")}<strong>{t("아직 스캔 안 된 새 작품만")}</strong>{t("을 체크하면 이미 등록된 작품은 건너뛰고 새 작품만 스캔합니다. DLsite 요청은 1.2초 간격으로 순차 처리되고, 429/403 이 반복되면 서킷이 열려 작업이 중단되며 남은 작품은 대기 상태로 남습니다(다시 실행하면 이어서 수집). 진행 중인 작업은 아래 작업 목록의")}<strong>{t("중단")}</strong>{t("버튼으로 멈출 수 있으며, 현재 작품을 마친 뒤 중단되고 남은 작품은 다음 실행에서 이어서 처리합니다.")}</p>
        <div className="tr-row">
          <label className="adm-scan-root">
            <span className="tr-label">{t("스캔 대상")}</span>
            <select
              className="input"
              value={scanRootId}
              onChange={(e) => setScanRootId(e.target.value)}
              aria-label={t("스캔 대상 폴더")}
              disabled={hasRunning || starting !== null}
            >
              <option value="">{t("활성 폴더 모두 스캔")}</option>
              {rootItems.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.name} · {r.base_path}
                  {r.is_active ? '' : ` (${t('기본 스캔 제외')})`}
                </option>
              ))}
            </select>
          </label>
          <label className="tr-check adm-scan-only-new" title={t("이미 works 에 등록된 작품 코드는 건너뛰고 아직 스캔되지 않은 새 작품만 스캔합니다.")}>
            <input
              type="checkbox"
              checked={onlyNew}
              onChange={(e) => setOnlyNew(e.target.checked)}
              disabled={hasRunning || starting !== null}
              aria-label={t("아직 스캔 안 된 새 작품만")}
            />
            <span>{t("아직 스캔 안 된")}<strong>{t("새 작품만")}</strong>{t("스캔 (이미 등록된 작품은 건너뜀)")}</span>
          </label>
        </div>
        <div className="tr-actions">
          <button
            type="button"
            className="btn"
            onClick={() => void runScan('scan')}
            disabled={starting !== null || tokenMissing || hasRunning}
          >
            {starting === 'scan' ? t('시작하는 중…') : onlyNew ? t('새 작품만 파일 스캔') : t('파일 스캔만')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void runScan('meta')}
            disabled={starting !== null || tokenMissing || hasRunning}
          >
            {starting === 'meta' ? t('시작하는 중…') : onlyNew ? t('새 작품만 스캔 + 메타·자산 수집') : t('스캔 + 메타·자산 수집')}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void runScan('meta_only')}
            disabled={starting !== null || tokenMissing || hasRunning}
            title={t("파일 재스캔 없이 DLsite 메타가 대기(pending)·오류(error)인 작품만 수집합니다.")}
          >
            {starting === 'meta_only' ? t('시작하는 중…') : t('메타 미수집만 수집')}
          </button>
          {hasRunning ? (
            <span className="muted tr-hint">{t("작업이 진행 중입니다. 완료되거나 중단되면 새 작업을 시작할 수 있습니다(아래 작업 목록의 중단 버튼).")}</span>
          ) : (
            <span className="muted tr-hint">
              {tokenMissing
                ? '관리자 토큰을 입력해야 작업을 시작할 수 있습니다.'
                : 'DLsite 외부 수집은 Cloudflare WARP 가 Connected 상태일 때 동작합니다.'}
            </span>
          )}
        </div>
        {message && (
          <div className={`tr-result ${message.ok ? 'tr-result-ok' : 'tr-result-error'}`} role="status">
            <span>{message.text}</span>
          </div>
        )}
      </section>

      <section className="panel" aria-label={t("작업 목록")}>
        <div className="tr-list-head">
          <h2>{t("작업 목록")}</h2>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              jobs.reload();
              stats.reload();
            }}
            disabled={jobs.loading}
          >{t("새로고침")}</button>
        </div>
        {jobs.loading && !jobs.data && <Loading label={t("작업 목록을 불러오는 중…")} />}
        {jobs.error && <ErrorBox error={jobs.error} onRetry={jobs.reload} />}
        {jobs.data && jobItems.length === 0 && <EmptyBox>{t("아직 실행한 작업이 없습니다.")}</EmptyBox>}
        {jobItems.map((j: AdminJob) => {
          const pct =
            j.total_count > 0
              ? Math.min(100, Math.round((j.processed_count / j.total_count) * 100))
              : j.status === 'completed'
                ? 100
                : 0;
          const statusClass =
            j.status === 'running' || j.status === 'queued'
              ? 'tr-pill-update'
              : j.status === 'completed'
                ? 'tr-pill-new'
                : j.status === 'cancelled'
                  ? ''
                  : 'tr-pill-warn';
          const cancellable = j.job_type === 'scan' && (j.status === 'running' || j.status === 'queued');
          return (
            <div className="adm-job" key={j.id}>
              <div className="adm-job-head">
                <strong>
                  #{j.id} {t(JOB_TYPE_LABELS[j.job_type] || j.job_type)}
                </strong>
                <span className={`pill ${statusClass}`}>{t(JOB_STATUS_LABELS[j.status] || j.status)}</span>
                <span className="muted">
                  {t('진행 {done} / {total} · 오류 {errors}', {
                    done: j.processed_count.toLocaleString(),
                    total: j.total_count.toLocaleString(),
                    errors: j.error_count.toLocaleString(),
                  })}
                </span>
                {cancellable && (
                  <button
                    type="button"
                    className="btn btn-ghost adm-job-cancel"
                    onClick={() => void cancelJob(j)}
                    disabled={tokenMissing || cancellingJobId !== null}
                    title={
                      tokenMissing
                        ? t('관리자 토큰을 입력해야 작업을 중단할 수 있습니다.')
                        : t('진행 중인 작품을 마친 뒤 작업을 중단합니다. 남은 작품은 다음 실행에서 이어서 처리합니다.')
                    }
                  >
                    {cancellingJobId === j.id ? t('중단 중…') : t('중단')}
                  </button>
                )}
                <span className="muted adm-job-time">
                  {fmtDate(j.started_at || j.created_at)} → {j.finished_at ? fmtDate(j.finished_at) : '-'}
                </span>
              </div>
              <div className="tr-ai-progress" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </section>

      <section className="panel" aria-label={t("수집 로그")}>
        <div className="tr-list-head">
          <h2>{t("수집 로그 (fetch_logs)")}</h2>
          <div className="adm-log-tools">
            <select
              className="input"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value as LogFilter)}
              aria-label={t("로그 상태 필터")}
            >
              <option value="failures">{t("실패만 (기본)")}</option>
              <option value="all">{t("전체")}</option>
              {ALL_LOG_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(LOG_STATUS_LABELS[s] || s)}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-ghost" onClick={logs.reload} disabled={logs.loading}>{t("새로고침")}</button>
          </div>
        </div>
        {logs.loading && !logs.data && <Loading label={t("로그를 불러오는 중…")} />}
        {logs.error && <ErrorBox error={logs.error} onRetry={logs.reload} />}
        {logs.data && logs.data.items.length === 0 && <EmptyBox>{t("조건에 맞는 로그가 없습니다.")}</EmptyBox>}
        {logs.data && logs.data.items.length > 0 && (
          <>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>{t("시각")}</th>
                    <th>{t("작품")}</th>
                    <th>{t("단계")}</th>
                    <th>{t("상태")}</th>
                    <th>HTTP</th>
                    <th>{t("메시지")}</th>
                    <th>{t("작업")}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.data.items.map((l: AdminFetchLog) => (
                    <tr key={l.id}>
                      <td className="adm-nowrap">{fmtDate(l.created_at)}</td>
                      <td className="adm-nowrap">
                        {l.work_id ? (
                          <Link to={`/works/${l.work_id}`}>{l.work_code || `#${l.work_id}`}</Link>
                        ) : (
                          l.work_code || '-'
                        )}
                      </td>
                      <td className="adm-nowrap">{t(STAGE_LABELS[l.stage] || l.stage)}</td>
                      <td className="adm-nowrap">
                        <span className={`pill ${l.status === 'ok' ? 'tr-pill-new' : 'tr-pill-warn'}`}>
                          {t(LOG_STATUS_LABELS[l.status] || l.status)}
                        </span>
                      </td>
                      <td className="adm-nowrap">{l.http_status ?? '-'}</td>
                      <td className="adm-msg">{l.message || ''}</td>
                      <td className="adm-nowrap">{l.job_id ? `#${l.job_id}` : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted tr-hint">
              총 {logs.data.total.toLocaleString()}건 중 최근 {logs.data.items.length}건 표시
            </p>
          </>
        )}
      </section>

    </div>
  );
}
