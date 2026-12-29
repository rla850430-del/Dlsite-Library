// 파일명(내부 파일 이름) 한국어 표시 번역: 후보 선택·검증·적용·통계
// - 원본 media_files.file_name 은 바꾸지 않고 media_file_translations.file_name_ko 에 표시용 번역만 저장한다(다운로드·스트리밍·디스크 파일명은 원본 그대로).
// - 번역 후보는 파일명에 일본어(가나/한자)가 포함된 지원 종류(audio/video/subtitle/image/document) 파일만 해당한다.
// - 표시 전용 데이터라 파일명에 쓸 수 없는 문자(\\ / : * ? " < > |)도 허용한다(HTML 은 React 가 이스케이프).
//   검증 규칙: 빈값·플레이스홀더 금지, 200자 이하, 제어문자 금지, 확장자 유지, 확장자 앞 이름 비어 있지 않음, 원문과 같으면 건너뜀.
import fs from 'node:fs';
import path from 'node:path';
import { tx, nowIso } from '../db.js';

export const FILE_TRANSLATION_KINDS = ['audio', 'video', 'subtitle', 'image', 'document'];
export const DEFAULT_FILE_TRANSLATION_KINDS = [...FILE_TRANSLATION_KINDS];
export const FILE_KIND_LABELS = {
  audio: '오디오',
  video: '영상',
  subtitle: '자막',
  image: '이미지',
  document: '문서',
};
export const MAX_FILE_NAME_LENGTH = 200;

// SQLite GLOB 범위로 일본어(히라가나·가타카나·한자) 포함 파일명 판별 (다른 쿼리와 공유)
export const FILE_NAME_JP_COND =
  "(mf.file_name GLOB '*[ぁ-ん]*' OR mf.file_name GLOB '*[ァ-ヶ]*' OR mf.file_name GLOB '*[一-龥]*')";

// 표시용 이름이므로 파일명 사용 불가 문자(\\ / : * ? " < > |)는 막지 않고 제어문자만 거부한다.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const PLACEHOLDER_BASE_RE = /^(?:[-–—_.·…\s]+|번역\s*(?:필요|문|결과|대상|중)?|원문|TODO|TBD|N\/?A|\?+|\.{2,})$/i;

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

function fileStamp(now) {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function nextBackupFile(dir, now) {
  fs.mkdirSync(dir, { recursive: true });
  const base = fileStamp(now);
  let name = `translations-before-${base}.json`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i += 1) name = `translations-before-${base}-${i}.json`;
  return path.join(dir, name);
}

function splitExt(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, i), ext: name.slice(i) };
}

// AI 가 만든 파일명 번역 검증. 반환: { ok: true, value } 또는 { ok: false, reason, detail }
export function validateFileNameTranslation(source, ko) {
  const src = String(source ?? '');
  const val = String(ko ?? '').trim();
  if (val === '') return { ok: false, reason: 'empty-or-placeholder', detail: null };
  if (val.length > MAX_FILE_NAME_LENGTH) {
    return { ok: false, reason: 'too-long', detail: `파일명이 너무 깁니다 (${val.length}자, 최대 ${MAX_FILE_NAME_LENGTH}자)` };
  }
  if (CONTROL_CHAR_RE.test(val)) {
    return { ok: false, reason: 'invalid-format', detail: '파일명에 제어문자가 포함되었습니다.' };
  }
  const srcParts = splitExt(src);
  const valParts = splitExt(val);
  if (PLACEHOLDER_BASE_RE.test(valParts.base.trim())) return { ok: false, reason: 'empty-or-placeholder', detail: null };
  if (srcParts.ext && valParts.ext.toLowerCase() !== srcParts.ext.toLowerCase()) {
    return { ok: false, reason: 'extension-changed', detail: `확장자를 유지해야 합니다 (원문 ${srcParts.ext}).` };
  }
  if (valParts.base.trim() === '') return { ok: false, reason: 'empty-or-placeholder', detail: '확장자 앞의 이름이 비어 있습니다.' };
  if (val === src) return { ok: false, reason: 'same-as-source', detail: null };
  return { ok: true, value: val };
}

