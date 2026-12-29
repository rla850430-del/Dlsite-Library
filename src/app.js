import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  Router,
  handleRequest,
  readBodyBuffer,
  readJsonBody,
  parseOptionalInt,
  parseListParam,
  parseIntParam,
} from './http.js';
import { getMultipartBoundary, parseMultipart } from './multipart.js';
import { AppError, validationError, notFound, forbiddenRemote, rangeNotSatisfiable, conflict } from './errors.js';
import { nowIso, tx } from './db.js';
import { getJob } from './services/jobs.js';
import {
  listWorks,
  listFolder,
  getWorkDetailById,
  getWorkDetailByCode,
  updateWorkState,
  addUserTag,
  removeTagFromWork,
  getWorkRow,
} from './services/works.js';
import { listTags, listCircles, listPeople, listSeries, getStats, listContinue } from './services/facets.js';
import {
  classifyExt,
  resolveUnderRoot,
  resolveMediaFile,
  ensureFileExists,
  parseRangeHeader,
  parsePositiveId,
  getStorageRoot,
} from './services/files.js';
import { convertSubtitleToVtt } from './services/subtitles.js';
import { cancelScanJob, startScanJob } from './services/scanner.js';
import { addStorageRoot, deleteStorageRoot, listStorageRoots, updateStorageRoot } from './services/roots.js';
import { pickFolderOnServer } from './services/folder-picker.js';
import { fetchWorkMeta } from './services/dlsite.js';
import {
  IMPORT_MAX_FILES,
  TRANSLATION_TYPES,
  applyTranslationImport,
  buildExportArchive,
  collectBatchImportFiles,
  createExport,
  deleteExportBatch,
  extractUploadedImportFiles,
  getTranslationStats,
  isValidExportBatch,
  listExportBatches,
  planTranslationImport,
  resolveExportFile,
  summarizeImportPlan,
  uniqueImportBackupDir,
} from './services/translations.js';
import {
  IMPORT_PREVIEW_TTL_MS,
  createImportSession,
  deleteImportSession,
  getImportSession,
  isValidPreviewId,
} from './services/import-sessions.js';
import {
  AI_LIMITS,
  AI_TRANSLATION_TYPES,
  cancelAiJob,
  getAiJob,
  getOpenCodeInfo,
  isValidAiJobId,
  jobSummary,
  listAiJobs,
  startAiTranslationJob,
  translateWorkFiles,
} from './services/ai-translate.js';
import { FILE_TRANSLATION_KINDS } from './services/file-translations.js';
import { serveStatic } from './static.js';
import { DEFAULT_LANG, normalizeLang, parseLangParam } from './lang.js';
import {
  checkPortAvailable,
  describeServerSettings,
  parsePortNumber,
  writeConfigPort,
} from './services/server-settings.js';

const DEFAULT_WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist');
const DEFAULT_TRANSLATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'translations');
const DEFAULT_BACKUP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'backup');
const MAX_IMPORT_BODY_BYTES = 32 * 1024 * 1024;

const DEFAULT_FAILURE_STATUSES = ['error', 'not_found', 'deleted', 'rate_limited'];
const LOG_STATUSES = ['ok', 'error', 'not_found', 'deleted', 'rate_limited'];

export function isLoopbackAddress(addr) {
  if (typeof addr !== 'string' || addr === '') return false;
  let a = addr.trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(a)) {
    return a.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255);
  }
  return false;
}

