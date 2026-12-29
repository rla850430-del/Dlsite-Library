// OpenCode CLI(API) 를 이용한 AI 번역 초안 생성 → 검증 → 즉시 DB 반영(백업 자동).
// - OpenCode 연결은 `opencode api ...` CLI 호출을 사용한다(백그라운드 서비스의 인증을 CLI 가 처리).
// - 클라이언트는 모델·유형·범위·건수만 보내고, 번역 대상·프롬프트·검증·적용은 모두 서버가 결정한다.
// - 한 번에 하나의 작업만 실행하며, 진행 상황은 메모리에 보관한다(서버 재시작 시 소멸).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { AppError, validationError, notFound, conflict } from '../errors.js';
import {
  TRANSLATION_TYPES,
  applyTranslationImport,
  isPlaceholderTranslation,
  planTranslationImport,
  uniqueImportBackupDir,
} from './translations.js';
import {
  DEFAULT_FILE_TRANSLATION_KINDS,
  applyFileTranslationBatch,
  selectFileTargets,
  validateFileNameTranslation,
} from './file-translations.js';
import { DEFAULT_LANG, LANG_LABELS } from '../lang.js';

// AI 번역 대상 유형: 제목·태그·시리즈 + 파일명(내보내기/가져오기 대상이 아닌 AI 전용)
export const AI_TRANSLATION_TYPES = [...TRANSLATION_TYPES, 'files'];

const TYPE_LABELS = { titles: '작품 제목', tags: '태그명', series: '시리즈명', files: '파일명' };
const TYPE_HINTS = {
  titles:
    '작품 제목(성인 DLsite 작품의 제목). 자연스러운 한국어 제목으로 옮기고, 고유명사·시리즈명·따옴표·기호는 유지하세요.',
  tags: '태그명. 짧은 한국어 명사구로 옮기세요(2~12자 권장). ASMR, BSS, OL, SF, SM, VTuber 같은 라틴 문자 고유명사·약어는 그대로 두세요.',
  series: '시리즈명. 자연스러운 한국어 시리즈명으로 옮기고, 고유명사는 유지하세요.',
  files:
    '파일명(확장자 포함)의 화면 표시용 한국어 이름. 확장자(.mp3, .jpg 등)는 원문 그대로 끝에 유지하고, 앞의 트랙 번호·접두사(z09_00_, 01_, [RJ...] 같은 숫자·영문 패턴)는 그대로 둔 채 일본어 부분만 자연스러운 한국어로 옮기세요. 표시 전용이라 !, ?, :, / 같은 문장부호도 자연스럽게 사용해도 됩니다.',
};

const DEFAULT_LIMIT_PER_TYPE = 20;
const MAX_LIMIT_PER_TYPE = 1000;
const DEFAULT_BATCH_SIZE = 20;
const MAX_BATCH_SIZE = 25;
const MAX_TRANSLATION_LENGTH = 300;
const CLI_TIMEOUT_MS = 120000;
const MODEL_INFO_TIMEOUT_MS = 20000;
const MODELS_TTL_MS = 60 * 1000;
const MAX_CLI_OUTPUT = 16 * 1024 * 1024;
const JOB_ID_RE = /^ai-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/;
const MAX_JOBS_KEPT = 10;
const MAX_JOB_FILES_KEPT = 20;
const MAX_ITEMS_LISTED = 100;

// ---------- OpenCode CLI ----------

// DLIB_OPENCODE_BIN 이 있으면 그 값(명령 이름 또는 절대 경로), 없으면 이 PC 의 OpenCode 데스크톱 CLI → PATH 순.
export function resolveOpenCodeBin(config) {
  const configured = typeof config?.opencodeBin === 'string' ? config.opencodeBin.trim() : '';
  if (configured) return configured;
  if (process.platform === 'win32' && process.env.APPDATA) {
    const base = path.join(process.env.APPDATA, 'rune-opencode.stable', 'cli');
    try {
      const dirs = fs
        .readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const d of dirs) {
        const exe = path.join(base, d, 'opencode-cli.exe');
        if (fs.existsSync(exe)) return exe;
      }
    } catch {
      // 없으면 PATH 의 opencode 사용
    }
  }
  return 'opencode';
}

