import { tx, nowIso } from '../db.js';
import { notFound, validationError } from '../errors.js';
import { parseIdList, parseListParam, parseOptionalInt } from '../http.js';
import { rebuildFtsForWork } from './fts.js';
import {
  AGE_RATINGS,
  PRIMARY_TYPES,
  PEOPLE_ROLES,
  USER_STATUSES,
  naturalCompare,
} from './files.js';

export const SORTS = ['added_desc', 'release_desc', 'rating_desc', 'last_opened_desc', 'title_asc', 'random'];

// 표시용 폴더명: 작품 폴더의 rel_path 마지막 구간 (예: "A-Z/W/Whisp/[Whisp] 제목 RJ01234567")
export function folderNameFromRelPath(relPath) {
  const parts = String(relPath || '').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(relPath || '');
}

const SORT_SQL = {
  added_desc: 'w.added_at DESC, w.id DESC',
  release_desc: '(w.release_date IS NULL) ASC, w.release_date DESC, w.id DESC',
  rating_desc: '(us.rating IS NULL) ASC, us.rating DESC, w.id DESC',
  last_opened_desc: '(us.last_opened_at IS NULL) ASC, us.last_opened_at DESC, w.id DESC',
  title_asc: 'w.title COLLATE NOCASE ASC, w.id ASC',
  random: 'RANDOM()',
};

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function codePointLength(s) {
  return [...s].length;
}