function normalizeKinds(kinds) {
  const list = Array.isArray(kinds) && kinds.length > 0 ? kinds.filter((k) => FILE_TRANSLATION_KINDS.includes(k)) : [];
  const unique = [...new Set(list)];
  return unique.length > 0 ? unique : [...DEFAULT_FILE_TRANSLATION_KINDS];
}

// 파일명 번역 후보(일본어 포함 + 지원 종류 + 작업/이어보기 등에서 쓰는 실제 파일).
// scope: 'untranslated' → 번역 없는 파일만, 'changed' → 미번역 + 원본 파일명이 바뀐 기존 번역.
// limit: 숫자 또는 null/undefined(제한 없음, SQLite LIMIT -1). workId 를 주면 그 작품의 파일만.
export function selectFileTargets(
  db,
  { scope = 'untranslated', limit, kinds = DEFAULT_FILE_TRANSLATION_KINDS, workId = null, lang = 'ko' } = {},
) {
  const lim = limit === null || limit === undefined ? -1 : limit;
  const ks = normalizeKinds(kinds);
  const placeholders = ks.map(() => '?').join(', ');
  const cond =
    scope === 'changed'
      ? "(ft.media_file_id IS NULL OR (ft.source_file_name <> '' AND ft.source_file_name <> mf.file_name))"
      : 'ft.media_file_id IS NULL';
  const params = [lang, ...ks];
  let workCond = '';
  if (workId !== null && workId !== undefined) {
    workCond = 'AND mf.work_id = ?';
    params.push(workId);
  }
  const rows = db
    .prepare(
      `SELECT mf.id AS id, mf.file_name AS text, mf.media_kind AS media_kind, mf.work_id AS work_id, w.work_code AS code
         FROM media_files mf
         JOIN works w ON w.id = mf.work_id
         LEFT JOIN media_file_translations ft ON ft.media_file_id = mf.id AND ft.lang = ?
        WHERE mf.is_missing = 0 AND w.is_missing = 0
          AND mf.media_kind IN (${placeholders}) AND ${FILE_NAME_JP_COND}
          ${workCond} AND ${cond}
        ORDER BY mf.id
        LIMIT ?`,
    )
    .all(...params, lim);
  return rows.map((r) => ({
    id: Number(r.id),
    code: String(r.code),
    key: String(r.text),
    text: String(r.text),
    media_kind: r.media_kind,
    work_id: Number(r.work_id),
  }));
}

export function countFileTargets(
  db,
  { scope = 'untranslated', kinds = DEFAULT_FILE_TRANSLATION_KINDS, workId = null, lang = 'ko' } = {},
) {
  return selectFileTargets(db, { scope, limit: null, kinds, workId, lang }).length;
}

// 유형(파일 종류)별 파일명 번역 현황. total/translated/untranslated/changed + by_kind. lang 별로 집계.
export function getFileTranslationStats(db, kinds = DEFAULT_FILE_TRANSLATION_KINDS, lang = 'ko') {
  const ks = normalizeKinds(kinds);
  const rows = db
    .prepare(
      `SELECT mf.media_kind AS kind,
              COUNT(*) AS total,
              SUM(CASE WHEN ft.media_file_id IS NOT NULL THEN 1 ELSE 0 END) AS translated,
              SUM(CASE WHEN ft.media_file_id IS NOT NULL AND ft.source_file_name <> '' AND ft.source_file_name <> mf.file_name THEN 1 ELSE 0 END) AS changed
         FROM media_files mf
         JOIN works w ON w.id = mf.work_id
         LEFT JOIN media_file_translations ft ON ft.media_file_id = mf.id AND ft.lang = ?
        WHERE mf.is_missing = 0 AND w.is_missing = 0
          AND mf.media_kind IN (${ks.map(() => '?').join(', ')}) AND ${FILE_NAME_JP_COND}
        GROUP BY mf.media_kind`,
    )
    .all(lang, ...ks);
  const by_kind = {};
  for (const k of ks) by_kind[k] = { total: 0, translated: 0, untranslated: 0, changed: 0 };
  for (const r of rows) {
    const total = Number(r.total);
    const translated = Number(r.translated);
    by_kind[r.kind] = { total, translated, untranslated: total - translated, changed: Number(r.changed) };
  }
  const sum = (field) => ks.reduce((acc, k) => acc + by_kind[k][field], 0);
  const total = sum('total');
  const translated = sum('translated');
  return { total, translated, untranslated: total - translated, changed: sum('changed'), by_kind };
}