// 테스트/래퍼를 위해 .js/.mjs/.cjs 파일을 지정하면 node 로 실행한다.
// Windows 의 .cmd/.bat 은 shell 없이 실행할 수 없어 cmd.exe 로 실행한다.
// 인자에는 짧은 플래그·경로·검증된 모델명만 들어가며(프롬프트는 stdin) 메타문자를 검증/인용한다.
function spawnSpec(bin, args) {
  if (/\.(?:mjs|cjs|js)$/i.test(bin)) return { command: process.execPath, args: [bin, ...args], verbatim: false };
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    if (args.some((a) => /["\r\n%!^]/.test(String(a)))) throw new Error('CLI 인자에 허용되지 않은 문자가 있습니다.');
    const quote = (s) => (/[\s&|<>()]/.test(s) ? `"${s}"` : s);
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${[quote(bin), ...args.map(quote)].join(' ')}"`],
      verbatim: true,
    };
  }
  return { command: bin, args, verbatim: false };
}

function runCli(bin, args, { timeoutMs = 30000, signal, input, cwd, label = 'OpenCode' } = {}) {
  return new Promise((resolve, reject) => {
    let spec;
    try {
      spec = spawnSpec(bin, args);
    } catch (err) {
      reject(err);
      return;
    }
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        windowsHide: true,
        cwd,
        stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        signal,
        ...(spec.verbatim ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      reject(err);
      return;
    }
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(String(input));
    }
    const out = [];
    const errOut = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;
    let timedOut = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    child.stdout.on('data', (c) => {
      outLen += c.length;
      if (outLen <= MAX_CLI_OUTPUT) out.push(c);
    });
    child.stderr.on('data', (c) => {
      errLen += c.length;
      if (errLen <= MAX_CLI_OUTPUT) errOut.push(c);
    });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code, sig) => {
      if (timedOut) {
        const e = new Error(`${label} CLI 응답 시간 초과 (${Math.round(timeoutMs / 1000)}초)`);
        e.code = 'TIMEOUT';
        finish(reject, e);
        return;
      }
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(errOut).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        // JSON 이 아닌 출력(도움말·오류 등)
      }
      finish(resolve, { ok: code === 0, code, signal: sig, stdout, stderr, json });
    });
  });
}

async function runOpenCodeApi(bin, method, apiPath, data, opts = {}) {
  const args = ['api', String(method).toLowerCase(), apiPath];
  if (data !== undefined) args.push('--data', JSON.stringify(data));
  return runCli(bin, args, opts);
}

function firstLine(s) {
  return String(s || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '') || '';
}

function describeCliResult(res) {
  const j = res.json;
  if (j && typeof j === 'object') {
    const tag = typeof j._tag === 'string' ? j._tag : '';
    const msg = typeof j.message === 'string' ? j.message : typeof j.error === 'string' ? j.error : '';
    if (msg) return tag ? `${tag}: ${msg}` : msg;
    if (tag) return tag;
  }
  const err = firstLine(res.stderr);
  if (err) return err;
  const out = firstLine(res.stdout);
  if (out) return out;
  return `OpenCode CLI 오류 (exit ${res.code}${res.signal ? `, signal ${res.signal}` : ''})`;
}

function friendlyCliError(err, bin) {
  if (err && err.name === 'AbortError') return '작업이 중단되었습니다.';
  if (err && err.code === 'ENOENT') {
    return `OpenCode CLI 를 찾을 수 없습니다(${bin}). DLIB_OPENCODE_BIN 환경변수로 실행 파일 경로를 지정하거나 PATH 에 opencode 를 추가하세요.`;
  }
  return (err && err.message) || 'OpenCode CLI 호출에 실패했습니다.';
}

const infoCache = { at: 0, key: '', data: null };

