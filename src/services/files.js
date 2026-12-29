import fs from 'node:fs';
import path from 'node:path';
import { AppError, notFound, pathOutsideRoot } from '../errors.js';

export const PRIMARY_TYPES = ['audio', 'image', 'video', 'game', 'other'];
export const MEDIA_KINDS = ['audio', 'video', 'image', 'subtitle', 'document', 'archive', 'executable', 'other'];
export const PEOPLE_ROLES = ['voice', 'illustrator', 'scenario', 'creator', 'music', 'other'];
export const AGE_RATINGS = ['all', 'r15', 'r18', 'unknown'];
export const USER_STATUSES = ['unseen', 'in_progress', 'done', 'favorite'];

const EXT_KIND = new Map();
const EXT_MIME = new Map();
function reg(kind, mime, exts) {
  for (const e of exts) {
    EXT_KIND.set(e, kind);
    if (mime) EXT_MIME.set(e, mime);
  }
}
reg('audio', 'audio/mpeg', ['mp3']);
reg('audio', 'audio/wav', ['wav']);
reg('audio', 'audio/flac', ['flac']);
reg('audio', 'audio/mp4', ['m4a', 'aac']);
reg('audio', 'audio/ogg', ['ogg', 'opus']);
reg('audio', 'audio/webm', ['weba']);
reg('audio', 'audio/x-ms-wma', ['wma']);
reg('audio', 'audio/x-aiff', ['aiff', 'aif']);
reg('video', 'video/mp4', ['mp4', 'm4v']);
reg('video', 'video/x-matroska', ['mkv']);
reg('video', 'video/x-msvideo', ['avi']);
reg('video', 'video/quicktime', ['mov']);
reg('video', 'video/webm', ['webm']);
reg('video', 'video/x-ms-wmv', ['wmv']);
reg('video', 'video/mp2t', ['ts']);
reg('video', 'video/x-flv', ['flv']);
reg('image', 'image/jpeg', ['jpg', 'jpeg']);
reg('image', 'image/png', ['png']);
reg('image', 'image/webp', ['webp']);
reg('image', 'image/gif', ['gif']);
reg('image', 'image/bmp', ['bmp']);
reg('image', 'image/avif', ['avif']);
reg('image', 'image/tiff', ['tif', 'tiff']);
reg('subtitle', 'text/plain', ['srt', 'ass', 'ssa', 'vtt', 'lrc', 'sub', 'sup']);
reg('document', 'text/plain', ['txt', 'md', 'csv', 'log', 'nfo', 'ini']);
reg('document', 'application/pdf', ['pdf']);
reg('document', 'application/json', ['json', 'xml']);
reg('document', 'text/html', ['html', 'htm']);
reg('document', 'application/epub+zip', ['epub']);
reg('document', 'application/rtf', ['rtf']);
reg('document', 'application/msword', ['doc']);
reg('document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['docx']);
reg('document', 'application/vnd.ms-excel', ['xls']);
reg('document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx']);
reg('document', 'application/vnd.ms-powerpoint', ['ppt']);
reg('document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ['pptx']);
reg('archive', 'application/zip', ['zip', 'cbz']);
reg('archive', 'application/vnd.rar', ['rar', 'cbr']);
reg('archive', 'application/x-7z-compressed', ['7z']);
reg('archive', 'application/x-tar', ['tar']);
reg('archive', 'application/gzip', ['gz']);
reg('executable', 'application/vnd.microsoft.portable-executable', ['exe', 'msi', 'dll']);
reg('executable', 'application/x-msdos-program', ['bat', 'cmd', 'com']);
reg('executable', 'application/x-sh', ['sh', 'appimage']);
reg('executable', 'application/x-ms-shortcut', ['lnk']);

export function classifyExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  return { media_kind: EXT_KIND.get(e) || 'other', mime_type: EXT_MIME.get(e) || 'application/octet-stream' };
}

const naturalCollator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

export function naturalCompare(a, b) {
  return naturalCollator.compare(String(a), String(b));
}

