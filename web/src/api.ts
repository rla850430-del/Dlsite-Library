// API 클라이언트 + 응답 타입 (실제 1단계 API 계약 기준, docs/handoff/phase2-spec-review.md 1절)
// 모든 요청은 상대 경로(/api/v1/...)를 사용한다. 서버 주소를 소스에 하드코딩하지 않는다.

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type Lang = 'ko' | 'zh' | 'ja' | 'en';
export const LANGS: Lang[] = ['ko', 'zh', 'ja', 'en'];
// UI 선택기 표기(각 언어의 자기 이름)
export const LANG_NAMES: Record<Lang, string> = {
  ko: '한국어',
  zh: '中文 (简体)',
  ja: '日本語',
  en: 'English',
};

// 번역 언어(표시 언어)를 모든 API 요청의 ?lang= 로 자동 전달한다. (기본 ko → 기존 동작 호환)
let apiLang: Lang = 'ko';
export function setApiLanguage(lang: Lang): void {
  apiLang = lang;
}
function withLang(path: string): string {
  if (!path.startsWith('/api/') || /[?&]lang=/.test(path)) return path;
  return `${path}${path.includes('?') ? '&' : '?'}lang=${apiLang}`;
}

type Json = Record<string, unknown> | unknown[] | null;

async function parseApiResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: Json | undefined;
  try {
    data = text ? (JSON.parse(text) as Json) : null;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const errObj =
      data && typeof data === 'object' && !Array.isArray(data)
        ? ((data as { error?: { code?: string; message?: string; details?: unknown } }).error ?? null)
        : null;
    throw new ApiError(
      res.status,
      errObj?.code || `HTTP_${res.status}`,
      errObj?.message || `요청에 실패했습니다. (HTTP ${res.status})`,
      errObj?.details,
    );
  }
  return data as T;
}

export async function apiRequest<T>(
  path: string,
  opts: { method?: string; body?: unknown; signal?: AbortSignal; keepalive?: boolean; headers?: Record<string, string> } = {},
): Promise<T> {
  const { method = 'GET', body, signal, keepalive, headers: extraHeaders } = opts;
  const headers: Record<string, string> = { Accept: 'application/json', ...(extraHeaders || {}) };
  let payload: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(withLang(path), { method, headers, body: payload, signal, keepalive });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', '서버에 연결할 수 없습니다. 네트워크 상태를 확인하고 다시 시도해 주세요.');
  }
  return parseApiResponse<T>(res);
}