function isAppliedAction(a) {
  return a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource);
}

// 검증을 통과한 파일명 번역들을 백업 후 트랜잭션으로 적용한다.
// accepted: [{ id: mediaFileId, text: 원본 파일명(AI 가 본 값), value: 한국어 파일명 }]
// 반환: { applied, backupFile, actions:[{type:'files',id,key,value,source,previous,action,refreshSource}], skipped:[{id,key,reason,detail}] }
export function applyFileTranslationBatch(db, accepted, { backupDir = null, now = new Date(), lang = 'ko' } = {}) {
  const actions = [];
  const skipped = [];
  const lookup = db.prepare(
    `SELECT mf.id, mf.file_name, mf.work_id, w.work_code
       FROM media_files mf JOIN works w ON w.id = mf.work_id
      WHERE mf.id = ?`,
  );
  const existingStmt = db.prepare(
    'SELECT file_name_ko AS value, source_file_name AS source, updated_at FROM media_file_translations WHERE media_file_id = ? AND lang = ?',
  );
  const seen = new Set();
  for (const a of accepted) {
    const id = Number(a.id);
    if (!Number.isInteger(id) || seen.has(id)) {
      skipped.push({ id, key: String(a.text ?? ''), reason: 'duplicate', detail: null });
      continue;
    }
    seen.add(id);
    const row = lookup.get(id);
    if (!row) {
      skipped.push({ id, key: String(a.text ?? ''), reason: 'file-not-found', detail: null });
      continue;
    }
    if (row.file_name !== a.text) {
      skipped.push({ id, key: row.file_name, reason: 'source-changed', detail: `DB 파일명이 번역 시점과 다릅니다: ${row.file_name}` });
      continue;
    }
    const existing = existingStmt.get(id, lang);
    if (!existing) {
      actions.push({
        type: 'files',
        id,
        lang,
        key: row.file_name,
        value: a.value,
        source: row.file_name,
        previous: null,
        action: 'new',
        refreshSource: false,
      });
    } else if (existing.value === a.value) {
      actions.push({
        type: 'files',
        id,
        lang,
        key: row.file_name,
        value: a.value,
        source: row.file_name,
        previous: existing.value,
        action: 'unchanged',
        refreshSource: existing.source !== row.file_name,
      });
    } else {
      actions.push({
        type: 'files',
        id,
        lang,
        key: row.file_name,
        value: a.value,
        source: row.file_name,
        previous: existing.value,
        action: 'update',
        refreshSource: false,
      });
    }
  }

  const toApply = actions.filter(isAppliedAction);
  let backupFile = null;
  if (toApply.length === 0) return { applied: 0, backupFile, actions, skipped };

  if (backupDir) {
    backupFile = nextBackupFile(backupDir, now);
    const existing = { titles: [], tags: [], series: [], files: [] };
    const selectOld = db.prepare(
      'SELECT media_file_id AS id, lang, file_name_ko AS value, source_file_name AS source, updated_at FROM media_file_translations WHERE media_file_id = ? AND lang = ?',
    );
    for (const a of toApply) {
      const prev = selectOld.get(a.id, a.lang || lang);
      if (prev) existing.files.push(prev);
    }
    fs.writeFileSync(
      backupFile,
      `${JSON.stringify(
        {
          created_at: nowIso(),
          note: '적용 전 기존 번역 행(파일명 포함). 복원: existing 행을 UPDATE, existing 에 없던 신규 항목은 DELETE.',
          existing,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  const ts = nowIso();
  tx(db, () => {
    const upsert = db.prepare(
      `INSERT INTO media_file_translations (media_file_id, lang, file_name_ko, source_file_name, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(media_file_id, lang) DO UPDATE SET
         file_name_ko = excluded.file_name_ko,
         source_file_name = excluded.source_file_name,
         updated_at = excluded.updated_at`,
    );
    for (const a of toApply) upsert.run(a.id, a.lang || lang, a.value, a.source, ts);
  });

  return { applied: toApply.length, backupFile, actions, skipped };
}