function placeholders(n) {
  return new Array(n).fill('?').join(', ');
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildSearchClause(q, conditions, params) {
  const text = q.trim();
  if (text === '') return;
  const tokens = text.split(/\s+/).filter(Boolean);
  const useFts = codePointLength(text) >= 3 && tokens.every((t) => codePointLength(t) >= 3);
  const like = `%${escapeLike(text)}%`;
  if (useFts) {
    const ftsQuery = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
    conditions.push(`(
      w.id IN (SELECT CAST(work_id AS INTEGER) FROM works_fts WHERE works_fts MATCH ?)
      OR w.rel_path LIKE ? ESCAPE '\\'
    )`);
    params.push(ftsQuery, like);
  } else {
    conditions.push(`(
      w.title LIKE ? ESCAPE '\\'
      OR w.rel_path LIKE ? ESCAPE '\\'
      OR w.work_code LIKE ? ESCAPE '\\'
      OR COALESCE(w.title_kana, '') LIKE ? ESCAPE '\\'
      OR COALESCE((SELECT GROUP_CONCAT(tt.title_ko, ' ') FROM work_title_translations tt WHERE tt.work_id = w.id), '') LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM circles c WHERE c.id = w.circle_id AND c.name LIKE ? ESCAPE '\\')
      OR EXISTS (
        SELECT 1 FROM series s
         WHERE s.id = w.series_id AND (s.name LIKE ? ESCAPE '\\' OR EXISTS (
           SELECT 1 FROM series_translations st WHERE st.series_id = s.id AND st.name_ko LIKE ? ESCAPE '\\'
         ))
      )
      OR EXISTS (
        SELECT 1 FROM work_tags wt JOIN tags t ON t.id = wt.tag_id
         WHERE wt.work_id = w.id AND (t.name LIKE ? ESCAPE '\\' OR EXISTS (
           SELECT 1 FROM tag_translations tg WHERE tg.tag_id = t.id AND tg.name_ko LIKE ? ESCAPE '\\'
         ))
      )
      OR EXISTS (SELECT 1 FROM work_people wp JOIN people p ON p.id = wp.person_id WHERE wp.work_id = w.id AND p.name LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM work_user_state us2 WHERE us2.work_id = w.id AND us2.memo LIKE ? ESCAPE '\\')
    )`);
    for (let i = 0; i < 12; i += 1) params.push(like);
  }
}

export function parseListQuery(query) {
  const sort = query.get('sort') || 'added_desc';
  if (!SORTS.includes(sort)) {
    throw validationError(`허용되지 않은 sort 값입니다: ${sort}`, { param: 'sort', allowed: SORTS });
  }
  const limit = parseOptionalInt(query, 'limit', { min: 1, max: 100 }) ?? 40;
  const page = parseOptionalInt(query, 'page', { min: 1 }) ?? 1;

  const types = parseListParam(query, 'type');
  for (const t of types) {
    if (!PRIMARY_TYPES.includes(t)) {
      throw validationError(`허용되지 않은 type 값입니다: ${t}`, { param: 'type', allowed: PRIMARY_TYPES });
    }
  }
  const ageRatings = parseListParam(query, 'age_rating');
  for (const a of ageRatings) {
    if (!AGE_RATINGS.includes(a)) {
      throw validationError(`허용되지 않은 age_rating 값입니다: ${a}`, { param: 'age_rating', allowed: AGE_RATINGS });
    }
  }
  const statuses = parseListParam(query, 'status');
  for (const s of statuses) {
    if (!USER_STATUSES.includes(s)) {
      throw validationError(`허용되지 않은 status 값입니다: ${s}`, { param: 'status', allowed: USER_STATUSES });
    }
  }
  const role = query.get('role') || null;
  if (role !== null && !PEOPLE_ROLES.includes(role)) {
    throw validationError(`허용되지 않은 role 값입니다: ${role}`, { param: 'role', allowed: PEOPLE_ROLES });
  }
  const minRating = parseOptionalInt(query, 'min_rating', { min: 1, max: 5 });
  const circleId = parseOptionalInt(query, 'circle_id', { min: 1 });
  const seriesId = parseOptionalInt(query, 'series_id', { min: 1 });
  const personId = parseOptionalInt(query, 'person_id', { min: 1 });

  return {
    q: query.get('q') || '',
    types,
    tagsAll: parseIdList(query, 'tags_all'),
    tagsAny: parseIdList(query, 'tags_any'),
    tagsNot: parseIdList(query, 'tags_not'),
    circleId,
    personId,
    role,
    seriesId,
    statuses,
    minRating,
    ageRatings,
    sort,
    page,
    limit,
  };
}

export function listWorks(db, rawQuery, lang = 'ko') {
  const f = parseListQuery(rawQuery);
  const conditions = ['w.is_missing = 0'];
  const params = [];

  buildSearchClause(f.q, conditions, params);

  if (f.types.length) {
    conditions.push(`w.primary_type IN (${placeholders(f.types.length)})`);
    params.push(...f.types);
  }
  if (f.tagsAll.length) {
    conditions.push(`(
      SELECT COUNT(DISTINCT wt.tag_id) FROM work_tags wt
       WHERE wt.work_id = w.id AND wt.tag_id IN (${placeholders(f.tagsAll.length)})
    ) = ?`);
    params.push(...f.tagsAll, f.tagsAll.length);
  }
  if (f.tagsAny.length) {
    conditions.push(`EXISTS (
      SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id IN (${placeholders(f.tagsAny.length)})
    )`);
    params.push(...f.tagsAny);
  }
  if (f.tagsNot.length) {
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id IN (${placeholders(f.tagsNot.length)})
    )`);
    params.push(...f.tagsNot);
  }
  if (f.circleId !== null) {
    conditions.push('w.circle_id = ?');
    params.push(f.circleId);
  }
  if (f.seriesId !== null) {
    conditions.push('w.series_id = ?');
    params.push(f.seriesId);
  }
  if (f.personId !== null) {
    if (f.role) {
      conditions.push(`EXISTS (
        SELECT 1 FROM work_people wp WHERE wp.work_id = w.id AND wp.person_id = ? AND wp.role = ?
      )`);
      params.push(f.personId, f.role);
    } else {
      conditions.push(`EXISTS (
        SELECT 1 FROM work_people wp WHERE wp.work_id = w.id AND wp.person_id = ?
      )`);
      params.push(f.personId);
    }
  }
  if (f.statuses.length) {
    conditions.push(`COALESCE(us.status, 'unseen') IN (${placeholders(f.statuses.length)})`);
    params.push(...f.statuses);
  }
  if (f.minRating !== null) {
    conditions.push('us.rating IS NOT NULL AND us.rating >= ?');
    params.push(f.minRating);
  }
  if (f.ageRatings.length) {
    conditions.push(`w.age_rating IN (${placeholders(f.ageRatings.length)})`);
    params.push(...f.ageRatings);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = db
    .prepare(
      `SELECT COUNT(*) AS total
         FROM works w
         LEFT JOIN work_user_state us ON us.work_id = w.id
         ${whereSql}`,
    )
    .get(...params).total;

  const offset = (f.page - 1) * f.limit;
  const rows = db
    .prepare(
      `SELECT w.id, w.work_code, w.title, w.rel_path, w.primary_type, w.age_rating, w.release_date,
              w.circle_id, w.series_id, w.meta_status,
              c.name AS circle_name, s.name AS series_name, st.name_ko AS series_name_ko,
              tt.title_ko AS title_ko,
              us.status AS us_status, us.rating AS us_rating
         FROM works w
         LEFT JOIN work_user_state us ON us.work_id = w.id
         LEFT JOIN circles c ON c.id = w.circle_id
         LEFT JOIN series s ON s.id = w.series_id
         LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
         LEFT JOIN work_title_translations tt ON tt.work_id = w.id AND tt.lang = ?
         ${whereSql}
        ORDER BY ${SORT_SQL[f.sort]}
        LIMIT ? OFFSET ?`,
    )
    .all(lang, lang, ...params, f.limit, offset);

  const items = hydrateWorkItems(db, rows, lang);
  return { items, page: f.page, limit: f.limit, total };
}

// ---------- 폴더 탐색 (rel_path 기반, DB 스키마 변경 없음) ----------

function parseFolderPath(raw) {
  const input = raw === null || raw === undefined ? '' : String(raw);
  if (input.length > 1000) throw validationError('폴더 경로가 너무 깁니다.', { param: 'path' });
  if (/[\\\0\r\n]/.test(input)) throw validationError('폴더 경로가 올바르지 않습니다.', { param: 'path' });
  let trimmed = input;
  while (trimmed.startsWith('/')) trimmed = trimmed.slice(1);
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  if (trimmed === '') return { path: '', segments: [], prefix: '' };
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..' || seg.length > 255) {
      throw validationError('폴더 경로가 올바르지 않습니다.', { param: 'path' });
    }
  }
  const pathStr = segments.join('/');
  return { path: pathStr, segments, prefix: `${pathStr}/` };
}

export function listFolder(db, rawPath, lang = 'ko') {
  const { path: pathStr, segments, prefix } = parseFolderPath(rawPath);
  const prefixLike = `${escapeLike(prefix)}%`;

  // 폴더 존재 확인 + 하위 경로 순회 (작품 폴더 자신은 폴더로 취급하지 않는다)
  const pathRows = pathStr === ''
    ? db.prepare('SELECT rel_path FROM works WHERE is_missing = 0').all()
    : db
        .prepare("SELECT rel_path FROM works WHERE is_missing = 0 AND rel_path LIKE ? ESCAPE '\\'")
        .all(prefixLike);
  if (pathStr !== '' && pathRows.length === 0) throw notFound('폴더를 찾을 수 없습니다.');

  const folderCounts = new Map();
  for (const r of pathRows) {
    const rel = String(r.rel_path || '');
    const rest = prefix ? rel.slice(prefix.length) : rel;
    const parts = rest.split('/');
    if (parts.length > 1) {
      const name = parts[0];
      folderCounts.set(name, (folderCounts.get(name) ?? 0) + 1);
    }
  }
  const folders = [...folderCounts.entries()]
    .map(([name, work_count]) => ({
      name,
      path: pathStr ? `${pathStr}/${name}` : name,
      work_count,
    }))
    .sort((a, b) => naturalCompare(a.name, b.name));

  // 현재 폴더 바로 아래에 위치한 작품 (rel_path 의 마지막 구간이 작품 폴더명)
  const slashCount = segments.length;
  const directWhere = pathStr === ''
    ? "w.is_missing = 0 AND length(w.rel_path) - length(replace(w.rel_path, '/', '')) = ?"
    : "w.is_missing = 0 AND w.rel_path LIKE ? ESCAPE '\\' AND length(w.rel_path) - length(replace(w.rel_path, '/', '')) = ?";
  const directParams = pathStr === '' ? [slashCount] : [prefixLike, slashCount];
  const workRows = db
    .prepare(
      `SELECT w.id, w.work_code, w.title, w.rel_path, w.primary_type, w.age_rating, w.release_date,
              w.circle_id, w.series_id, w.meta_status,
              c.name AS circle_name, s.name AS series_name, st.name_ko AS series_name_ko,
              tt.title_ko AS title_ko,
              us.status AS us_status, us.rating AS us_rating
         FROM works w
         LEFT JOIN work_user_state us ON us.work_id = w.id
         LEFT JOIN circles c ON c.id = w.circle_id
         LEFT JOIN series s ON s.id = w.series_id
         LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
         LEFT JOIN work_title_translations tt ON tt.work_id = w.id AND tt.lang = ?
        WHERE ${directWhere}`,
    )
    .all(lang, lang, ...directParams);
  const works = hydrateWorkItems(db, workRows, lang).sort((a, b) =>
    naturalCompare(a.folder_name || a.title, b.folder_name || b.title),
  );

  const breadcrumbs = [{ name: '전체', path: '' }];
  let acc = '';
  for (const seg of segments) {
    acc = acc ? `${acc}/${seg}` : seg;
    breadcrumbs.push({ name: seg, path: acc });
  }
  const parent = segments.length === 0 ? null : segments.slice(0, -1).join('/');

  return {
    path: pathStr,
    parent,
    breadcrumbs,
    folders,
    works,
    total_works: pathRows.length,
  };
}

function hydrateWorkItems(db, rows, lang = 'ko') {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const tagsByWork = new Map();
  const countsByWork = new Map();
  const coverByWork = new Map();
  const thumbByWork = new Map();
  for (const part of chunk(ids, 500)) {
    const ph = placeholders(part.length);
    for (const r of db
      .prepare(
        `SELECT wt.work_id, t.id, t.name, t.source, tg.name_ko AS name_ko
           FROM work_tags wt JOIN tags t ON t.id = wt.tag_id
           LEFT JOIN tag_translations tg ON tg.tag_id = t.id AND tg.lang = ?
          WHERE wt.work_id IN (${ph})
          ORDER BY t.source, t.name`,
      )
      .all(lang, ...part)) {
      if (!tagsByWork.has(r.work_id)) tagsByWork.set(r.work_id, []);
      tagsByWork.get(r.work_id).push({ id: r.id, name: r.name, name_ko: r.name_ko ?? null, source: r.source });
    }
    for (const r of db
      .prepare(
        `SELECT work_id, media_kind, COUNT(*) AS cnt
           FROM media_files
          WHERE work_id IN (${ph}) AND is_hidden = 0
          GROUP BY work_id, media_kind`,
      )
      .all(...part)) {
      if (!countsByWork.has(r.work_id)) countsByWork.set(r.work_id, {});
      countsByWork.get(r.work_id)[r.media_kind] = r.cnt;
    }
    for (const r of db
      .prepare(
        `SELECT work_id, id, asset_kind FROM work_assets
          WHERE work_id IN (${ph}) AND asset_kind IN ('cover', 'thumb')
          ORDER BY work_id, sort_order, id`,
      )
      .all(...part)) {
      if (r.asset_kind === 'cover') {
        if (!coverByWork.has(r.work_id)) coverByWork.set(r.work_id, r.id);
      } else if (r.asset_kind === 'thumb') {
        if (!thumbByWork.has(r.work_id)) thumbByWork.set(r.work_id, r.id);
      }
    }
  }

  const assetUrl = (primary, fallback, workId) => {
    const id = primary.get(workId) ?? fallback.get(workId);
    return id !== undefined ? `/api/v1/assets/${id}` : null;
  };

  return rows.map((r) => ({
    id: r.id,
    work_code: r.work_code,
    title: r.title,
    title_ko: r.title_ko ?? null,
    folder_name: folderNameFromRelPath(r.rel_path),
    primary_type: r.primary_type,
    age_rating: r.age_rating,
    release_date: r.release_date,
    circle: r.circle_id ? { id: r.circle_id, name: r.circle_name } : null,
    series: r.series_id ? { id: r.series_id, name: r.series_name, name_ko: r.series_name_ko ?? null } : null,
    cover_url: assetUrl(coverByWork, thumbByWork, r.id),
    thumb_url: assetUrl(thumbByWork, coverByWork, r.id),
    media_counts: countsByWork.get(r.id) || {},
    tags: tagsByWork.get(r.id) || [],
    user_state: {
      status: r.us_status || 'unseen',
      rating: r.us_rating ?? null,
    },
  }));
}

export function serializeUserState(row) {
  if (!row) {
    return {
      status: 'unseen',
      rating: null,
      memo: null,
      play_count: 0,
      last_opened_at: null,
      updated_at: null,
    };
  }
  return {
    status: row.status,
    rating: row.rating ?? null,
    memo: row.memo ?? null,
    play_count: row.play_count,
    last_opened_at: row.last_opened_at ?? null,
    updated_at: row.updated_at,
  };
}

function serializeProgress(row) {
  if (!row) return null;
  return {
    position_sec: row.position_sec,
    page_index: row.page_index,
    page_total: row.page_total ?? null,
    is_completed: row.is_completed === 1,
    updated_at: row.updated_at,
  };
}

export function getWorkRow(db, workId) {
  return db.prepare('SELECT * FROM works WHERE id = ?').get(workId);
}

export function workDetail(db, workRow, lang = 'ko') {
  const w = workRow;
  const circle = w.circle_id
    ? db.prepare('SELECT id, name, source, external_id FROM circles WHERE id = ?').get(w.circle_id)
    : null;
  const series = w.series_id
    ? db
        .prepare(
          `SELECT s.id, s.name, s.source, s.external_id, st.name_ko AS name_ko
             FROM series s LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
            WHERE s.id = ?`,
        )
        .get(lang, w.series_id)
    : null;
  const titleTranslation = db
    .prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ? AND lang = ?')
    .get(w.id, lang);

  const tags = db
    .prepare(
      `SELECT t.id, t.name, t.source, t.category, tg.name_ko AS name_ko
         FROM work_tags wt JOIN tags t ON t.id = wt.tag_id
         LEFT JOIN tag_translations tg ON tg.tag_id = t.id AND tg.lang = ?
        WHERE wt.work_id = ? ORDER BY t.source, t.name`,
    )
    .all(lang, w.id);

  const people = db
    .prepare(
      `SELECT p.id, p.name, wp.role
         FROM work_people wp JOIN people p ON p.id = wp.person_id
        WHERE wp.work_id = ? ORDER BY wp.role, p.name`,
    )
    .all(w.id);

  const assets = db
    .prepare(
      `SELECT id, asset_kind, mime_type, width, height, sort_order, source_url
         FROM work_assets WHERE work_id = ?
        ORDER BY CASE asset_kind WHEN 'cover' THEN 0 WHEN 'thumb' THEN 1 WHEN 'sample' THEN 2 ELSE 3 END,
                 sort_order, id`,
    )
    .all(w.id)
    .map((a) => ({ ...a, url: `/api/v1/assets/${a.id}` }));

  const fileRows = db
    .prepare(
      `SELECT mf.*, mp.position_sec, mp.page_index, mp.page_total, mp.is_completed, mp.updated_at AS progress_updated_at,
              ft.file_name_ko
         FROM media_files mf
         LEFT JOIN media_progress mp ON mp.media_file_id = mf.id
         LEFT JOIN media_file_translations ft ON ft.media_file_id = mf.id AND ft.lang = ?
        WHERE mf.work_id = ?
        ORDER BY mf.media_kind, mf.disc_no, mf.sort_order, mf.file_name`,
    )
    .all(lang, w.id);

  const subtitleParents = new Map();
  for (const f of fileRows) {
    if (f.paired_media_id) {
      if (!subtitleParents.has(f.paired_media_id)) subtitleParents.set(f.paired_media_id, []);
      subtitleParents.get(f.paired_media_id).push(f.id);
    }
  }

  const filesByKind = {};
  for (const f of fileRows) {
    const kind = f.media_kind;
    if (!filesByKind[kind]) filesByKind[kind] = [];
    filesByKind[kind].push({
      id: f.id,
      file_name: f.file_name,
      file_name_ko: f.file_name_ko || null,
      ext: f.ext,
      media_kind: kind,
      mime_type: f.mime_type,
      size_bytes: f.size_bytes,
      duration_sec: f.duration_sec ?? null,
      width: f.width ?? null,
      height: f.height ?? null,
      disc_no: f.disc_no,
      sort_order: f.sort_order,
      paired_media_id: f.paired_media_id ?? null,
      lang: f.lang ?? null,
      is_missing: f.is_missing === 1,
      stream_url: `/api/v1/files/${f.id}/stream`,
      download_url: `/api/v1/files/${f.id}/download`,
      ...(kind === 'subtitle' ? { subtitle_url: `/api/v1/files/${f.id}/subtitle?format=vtt` } : {}),
      ...(subtitleParents.has(f.id) ? { subtitle_file_ids: subtitleParents.get(f.id) } : {}),
      progress: serializeProgress(
        f.progress_updated_at
          ? {
              position_sec: f.position_sec,
              page_index: f.page_index,
              page_total: f.page_total,
              is_completed: f.is_completed,
              updated_at: f.progress_updated_at,
            }
          : null,
      ),
    });
  }
  // 각 kind 내부를 자연어 숫자 정렬로 재정렬 (2 -> 10)
  for (const kind of Object.keys(filesByKind)) {
    filesByKind[kind].sort(
      (a, b) => a.disc_no - b.disc_no || naturalCompare(a.file_name, b.file_name) || a.id - b.id,
    );
  }

  const userState = db.prepare('SELECT * FROM work_user_state WHERE work_id = ?').get(w.id);

  return {
    id: w.id,
    work_code: w.work_code,
    source: w.source,
    storage_root_id: w.storage_root_id,
    rel_path: w.rel_path,
    title: w.title,
    title_ko: titleTranslation?.title_ko ?? null,
    folder_name: folderNameFromRelPath(w.rel_path),
    title_kana: w.title_kana ?? null,
    circle,
    series,
    primary_type: w.primary_type,
    primary_type_override: w.primary_type_override === 1,
    dlsite_work_type: w.dlsite_work_type ?? null,
    age_rating: w.age_rating,
    release_date: w.release_date ?? null,
    summary: w.summary ?? null,
    meta_status: w.meta_status,
    is_missing: w.is_missing === 1,
    added_at: w.added_at,
    updated_at: w.updated_at,
    tags,
    people,
    assets,
    media_files: filesByKind,
    user_state: serializeUserState(userState),
  };
}

export function getWorkDetailById(db, id, lang = 'ko') {
  const row = getWorkRow(db, id);
  if (!row) throw notFound('작품을 찾을 수 없습니다.');
  return workDetail(db, row, lang);
}

export function getWorkDetailByCode(db, code, lang = 'ko') {
  const normalized = String(code || '').trim().toUpperCase();
  let row = db.prepare('SELECT * FROM works WHERE work_code = ?').get(normalized);
  if (!row) row = db.prepare('SELECT * FROM works WHERE UPPER(work_code) = ?').get(normalized);
  if (!row) throw notFound('작품을 찾을 수 없습니다.');
  return workDetail(db, row, lang);
}

export function updateWorkState(db, workId, body, lang = 'ko') {
  const work = getWorkRow(db, workId);
  if (!work) throw notFound('작품을 찾을 수 없습니다.');

  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const allowedKeys = ['status', 'rating', 'memo', 'primary_type'];
  for (const k of Object.keys(body)) {
    if (!allowedKeys.includes(k)) {
      throw validationError(`허용되지 않은 필드입니다: ${k}`, { field: k, allowed: allowedKeys });
    }
  }
  if (!allowedKeys.some(has)) {
    throw validationError('수정할 필드가 없습니다.', { allowed: allowedKeys });
  }

  let status;
  if (has('status')) {
    if (!USER_STATUSES.includes(body.status)) {
      throw validationError('status 값이 올바르지 않습니다.', { field: 'status', allowed: USER_STATUSES });
    }
    status = body.status;
  }
  let rating;
  if (has('rating')) {
    if (body.rating !== null && !(Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5)) {
      throw validationError('rating 은 null 또는 1~5 정수여야 합니다.', { field: 'rating' });
    }
    rating = body.rating;
  }
  let memo;
  if (has('memo')) {
    if (body.memo !== null && typeof body.memo !== 'string') {
      throw validationError('memo 는 문자열 또는 null 이어야 합니다.', { field: 'memo' });
    }
    memo = body.memo;
  }
  let primaryType;
  if (has('primary_type')) {
    if (!PRIMARY_TYPES.includes(body.primary_type)) {
      throw validationError('primary_type 값이 올바르지 않습니다.', { field: 'primary_type', allowed: PRIMARY_TYPES });
    }
    primaryType = body.primary_type;
  }

  return tx(db, () => {
    const now = nowIso();
    const existing = db.prepare('SELECT * FROM work_user_state WHERE work_id = ?').get(workId);
    if (existing) {
      db.prepare(
        `UPDATE work_user_state
            SET status = ?, rating = ?, memo = ?, updated_at = ?
          WHERE work_id = ?`,
      ).run(
        status !== undefined ? status : existing.status,
        rating !== undefined ? rating : existing.rating,
        memo !== undefined ? memo : existing.memo,
        now,
        workId,
      );
    } else if (status !== undefined || rating !== undefined || memo !== undefined) {
      db.prepare(
        `INSERT INTO work_user_state (work_id, status, rating, memo, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(workId, status ?? 'unseen', rating ?? null, memo ?? null, now);
    }
    if (primaryType !== undefined) {
      db.prepare('UPDATE works SET primary_type = ?, primary_type_override = 1, updated_at = ? WHERE id = ?').run(
        primaryType,
        now,
        workId,
      );
    } else {
      db.prepare('UPDATE works SET updated_at = ? WHERE id = ?').run(now, workId);
    }
    rebuildFtsForWork(db, workId);
    return getWorkDetailById(db, workId, lang);
  });
}

