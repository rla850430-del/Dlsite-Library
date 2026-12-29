// 저장소(스캔) 폴더 관리 — storage_roots 테이블 CRUD (추가·활성 토글·목록)
// 스캔 작업(runScanJob)은 root_id 가 없으면 is_active=1 인 폴더만, root_id 가 있으면 그 폴더만 스캔한다.
import fs from 'node:fs';
import path from 'node:path';
import { validationError, notFound, conflict } from '../errors.js';
import { tx } from '../db.js';

const ROOT_COLUMNS = 'id, name, base_path, is_active, created_at';

function decorate(row) {
  let exists = false;
  try {
    exists = fs.statSync(row.base_path).isDirectory();
  } catch {
    exists = false;
  }
  return {
    id: row.id,
    name: row.name,
    base_path: row.base_path,
    is_active: row.is_active === 1,
    created_at: row.created_at,
    exists,
  };
}

function workCount(db, id) {
  return db.prepare('SELECT COUNT(*) AS c FROM works WHERE storage_root_id = ?').get(id).c;
}

function normalizePathForCompare(p) {
  return path.resolve(p).toLowerCase();
}

// assetsDir(DLIB_ASSETS_DIR) 와 같은 경로의 저장소는 자산(커버·샘플·썸네일) 캐시 폴더이므로
// 스캔 폴더(작품 라이브러리) 목록에서는 제외한다. (예: storage_roots #2 'assets' data\assets)
function isExcludedPath(candidate, excludePaths) {
  if (!candidate || !excludePaths || excludePaths.length === 0) return false;
  const norm = normalizePathForCompare(candidate);
  return excludePaths.some((p) => p && normalizePathForCompare(p) === norm);
}

export function listStorageRoots(db, { excludePaths = [] } = {}) {
  const rows = db.prepare(`SELECT ${ROOT_COLUMNS} FROM storage_roots ORDER BY id`).all();
  return rows
    .filter((r) => !isExcludedPath(r.base_path, excludePaths))
    .map((r) => ({ ...decorate(r), work_count: workCount(db, r.id) }));
}

export function getStorageRootInfo(db, id) {
  const row = db.prepare(`SELECT ${ROOT_COLUMNS} FROM storage_roots WHERE id = ?`).get(id);
  if (!row) return null;
  return { ...decorate(row), work_count: workCount(db, id) };
}

// body: { base_path: string(절대 경로, 서버 PC 에 존재하는 폴더), name?: string }
export function addStorageRoot(db, body, { excludePaths = [] } = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('요청 본문은 JSON 객체여야 합니다.');
  }
  const allowed = ['name', 'base_path'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  if (typeof body.base_path !== 'string' || body.base_path.trim() === '') {
    throw validationError('추가할 폴더 경로(base_path)를 입력하세요.', { field: 'base_path' });
  }
  const raw = body.base_path.trim();
  if (raw.length > 1000) throw validationError('폴더 경로가 너무 깁니다.', { field: 'base_path' });
  if (!path.isAbsolute(raw)) {
    throw validationError('폴더 경로는 절대 경로여야 합니다. (예: E:\\Voice2)', { field: 'base_path' });
  }
  const resolved = path.resolve(raw);
  if (resolved === path.parse(resolved).root) {
    throw validationError('드라이브(루트) 경로 자체는 추가할 수 없습니다. 작품 폴더들이 들어 있는 폴더를 지정하세요.', {
      field: 'base_path',
    });
  }
  let st;
  try {
    st = fs.statSync(resolved);
  } catch {
    throw validationError(`폴더가 존재하지 않습니다: ${resolved}`, { field: 'base_path' });
  }
  if (!st.isDirectory()) throw validationError(`폴더가 아닙니다: ${resolved}`, { field: 'base_path' });
  if (isExcludedPath(resolved, excludePaths)) {
    throw validationError('자산(커버·샘플·썸네일) 캐시 폴더는 스캔 폴더로 추가할 수 없습니다.', { field: 'base_path' });
  }

  if (body.name !== undefined && typeof body.name !== 'string') {
    throw validationError('name 은 문자열이어야 합니다.', { field: 'name' });
  }
  let name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length > 100) throw validationError('name 은 100자 이하여야 합니다.', { field: 'name' });

  const all = db.prepare(`SELECT ${ROOT_COLUMNS} FROM storage_roots`).all();
  const dupPath = all.find((r) => normalizePathForCompare(r.base_path) === normalizePathForCompare(resolved));
  if (dupPath) {
    throw conflict(`이미 등록된 폴더입니다: ${dupPath.name} (#${dupPath.id})`, { root_id: dupPath.id });
  }
  if (!name) {
    const base = path.basename(resolved) || 'root';
    name = base;
    for (let i = 2; all.some((r) => r.name.toLowerCase() === name.toLowerCase()); i += 1) name = `${base}-${i}`;
  } else if (all.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
    throw conflict(`같은 이름의 저장소 폴더가 이미 있습니다: ${name}`, { field: 'name' });
  }

  const info = db.prepare('INSERT INTO storage_roots (name, base_path) VALUES (?, ?)').run(name, resolved);
  return getStorageRootInfo(db, Number(info.lastInsertRowid));
}