// 모델 목록·기본 모델 조회(60초 캐시). 반환: { available, reason, bin, models:[{id,providerID,modelID,name}], default_model, default_name, default_ref }
export async function getOpenCodeInfo(config, { refresh = false } = {}) {
  const bin = resolveOpenCodeBin(config);
  if (!refresh && infoCache.data && infoCache.key === bin && Date.now() - infoCache.at < MODELS_TTL_MS) {
    return infoCache.data;
  }
  let data;
  try {
    const [modelsRes, defaultRes] = await Promise.all([
      runOpenCodeApi(bin, 'get', '/api/model', undefined, { timeoutMs: MODEL_INFO_TIMEOUT_MS }),
      runOpenCodeApi(bin, 'get', '/api/model/default', undefined, { timeoutMs: MODEL_INFO_TIMEOUT_MS }).catch(() => null),
    ]);
    if (!modelsRes.ok) {
      const e = new Error(describeCliResult(modelsRes));
      e.code = 'CLI_FAILED';
      throw e;
    }
    const list = Array.isArray(modelsRes.json?.data) ? modelsRes.json.data : [];
    const models = [];
    const seen = new Set();
    for (const m of list) {
      if (!m || typeof m.providerID !== 'string' || typeof m.id !== 'string') continue;
      if (m.enabled === false) continue;
      if (m.type && m.type !== 'chat') continue;
      const id = `${m.providerID}/${m.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      models.push({
        id,
        providerID: m.providerID,
        modelID: m.id,
        name: typeof m.name === 'string' && m.name ? m.name : m.id,
      });
    }
    let defaultModel = null;
    let defaultName = null;
    let defaultRef = null;
    const dm = defaultRes && defaultRes.ok ? defaultRes.json?.data : null;
    if (dm && typeof dm.providerID === 'string' && typeof dm.id === 'string') {
      defaultModel = `${dm.providerID}/${dm.id}`;
      defaultName = typeof dm.name === 'string' && dm.name ? dm.name : dm.id;
      defaultRef = { providerID: dm.providerID, id: dm.id };
      if (!seen.has(defaultModel)) {
        models.unshift({ id: defaultModel, providerID: dm.providerID, modelID: dm.id, name: defaultName });
      }
    }
    data = { available: true, reason: null, bin, models, default_model: defaultModel, default_name: defaultName, default_ref: defaultRef };
  } catch (err) {
    data = { available: false, reason: friendlyCliError(err, bin), bin, models: [], default_model: null, default_name: null, default_ref: null };
  }
  infoCache.at = Date.now();
  infoCache.key = bin;
  infoCache.data = data;
  return data;
}

export function clearOpenCodeInfoCache() {
  infoCache.at = 0;
  infoCache.key = '';
  infoCache.data = null;
}

// ---------- 프롬프트·응답 파싱 ----------

export function buildTranslationPrompt(type, items, lang = DEFAULT_LANG) {
  const target = LANG_LABELS[lang] || LANG_LABELS.ko;
  const isJa = lang === 'ja';
  return [
    isJa
      ? '당신은 DLsite 성인작 라이브러리의 일본어 표시명 편집자입니다.'
      : `당신은 DLsite 성인작 라이브러리의 일본어→${target} 번역가입니다.`,
    isJa
      ? `아래 JSON 배열의 각 항목(text)은 ${TYPE_LABELS[type]}입니다. 각각을 자연스러운 일본어 표시명으로 다듬으세요(바꿀 필요가 없으면 원문 그대로).`
      : `아래 JSON 배열의 각 항목(text)은 ${TYPE_LABELS[type]}입니다. 각각을 자연스럽고 간결한 ${target}로 번역하세요.`,
    `유형 안내: ${TYPE_HINTS[type]}`,
    '규칙:',
    '- 원문에 없는 내용을 지어내지 말고, 의미를 왜곡하지 마세요.',
    '- 성인 콘텐츠 표현은 과도하게 순화하지 말고 자연스럽게 옮기세요.',
    ...(isJa ? ['- 모든 결과(ko 값)는 자연스러운 일본어로 작성하세요.'] : [`- 모든 번역(ko 값)은 ${target}로 작성하세요.`]),
    ...(type === 'files'
      ? [
          '- 파일명 규칙: 확장자는 원문 그대로 유지하고, 앞의 번호·접두사(예: z09_00_, 01_, [RJ01234567])는 바꾸지 마세요.',
          '- 파일명은 화면 표시 전용이므로 !, ?, :, /, ~ 같은 문장부호도 자연스럽게 써도 됩니다. 줄바꿈 없이 한 줄, 200자 이하로 쓰세요.',
          '- 일본어가 없거나 번역할 의미가 없으면 원문 파일명을 그대로 넣으세요(원문과 같으면 건너뜀).',
        ]
      : []),
    '- 번역이 필요 없거나 의미를 알 수 없으면 원문을 그대로 넣으세요.',
    `- 출력은 설명·마크다운 코드펜스 없이 JSON 객체 하나만: {"translations":[{"id":<id>,"ko":"<번역문>"}]}`,
    '- 입력의 모든 id 를 빠짐없이 한 번씩, 같은 개수로 반환하세요. 각 ko 는 줄바꿈 없는 한 줄 문자열이어야 합니다.',
    '입력:',
    JSON.stringify(items.map((it) => ({ id: it.id, text: it.text }))),
  ].join('\n');
}

export class AiParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AiParseError';
    this.code = 'PARSE_ERROR';
  }
}

// 모델 응답 텍스트에서 { translations: [{ id, ko }] } 를 뽑아 Map<id, 번역> 로 반환.
export function parseTranslationsText(text) {
  let t = String(text ?? '').trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) throw new AiParseError('AI 응답에서 JSON 객체를 찾지 못했습니다.');
  let obj;
  try {
    obj = JSON.parse(t.slice(start, end + 1));
  } catch {
    throw new AiParseError('AI 응답의 JSON 을 해석하지 못했습니다.');
  }
  const list = Array.isArray(obj?.translations) ? obj.translations : null;
  if (!list) throw new AiParseError('AI 응답에 translations 배열이 없습니다.');
  const map = new Map();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const id = Number(entry.id);
    const raw = entry.ko ?? entry.translation ?? entry.text;
    if (!Number.isInteger(id) || typeof raw !== 'string') continue;
    const ko = raw.replace(/\s+/g, ' ').trim();
    if (ko === '') continue;
    if (!map.has(id)) map.set(id, ko);
  }
  return map;
}

function buildAiMarkdown(type, pairs) {
  const lines = [`<!-- dlib-translation-export v1 | type=${type} | batch=ai | chunk=1/1 | count=${pairs.length} -->`, ''];
  for (const p of pairs) {
    if (type === 'titles') lines.push(`<!-- dlib:titles:${p.id}:${p.code} -->`);
    else lines.push(`<!-- dlib:${type}:${p.id} -->`);
    lines.push('<!-- dlib:ko:start -->', p.ko, '<!-- dlib:ko:end -->', '');
  }
  return `${lines.join('\n')}\n`;
}

// ---------- 대상 선택 ----------

// limit: 숫자(유형당 최대 건수) 또는 null/undefined(전체 — 제한 없음, SQLite LIMIT -1)
function selectTargets(db, { types, scope, limit, fileKinds = DEFAULT_FILE_TRANSLATION_KINDS, lang = DEFAULT_LANG }) {
  const lim = limit === null || limit === undefined ? -1 : limit;
  const groups = [];
  for (const type of TRANSLATION_TYPES) {
    if (!types.includes(type)) continue;
    let rows;
    if (type === 'titles') {
      const cond =
        scope === 'changed'
          ? "(tt.work_id IS NULL OR (tt.source_title <> '' AND tt.source_title <> w.title))"
          : 'tt.work_id IS NULL';
      rows = db
        .prepare(
          `SELECT w.id AS id, w.work_code AS code, w.title AS text
             FROM works w
             LEFT JOIN work_title_translations tt ON tt.work_id = w.id AND tt.lang = ?
            WHERE w.is_missing = 0 AND ${cond}
            ORDER BY w.id
            LIMIT ?`,
        )
        .all(lang, lim);
    } else if (type === 'tags') {
      const cond =
        scope === 'changed'
          ? "(tg.tag_id IS NULL OR (tg.source_name <> '' AND tg.source_name <> t.name))"
          : 'tg.tag_id IS NULL';
      rows = db
        .prepare(
          `SELECT t.id AS id, t.name AS text
             FROM tags t
             LEFT JOIN tag_translations tg ON tg.tag_id = t.id AND tg.lang = ?
            WHERE ${cond}
            ORDER BY t.id
            LIMIT ?`,
        )
        .all(lang, lim);
    } else {
      const cond =
        scope === 'changed'
          ? "(st.series_id IS NULL OR (st.source_name <> '' AND st.source_name <> s.name))"
          : 'st.series_id IS NULL';
      rows = db
        .prepare(
          `SELECT s.id AS id, s.name AS text
             FROM series s
             LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
            WHERE ${cond}
            ORDER BY s.id
            LIMIT ?`,
        )
        .all(lang, lim);
    }
    const items = rows.map((r) => ({
      id: Number(r.id),
      code: type === 'titles' ? String(r.code) : null,
      key: type === 'titles' ? String(r.code) : String(r.text),
      text: String(r.text),
    }));
    if (items.length > 0) groups.push({ type, items });
  }
  if (types.includes('files')) {
    const items = selectFileTargets(db, { scope, limit: lim, kinds: fileKinds, lang });
    if (items.length > 0) groups.push({ type: 'files', items });
  }
  return groups;
}

// ---------- 작업 관리(메모리) ----------

const jobs = new Map(); // id -> job
let activeJobId = null;
let workFileTranslationBusy = false;

function fileStamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function newJobId(now = new Date()) {
  return `ai-${fileStamp(now)}-${crypto.randomBytes(4).toString('hex')}`;
}

export function isValidAiJobId(id) {
  return typeof id === 'string' && JOB_ID_RE.test(id);
}

export function jobSummary(job) {
  return {
    id: job.id,
    status: job.status,
    model: job.model,
    model_source: job.model_source,
    types: [...job.types],
    scope: job.scope,
    limit: job.limit,
    all: job.all === true,
    lang: job.lang || DEFAULT_LANG,
    file_kinds: Array.isArray(job.file_kinds) ? [...job.file_kinds] : null,
    total_items: job.total_items,
    done_items: job.done_items,
    applied: job.applied,
    skipped: job.skipped,
    failed: job.failed,
    fts_rebuilt: job.fts_rebuilt,
    batches_total: job.batches_total,
    batches_done: job.batches_done,
    applied_items: job.applied_items,
    skipped_items: job.skipped_items,
    failed_items: job.failed_items,
    skipped_by_reason: { ...(job.skipped_by_reason || {}) },
    failed_by_reason: { ...(job.failed_by_reason || {}) },
    errors: job.errors,
    backup_dir: job.backup_dir,
    backup_files: [...job.backup_files],
    created_at: job.created_at,
    finished_at: job.finished_at,
    error: job.error,
    cancel_requested: job.cancel_requested,
  };
}

// ---------- 작업 결과 파일 보관(서버 재시작 후에도 사유·결과 조회 가능) ----------
// translationsDir/ai-jobs/<jobId>.json — 최신 20개만 유지, 키·프롬프트 등 민감/대용량 정보는 저장하지 않는다(summary 만).

function readStoredJobFile(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || !isValidAiJobId(s.id)) return null;
    if (s.status === 'running' || s.status === 'queued') {
      // 서버가 재시작되어 실제로는 중단된 작업
      s.status = 'failed';
      s.error = s.error || '서버가 재시작되어 작업이 중단되었습니다.';
      s.cancel_requested = s.cancel_requested === true;
    }
    s.from_disk = true;
    return s;
  } catch {
    return null;
  }
}

function persistJob(job) {
  const dir = job.jobsDir;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${job.id}.json`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(jobSummary(job), null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, target);
    // 오래된 파일 정리(최신 MAX_JOB_FILES_KEPT 개 유지 — 파일명이 생성 시각 순)
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^ai-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}\.json$/.test(f))
      .sort();
    while (files.length > MAX_JOB_FILES_KEPT) {
      const victim = files.shift();
      try {
        fs.unlinkSync(path.join(dir, victim));
      } catch {
        // ignore
      }
    }
  } catch {
    // 파일 저장 실패는 작업 진행을 막지 않는다
  }
}