// multipart/form-data 업로드용(Content-Type 은 브라우저가 boundary 와 함께 설정)
export async function apiUpload<T>(
  path: string,
  form: FormData,
  opts: { method?: string; signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<T> {
  const { method = 'POST', signal, headers: extraHeaders } = opts;
  const headers: Record<string, string> = { Accept: 'application/json', ...(extraHeaders || {}) };
  let res: Response;
  try {
    res = await fetch(withLang(path), { method, headers, body: form, signal });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', '서버에 연결할 수 없습니다. 네트워크 상태를 확인하고 다시 시도해 주세요.');
  }
  return parseApiResponse<T>(res);
}

// 텍스트 응답(자막 VTT)용. 오류는 apiRequest 와 동일한 형식으로 처리한다.
export async function apiText(path: string, signal?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(path, { headers: { Accept: 'text/vtt, text/plain, */*' }, signal });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.');
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = `요청에 실패했습니다. (HTTP ${res.status})`;
    try {
      const j = JSON.parse(text) as { error?: { message?: string; code?: string } };
      if (j?.error?.message) msg = j.error.message;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, `HTTP_${res.status}`, msg);
  }
  return text;
}

export function saveProgress(fileId: number, body: Record<string, unknown>, keepalive = false): Promise<unknown> {
  return apiRequest(`/api/v1/files/${fileId}/progress`, { method: 'PUT', body, keepalive }).catch(() => undefined);
}

export type PrimaryType = 'audio' | 'image' | 'video' | 'game' | 'other';
export type AgeRating = 'all' | 'r15' | 'r18' | 'unknown';
export type UserStatus = 'unseen' | 'in_progress' | 'done' | 'favorite';
export type SortKey = 'added_desc' | 'release_desc' | 'rating_desc' | 'last_opened_desc' | 'title_asc' | 'random';

export const PRIMARY_TYPES: PrimaryType[] = ['audio', 'image', 'video', 'game', 'other'];
export const AGE_RATINGS: AgeRating[] = ['all', 'r15', 'r18', 'unknown'];
export const USER_STATUSES: UserStatus[] = ['unseen', 'in_progress', 'done', 'favorite'];
export const SORT_KEYS: SortKey[] = ['added_desc', 'release_desc', 'rating_desc', 'last_opened_desc', 'title_asc', 'random'];

export const TYPE_LABELS: Record<string, string> = {
  audio: '음성',
  video: '영상',
  image: '이미지',
  game: '게임',
  other: '기타',
  document: '문서',
  subtitle: '자막',
  archive: '압축',
  executable: '실행',
};

export const AGE_LABELS: Record<string, string> = {
  all: '전연령',
  r15: 'R15',
  r18: 'R18',
  unknown: '미분류',
};

export const STATUS_LABELS: Record<string, string> = {
  unseen: '미열람',
  in_progress: '진행 중',
  done: '완료',
  favorite: '즐겨찾기',
};

export const SORT_LABELS: Record<SortKey, string> = {
  added_desc: '최근 추가순',
  release_desc: '발매일 최신순',
  rating_desc: '별점 높은순',
  last_opened_desc: '최근 열람순',
  title_asc: '제목순',
  random: '무작위',
};

export const ROLE_LABELS: Record<string, string> = {
  voice: '성우',
  illustrator: '일러스트',
  scenario: '시나리오',
  creator: '제작',
  music: '음악',
  other: '기타',
};

export interface TagRef {
  id: number;
  name: string;
  name_ko?: string | null;
  source: string;
  category?: string;
}

export interface WorkListItem {
  id: number;
  work_code: string;
  title: string;
  title_ko?: string | null;
  folder_name?: string;
  primary_type: PrimaryType;
  age_rating: AgeRating;
  release_date: string | null;
  circle: { id: number; name: string } | null;
  series: { id: number; name: string; name_ko?: string | null } | null;
  cover_url: string | null;
  thumb_url: string | null;
  media_counts: Record<string, number>;
  tags: TagRef[];
  user_state: { status: UserStatus; rating: number | null };
}

export interface WorkListResponse {
  items: WorkListItem[];
  page: number;
  limit: number;
  total: number;
}

export interface Asset {
  id: number;
  asset_kind: 'cover' | 'thumb' | 'sample' | string;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  sort_order: number;
  source_url: string | null;
  url: string;
}

export interface Progress {
  position_sec: number;
  page_index: number;
  page_total: number | null;
  is_completed: boolean;
  updated_at: string;
}

export interface MediaFile {
  id: number;
  file_name: string;
  /** 파일명 한국어 표시 번역(없으면 null). 원본 file_name 은 그대로 유지된다. */
  file_name_ko?: string | null;
  ext: string;
  media_kind: string;
  mime_type: string | null;
  size_bytes: number;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  disc_no: number;
  sort_order: number;
  paired_media_id: number | null;
  lang: string | null;
  is_missing: boolean;
  stream_url: string;
  download_url: string;
  subtitle_url?: string;
  subtitle_file_ids?: number[];
  progress: Progress | null;
}

export interface UserState {
  status: UserStatus;
  rating: number | null;
  memo: string | null;
  play_count: number;
  last_opened_at: string | null;
  updated_at: string | null;
}

export interface Person {
  id: number;
  name: string;
  role: string;
}

export interface WorkDetail {
  id: number;
  work_code: string;
  title: string;
  title_ko?: string | null;
  folder_name?: string;
  rel_path?: string;
  title_kana: string | null;
  circle: { id: number; name: string; source?: string; external_id?: string } | null;
  series: { id: number; name: string; name_ko?: string | null; source?: string; external_id?: string } | null;
  primary_type: PrimaryType;
  primary_type_override: boolean;
  dlsite_work_type: string | null;
  age_rating: AgeRating;
  release_date: string | null;
  summary: string | null;
  meta_status: string;
  is_missing: boolean;
  added_at: string;
  updated_at: string;
  tags: TagRef[];
  people: Person[];
  assets: Asset[];
  media_files: Record<string, MediaFile[]>;
  user_state: UserState;
}

export interface ContinueItem {
  work: {
    id: number;
    work_code: string;
    title: string;
    title_ko?: string | null;
    folder_name?: string;
    primary_type: PrimaryType;
    age_rating?: AgeRating;
    circle: { id: number; name: string } | null;
    cover_url: string | null;
    thumb_url?: string | null;
  };
  file: {
    id: number;
    file_name: string;
    file_name_ko?: string | null;
    media_kind: string;
    duration_sec: number | null;
    disc_no: number;
    sort_order: number;
    stream_url: string;
  };
  progress: Progress;
}

export interface TagFacet {
  id: number;
  name: string;
  name_ko?: string | null;
  source: string;
  category?: string;
  work_count: number;
}

export interface CircleFacet {
  id: number;
  name: string;
  source?: string;
  external_id?: string;
  work_count: number;
}

export interface FolderEntry {
  name: string;
  path: string;
  work_count: number;
}

export interface FolderResponse {
  path: string;
  parent: string | null;
  breadcrumbs: { name: string; path: string }[];
  folders: FolderEntry[];
  works: WorkListItem[];
  total_works: number;
}

// ---------- 한국어 번역 내보내기 ----------
export type TranslationType = 'titles' | 'tags' | 'series';
export type AiTranslationType = TranslationType | 'files';

// 내보내기/가져오기 대상 유형(파일명은 AI 번역 전용이라 제외)
export const TRANSLATION_TYPES: TranslationType[] = ['titles', 'tags', 'series'];
// AI 번역 대상 유형(제목·태그·시리즈 + 파일명)
export const AI_TRANSLATION_TYPES: AiTranslationType[] = ['titles', 'tags', 'series', 'files'];

export const TRANSLATION_TYPE_LABELS: Record<AiTranslationType, string> = {
  titles: '작품 제목',
  tags: '태그명',
  series: '시리즈명',
  files: '파일명',
};

export type FileTranslationKind = 'audio' | 'video' | 'subtitle' | 'image' | 'document';
export const FILE_TRANSLATION_KINDS: FileTranslationKind[] = ['audio', 'video', 'subtitle', 'image', 'document'];
export const FILE_TRANSLATION_KIND_LABELS: Record<FileTranslationKind, string> = {
  audio: '오디오',
  video: '영상',
  subtitle: '자막',
  image: '이미지',
  document: '문서',
};

export interface TranslationTypeStats {
  total: number;
  translated: number;
  untranslated: number;
  changed: number;
}

export interface FileTranslationTypeStats extends TranslationTypeStats {
  by_kind: Record<string, TranslationTypeStats>;
}

export interface TranslationStats {
  lang?: Lang;
  titles: TranslationTypeStats;
  tags: TranslationTypeStats;
  series: TranslationTypeStats;
  files: FileTranslationTypeStats;
}

// 작품별 파일명 번역(상세 페이지 버튼) 응답
export interface WorkTranslateFilesResponse {
  work_id: number;
  work_code: string;
  lang?: Lang;
  total: number;
  candidates_total: number;
  translated: number;
  skipped: number;
  failed: number;
  remaining: number;
  applied_items: { id: number; key: string; value: string; action: string }[];
  skipped_items: { id: number | null; key: string | null; reason: string; detail: string | null }[];
  failed_items: { id: number | null; key: string | null; reason: string; detail: string | null }[];
  skipped_by_reason: Record<string, number>;
  failed_by_reason: Record<string, number>;
  backup_dir: string | null;
  backup_files: string[];
  message: string | null;
}

export interface TranslationExportFile {
  type: TranslationType;
  file: string;
  count: number;
  size: number;
}

export interface TranslationExportBatch {
  batch: string;
  dir_name: string;
  lang?: Lang;
  created_at: string | null;
  options: Record<string, unknown>;
  counts: Partial<Record<TranslationType, number>>;
  files: TranslationExportFile[];
  manifest: { file: string; size: number };
  total_bytes: number;
}

export interface TranslationExportResponse {
  created: boolean;
  batch: string | null;
  folder: string | null;
  counts: Partial<Record<TranslationType, number>>;
  manifest: unknown;
}

export interface TranslationSettings {
  token_required: boolean;
}

export interface TranslationImportCounters {
  entries: number;
  new: number;
  update: number;
  unchanged: number;
  skipped: number;
}

export interface TranslationImportFileReport {
  file: string;
  type: TranslationType | null;
  entries: number;
  error: string | null;
}

export interface TranslationImportAction {
  type: TranslationType;
  id: number;
  key: string;
  value: string;
  source: string;
  previous: string | null;
  action: 'new' | 'update' | 'unchanged';
  refreshSource?: boolean;
}

export interface TranslationImportSkipped {
  type: TranslationType | null;
  id: number | null;
  code?: string | null;
  reason: string;
  detail?: string | null;
  file?: string | null;
}

export interface TranslationImportPreview {
  preview_id: string;
  expires_in_sec: number;
  source: 'batch' | 'upload';
  batch: string | null;
  overwrite: boolean;
  lang?: Lang;
  ignored: { name: string; reason: string }[];
  files_count: number;
  files: TranslationImportFileReport[];
  totals: TranslationImportCounters;
  byType: Record<TranslationType, TranslationImportCounters>;
  applicable: number;
  actions: TranslationImportAction[];
  actions_total: number;
  skipped: TranslationImportSkipped[];
  skipped_total: number;
  skipped_by_reason: Record<string, number>;
}

export interface TranslationImportApplyResponse {
  applied: number;
  ftsRebuilt: number;
  backup_file: string | null;
  db_backup_file: string | null;
  stats: TranslationStats;
}

// ---------- AI 번역 (OpenCode CLI 연동) ----------
export interface AiModelOption {
  id: string;
  name: string;
}

export interface AiStatus {
  available: boolean;
  reason: string | null;
  default_model: string | null;
  default_name: string | null;
  models: AiModelOption[];
}

export type AiJobStatus = 'running' | 'completed' | 'cancelled' | 'failed';

export interface AiAppliedItem {
  type: TranslationType;
  id: number;
  key: string;
  value: string;
  action: string;
}

export interface AiIssueItem {
  type: TranslationType | null;
  id: number | null;
  key?: string | null;
  reason: string;
  detail?: string | null;
}

export interface AiJob {
  id: string;
  status: AiJobStatus;
  model: string | null;
  model_source: string;
  types: AiTranslationType[];
  lang?: Lang;
  scope: 'untranslated' | 'changed';
  limit: number;
  all: boolean;
  file_kinds?: FileTranslationKind[] | null;
  total_items: number;
  done_items: number;
  applied: number;
  skipped: number;
  failed: number;
  fts_rebuilt: number;
  batches_total: number;
  batches_done: number;
  applied_items: AiAppliedItem[];
  skipped_items: AiIssueItem[];
  failed_items: AiIssueItem[];
  skipped_by_reason?: Record<string, number>;
  failed_by_reason?: Record<string, number>;
  errors: { type?: string; message: string; at?: string }[];
  backup_dir: string | null;
  backup_files: string[];
  created_at: string;
  finished_at: string | null;
  error: string | null;
  cancel_requested: boolean;
}

export interface AiJobStartResponse {
  job_id: string;
  job: AiJob;
}

// ---------- 관리 (스캔 · DLsite 메타 수집 · 실패 로그) ----------
export interface StatsResponse {
  works_total: number;
  missing_works: number;
  by_primary_type: Record<string, number>;
  meta: { pending: number; ok: number; not_found: number; deleted: number; error: number };
  media_files_total: number;
  media_files_missing: number;
  assets_total: number;
  last_scan_at: string | null;
}

export interface AdminJob {
  id: number;
  job_type: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  total_count: number;
  processed_count: number;
  error_count: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface AdminJobsResponse {
  items: AdminJob[];
}

export interface ServerSettingsResponse {
  port: number | null;
  host: string;
  can_change_port: boolean;
  restart_supported: boolean;
}

export interface PortChangeResponse {
  changed: boolean;
  port: number;
  old_port: number | null;
  restart_scheduled: boolean;
  restart_required: boolean;
  message?: string;
}

export interface AdminRoot {
  id: number;
  name: string;
  base_path: string;
  is_active: boolean;
  created_at: string;
  exists: boolean;
  work_count: number;
}

export interface AdminRootsResponse {
  items: AdminRoot[];
}

export interface AdminFetchLog {
  id: number;
  job_id: number | null;
  work_id: number | null;
  work_code: string | null;
  stage: string;
  status: string;
  http_status: number | null;
  message: string | null;
  created_at: string;
}

export interface AdminFetchLogsResponse {
  items: AdminFetchLog[];
  total: number;
  limit: number;
  offset: number;
}

export interface WorkRefetchResponse {
  work_id: number;
  work_code: string;
  meta_status: string;
  fetch_status: string;
  http_status: number | null;
  message: string | null;
  assets: unknown;
}

export function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return h > 0 ? `${h}:${mm}:${String(s).padStart(2, '0')}` : `${mm}:${String(s).padStart(2, '0')}`;
}