// body: { is_active: boolean } — 기본 스캔(활성 폴더 모두)에 포함할지 여부
export function updateStorageRoot(db, id, body, { excludePaths = [] } = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('요청 본문은 JSON 객체여야 합니다.');
  }
  const allowed = ['is_active'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed });
  }
  if (typeof body.is_active !== 'boolean') {
    throw validationError('is_active 는 boolean 이어야 합니다.', { field: 'is_active' });
  }
  const row = db.prepare(`SELECT ${ROOT_COLUMNS} FROM storage_roots WHERE id = ?`).get(id);
  if (!row || isExcludedPath(row.base_path, excludePaths)) throw notFound('저장소 폴더를 찾을 수 없습니다.');
  db.prepare('UPDATE storage_roots SET is_active = ? WHERE id = ?').run(body.is_active ? 1 : 0, id);
  return getStorageRootInfo(db, id);
}

// 스캔 폴더 삭제 — 목록에서 등록을 지운다(원본 폴더·파일은 건드리지 않는다).
// 작품이 연결된 폴더는 force 없이 부르면 409 로 확인을 요구하고, force=true 이면 연결된 작품 행과
// 그에 딸린 진행률·별점·메모·사용자 태그·번역·검색 색인을 함께 삭제한 뒤 폴더 등록을 지운다.
export function deleteStorageRoot(db, id, { excludePaths = [], force = false } = {}) {
  const row = db.prepare(`SELECT ${ROOT_COLUMNS} FROM storage_roots WHERE id = ?`).get(id);
  if (!row || isExcludedPath(row.base_path, excludePaths)) throw notFound('저장소 폴더를 찾을 수 없습니다.');
  const workIds = db.prepare('SELECT id FROM works WHERE storage_root_id = ? ORDER BY id').all(id).map((r) => r.id);
  const count = workIds.length;
  if (count > 0) {
    const activeJob = db
      .prepare("SELECT id FROM scan_jobs WHERE status IN ('queued', 'running') ORDER BY id DESC LIMIT 1")
      .get();
    if (activeJob) {
      throw conflict('스캔 작업이 진행 중입니다. 작업이 끝난 뒤에 폴더를 삭제하세요.', {
        root_id: id,
        job_id: activeJob.id,
      });
    }
    if (!force) {
      throw conflict(
        `작품 ${count.toLocaleString()}개가 연결되어 있습니다. 폴더를 삭제하면 이 작품과 진행률·별점·메모·번역도 함께 삭제됩니다(원본 폴더·파일은 그대로 유지). 정말 삭제하려면 확인 후 다시 요청하세요.`,
        { work_count: count, root_id: id, confirm_required: true },
      );
    }
  }
  tx(db, () => {
    for (const workId of workIds) {
      db.prepare('DELETE FROM works_fts WHERE CAST(work_id AS INTEGER) = ?').run(workId);
      db.prepare('DELETE FROM works WHERE id = ?').run(workId);
    }
    db.prepare('DELETE FROM storage_roots WHERE id = ?').run(id);
  });
  return { deleted: true, id, name: row.name, base_path: row.base_path, deleted_works: count };
}