function storedJobFiles(jobsDir) {
  if (!jobsDir) return [];
  let names;
  try {
    names = fs.readdirSync(jobsDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = /^(ai-[0-9]{8}-[0-9]{6}-[0-9a-f]{8})\.json$/.exec(name);
    if (!m) continue;
    const s = readStoredJobFile(path.join(jobsDir, name));
    if (s) out.push(s);
  }
  return out;
}

export function getAiJob(id, jobsDir = null) {
  if (!isValidAiJobId(id)) return null;
  const mem = jobs.get(id);
  if (mem) return mem;
  if (!jobsDir) return null;
  return readStoredJobFile(path.join(jobsDir, `${id}.json`));
}

export function listAiJobs(jobsDir = null) {
  const byId = new Map();
  for (const s of storedJobFiles(jobsDir)) byId.set(s.id, s);
  for (const j of jobs.values()) byId.set(j.id, jobSummary(j)); // 메모리(실행 중/최근) 우선
  return [...byId.values()].sort(
    (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || String(b.id).localeCompare(String(a.id)),
  );
}

function pruneJobs() {
  const finished = [...jobs.values()].filter((j) => j.status !== 'running').sort((a, b) => String(a.finished_at || '').localeCompare(String(b.finished_at || '')));
  while (jobs.size > MAX_JOBS_KEPT && finished.length > 0) {
    const victim = finished.shift();
    jobs.delete(victim.id);
  }
}

export function cancelAiJob(id, jobsDir = null) {
  const job = getAiJob(id, jobsDir);
  if (!job) throw notFound('AI 번역 작업을 찾을 수 없습니다.');
  if (job.status !== 'running' || job.from_disk) return jobSummary(job);
  job.cancel_requested = true;
  try {
    job.abortController.abort();
  } catch {
    // ignore
  }
  return jobSummary(job);
}

function pushCapped(list, item) {
  if (list.length < MAX_ITEMS_LISTED) list.push(item);
}

function bump(map, key) {
  map[key] = (map[key] || 0) + 1;
}

function recordSkip(job, type, item, key, reason, detail) {
  job.skipped += 1;
  bump(job.skipped_by_reason, reason);
  pushCapped(job.skipped_items, {
    type,
    id: item ? item.id : null,
    key: key ?? (item ? item.key : null),
    reason,
    detail: detail || null,
  });
}

function recordFailure(job, type, item, reason, detail) {
  job.failed += 1;
  bump(job.failed_by_reason, reason);
  pushCapped(job.failed_items, {
    type,
    id: item ? item.id : null,
    key: item ? item.key : null,
    reason,
    detail: detail ? String(detail).slice(0, 300) : null,
  });
}

async function callGenerate(bin, modelRef, prompt, signal) {
  const payload = { prompt, ...(modelRef ? { model: modelRef } : {}) };
  const res = await runOpenCodeApi(bin, 'post', '/api/experimental/generate/text', payload, {
    timeoutMs: CLI_TIMEOUT_MS,
    signal,
  });
  if (!res.ok) {
    const msg = describeCliResult(res);
    const e = new Error(msg);
    if (/ModelNotFound/i.test(msg)) e.code = 'MODEL_NOT_FOUND';
    else if (/rate.?limit|usage limit|quota/i.test(msg)) e.code = 'RATE_LIMITED';
    else e.code = 'OPENCODE_ERROR';
    throw e;
  }
  const text = res.json?.data?.text;
  if (typeof text !== 'string') {
    const e = new Error('OpenCode 응답에 텍스트(data.text)가 없습니다.');
    e.code = 'OPENCODE_ERROR';
    throw e;
  }
  return text;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    }
  });
}

