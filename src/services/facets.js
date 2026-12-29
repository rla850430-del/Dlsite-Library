import { validationError } from '../errors.js';
import { parseListParam, parseOptionalInt } from '../http.js';
import { PEOPLE_ROLES, PRIMARY_TYPES } from './files.js';
import { folderNameFromRelPath } from './works.js';

const MAX_LOOKUP_IDS = 200;

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function parseQ(query) {
  const q = (query.get('q') || '').trim();
  return q;
}

// ids=1,2,3 — 선택된 칩·URL 의 ID 로 명칭을 조회할 때 쓴다(최대 200개).
function parseIds(query) {
  const raw = parseListParam(query, 'ids');
  if (raw.length === 0) return null;
  const ids = [];
  for (const v of raw) {
    if (!/^\d+$/.test(v)) throw validationError('ids 는 양의 정수 ID 목록이어야 합니다.', { param: 'ids' });
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1) throw validationError('ids 는 양의 정수 ID 목록이어야 합니다.', { param: 'ids' });
    if (!ids.includes(n)) ids.push(n);
  }
  if (ids.length > MAX_LOOKUP_IDS) {
    throw validationError(`ids 는 최대 ${MAX_LOOKUP_IDS}개까지 지정할 수 있습니다.`, { param: 'ids' });
  }
  return ids;
}

export function listTags(db, query, lang = 'ko') {
  const q = parseQ(query);
  const source = query.get('source') || null;
  if (source !== null && !['dlsite', 'user'].includes(source)) {
    throw validationError('source 는 dlsite 또는 user 여야 합니다.', { param: 'source' });
  }
  const sort = query.get('sort') || 'count_desc';
  if (!['count_desc', 'name_asc'].includes(sort)) {
    throw validationError('sort 는 count_desc 또는 name_asc 여야 합니다.', { param: 'sort' });
  }
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 200 }) ?? 50;
  const ids = parseIds(query);

  const conditions = [];
  const params = [];
  if (q) {
    conditions.push(
      "(t.name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM tag_translations tgx WHERE tgx.tag_id = t.id AND tgx.name_ko LIKE ? ESCAPE '\\'))",
    );
    params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`);
  }
  if (source) {
    conditions.push('t.source = ?');
    params.push(source);
  }
  if (ids) {
    conditions.push(`t.id IN (${ids.map(() => '?').join(', ')})`);
    params.push(...ids);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const order =
    sort === 'count_desc' ? 'work_count DESC, COALESCE(tg.name_ko, t.name) ASC, t.name ASC' : 'COALESCE(tg.name_ko, t.name) ASC, t.name ASC';

  const items = db
    .prepare(
      `SELECT t.id, t.name, t.source, t.category, tg.name_ko AS name_ko,
              (SELECT COUNT(*) FROM work_tags wt JOIN works w ON w.id = wt.work_id
                WHERE wt.tag_id = t.id AND w.is_missing = 0) AS work_count
         FROM tags t
         LEFT JOIN tag_translations tg ON tg.tag_id = t.id AND tg.lang = ?
         ${where}
        ORDER BY ${order}
        LIMIT ?`,
    )
    .all(lang, ...params, limit);

  const total = db.prepare(`SELECT COUNT(*) AS c FROM tags t ${where}`).get(...params).c;
  return { items, total };
}

export function listCircles(db, query) {
  const q = parseQ(query);
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 200 }) ?? 50;
  const ids = parseIds(query);
  const conditions = [];
  const params = [];
  if (q) {
    conditions.push("c.name LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q)}%`);
  }
  if (ids) {
    conditions.push(`c.id IN (${ids.map(() => '?').join(', ')})`);
    params.push(...ids);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = db
    .prepare(
      `SELECT c.id, c.name, c.source, c.external_id,
              (SELECT COUNT(*) FROM works w WHERE w.circle_id = c.id AND w.is_missing = 0) AS work_count
         FROM circles c
         ${where}
        ORDER BY work_count DESC, c.name ASC
        LIMIT ?`,
    )
    .all(...params, limit);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM circles c ${where}`).get(...params).c;
  return { items, total };
}

export function listSeries(db, query, lang = 'ko') {
  const q = parseQ(query);
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 200 }) ?? 50;
  const conditions = [];
  const params = [];
  if (q) {
    conditions.push(
      "(s.name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM series_translations stx WHERE stx.series_id = s.id AND stx.name_ko LIKE ? ESCAPE '\\'))",
    );
    params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = db
    .prepare(
      `SELECT s.id, s.name, s.source, s.external_id, st.name_ko AS name_ko,
              (SELECT COUNT(*) FROM works w WHERE w.series_id = s.id AND w.is_missing = 0) AS work_count
         FROM series s
         LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
         ${where}
        ORDER BY work_count DESC, COALESCE(st.name_ko, s.name) ASC, s.name ASC
        LIMIT ?`,
    )
    .all(lang, ...params, limit);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM series s ${where}`).get(...params).c;
  return { items, total };
}

