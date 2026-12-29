// 앱 내 번역 가져오기 미리보기 세션(메모리 보관).
// 미리보기에서 계산한 plan 을 서버에만 보관하고, 적용은 preview_id 로 그 plan 만 실행한다.
// 클라이언트가 actions/values 를 다시 보내 적용 내용을 조작할 수 없게 하기 위한 구조다.
import crypto from 'node:crypto';

export const IMPORT_PREVIEW_TTL_MS = 15 * 60 * 1000;
export const IMPORT_PREVIEW_MAX = 10;
const PREVIEW_ID_RE = /^[0-9a-f]{32}$/;

const sessions = new Map(); // id -> { plan, meta, created_at, expires_at }

function prune(now) {
  for (const [id, s] of sessions) {
    if (s.expires_at <= now) sessions.delete(id);
  }
  while (sessions.size >= IMPORT_PREVIEW_MAX) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
}

export function isValidPreviewId(id) {
  return typeof id === 'string' && PREVIEW_ID_RE.test(id);
}

export function createImportSession(entry, { now = Date.now() } = {}) {
  prune(now);
  const id = crypto.randomBytes(16).toString('hex');
  sessions.set(id, {
    plan: entry.plan,
    meta: entry.meta || {},
    created_at: now,
    expires_at: now + IMPORT_PREVIEW_TTL_MS,
  });
  return id;
}

export function getImportSession(id, { now = Date.now() } = {}) {
  if (!isValidPreviewId(id)) return null;
  const s = sessions.get(id);
  if (!s) return null;
  if (s.expires_at <= now) {
    sessions.delete(id);
    return null;
  }
  return s;
}

export function deleteImportSession(id) {
  sessions.delete(id);
}

export function clearImportSessions() {
  sessions.clear();
}