async function runJob(job, db, config, { bin, modelRef, batchSize }) {
  const signal = job.abortController.signal;
  try {
    const backupDir = uniqueImportBackupDir(config.backupDir || path.join(process.cwd(), 'backup'), new Date());
    let stopped = false;
    for (const group of job.groups) {
      for (let i = 0; i < group.items.length && !stopped; i += batchSize) {
        if (job.cancel_requested) {
          stopped = true;
          break;
        }
        const chunk = group.items.slice(i, i + batchSize);
        let parsed = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          try {
            const prompt = buildTranslationPrompt(group.type, chunk, job.lang);
            const text = await callGenerate(bin, modelRef, prompt, signal);
            parsed = parseTranslationsText(text);
            if (!chunk.some((it) => parsed.has(it.id))) {
              throw new AiParseError('AI 응답에 요청한 항목 ID 가 없습니다.');
            }
            break;
          } catch (err) {
            if (job.cancel_requested || err?.name === 'AbortError') {
              lastErr = null;
              break;
            }
            lastErr = err;
            if (attempt === 1 && (err?.code === 'PARSE_ERROR' || err instanceof AiParseError || err?.code === 'MODEL_NOT_FOUND')) {
              await sleep(err?.code === 'MODEL_NOT_FOUND' ? 1500 : 300, signal);
              continue;
            }
            break;
          }
        }
        if (job.cancel_requested) {
          stopped = true;
          break;
        }
        if (!parsed) {
          const msg = lastErr?.message || 'AI 응답을 처리하지 못했습니다.';
          job.errors.push({ type: group.type, message: msg.slice(0, 300), at: new Date().toISOString() });
          if (job.errors.length > 10) job.errors.shift();
          for (const it of chunk) recordFailure(job, group.type, it, lastErr?.code === 'RATE_LIMITED' ? 'rate-limited' : 'api-error', msg);
          job.done_items += chunk.length;
          job.batches_done += 1;
          persistJob(job);
          continue;
        }

        const accepted = [];
        const acceptedFiles = [];
        for (const it of chunk) {
          const ko = parsed.get(it.id);
          if (ko === undefined) {
            recordFailure(job, group.type, it, 'missing-response', 'AI 응답에 이 항목이 없습니다.');
            continue;
          }
          if (group.type === 'files') {
            // 파일명: 확장자 유지·사용 불가 문자 금지·원문과 동일 시 건너뜀 등 파일명 전용 규칙으로 검증
            const v = validateFileNameTranslation(it.text, ko);
            if (!v.ok) {
              recordSkip(job, group.type, it, it.key, v.reason, v.detail);
              continue;
            }
            acceptedFiles.push({ id: it.id, text: it.text, value: v.value });
            continue;
          }
          if (isPlaceholderTranslation(ko)) {
            recordSkip(job, group.type, it, it.key, 'empty-or-placeholder', null);
            continue;
          }
          if (ko.length > MAX_TRANSLATION_LENGTH) {
            recordSkip(job, group.type, it, it.key, 'too-long', `번역이 너무 깁니다 (${ko.length}자)`);
            continue;
          }
          if (ko.includes('<!--') || ko.includes('-->')) {
            recordSkip(job, group.type, it, it.key, 'invalid-format', '번역에 주석 마커가 포함되었습니다.');
            continue;
          }
          accepted.push({ ...it, ko });
        }

        if (group.type === 'files') {
          if (acceptedFiles.length > 0) {
            const res = applyFileTranslationBatch(db, acceptedFiles, { backupDir, now: new Date(), lang: job.lang });
            job.applied += res.applied;
            if (res.backupFile) {
              job.backup_files.push(path.basename(res.backupFile));
              if (!job.backup_dir) job.backup_dir = path.basename(path.dirname(res.backupFile));
            }
            for (const a of res.actions) {
              if (a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource)) {
                pushCapped(job.applied_items, { type: a.type, id: a.id, key: a.key, value: a.value, action: a.action });
              }
            }
            for (const s of res.skipped) {
              recordSkip(job, 'files', { id: s.id, key: s.key }, s.key, s.reason, s.detail || null);
            }
          }
        } else if (accepted.length > 0) {
          const md = buildAiMarkdown(group.type, accepted);
          const plan = planTranslationImport(db, [{ name: `${job.id}.md`, text: md }], {
            overwrite: job.scope === 'changed',
            lang: job.lang,
          });
          const res = applyTranslationImport(db, plan, { backupDir, now: new Date() });
          job.applied += res.applied;
          job.fts_rebuilt += res.ftsRebuilt;
          if (res.backupFile) {
            job.backup_files.push(path.basename(res.backupFile));
            if (!job.backup_dir) job.backup_dir = path.basename(path.dirname(res.backupFile));
          }
          for (const a of plan.actions) {
            if (a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource)) {
              pushCapped(job.applied_items, { type: a.type, id: a.id, key: a.key, value: a.value, action: a.action });
            }
          }
          for (const s of plan.skipped) {
            recordSkip(job, s.type, { id: s.id }, s.code || null, s.reason, s.detail || null);
          }
        }
        job.done_items += chunk.length;
        job.batches_done += 1;
        persistJob(job);
      }
    }
    job.status = job.cancel_requested ? 'cancelled' : 'completed';
  } catch (err) {
    if (job.cancel_requested || err?.name === 'AbortError') {
      job.status = 'cancelled';
    } else {
      job.status = 'failed';
      job.error = err?.message || String(err);
    }
  } finally {
    job.finished_at = new Date().toISOString();
    persistJob(job);
    if (activeJobId === job.id) activeJobId = null;
    pruneJobs();
  }
}