export function addUserTag(db, workId, body) {
  const work = getWorkRow(db, workId);
  if (!work) throw notFound('작품을 찾을 수 없습니다.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name === '' || name.length > 100) {
    throw validationError('태그 name 은 1~100자의 문자열이어야 합니다.', { field: 'name' });
  }
  return tx(db, () => {
    let tag = db.prepare("SELECT id, name, source, category FROM tags WHERE source = 'user' AND name = ?").get(name);
    if (!tag) {
      const info = db.prepare("INSERT INTO tags (source, name, category) VALUES ('user', ?, 'genre')").run(name);
      tag = db.prepare('SELECT id, name, source, category FROM tags WHERE id = ?').get(Number(info.lastInsertRowid));
    }
    const exists = db.prepare('SELECT 1 AS x FROM work_tags WHERE work_id = ? AND tag_id = ?').get(workId, tag.id);
    if (!exists) {
      db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(workId, tag.id);
    }
    rebuildFtsForWork(db, workId);
    return { tag, linked: true, created: !exists };
  });
}

export function removeTagFromWork(db, workId, tagId) {
  const work = getWorkRow(db, workId);
  if (!work) throw notFound('작품을 찾을 수 없습니다.');
  return tx(db, () => {
    const info = db.prepare('DELETE FROM work_tags WHERE work_id = ? AND tag_id = ?').run(workId, tagId);
    if (Number(info.changes) === 0) throw notFound('작품에 연결된 태그가 아닙니다.');
    rebuildFtsForWork(db, workId);
    return true;
  });
}

export { rebuildFtsForWork };