export function listPeople(db, query) {
  const q = parseQ(query);
  const role = query.get('role') || null;
  if (role !== null && !PEOPLE_ROLES.includes(role)) {
    throw validationError('role 값이 올바르지 않습니다.', { param: 'role', allowed: PEOPLE_ROLES });
  }
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 200 }) ?? 50;
  const ids = parseIds(query);
  const conditions = [];
  const params = [];
  if (q) {
    conditions.push("p.name LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q)}%`);
  }
  if (ids) {
    conditions.push(`p.id IN (${ids.map(() => '?').join(', ')})`);
    params.push(...ids);
  }
  if (role) {
    conditions.push('EXISTS (SELECT 1 FROM work_people wp WHERE wp.person_id = p.id AND wp.role = ?)');
    params.push(role);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT p.id, p.name
         FROM people p
         ${where}
        ORDER BY p.name ASC
        LIMIT ?`,
    )
    .all(...params, limit);

  const items = rows.map((p) => {
    const roles = db
      .prepare('SELECT DISTINCT role FROM work_people WHERE person_id = ? ORDER BY role')
      .all(p.id)
      .map((r) => r.role);
    const workCount = role
      ? db
          .prepare(
            `SELECT COUNT(DISTINCT wp.work_id) AS c FROM work_people wp JOIN works w ON w.id = wp.work_id
              WHERE wp.person_id = ? AND wp.role = ? AND w.is_missing = 0`,
          )
          .get(p.id, role).c
      : db
          .prepare(
            `SELECT COUNT(DISTINCT wp.work_id) AS c FROM work_people wp JOIN works w ON w.id = wp.work_id
              WHERE wp.person_id = ? AND w.is_missing = 0`,
          )
          .get(p.id).c;
    return { id: p.id, name: p.name, roles, work_count: workCount };
  });
  items.sort((a, b) => b.work_count - a.work_count || a.name.localeCompare(b.name));
  const total = db.prepare(`SELECT COUNT(*) AS c FROM people p ${where}`).get(...params).c;
  return { items, total };
}

export function getStats(db) {
  const byType = Object.fromEntries(PRIMARY_TYPES.map((t) => [t, 0]));
  let worksTotal = 0;
  let missing = 0;
  for (const r of db.prepare('SELECT primary_type, is_missing, COUNT(*) AS c FROM works GROUP BY primary_type, is_missing').all()) {
    if (r.is_missing === 1) {
      missing += r.c;
      continue;
    }
    worksTotal += r.c;
    if (r.primary_type in byType) byType[r.primary_type] += r.c;
    else byType.other += r.c;
  }
  const meta = { pending: 0, ok: 0, not_found: 0, deleted: 0, error: 0 };
  for (const r of db.prepare('SELECT meta_status, COUNT(*) AS c FROM works GROUP BY meta_status').all()) {
    meta[r.meta_status] = r.c;
  }
  const lastScan = db
    .prepare(
      `SELECT finished_at, created_at FROM scan_jobs
        WHERE job_type = 'scan' AND status = 'completed'
        ORDER BY COALESCE(finished_at, created_at) DESC, id DESC LIMIT 1`,
    )
    .get();
  const mediaTotal = db.prepare('SELECT COUNT(*) AS c FROM media_files').get().c;
  const fileMissing = db.prepare('SELECT COUNT(*) AS c FROM media_files WHERE is_missing = 1').get().c;
  // 수집된 자산(커버·샘플·썸네일) 수 — 자산 캐시 폴더는 스캔 폴더가 아니라 수집 현황 쪽에서 보여준다.
  const assetsTotal = db.prepare('SELECT COUNT(*) AS c FROM work_assets').get().c;

  return {
    works_total: worksTotal,
    missing_works: missing,
    by_primary_type: byType,
    meta,
    media_files_total: mediaTotal,
    media_files_missing: fileMissing,
    assets_total: assetsTotal,
    last_scan_at: lastScan ? lastScan.finished_at || lastScan.created_at : null,
  };
}

export function listContinue(db, query, lang = 'ko') {
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 100 }) ?? 20;
  const rows = db
    .prepare(
      `SELECT mp.media_file_id, mp.position_sec, mp.page_index, mp.page_total, mp.is_completed, mp.updated_at,
              mf.file_name, ft.file_name_ko, mf.media_kind, mf.duration_sec, mf.disc_no, mf.sort_order, mf.work_id,
              w.work_code, w.title, w.rel_path, w.primary_type, w.age_rating, w.circle_id,
              c.name AS circle_name, tt.title_ko AS title_ko,
              (SELECT wa.id FROM work_assets wa
                WHERE wa.work_id = w.id AND wa.asset_kind IN ('cover', 'thumb')
                ORDER BY CASE wa.asset_kind WHEN 'cover' THEN 0 ELSE 1 END, wa.sort_order, wa.id
                LIMIT 1) AS cover_asset_id,
              (SELECT wa.id FROM work_assets wa
                WHERE wa.work_id = w.id AND wa.asset_kind = 'thumb'
                ORDER BY wa.sort_order, wa.id
                LIMIT 1) AS thumb_asset_id
         FROM media_progress mp
         JOIN media_files mf ON mf.id = mp.media_file_id
         JOIN works w ON w.id = mf.work_id
         LEFT JOIN circles c ON c.id = w.circle_id
         LEFT JOIN work_title_translations tt ON tt.work_id = w.id AND tt.lang = ?
         LEFT JOIN media_file_translations ft ON ft.media_file_id = mf.id AND ft.lang = ?
        WHERE mp.is_completed = 0 AND w.is_missing = 0 AND mf.is_missing = 0
        ORDER BY mp.updated_at DESC, mp.media_file_id DESC
        LIMIT ?`,
    )
    .all(lang, lang, limit);

  const items = rows.map((r) => ({
    work: {
      id: r.work_id,
      work_code: r.work_code,
      title: r.title,
      title_ko: r.title_ko ?? null,
      folder_name: folderNameFromRelPath(r.rel_path),
      primary_type: r.primary_type,
      age_rating: r.age_rating,
      circle: r.circle_id ? { id: r.circle_id, name: r.circle_name } : null,
      cover_url: r.cover_asset_id ? `/api/v1/assets/${r.cover_asset_id}` : null,
      thumb_url: r.thumb_asset_id
        ? `/api/v1/assets/${r.thumb_asset_id}`
        : r.cover_asset_id
          ? `/api/v1/assets/${r.cover_asset_id}`
          : null,
    },
    file: {
      id: r.media_file_id,
      file_name: r.file_name,
      file_name_ko: r.file_name_ko ?? null,
      media_kind: r.media_kind,
      duration_sec: r.duration_sec ?? null,
      disc_no: r.disc_no,
      sort_order: r.sort_order,
      stream_url: `/api/v1/files/${r.media_file_id}/stream`,
    },
    progress: {
      position_sec: r.position_sec,
      page_index: r.page_index,
      page_total: r.page_total ?? null,
      is_completed: r.is_completed === 1,
      updated_at: r.updated_at,
    },
  }));
  return { items, total: items.length };
}