// 요청 본문 검증까지 마친 opts: { types, scope, limit, model, all, fileKinds } (model 은 '' 또는 'provider/model')
// AI 번역은 OpenCode CLI 만 사용한다. types 에 'files' 가 있으면 파일명 번역 대상(일본어 포함 지원 종류)도 함께 처리한다.
// all === true 이면 유형당 건수 제한 없이 남은 항목을 전부 번역한다(limit 은 무시).
export async function startAiTranslationJob(db, config, opts, { now = new Date() } = {}) {
  if (workFileTranslationBusy) {
    throw conflict('파일명 번역이 실행 중입니다. 끝난 뒤 다시 시도하세요.', { field: 'types' });
  }
  if (activeJobId) {
    const running = jobs.get(activeJobId);
    if (running && running.status === 'running') {
      throw conflict('AI 번역 작업이 이미 실행 중입니다.', { job_id: running.id });
    }
    activeJobId = null;
  }
  const info = await getOpenCodeInfo(config);
  if (!info.available) {
    throw new AppError(503, 'OPENCODE_UNAVAILABLE', info.reason || 'OpenCode 를 사용할 수 없습니다.');
  }
  const bin = info.bin;
  let modelRef = null;
  let modelLabel = null;
  let modelSource = 'default';
  if (opts.model) {
    const chosen = info.models.find((m) => m.id === opts.model);
    if (!chosen) throw validationError('선택한 모델을 OpenCode 에서 사용할 수 없습니다.', { field: 'model' });
    modelRef = { providerID: chosen.providerID, id: chosen.modelID };
    modelLabel = chosen.id;
    modelSource = 'selected';
  } else if (info.default_ref) {
    modelRef = info.default_ref;
    modelLabel = info.default_model;
  }

  const all = opts.all === true;
  const lang = opts.lang || DEFAULT_LANG;
  const fileKinds = Array.isArray(opts.fileKinds) && opts.fileKinds.length > 0 ? [...opts.fileKinds] : [...DEFAULT_FILE_TRANSLATION_KINDS];
  const groups = selectTargets(db, { types: opts.types, scope: opts.scope, limit: all ? null : opts.limit, fileKinds, lang });
  const totalItems = groups.reduce((sum, g) => sum + g.items.length, 0);
  if (totalItems === 0) {
    throw validationError(
      opts.scope === 'changed' ? '번역할 미번역·원문 변경 항목이 없습니다.' : '번역할 미번역 항목이 없습니다.',
      { field: 'types' },
    );
  }
  const rawBatch = Number(config?.opencodeBatchSize);
  const batchSize = Number.isInteger(rawBatch) && rawBatch >= 1 ? Math.min(rawBatch, MAX_BATCH_SIZE) : DEFAULT_BATCH_SIZE;
  const batchesTotal = groups.reduce((sum, g) => sum + Math.ceil(g.items.length / batchSize), 0);

  const jobsDir = config?.translationsDir ? path.join(config.translationsDir, 'ai-jobs') : null;
  const job = {
    id: newJobId(now),
    status: 'running',
    model: modelLabel,
    model_source: modelSource,
    types: [...opts.types],
    scope: opts.scope,
    limit: opts.limit,
    all,
    lang,
    file_kinds: opts.types.includes('files') ? fileKinds : null,
    groups,
    total_items: totalItems,
    done_items: 0,
    applied: 0,
    skipped: 0,
    failed: 0,
    fts_rebuilt: 0,
    batches_total: batchesTotal,
    batches_done: 0,
    applied_items: [],
    skipped_items: [],
    failed_items: [],
    skipped_by_reason: {},
    failed_by_reason: {},
    errors: [],
    backup_dir: null,
    backup_files: [],
    created_at: now.toISOString(),
    finished_at: null,
    error: null,
    cancel_requested: false,
    abortController: new AbortController(),
    jobsDir,
  };
  jobs.set(job.id, job);
  activeJobId = job.id;
  pruneJobs();
  persistJob(job);
  void runJob(job, db, config, { bin, modelRef, batchSize });
  return job;
}