function etagMatches(req, etag) {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  return header
    .split(',')
    .map((s) => s.trim().replace(/^W\//, ''))
    .some((s) => s === etag || s === '*');
}

function asciiFallbackName(fileName) {
  const cleaned = String(fileName).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return cleaned.trim() === '' ? 'download' : cleaned;
}

function pipeFile(res, realPath, opts = {}) {
  const stream = fs.createReadStream(realPath, opts);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {
      // ignore
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateProgressBody(body) {
  if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
  const allowed = ['position_sec', 'page_index', 'page_total', 'is_completed'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  if (!allowed.some((k) => Object.prototype.hasOwnProperty.call(body, k))) {
    throw validationError('저장할 진행률 필드가 없습니다.', { allowed });
  }
  const out = { position_sec: 0, page_index: 0, page_total: null, is_completed: 0 };
  if (body.position_sec !== undefined) {
    if (typeof body.position_sec !== 'number' || !Number.isFinite(body.position_sec) || body.position_sec < 0) {
      throw validationError('position_sec 은 0 이상의 숫자여야 합니다.', { field: 'position_sec' });
    }
    out.position_sec = body.position_sec;
  }
  if (body.page_index !== undefined) {
    if (!Number.isInteger(body.page_index) || body.page_index < 0) {
      throw validationError('page_index 는 0 이상의 정수여야 합니다.', { field: 'page_index' });
    }
    out.page_index = body.page_index;
  }
  if (body.page_total !== undefined) {
    if (body.page_total !== null && (!Number.isInteger(body.page_total) || body.page_total < 0)) {
      throw validationError('page_total 은 null 또는 0 이상의 정수여야 합니다.', { field: 'page_total' });
    }
    out.page_total = body.page_total;
  }
  if (body.is_completed !== undefined) {
    if (typeof body.is_completed !== 'boolean') {
      throw validationError('is_completed 는 boolean 이어야 합니다.', { field: 'is_completed' });
    }
    out.is_completed = body.is_completed ? 1 : 0;
  }
  return out;
}

function normalizeBodyLang(raw, field = 'lang', fallback = DEFAULT_LANG) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') throw validationError('lang 은 ko, zh, ja, en 중 하나여야 합니다.', { field });
  const lang = normalizeLang(raw);
  if (!lang) throw validationError(`허용되지 않은 언어입니다: ${raw}`, { field, allowed: ['ko', 'zh', 'ja', 'en'] });
  return lang;
}

function validateExportBody(body) {
  if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
  const allowed = ['types', 'all', 'include_changed', 'since_last_export', 'chunk_size', 'lang'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  let types = [...TRANSLATION_TYPES];
  if (body.types !== undefined) {
    if (!Array.isArray(body.types) || body.types.length === 0) {
      throw validationError('types 는 titles, tags, series 중 하나 이상의 배열이어야 합니다.', {
        field: 'types',
        allowed: TRANSLATION_TYPES,
      });
    }
    for (const t of body.types) {
      if (!TRANSLATION_TYPES.includes(t)) {
        throw validationError(`허용되지 않은 types 값입니다: ${t}`, { field: 'types', allowed: TRANSLATION_TYPES });
      }
    }
    types = [...new Set(body.types)];
  }
  for (const key of ['all', 'include_changed', 'since_last_export']) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw validationError(`${key} 는 boolean 이어야 합니다.`, { field: key });
    }
  }
  let chunkSize = 300;
  if (body.chunk_size !== undefined) {
    if (!Number.isInteger(body.chunk_size) || body.chunk_size < 1 || body.chunk_size > 2000) {
      throw validationError('chunk_size 는 1 이상 2000 이하의 정수여야 합니다.', { field: 'chunk_size', min: 1, max: 2000 });
    }
    chunkSize = body.chunk_size;
  }
  return {
    types,
    all: body.all === true,
    includeChanged: body.include_changed === true,
    sinceLastExport: body.since_last_export === true,
    chunkSize,
    lang: normalizeBodyLang(body.lang),
  };
}

// DLIB_ADMIN_TOKEN 이 설정된 경우에만 쓰기 API(내보내기 생성·가져오기 적용)에 토큰을 요구한다.
// 미설정 시에는 기존 API 와 같은 사설/LAN 신뢰 모델로 동작한다.
function isAdminTokenRequired(config) {
  return typeof config?.adminToken === 'string' && config.adminToken.length > 0;
}

function assertAdminToken(ctx, config) {
  if (!isAdminTokenRequired(config)) return;
  let provided = '';
  const header = ctx.req.headers['x-admin-token'];
  if (typeof header === 'string') provided = header.trim();
  if (!provided) {
    const auth = ctx.req.headers['authorization'];
    if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) provided = auth.replace(/^Bearer\s+/i, '').trim();
  }
  const expected = Buffer.from(crypto.createHash('sha256').update(config.adminToken, 'utf8').digest('hex'));
  const actual = Buffer.from(crypto.createHash('sha256').update(provided, 'utf8').digest('hex'));
  if (!provided || !crypto.timingSafeEqual(expected, actual)) {
    throw new AppError(401, 'UNAUTHORIZED', '관리자 토큰이 필요합니다.', {}, { 'WWW-Authenticate': 'Bearer realm="dlib-admin"' });
  }
}

function validateImportPreviewJson(body) {
  if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
  const allowed = ['batch', 'overwrite', 'lang'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  if (!isValidExportBatch(body.batch)) {
    throw validationError('batch 는 서버에 저장된 내보내기 배치 ID 여야 합니다.', { field: 'batch' });
  }
  if (body.overwrite !== undefined && typeof body.overwrite !== 'boolean') {
    throw validationError('overwrite 는 boolean 이어야 합니다.', { field: 'overwrite' });
  }
  return { batch: body.batch, overwrite: body.overwrite === true, lang: normalizeBodyLang(body.lang) };
}

function validateImportApplyBody(body) {
  if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
  const allowed = ['preview_id', 'backup_db'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  if (!isValidPreviewId(body.preview_id)) {
    throw validationError('preview_id 형식이 올바르지 않습니다.', { field: 'preview_id' });
  }
  if (body.backup_db !== undefined && typeof body.backup_db !== 'boolean') {
    throw validationError('backup_db 는 boolean 이어야 합니다.', { field: 'backup_db' });
  }
  return { previewId: body.preview_id, backupDb: body.backup_db === true };
}

const AI_SCOPES = ['untranslated', 'changed'];

function validateAiJobBody(body) {
  if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
  const allowed = ['types', 'scope', 'limit', 'model', 'all', 'file_kinds', 'lang'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  // types 생략 시 기존과 동일하게 제목·태그·시리즈만(파일명은 명시적으로 요청할 때만)
  let types = [...TRANSLATION_TYPES];
  if (body.types !== undefined) {
    if (!Array.isArray(body.types) || body.types.length === 0) {
      throw validationError('types 는 titles, tags, series, files 중 하나 이상의 배열이어야 합니다.', {
        field: 'types',
        allowed: AI_TRANSLATION_TYPES,
      });
    }
    for (const t of body.types) {
      if (!AI_TRANSLATION_TYPES.includes(t)) {
        throw validationError(`허용되지 않은 types 값입니다: ${t}`, { field: 'types', allowed: AI_TRANSLATION_TYPES });
      }
    }
    types = [...new Set(body.types)];
  }
  // 파일명 번역 대상 파일 종류(files 유형을 선택했을 때만 사용). 생략 시 지원 5종 전체.
  let fileKinds = [...FILE_TRANSLATION_KINDS];
  if (body.file_kinds !== undefined) {
    if (!Array.isArray(body.file_kinds) || body.file_kinds.length === 0) {
      throw validationError('file_kinds 는 audio, video, subtitle, image, document 중 하나 이상의 배열이어야 합니다.', {
        field: 'file_kinds',
        allowed: FILE_TRANSLATION_KINDS,
      });
    }
    for (const k of body.file_kinds) {
      if (!FILE_TRANSLATION_KINDS.includes(k)) {
        throw validationError(`허용되지 않은 file_kinds 값입니다: ${k}`, { field: 'file_kinds', allowed: FILE_TRANSLATION_KINDS });
      }
    }
    fileKinds = [...new Set(body.file_kinds)];
  }
  let scope = 'untranslated';
  if (body.scope !== undefined) {
    if (!AI_SCOPES.includes(body.scope)) {
      throw validationError("scope 는 'untranslated' 또는 'changed' 여야 합니다.", { field: 'scope', allowed: AI_SCOPES });
    }
    scope = body.scope;
  }
  let limit = AI_LIMITS.DEFAULT_LIMIT_PER_TYPE;
  if (body.limit !== undefined) {
    if (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > AI_LIMITS.MAX_LIMIT_PER_TYPE) {
      throw validationError(`limit 은 1 이상 ${AI_LIMITS.MAX_LIMIT_PER_TYPE} 이하의 정수여야 합니다.`, {
        field: 'limit',
        min: 1,
        max: AI_LIMITS.MAX_LIMIT_PER_TYPE,
      });
    }
    limit = body.limit;
  }
  let model = '';
  if (body.model !== undefined && body.model !== null) {
    if (typeof body.model !== 'string') throw validationError('model 은 문자열 또는 null 이어야 합니다.', { field: 'model' });
    model = body.model.trim();
    if (model.length > 200) throw validationError('model 값이 너무 깁니다.', { field: 'model' });
  }
  if (body.all !== undefined && typeof body.all !== 'boolean') {
    throw validationError('all 은 boolean 이어야 합니다.', { field: 'all' });
  }
  return { types, scope, limit, model, all: body.all === true, fileKinds, lang: normalizeBodyLang(body.lang) };
}

function getMediaFile(db, fileId) {
  const row = db.prepare('SELECT * FROM media_files WHERE id = ?').get(fileId);
  if (!row) throw notFound('파일을 찾을 수 없습니다.');
  return row;
}

export function buildRouter({ db, config, openLocal, pickFolder, restartServer } = {}) {
  const router = new Router();
  const translationsDir = config?.translationsDir || DEFAULT_TRANSLATIONS_DIR;
  const backupDirRoot = config?.backupDir || DEFAULT_BACKUP_DIR;

  // ---------- 작품 ----------
  router.get('/api/v1/works', (ctx) => ({ body: listWorks(db, ctx.query, parseLangParam(ctx.query)) }));

  router.get('/api/v1/works/by-code/:work_code', (ctx) => ({
    body: getWorkDetailByCode(db, ctx.params.work_code, parseLangParam(ctx.query)),
  }));

  router.get('/api/v1/works/:id', (ctx) => {
    const id = parseIntParam(ctx.params, 'id');
    return { body: getWorkDetailById(db, id, parseLangParam(ctx.query)) };
  });

  router.patch('/api/v1/works/:id/state', async (ctx) => {
    const id = parseIntParam(ctx.params, 'id');
    const body = await readJsonBody(ctx.req);
    return { body: updateWorkState(db, id, body, parseLangParam(ctx.query)) };
  });

  router.post('/api/v1/works/:id/tags', async (ctx) => {
    const id = parseIntParam(ctx.params, 'id');
    const body = await readJsonBody(ctx.req);
    if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
    const result = addUserTag(db, id, body);
    return { status: 201, body: result };
  });

  router.delete('/api/v1/works/:id/tags/:tag_id', (ctx) => {
    const id = parseIntParam(ctx.params, 'id');
    const tagId = parseIntParam(ctx.params, 'tag_id');
    removeTagFromWork(db, id, tagId);
    return { status: 204 };
  });

  // 작품 상세의 "파일명 번역": 그 작품의 미번역(원본이 바뀐 것 포함) 파일명만 OpenCode 로 번역해 바로 DB 에 적용한다.
  // AI 번역과 같이 비용이 드는 쓰기 동작이므로 관리자 토큰 설정 시 토큰이 필요하다.
  router.post('/api/v1/works/:id/translate-files', async (ctx) => {
    assertAdminToken(ctx, config);
    const id = parseIntParam(ctx.params, 'id');
    let body = {};
    const len = Number(ctx.req.headers['content-length'] || 0);
    if (len > 0 || ctx.req.headers['transfer-encoding']) {
      body = await readJsonBody(ctx.req);
    }
    if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
    const allowed = ['model', 'lang'];
    for (const k of Object.keys(body)) {
      if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
    }
    if (body.model !== undefined && body.model !== null) {
      if (typeof body.model !== 'string' || body.model.length > 200) {
        throw validationError('model 은 200자 이하의 문자열 또는 null 이어야 합니다.', { field: 'model' });
      }
    }
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const lang = normalizeBodyLang(body.lang);
    const result = await translateWorkFiles(db, { ...config, backupDir: backupDirRoot }, id, { model, lang });
    return { body: result };
  });

  router.post('/api/v1/works/:id/refetch', async (ctx) => {
    assertAdminToken(ctx, config);
    const id = parseIntParam(ctx.params, 'id');
    const work = getWorkRow(db, id);
    if (!work) throw notFound('작품을 찾을 수 없습니다.');
    const result = await fetchWorkMeta(db, work, {
      jobId: null,
      minIntervalMs: config?.dlsiteMinIntervalMs ?? 1200,
      ...(config?.dlsiteEndpoint ? { endpoint: config.dlsiteEndpoint } : {}),
      ...(config?.assetsDir ? { assetsDir: config.assetsDir } : {}),
      ...(config?.assetIntervalMs !== undefined ? { assetIntervalMs: config.assetIntervalMs } : {}),
      ...(config?.assetMaxSamples !== undefined ? { maxSamples: config.assetMaxSamples } : {}),
    });
    const updated = getWorkRow(db, id);
    return {
      body: {
        work_id: id,
        work_code: work.work_code,
        meta_status: updated.meta_status,
        fetch_status: result.status,
        http_status: result.http_status ?? null,
        message: result.message ?? null,
        assets: result.assets ?? null,
      },
    };
  });

  router.post('/api/v1/works/:id/open-local', (ctx) => {
    if (!isLoopbackAddress(ctx.remoteAddress)) throw forbiddenRemote();
    const id = parseIntParam(ctx.params, 'id');
    const work = getWorkRow(db, id);
    if (!work) throw notFound('작품을 찾을 수 없습니다.');
    const root = getStorageRoot(db, work.storage_root_id);
    const realDir = resolveUnderRoot(root, work.rel_path);
    let st;
    try {
      st = fs.statSync(realDir);
    } catch {
      throw notFound('작품 폴더가 디스크에 존재하지 않습니다.');
    }
    if (!st.isDirectory()) throw notFound('작품 폴더가 디스크에 존재하지 않습니다.');

    try {
      if (typeof openLocal === 'function') {
        openLocal(realDir);
      } else if (process.platform === 'win32') {
        const child = spawn('explorer.exe', [realDir], { detached: true, stdio: 'ignore', windowsHide: false });
        child.on('error', () => {});
        child.unref();
      } else if (process.platform === 'darwin') {
        const child = spawn('open', [realDir], { detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
      } else {
        const child = spawn('xdg-open', [realDir], { detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
      }
    } catch {
      throw new AppError(500, 'INTERNAL_ERROR', '폴더를 여는 데 실패했습니다.');
    }
    return { body: { opened: true, work_id: id } };
  });

  // ---------- 폴더 탐색 ----------
  router.get('/api/v1/folders', (ctx) => ({ body: listFolder(db, ctx.query.get('path'), parseLangParam(ctx.query)) }));

  // ---------- 번역 목록 내보내기 (앱 내 UI 용) ----------
  // 파일은 translationsDir 아래에서만 읽고 쓴다. 클라이언트는 경로를 보내지 않는다.
  router.get('/api/v1/translations/stats', (ctx) => ({ body: getTranslationStats(db, parseLangParam(ctx.query)) }));

  router.get('/api/v1/translations/settings', () => ({ body: { token_required: isAdminTokenRequired(config) } }));

  router.get('/api/v1/translations/exports', () => ({ body: { items: listExportBatches(translationsDir) } }));

  router.post('/api/v1/translations/exports', async (ctx) => {
    assertAdminToken(ctx, config);
    let body = {};
    const len = Number(ctx.req.headers['content-length'] || 0);
    if (len > 0 || ctx.req.headers['transfer-encoding']) {
      body = await readJsonBody(ctx.req);
    }
    const opts = validateExportBody(body);
    const result = createExport(db, { translationsRoot: translationsDir, ...opts });
    return { status: result.created ? 201 : 200, body: result };
  });

  router.delete('/api/v1/translations/exports/:batch', (ctx) => {
    assertAdminToken(ctx, config);
    const { batch } = ctx.params;
    if (!isValidExportBatch(batch)) {
      throw validationError('배치 ID 형식이 올바르지 않습니다.', { param: 'batch' });
    }
    const res = deleteExportBatch(translationsDir, batch);
    if (res.error === 'not-found') throw notFound('내보내기 배치를 찾을 수 없습니다.');
    if (res.error === 'delete-failed') {
      throw new AppError(500, 'DELETE_FAILED', `내보내기 배치를 삭제하지 못했습니다.${res.message ? ` (${res.message})` : ''}`);
    }
    return { body: res };
  });

  router.get('/api/v1/translations/exports/:batch/files/:file', (ctx) => {
    const { batch, file } = ctx.params;
    const resolved = resolveExportFile(translationsDir, batch, file);
    if (resolved.error === 'invalid-batch') {
      throw validationError('배치 ID 형식이 올바르지 않습니다.', { param: 'batch' });
    }
    if (resolved.error === 'invalid-file') {
      throw validationError('파일 이름이 올바르지 않습니다.', { param: 'file' });
    }
    if (resolved.error) throw notFound('내보내기 파일을 찾을 수 없습니다.');

    const buf = fs.readFileSync(resolved.path);
    const isManifest = file === 'manifest.json';
    ctx.res.writeHead(200, {
      'Content-Type': isManifest ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${file}"`,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    ctx.res.end(buf);
    return null;
  });

  router.get('/api/v1/translations/exports/:batch/archive', (ctx) => {
    const { batch } = ctx.params;
    if (!isValidExportBatch(batch)) {
      throw validationError('배치 ID 형식이 올바르지 않습니다.', { param: 'batch' });
    }
    const archive = buildExportArchive(translationsDir, batch);
    if (!archive) throw notFound('내보내기 배치를 찾을 수 없습니다.');
    ctx.res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${archive.filename}"`,
      'Content-Length': archive.buffer.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    ctx.res.end(archive.buffer);
    return null;
  });

  // ---------- 번역 가져오기 (앱 내 UI 용) ----------
  // 미리보기: 서버 배치(JSON) 또는 업로드한 .md/.zip(multipart) → plan 을 서버 메모리에 보관하고 요약만 응답.
  // 적용: preview_id 로 보관된 plan 만 실행한다(클라이언트가 적용 내용을 보내지 않는다). DLIB_ADMIN_TOKEN 설정 시 토큰 필요.
  router.post('/api/v1/translations/import/preview', async (ctx) => {
    const contentType = String(ctx.req.headers['content-type'] || '');
    const boundary = getMultipartBoundary(contentType);
    let files;
    let overwrite = false;
    let batch = null;
    let ignored = [];
    let lang = DEFAULT_LANG;

    if (boundary) {
      const raw = await readBodyBuffer(ctx.req, MAX_IMPORT_BODY_BYTES, '업로드 용량이 너무 큽니다. (최대 32MB)');
      let parsed;
      try {
        parsed = parseMultipart(raw, boundary);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw validationError('멀티파트 본문을 해석하지 못했습니다.');
      }
      for (const key of Object.keys(parsed.fields)) {
        if (!['overwrite', 'lang'].includes(key)) {
          throw validationError(`허용되지 않은 필드입니다: ${key}`, { field: key, allowed: ['overwrite', 'lang'] });
        }
      }
      if (parsed.fields.overwrite !== undefined && !['true', 'false', '1', '0', ''].includes(parsed.fields.overwrite)) {
        throw validationError('overwrite 는 true 또는 false 여야 합니다.', { field: 'overwrite' });
      }
      overwrite = parsed.fields.overwrite === 'true' || parsed.fields.overwrite === '1';
      lang = normalizeBodyLang(parsed.fields.lang);
      if (parsed.files.length === 0) throw validationError('업로드된 파일이 없습니다.');
      for (const f of parsed.files) {
        if (f.field !== 'files') throw validationError(`허용되지 않은 파일 필드입니다: ${f.field}`, { field: f.field });
      }
      if (parsed.files.length > IMPORT_MAX_FILES) {
        throw validationError(`업로드한 파일이 너무 많습니다. (최대 ${IMPORT_MAX_FILES}개)`);
      }
      const extracted = extractUploadedImportFiles(
        parsed.files.map((f) => ({
          filename: f.filename,
          data: f.data.length > 0 ? f.data : Buffer.alloc(0),
        })),
      );
      files = extracted.files;
      ignored = extracted.ignored;
    } else {
      const body = await readJsonBody(ctx.req);
      const opts = validateImportPreviewJson(body);
      batch = opts.batch;
      overwrite = opts.overwrite;
      lang = opts.lang;
      const collected = collectBatchImportFiles(translationsDir, batch);
      if (collected.error === 'invalid-batch') {
        throw validationError('배치 ID 형식이 올바르지 않습니다.', { field: 'batch' });
      }
      if (collected.error) throw notFound('내보내기 배치 또는 가져올 MD 파일을 찾을 수 없습니다.');
      files = collected.files;
    }

    const plan = planTranslationImport(db, files, { overwrite, lang });
    const previewId = createImportSession({
      plan,
      meta: { source: batch ? 'batch' : 'upload', batch, overwrite, lang, files: files.length },
    });
    return {
      body: {
        preview_id: previewId,
        expires_in_sec: Math.floor(IMPORT_PREVIEW_TTL_MS / 1000),
        source: batch ? 'batch' : 'upload',
        batch,
        overwrite,
        lang,
        ignored: ignored.slice(0, 50),
        files_count: files.length,
        ...summarizeImportPlan(plan),
      },
    };
  });

  router.post('/api/v1/translations/import/apply', async (ctx) => {
    assertAdminToken(ctx, config);
    const body = await readJsonBody(ctx.req);
    const { previewId, backupDb } = validateImportApplyBody(body);
    const session = getImportSession(previewId);
    if (!session) throw notFound('미리보기가 만료되었거나 찾을 수 없습니다. 다시 미리보기해 주세요.');
    const now = new Date();
    const backupDir = uniqueImportBackupDir(backupDirRoot, now);
    const dbBackupPath = backupDb ? path.join(backupDir, 'library.db') : null;
    const res = applyTranslationImport(db, session.plan, { backupDir, backupDbPath: dbBackupPath, now });
    deleteImportSession(previewId);
    const rel = (p) => (p ? path.relative(backupDirRoot, p).split(path.sep).join('/') : null);
    return {
      body: {
        applied: res.applied,
        ftsRebuilt: res.ftsRebuilt,
        backup_file: rel(res.backupFile),
        db_backup_file: rel(res.dbBackupFile),
        stats: getTranslationStats(db, session.plan.lang || DEFAULT_LANG),
      },
    };
  });

  // ---------- AI 번역 (OpenCode CLI 호출) ----------
  // 모델 목록·상태 조회는 토큰 없이 허용, 작업 시작·중단은 DLIB_ADMIN_TOKEN 설정 시 토큰 필요.
  const aiJobsDir = path.join(translationsDir, 'ai-jobs');
  router.get('/api/v1/translations/ai/status', async (ctx) => {
    const refresh = ['1', 'true'].includes(String(ctx.query.get('refresh') || '').toLowerCase());
    const info = await getOpenCodeInfo(config, { refresh });
    return {
      body: {
        available: info.available,
        reason: info.available ? null : info.reason,
        default_model: info.default_model,
        default_name: info.default_name,
        models: info.models.map((m) => ({ id: m.id, name: m.name })),
      },
    };
  });

  router.get('/api/v1/translations/ai/jobs', () => ({ body: { items: listAiJobs(aiJobsDir).map(jobSummary) } }));

  router.post('/api/v1/translations/ai/jobs', async (ctx) => {
    assertAdminToken(ctx, config);
    const body = await readJsonBody(ctx.req);
    const opts = validateAiJobBody(body);
    const job = await startAiTranslationJob(db, { ...config, translationsDir }, opts);
    return { status: 202, body: { job_id: job.id, job: jobSummary(job) } };
  });

  router.get('/api/v1/translations/ai/jobs/:jobId', (ctx) => {
    const job = getAiJob(ctx.params.jobId, aiJobsDir);
    if (!job) {
      if (!isValidAiJobId(ctx.params.jobId)) throw validationError('작업 ID 형식이 올바르지 않습니다.', { param: 'jobId' });
      throw notFound('AI 번역 작업을 찾을 수 없습니다.');
    }
    return { body: jobSummary(job) };
  });

  router.post('/api/v1/translations/ai/jobs/:jobId/cancel', (ctx) => {
    assertAdminToken(ctx, config);
    if (!isValidAiJobId(ctx.params.jobId)) throw validationError('작업 ID 형식이 올바르지 않습니다.', { param: 'jobId' });
    return { body: jobSummary(cancelAiJob(ctx.params.jobId, aiJobsDir)) };
  });

  // ---------- 패싯 / 통계 / 이어보기 ----------
  router.get('/api/v1/tags', (ctx) => ({ body: listTags(db, ctx.query, parseLangParam(ctx.query)) }));
  router.get('/api/v1/circles', (ctx) => ({ body: listCircles(db, ctx.query) }));
  router.get('/api/v1/people', (ctx) => ({ body: listPeople(db, ctx.query) }));
  router.get('/api/v1/series', (ctx) => ({ body: listSeries(db, ctx.query, parseLangParam(ctx.query)) }));
  router.get('/api/v1/stats', () => ({ body: getStats(db) }));
  router.get('/api/v1/continue', (ctx) => ({ body: listContinue(db, ctx.query, parseLangParam(ctx.query)) }));

  // ---------- 자산 서빙 ----------
  router.get('/api/v1/assets/:asset_id', (ctx) => {
    const assetId = parsePositiveId(ctx.params.asset_id, 'asset_id');
    const asset = db.prepare('SELECT * FROM work_assets WHERE id = ?').get(assetId);
    if (!asset) throw notFound('자산을 찾을 수 없습니다.');
    const root = getStorageRoot(db, asset.storage_root_id);
    const realPath = resolveUnderRoot(root, asset.rel_path);
    const st = ensureFileExists(realPath);

    const etag = `"a${asset.id}-${st.size}-${Math.floor(st.mtimeMs)}"`;
    const headers = {
      'Cache-Control': 'public, max-age=86400',
      ETag: etag,
      'Accept-Ranges': 'bytes',
      ...(asset.width ? { 'X-Image-Width': String(asset.width) } : {}),
      ...(asset.height ? { 'X-Image-Height': String(asset.height) } : {}),
    };
    if (etagMatches(ctx.req, etag)) {
      ctx.res.writeHead(304, headers);
      ctx.res.end();
      return null;
    }
    const mime = asset.mime_type || classifyExt(path.extname(realPath)).mime_type;
    headers['Content-Type'] = mime;
    headers['Content-Length'] = st.size;

    const range = parseRangeHeader(ctx.req.headers.range, st.size);
    if (range === 'unsatisfiable') throw rangeNotSatisfiable(st.size);

    if (range) {
      ctx.res.writeHead(206, {
        ...headers,
        'Content-Length': range.end - range.start + 1,
        'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`,
      });
      if (ctx.req.method === 'HEAD') {
        ctx.res.end();
        return null;
      }
      pipeFile(ctx.res, realPath, { start: range.start, end: range.end });
      return null;
    }
    ctx.res.writeHead(200, headers);
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    pipeFile(ctx.res, realPath);
    return null;
  });

  // ---------- 미디어 스트리밍 (Range) ----------
  router.get('/api/v1/files/:file_id/stream', (ctx) => {
    const fileId = parseIntParam(ctx.params, 'file_id');
    const row = getMediaFile(db, fileId);
    const realPath = resolveMediaFile(db, row);
    const st = ensureFileExists(realPath);
    const size = st.size;

    const headers = {
      'Content-Type': row.mime_type || classifyExt(row.ext).mime_type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'Last-Modified': new Date(st.mtimeMs).toUTCString(),
    };

    const range = parseRangeHeader(ctx.req.headers.range, size);
    if (range === 'unsatisfiable') throw rangeNotSatisfiable(size);

    if (range) {
      const length = range.end - range.start + 1;
      ctx.res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': length,
      });
      if (ctx.req.method === 'HEAD') {
        ctx.res.end();
        return null;
      }
      pipeFile(ctx.res, realPath, { start: range.start, end: range.end });
      return null;
    }
    ctx.res.writeHead(200, { ...headers, 'Content-Length': size });
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    pipeFile(ctx.res, realPath);
    return null;
  });

  // ---------- 자막 WebVTT 변환 ----------
  router.get('/api/v1/files/:file_id/subtitle', (ctx) => {
    const fileId = parseIntParam(ctx.params, 'file_id');
    const row = getMediaFile(db, fileId);
    if (row.media_kind !== 'subtitle') {
      throw validationError('자막 파일이 아닙니다.', { file_id: fileId, media_kind: row.media_kind });
    }
    const format = (ctx.query.get('format') || 'vtt').toLowerCase();
    if (format !== 'vtt') {
      throw validationError('format 은 vtt 만 지원합니다.', { param: 'format', allowed: ['vtt'] });
    }
    const realPath = resolveMediaFile(db, row);
    const st = ensureFileExists(realPath);
    if (st.size > 20 * 1024 * 1024) throw validationError('자막 파일이 너무 큽니다.');

    const buffer = fs.readFileSync(realPath);
    const vtt = convertSubtitleToVtt(buffer, row.ext || path.extname(row.file_name));
    if (vtt === null) {
      throw validationError('지원하지 않는 자막 형식입니다.', { ext: row.ext });
    }
    const payload = Buffer.from(vtt, 'utf8');
    ctx.res.writeHead(200, {
      'Content-Type': 'text/vtt; charset=utf-8',
      'Content-Length': payload.length,
      'Cache-Control': 'no-cache',
    });
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    ctx.res.end(payload);
    return null;
  });

  // ---------- 원본 다운로드 ----------
  router.get('/api/v1/files/:file_id/download', (ctx) => {
    const fileId = parseIntParam(ctx.params, 'file_id');
    const row = getMediaFile(db, fileId);
    const realPath = resolveMediaFile(db, row);
    const st = ensureFileExists(realPath);

    const encoded = encodeURIComponent(row.file_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const headers = {
      'Content-Type': row.mime_type || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${asciiFallbackName(row.file_name)}"; filename*=UTF-8''${encoded}`,
      'Content-Length': st.size,
      'Accept-Ranges': 'bytes',
    };
    const range = parseRangeHeader(ctx.req.headers.range, st.size);
    if (range === 'unsatisfiable') throw rangeNotSatisfiable(st.size);
    if (range) {
      ctx.res.writeHead(206, {
        ...headers,
        'Content-Length': range.end - range.start + 1,
        'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`,
      });
      if (ctx.req.method === 'HEAD') {
        ctx.res.end();
        return null;
      }
      pipeFile(ctx.res, realPath, { start: range.start, end: range.end });
      return null;
    }
    ctx.res.writeHead(200, headers);
    if (ctx.req.method === 'HEAD') {
      ctx.res.end();
      return null;
    }
    pipeFile(ctx.res, realPath);
    return null;
  });

  // ---------- 진행률 ----------
  router.put('/api/v1/files/:file_id/progress', async (ctx) => {
    const fileId = parseIntParam(ctx.params, 'file_id');
    const body = await readJsonBody(ctx.req);
    const values = validateProgressBody(body);
    const file = getMediaFile(db, fileId);

    const saved = tx(db, () => {
      const now = nowIso();
      db.prepare(
        `INSERT INTO media_progress (media_file_id, position_sec, page_index, page_total, is_completed, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(media_file_id) DO UPDATE SET
           position_sec = excluded.position_sec,
           page_index = excluded.page_index,
           page_total = excluded.page_total,
           is_completed = excluded.is_completed,
           updated_at = excluded.updated_at`,
      ).run(fileId, values.position_sec, values.page_index, values.page_total, values.is_completed, now);

      db.prepare(
        `INSERT INTO work_user_state (work_id, status, last_opened_at, updated_at)
         VALUES (?, 'unseen', ?, ?)
         ON CONFLICT(work_id) DO UPDATE SET
           last_opened_at = excluded.last_opened_at,
           updated_at = excluded.updated_at`,
      ).run(file.work_id, now, now);

      return db.prepare('SELECT * FROM media_progress WHERE media_file_id = ?').get(fileId);
    });

    return {
      body: {
        file_id: fileId,
        work_id: file.work_id,
        progress: {
          position_sec: saved.position_sec,
          page_index: saved.page_index,
          page_total: saved.page_total ?? null,
          is_completed: saved.is_completed === 1,
          updated_at: saved.updated_at,
        },
      },
    };
  });

  // ---------- 관리 ----------
  // 서버 설정(포트): 조회는 토큰 없이, 변경은 DLIB_ADMIN_TOKEN 설정 시 토큰 필요.
  // 포트를 바꾸면 config.json 에 저장하고, 주입된 restartServer 로 서버를 새 포트에서 재기동한다.
  router.get('/api/v1/admin/server-settings', () => ({
    body: {
      ...describeServerSettings(config),
      restart_supported: typeof restartServer === 'function',
    },
  }));

  router.post('/api/v1/admin/server-settings/port', async (ctx) => {
    assertAdminToken(ctx, config);
    const body = await readJsonBody(ctx.req);
    if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
    const allowed = ['port'];
    for (const k of Object.keys(body)) {
      if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
    }
    const newPort = parsePortNumber(body.port);
    const current = describeServerSettings(config);
    const configPath = typeof config?.configPath === 'string' ? config.configPath : '';
    if (!configPath) {
      throw new AppError(400, 'PORT_UNSUPPORTED', '이 실행 방식에서는 설정 파일(config.json)에 포트를 저장할 수 없습니다.');
    }
    const currentPort = current.port;
    if (currentPort !== null && newPort === currentPort) {
      return {
        body: { changed: false, port: newPort, old_port: currentPort, restart_scheduled: false, restart_required: false },
      };
    }
    // 진행 중인 스캔·AI 번역 작업이 있으면 재시작으로 끊기지 않도록 변경을 거부한다.
    const runningScanJobs = db
      .prepare("SELECT COUNT(*) AS c FROM scan_jobs WHERE status IN ('queued', 'running')")
      .get().c;
    const runningAiJobs = listAiJobs(path.join(translationsDir, 'ai-jobs')).filter(
      (j) => j.status === 'running' || j.status === 'queued',
    ).length;
    if (runningScanJobs > 0 || runningAiJobs > 0) {
      const what = runningScanJobs > 0 ? '스캔 작업' : 'AI 번역 작업';
      throw new AppError(
        409,
        'JOBS_RUNNING',
        `진행 중인 ${what}이(가) 있어 포트를 변경할 수 없습니다. 작업이 끝나거나 중단된 뒤 다시 시도하세요.`,
        { running_scan_jobs: runningScanJobs, running_ai_jobs: runningAiJobs },
      );
    }
    const host = typeof config?.host === 'string' && config.host ? config.host : '0.0.0.0';
    let available = false;
    try {
      available = await checkPortAvailable(newPort, host);
    } catch (err) {
      throw new AppError(400, 'PORT_UNAVAILABLE', `포트 ${newPort} 을(를) 확인하지 못했습니다: ${err.message}`, {
        field: 'port',
      });
    }
    if (!available) {
      throw conflict(`포트 ${newPort} 을(를) 사용할 수 없습니다. 다른 프로그램이 사용 중이거나 사용할 수 없는 포트입니다.`, {
        field: 'port',
        port: newPort,
      });
    }
    writeConfigPort(configPath, newPort);
    let restartScheduled = false;
    if (typeof restartServer === 'function') {
      try {
        restartScheduled = restartServer({ oldPort: currentPort, newPort, configPath }) !== false;
      } catch (err) {
        console.error(`[server-settings] 재시작 예약 실패: ${err.message}`);
      }
    }
    return {
      body: {
        changed: true,
        port: newPort,
        old_port: currentPort,
        restart_scheduled: restartScheduled,
        restart_required: !restartScheduled,
        ...(restartScheduled
          ? {}
          : { message: '설정 파일에 저장했습니다. 서버를 수동으로 재시작하면 새 포트로 동작합니다.' }),
      },
    };
  });

  // 쓰기(스캔 시작·메타 재수집)는 DLIB_ADMIN_TOKEN 설정 시 토큰을 요구하고, 조회(작업·로그)는 토큰 없이 허용한다.
  router.get('/api/v1/admin/jobs', (ctx) => {
    const limit = parseOptionalInt(ctx.query, 'limit', { min: 1, max: 50 }) ?? 10;
    const items = db
      .prepare(
        `SELECT id, job_type, status, total_count, processed_count, error_count, started_at, finished_at, created_at
           FROM scan_jobs
          ORDER BY id DESC
          LIMIT ?`,
      )
      .all(limit);
    return { body: { items } };
  });

  // 저장소(스캔) 폴더 관리: 목록 조회는 토큰 없이, 추가·활성 토글은 DLIB_ADMIN_TOKEN 설정 시 토큰 필요.
  // 자산 캐시 폴더(DLIB_ASSETS_DIR)는 작품 라이브러리가 아니므로 스캔 폴더 목록·추가·토글에서 제외한다.
  const rootExclude = config?.assetsDir ? { excludePaths: [config.assetsDir] } : {};
  router.get('/api/v1/admin/roots', () => ({ body: { items: listStorageRoots(db, rootExclude) } }));

  router.post('/api/v1/admin/roots', async (ctx) => {
    assertAdminToken(ctx, config);
    const body = await readJsonBody(ctx.req);
    return { status: 201, body: { root: addStorageRoot(db, body, rootExclude) } };
  });

  router.patch('/api/v1/admin/roots/:root_id', async (ctx) => {
    assertAdminToken(ctx, config);
    const rootId = parseIntParam(ctx.params, 'root_id');
    const body = await readJsonBody(ctx.req);
    return { body: { root: updateStorageRoot(db, rootId, body, rootExclude) } };
  });

  router.delete('/api/v1/admin/roots/:root_id', (ctx) => {
    assertAdminToken(ctx, config);
    const rootId = parseIntParam(ctx.params, 'root_id');
    // force=true 이면 연결된 작품까지 함께 삭제(작품이 있으면 force 없이는 409 확인 요구)
    const forceParam = String(ctx.query.get('force') || '').toLowerCase();
    if (!['', '1', '0', 'true', 'false'].includes(forceParam)) {
      throw validationError('force 는 true 또는 false 여야 합니다.', { field: 'force' });
    }
    const force = forceParam === '1' || forceParam === 'true';
    return { body: deleteStorageRoot(db, rootId, { ...rootExclude, force }) };
  });

  // 스캔 폴더 선택: 서버 PC 화면에 Windows 기본 폴더 선택 창을 띄우고 선택 경로를 반환한다.
  // (관리자 토큰 필요, 동시에 하나만 열림, 기본 10분 타임아웃)
  let folderPickerBusy = false;
  router.post('/api/v1/admin/fs/pick', async (ctx) => {
    assertAdminToken(ctx, config);
    if (folderPickerBusy) throw conflict('이미 폴더 선택 창이 열려 있습니다. 서버 PC 화면의 창에서 선택을 마쳐 주세요.');
    const body = await readJsonBody(ctx.req);
    if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
    const allowed = ['title'];
    for (const k of Object.keys(body)) {
      if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
    }
    if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 100)) {
      throw validationError('title 은 100자 이하의 문자열이어야 합니다.', { field: 'title' });
    }
    if (typeof pickFolder !== 'function' && process.platform !== 'win32') {
      throw new AppError(400, 'PICKER_UNSUPPORTED', '폴더 선택 창은 Windows 에서만 사용할 수 있습니다.');
    }
    folderPickerBusy = true;
    try {
      const picker = typeof pickFolder === 'function' ? pickFolder : pickFolderOnServer;
      const picked = await picker({
        ...(body.title ? { title: body.title } : {}),
      });
      if (!picked || !picked.selected || !picked.path) return { body: { selected: false, path: null } };
      const resolved = path.resolve(String(picked.path));
      let st;
      try {
        st = fs.statSync(resolved);
      } catch {
        throw validationError(`선택한 폴더가 존재하지 않습니다: ${resolved}`, { field: 'path' });
      }
      if (!st.isDirectory()) throw validationError(`선택한 경로가 폴더가 아닙니다: ${resolved}`, { field: 'path' });
      return { body: { selected: true, path: resolved } };
    } finally {
      folderPickerBusy = false;
    }
  });

  router.post('/api/v1/admin/scan', async (ctx) => {
    assertAdminToken(ctx, config);
    let body = {};
    const len = Number(ctx.req.headers['content-length'] || 0);
    if (len > 0 || ctx.req.headers['transfer-encoding']) {
      body = await readJsonBody(ctx.req);
    }
    if (!isPlainObject(body)) throw validationError('요청 본문은 JSON 객체여야 합니다.');
    const allowed = ['root_id', 'fetch_meta', 'only_new', 'meta_only'];
    for (const k of Object.keys(body)) {
      if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
    }
    let rootId = null;
    if (body.root_id !== undefined && body.root_id !== null) {
      if (!Number.isInteger(body.root_id) || body.root_id < 1) {
        throw validationError('root_id 는 양의 정수여야 합니다.', { field: 'root_id' });
      }
      const root = db.prepare('SELECT id FROM storage_roots WHERE id = ?').get(body.root_id);
      if (!root) throw notFound('저장소 루트를 찾을 수 없습니다.');
      rootId = body.root_id;
    }
    if (body.fetch_meta !== undefined && typeof body.fetch_meta !== 'boolean') {
      throw validationError('fetch_meta 는 boolean 이어야 합니다.', { field: 'fetch_meta' });
    }
    if (body.only_new !== undefined && typeof body.only_new !== 'boolean') {
      throw validationError('only_new 는 boolean 이어야 합니다.', { field: 'only_new' });
    }
    if (body.meta_only !== undefined && typeof body.meta_only !== 'boolean') {
      throw validationError('meta_only 는 boolean 이어야 합니다.', { field: 'meta_only' });
    }
    const onlyNew = body.only_new === true;
    const metaOnly = body.meta_only === true;
    if (metaOnly && body.fetch_meta === false) {
      throw validationError('meta_only 는 fetch_meta:false 와 함께 사용할 수 없습니다.', { field: 'meta_only' });
    }
    if (metaOnly && onlyNew) {
      throw validationError('meta_only 와 only_new 는 함께 사용할 수 없습니다.', { field: 'meta_only' });
    }
    // 동일 유형 작업이 이미 실행 중이면 conflict() 가 던져진다
    const jobId = startScanJob(db, {
      rootId,
      fetchMeta: metaOnly ? true : body.fetch_meta !== false,
      onlyNew,
      metaOnly,
      minIntervalMs: config?.dlsiteMinIntervalMs ?? 1200,
      ...(config?.dlsiteEndpoint ? { endpoint: config.dlsiteEndpoint } : {}),
      ...(config?.assetsDir ? { assetsDir: config.assetsDir } : {}),
      ...(config?.assetIntervalMs !== undefined ? { assetIntervalMs: config.assetIntervalMs } : {}),
      ...(config?.assetMaxSamples !== undefined ? { maxSamples: config.assetMaxSamples } : {}),
    });
    return { status: 202, body: { job_id: jobId } };
  });

  router.get('/api/v1/admin/jobs/:job_id', (ctx) => {
    const jobId = parseIntParam(ctx.params, 'job_id');
    const job = getJob(db, jobId);
    return {
      body: {
        id: job.id,
        job_type: job.job_type,
        status: job.status,
        total_count: job.total_count,
        processed_count: job.processed_count,
        error_count: job.error_count,
        started_at: job.started_at ?? null,
        finished_at: job.finished_at ?? null,
        created_at: job.created_at,
      },
    };
  });

  // 스캔 작업 중단: 실행 중이면 현재 작품을 마친 뒤 cancelled 로 끝나고, 이미 끝난 작업은 409.
  router.post('/api/v1/admin/jobs/:job_id/cancel', (ctx) => {
    assertAdminToken(ctx, config);
    const jobId = parseIntParam(ctx.params, 'job_id');
    return { status: 202, body: cancelScanJob(db, jobId) };
  });

  router.get('/api/v1/admin/fetch-logs', (ctx) => {
    const statuses = parseListParam(ctx.query, 'status');
    for (const s of statuses) {
      if (!LOG_STATUSES.includes(s)) {
        throw validationError(`허용되지 않은 status 값입니다: ${s}`, { param: 'status', allowed: LOG_STATUSES });
      }
    }
    const effective = statuses.length ? statuses : DEFAULT_FAILURE_STATUSES;
    const limit = parseOptionalInt(ctx.query, 'limit', { min: 1, max: 200 }) ?? 50;
    const offset = parseOptionalInt(ctx.query, 'offset', { min: 0 }) ?? 0;
    const conditions = [`status IN (${effective.map(() => '?').join(', ')})`];
    const params = [...effective];

    const workCode = (ctx.query.get('work_code') || '').trim();
    if (workCode) {
      conditions.push('work_code = ?');
      params.push(workCode.toUpperCase());
    }
    const jobId = parseOptionalInt(ctx.query, 'job_id', { min: 1 });
    if (jobId !== null) {
      conditions.push('job_id = ?');
      params.push(jobId);
    }
    const where = `WHERE ${conditions.join(' AND ')}`;
    const items = db
      .prepare(
        `SELECT id, job_id, work_id, work_code, stage, status, http_status, message, created_at
           FROM fetch_logs ${where}
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) AS c FROM fetch_logs ${where}`).get(...params).c;
    return { body: { items, total, limit, offset } };
  });

  return router;
}

export function createApp({ db, config = {}, openLocal, pickFolder, restartServer } = {}) {
  if (!db) throw new Error('createApp requires db');
  const router = buildRouter({ db, config, openLocal, pickFolder, restartServer });
  const webDistDir = config.webDistDir === undefined ? DEFAULT_WEB_DIST : config.webDistDir;
  const handler = (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      let pathname = null;
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch {
        // handleRequest 가 400 JSON 으로 응답
      }
      if (pathname && pathname !== '/api' && !pathname.startsWith('/api/')) {
        if (serveStatic(req, res, { pathname, method, webDistDir })) return;
      }
    }
    return handleRequest(router, req, res, { db, config });
  };
  return { router, config, handler };
}