export function isInside(base, target) {
  const rel = path.relative(base, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && rel !== '..';
}

// storage_roots.base_path 기준으로 rel_path 를 해석하고 realpath 가 루트 하위인지 검증한다.
// - 문자열 단계에서 base 밖이면 403 PATH_OUTSIDE_ROOT
// - 존재하는 경로(또는 가장 가까운 존재 조상)의 realpath 가 base realpath 밖이면 403
// - 파일이 아직 없으면 realPath 를 반환하고 호출부에서 404 처리
export function resolveUnderRoot(root, relPath) {
  if (typeof root?.base_path !== 'string' || !root.base_path) {
    throw notFound('저장소 루트를 찾을 수 없습니다.');
  }
  const base = path.resolve(root.base_path);
  const rel = String(relPath ?? '');
  if (rel.includes('\0')) throw pathOutsideRoot();
  const target = path.resolve(base, rel);
  if (!isInside(base, target)) throw pathOutsideRoot();

  let baseReal;
  try {
    baseReal = fs.realpathSync.native(base);
  } catch {
    throw notFound('저장소 루트 디렉터리가 존재하지 않습니다.');
  }
  if (!isInside(baseReal, path.resolve(baseReal, path.relative(base, target)))) {
    throw pathOutsideRoot();
  }

  // target 또는 가장 가까운 존재 조상의 realpath 계산
  let probe = target;
  for (;;) {
    try {
      fs.lstatSync(probe);
      break;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const parent = path.dirname(probe);
      if (parent === probe) throw notFound('파일을 찾을 수 없습니다.');
      probe = parent;
    }
  }
  let probeReal;
  try {
    probeReal = fs.realpathSync.native(probe);
  } catch {
    // dangling symlink 등: realpath 불가 → 루트 벗어남 여부를 알 수 없으므로 차단
    throw pathOutsideRoot();
  }
  const realTarget = path.resolve(probeReal, path.relative(probe, target));
  if (!isInside(baseReal, realTarget)) throw pathOutsideRoot();
  return realTarget;
}

export function getStorageRoot(db, id) {
  const row = db.prepare('SELECT id, name, base_path, is_active, created_at FROM storage_roots WHERE id = ?').get(id);
  if (!row) throw notFound('저장소 루트를 찾을 수 없습니다.');
  return row;
}

export function resolveMediaFile(db, fileRow) {
  const root = db.prepare('SELECT id, base_path FROM storage_roots WHERE id = ?').get(fileRow.storage_root_id);
  return resolveUnderRoot(root, fileRow.rel_path);
}

export function ensureFileExists(realPath) {
  let st;
  try {
    st = fs.statSync(realPath);
  } catch {
    throw notFound('디스크에서 파일을 찾을 수 없습니다.');
  }
  if (!st.isFile()) throw notFound('디스크에서 파일을 찾을 수 없습니다.');
  return st;
}

export function parseRangeHeader(header, size) {
  // 반환: null(범위 없음) | { start, end } | 'unsatisfiable'
  if (header === undefined || header === null) return null;
  const value = String(header).trim();
  if (value === '') return null;
  const m = /^bytes=(.+)$/i.exec(value);
  if (!m) return 'unsatisfiable';
  const specs = m[1].split(',');
  if (specs.length !== 1) return 'unsatisfiable'; // 다중 범위 미지원
  const spec = specs[0].trim();
  const rm = /^(\d*)-(\d*)$/.exec(spec);
  if (!rm) return 'unsatisfiable';
  const [, s, e] = rm;
  if (s === '' && e === '') return 'unsatisfiable';
  if (s === '') {
    // suffix range: 마지막 N 바이트
    const suffix = Number(e);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    if (size === 0) return 'unsatisfiable';
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number(s);
  if (!Number.isSafeInteger(start) || start < 0) return 'unsatisfiable';
  if (start >= size) return 'unsatisfiable';
  let end;
  if (e === '') {
    end = size - 1;
  } else {
    end = Number(e);
    if (!Number.isSafeInteger(end) || end < start) return 'unsatisfiable';
    if (end >= size) end = size - 1;
  }
  return { start, end };
}

export function parsePositiveId(value, name = 'id') {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${name} 는 양의 정수여야 합니다.`, { param: name });
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new AppError(400, 'VALIDATION_ERROR', `${name} 는 양의 정수여야 합니다.`, { param: name });
  }
  return n;
}