const MAX_WORK_FILE_TARGETS = 100;

// 작품 상세의 "파일명 번역": 그 작품의 미번역(또는 원본 파일명이 바뀐) 파일명 후보만 OpenCode 로 번역해 바로 적용한다.
// 한 번에 최대 100개(초과분은 remaining 으로 알려 다시 누르게 함). 전역 AI 번역 작업과 동시에 실행하지 않는다.
// 반환: { work_id, work_code, total, candidates_total, translated, skipped, failed, remaining,
//         applied_items, skipped_items, failed_items, skipped_by_reason, failed_by_reason, backup_dir, backup_files, message }
export async function translateWorkFiles(db, config, workId, { model = '', lang = DEFAULT_LANG } = {}) {
  if (workFileTranslationBusy) throw conflict('다른 작품의 파일명 번역이 이미 실행 중입니다.');
  const work = db.prepare('SELECT id, work_code, title FROM works WHERE id = ?').get(workId);
  if (!work) throw notFound('작품을 찾을 수 없습니다.');
  if (activeJobId) {
    const running = jobs.get(activeJobId);
    if (running && running.status === 'running') {
      throw conflict('AI 번역 작업이 이미 실행 중입니다. 끝나거나 중단된 뒤 다시 시도하세요.', { job_id: running.id });
    }
    activeJobId = null;
  }
  workFileTranslationBusy = true;
  try {
    const info = await getOpenCodeInfo(config);
    if (!info.available) {
      throw new AppError(503, 'OPENCODE_UNAVAILABLE', info.reason || 'OpenCode 를 사용할 수 없습니다.');
    }
    const bin = info.bin;
    let modelRef = null;
    if (model) {
      const chosen = info.models.find((m) => m.id === model);
      if (!chosen) throw validationError('선택한 모델을 OpenCode 에서 사용할 수 없습니다.', { field: 'model' });
      modelRef = { providerID: chosen.providerID, id: chosen.modelID };
    } else if (info.default_ref) {
      modelRef = info.default_ref;
    }

    const allTargets = selectFileTargets(db, {
      scope: 'changed',
      limit: null,
      kinds: DEFAULT_FILE_TRANSLATION_KINDS,
      workId,
      lang,
    });
    const targets = allTargets.slice(0, MAX_WORK_FILE_TARGETS);
    const result = {
      work_id: workId,
      work_code: work.work_code,
      lang,
      total: targets.length,
      candidates_total: allTargets.length,
      translated: 0,
      skipped: 0,
      failed: 0,
      remaining: allTargets.length - targets.length,
      applied_items: [],
      skipped_items: [],
      failed_items: [],
      skipped_by_reason: {},
      failed_by_reason: {},
      backup_dir: null,
      backup_files: [],
      message: null,
    };
    if (targets.length === 0) {
      result.message = '번역할 파일명이 없습니다. (이미 번역됐거나 파일명에 일본어가 없습니다.)';
      return result;
    }
    const rawBatch = Number(config?.opencodeBatchSize);
    const batchSize = Number.isInteger(rawBatch) && rawBatch >= 1 ? Math.min(rawBatch, MAX_BATCH_SIZE) : DEFAULT_BATCH_SIZE;
    const backupDir = config?.backupDir || path.join(process.cwd(), 'backup');
    const bump = (map, key) => {
      map[key] = (map[key] || 0) + 1;
    };
    const skipRec = (id, key, reason, detail) => {
      result.skipped += 1;
      bump(result.skipped_by_reason, reason);
      pushCapped(result.skipped_items, { id, key, reason, detail: detail || null });
    };
    const failRec = (it, reason, detail) => {
      result.failed += 1;
      bump(result.failed_by_reason, reason);
      pushCapped(result.failed_items, { id: it.id, key: it.key, reason, detail: detail ? String(detail).slice(0, 300) : null });
    };

    for (let i = 0; i < targets.length; i += batchSize) {
      const chunk = targets.slice(i, i + batchSize);
      let parsed = null;
      let lastErr = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const prompt = buildTranslationPrompt('files', chunk, lang);
          const text = await callGenerate(bin, modelRef, prompt);
          parsed = parseTranslationsText(text);
          if (!chunk.some((it) => parsed.has(it.id))) {
            throw new AiParseError('AI 응답에 요청한 항목 ID 가 없습니다.');
          }
          break;
        } catch (err) {
          lastErr = err;
          if (attempt === 1 && (err?.code === 'PARSE_ERROR' || err instanceof AiParseError || err?.code === 'MODEL_NOT_FOUND')) {
            await sleep(err?.code === 'MODEL_NOT_FOUND' ? 1500 : 300);
            continue;
          }
          break;
        }
      }
      if (!parsed) {
        const msg = lastErr?.message || 'AI 응답을 처리하지 못했습니다.';
        const reason =
          lastErr?.code === 'RATE_LIMITED' ? 'rate-limited' : lastErr?.code === 'MODEL_NOT_FOUND' ? 'model-not-found' : 'api-error';
        for (const it of chunk) failRec(it, reason, msg);
        continue;
      }
      const accepted = [];
      for (const it of chunk) {
        const ko = parsed.get(it.id);
        if (ko === undefined) {
          failRec(it, 'missing-response', 'AI 응답에 이 항목이 없습니다.');
          continue;
        }
        const v = validateFileNameTranslation(it.text, ko);
        if (!v.ok) {
          skipRec(it.id, it.key, v.reason, v.detail);
          continue;
        }
        accepted.push({ id: it.id, text: it.text, value: v.value });
      }
      if (accepted.length > 0) {
        const res = applyFileTranslationBatch(db, accepted, { backupDir, now: new Date(), lang });
        result.translated += res.applied;
        if (res.backupFile) {
          result.backup_files.push(path.basename(res.backupFile));
          if (!result.backup_dir) result.backup_dir = path.basename(path.dirname(res.backupFile));
        }
        for (const a of res.actions) {
          if (a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource)) {
            pushCapped(result.applied_items, { id: a.id, key: a.key, value: a.value, action: a.action });
          }
        }
        for (const s of res.skipped) skipRec(s.id, s.key, s.reason, s.detail || null);
      }
    }

    result.remaining = selectFileTargets(db, {
      scope: 'changed',
      limit: null,
      kinds: DEFAULT_FILE_TRANSLATION_KINDS,
      workId,
      lang,
    }).length;
    result.message = `파일명 ${result.translated}개 번역·적용${result.skipped ? `, 건너뜀 ${result.skipped}` : ''}${
      result.failed ? `, 실패 ${result.failed}` : ''
    }${result.remaining ? ` · 남은 파일명 ${result.remaining}개는 다시 눌러 번역` : ''}`;
    return result;
  } finally {
    workFileTranslationBusy = false;
  }
}

export const AI_LIMITS = {
  DEFAULT_LIMIT_PER_TYPE,
  MAX_LIMIT_PER_TYPE,
  DEFAULT_BATCH_SIZE,
  MAX_BATCH_SIZE,
  MAX_TRANSLATION_LENGTH,
  JOB_ID_RE,
};
