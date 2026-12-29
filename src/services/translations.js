// 한국어 번역 표시명: 내보내기(미번역만/전체/변경분/미내보내기) · 가져오기(검증 → 백업 → 트랜잭션 적용 → FTS 재색인)
import fs from 'node:fs';
import path from 'node:path';
import { tx, nowIso } from '../db.js';
import { validationError } from '../errors.js';
import { rebuildFtsForWork } from './fts.js';
import { folderNameFromRelPath } from './works.js';
import { getFileTranslationStats } from './file-translations.js';
import { ZipReadError, buildZipStore, readZipEntries } from './zip.js';

export const TRANSLATION_TYPES = ['titles', 'tags', 'series'];
export const DEFAULT_CHUNK_SIZE = 300;

const TYPE_LABELS = { titles: '작품 제목', tags: '태그명', series: '시리즈명' };

function normalizeType(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'title' || s === 'titles') return 'titles';
  if (s === 'tag' || s === 'tags') return 'tags';
  if (s === 'series') return 'series';
  return null;
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

function fileStamp(now) {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// ---------- 마크다운 형식 ----------
// 항목 키와 번역 블록을 HTML 주석으로 표시해 외부 번역 도구가 본문을 바꿔도 대응이 유지되게 한다.
const ENTRY_SOURCE =
  '<!--\\s*dlib\\s*:\\s*(titles?|tags?|series)\\s*:\\s*(\\d+)(?:\\s*:\\s*([A-Za-z0-9_-]+))?\\s*-->';
const START_SOURCE = '<!--\\s*dlib\\s*:\\s*ko\\s*:\\s*start\\s*-->';
const END_SOURCE = '<!--\\s*dlib\\s*:\\s*ko\\s*:\\s*end\\s*-->';
const HEADER_SOURCE = '<!--\\s*dlib-translation-export\\s+v1\\s*\\|([^>]*)-->';

export function detectTranslationType(text) {
  const header = new RegExp(HEADER_SOURCE, 'i').exec(text);
  if (header) {
    const m = /type\s*=\s*(titles?|tags?|series)/i.exec(header[1]);
    if (m) return normalizeType(m[1]);
  }
  const first = new RegExp(ENTRY_SOURCE, 'i').exec(text);
  return first ? normalizeType(first[1]) : null;
}

export function parseTranslationMarkdown(text) {
  const type = detectTranslationType(text);
  const entryRe = new RegExp(ENTRY_SOURCE, 'gi');
  const matches = [...text.matchAll(entryRe)];
  const startRe = new RegExp(START_SOURCE, 'i');
  const endRe = new RegExp(END_SOURCE, 'i');
  const entries = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const entryType = normalizeType(m[1]);
    const bodyStart = m.index + m[0].length;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const body = text.slice(bodyStart, bodyEnd);
    const s = startRe.exec(body);
    const rest = s ? body.slice(s.index + s[0].length) : '';
    const e = s ? endRe.exec(rest) : null;
    let value = null;
    let error = null;
    if (!s || !e) {
      error = 'missing-markers';
    } else {
      value = rest
        .slice(0, e.index)
        .replace(/\s+/g, ' ')
        .trim();
      if (value === '') error = 'empty';
    }
    entries.push({
      type: entryType,
      id: Number(m[2]),
      code: m[3] ? m[3].toUpperCase() : null,
      value,
      error,
    });
  }
  return { type: type || entries[0]?.type || null, entries };
}

const PLACEHOLDER_RE =
  /^(?:[-–—_.·…\s]+|번역\s*(?:필요|문|결과|대상|중)?|한국어\s*(?:제목|이름|명|번역)?|원문|원제|폴더명|TODO|TBD|N\/?A|\?+|\.{2,})$/i;

export function isPlaceholderTranslation(value) {
  const v = String(value ?? '').trim();
  if (v === '') return true;
  return PLACEHOLDER_RE.test(v);
}

export function renderTranslationMarkdown(type, entries, meta) {
  const lines = [];
  lines.push(`# DLsite 번역 목록 — ${TYPE_LABELS[type]} (${meta.chunk}/${meta.chunks} · ${entries.length}건)`);
  lines.push(
    `<!-- dlib-translation-export v1 | type=${type} | batch=${meta.batch} | chunk=${meta.chunk}/${meta.chunks} | count=${entries.length} -->`,
  );
  lines.push('');
  lines.push('번역 방법: 각 항목의 `dlib:ko:start` 주석과 `dlib:ko:end` 주석 사이에만 한국어 번역을 넣어 주세요.');
  lines.push('항목 키(`dlib:...` 주석)와 마커는 바꾸지 마세요. 번역하지 않은 항목은 비워 두면 됩니다.');
  lines.push('');
  for (const e of entries) {
    if (type === 'titles') {
      lines.push(`<!-- dlib:titles:${e.id}:${e.work_code} -->`);
      lines.push(`## ${e.id} · ${e.work_code}`);
      lines.push(`- 원제: ${e.title}`);
      lines.push(`- 폴더명: ${e.folder_name}`);
    } else {
      lines.push(`<!-- dlib:${type}:${e.id} -->`);
      lines.push(`## ${e.id} · ${e.name}`);
      lines.push(`- 원문: ${e.name}`);
    }
    lines.push('');
    lines.push('한국어 번역:');
    lines.push('<!-- dlib:ko:start -->');
    lines.push('');
    lines.push('<!-- dlib:ko:end -->');
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

// ---------- 현황 ----------

export function getTranslationStats(db, lang = 'ko') {
  const n = (sql, ...params) => db.prepare(sql).get(...params).c;
  const worksTotal = n('SELECT COUNT(*) AS c FROM works WHERE is_missing = 0');
  const titlesTranslated = n(
    'SELECT COUNT(*) AS c FROM work_title_translations tt JOIN works w ON w.id = tt.work_id WHERE w.is_missing = 0 AND tt.lang = ?',
    lang,
  );
  const titlesChanged = n(
    `SELECT COUNT(*) AS c FROM work_title_translations tt JOIN works w ON w.id = tt.work_id
      WHERE w.is_missing = 0 AND tt.lang = ? AND tt.source_title <> '' AND tt.source_title <> w.title`,
    lang,
  );
  const tagsTotal = n('SELECT COUNT(*) AS c FROM tags');
  const tagsTranslated = n(
    'SELECT COUNT(*) AS c FROM tag_translations tg JOIN tags t ON t.id = tg.tag_id WHERE tg.lang = ?',
    lang,
  );
  const tagsChanged = n(
    `SELECT COUNT(*) AS c FROM tag_translations tg JOIN tags t ON t.id = tg.tag_id
      WHERE tg.lang = ? AND tg.source_name <> '' AND tg.source_name <> t.name`,
    lang,
  );
  const seriesTotal = n('SELECT COUNT(*) AS c FROM series');
  const seriesTranslated = n(
    'SELECT COUNT(*) AS c FROM series_translations st JOIN series s ON s.id = st.series_id WHERE st.lang = ?',
    lang,
  );
  const seriesChanged = n(
    `SELECT COUNT(*) AS c FROM series_translations st JOIN series s ON s.id = st.series_id
      WHERE st.lang = ? AND st.source_name <> '' AND st.source_name <> s.name`,
    lang,
  );
  const build = (total, translated, changed) => ({
    total,
    translated,
    untranslated: total - translated,
    changed,
  });
  return {
    lang,
    titles: build(worksTotal, titlesTranslated, titlesChanged),
    tags: build(tagsTotal, tagsTranslated, tagsChanged),
    series: build(seriesTotal, seriesTranslated, seriesChanged),
    // 파일명 번역(내보내기/가져오기 대상 아님, AI 번역 전용) — 지원 5종 중 일본어 파일명만 집계
    files: getFileTranslationStats(db, undefined, lang),
  };
}

// ---------- 내보내기 ----------

export function collectExportedIds(historyDir, lang = 'ko') {
  const out = { titles: new Set(), tags: new Set(), series: new Set() };
  if (!historyDir || !fs.existsSync(historyDir)) return out;
  for (const name of fs.readdirSync(historyDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(historyDir, name), 'utf8'));
      // 언어별로 내보내기 이력을 분리한다(구 이력은 lang 없음 = ko).
      if ((j.lang || 'ko') !== lang) continue;
      for (const type of TRANSLATION_TYPES) {
        for (const id of j.types?.[type] || []) out[type].add(Number(id));
      }
    } catch {
      // 손상된 이력 파일은 무시한다
    }
  }
  return out;
}

export function selectExportTargets(db, opts = {}) {
  const { all = false, changed = false, exclude = null, types = TRANSLATION_TYPES, lang = 'ko' } = opts;
  const result = { titles: [], tags: [], series: [] };

  if (types.includes('titles')) {
    const cond = all
      ? '1 = 1'
      : changed
        ? "(tt.work_id IS NULL OR (tt.source_title <> '' AND tt.source_title <> w.title))"
        : 'tt.work_id IS NULL';
    const rows = db
      .prepare(
        `SELECT w.id, w.work_code, w.title, w.rel_path
           FROM works w
           LEFT JOIN work_title_translations tt ON tt.work_id = w.id AND tt.lang = ?
          WHERE w.is_missing = 0 AND ${cond}
          ORDER BY w.id`,
      )
      .all(lang);
    result.titles = rows
      .filter((r) => !exclude?.titles?.has(r.id))
      .map((r) => ({
        id: r.id,
        work_code: r.work_code,
        title: r.title,
        folder_name: folderNameFromRelPath(r.rel_path),
      }));
  }

  if (types.includes('tags')) {
    const cond = all
      ? '1 = 1'
      : changed
        ? "(tg.tag_id IS NULL OR (tg.source_name <> '' AND tg.source_name <> t.name))"
        : 'tg.tag_id IS NULL';
    const rows = db
      .prepare(
        `SELECT t.id, t.name
           FROM tags t
           LEFT JOIN tag_translations tg ON tg.tag_id = t.id AND tg.lang = ?
          WHERE ${cond}
          ORDER BY t.id`,
      )
      .all(lang);
    result.tags = rows
      .filter((r) => !exclude?.tags?.has(r.id))
      .map((r) => ({ id: r.id, name: r.name }));
  }

  if (types.includes('series')) {
    const cond = all
      ? '1 = 1'
      : changed
        ? "(st.series_id IS NULL OR (st.source_name <> '' AND st.source_name <> s.name))"
        : 'st.series_id IS NULL';
    const rows = db
      .prepare(
        `SELECT s.id, s.name
           FROM series s
           LEFT JOIN series_translations st ON st.series_id = s.id AND st.lang = ?
          WHERE ${cond}
          ORDER BY s.id`,
      )
      .all(lang);
    result.series = rows
      .filter((r) => !exclude?.series?.has(r.id))
      .map((r) => ({ id: r.id, name: r.name }));
  }

  return result;
}

function uniqueBatchId(now, batchesToPaths) {
  const base = fileStamp(now);
  let batch = base;
  for (let i = 2; batchesToPaths(batch).some((p) => p && fs.existsSync(p)); i += 1) {
    batch = `${base}-${i}`;
  }
  return batch;
}

export function exportTranslations(db, opts = {}) {
  const {
    outDir,
    historyDir = null,
    types = TRANSLATION_TYPES,
    all = false,
    includeChanged = false,
    sinceLastExport = false,
    chunkSize = DEFAULT_CHUNK_SIZE,
    batch = null,
    lang = 'ko',
    now = new Date(),
  } = opts;
  if (!outDir) throw new Error('outDir 가 필요합니다.');
  const validTypes = types.filter((t) => TRANSLATION_TYPES.includes(t));
  if (validTypes.length === 0) throw new Error(`내보낼 유형이 없습니다: ${types.join(', ')}`);
  if (!Number.isInteger(chunkSize) || chunkSize < 1) throw new Error('chunkSize 는 1 이상의 정수여야 합니다.');

  const exclude = sinceLastExport ? collectExportedIds(historyDir, lang) : null;
  const targets = selectExportTargets(db, { types: validTypes, all, changed: includeChanged, exclude, lang });
  const counts = Object.fromEntries(validTypes.map((t) => [t, targets[t].length]));
  if (validTypes.every((t) => targets[t].length === 0)) {
    return { batch: null, outDir: null, manifest: null, targets, counts };
  }

  // 기존 manifest 가 있는 폴더에는 덮어쓰지 않는다
  if (fs.existsSync(path.join(outDir, 'manifest.json'))) {
    throw new Error(`출력 폴더에 이미 manifest.json 이 있습니다: ${outDir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const batchId =
    batch ||
    uniqueBatchId(now, (b) => [
      historyDir ? path.join(historyDir, `${b}.json`) : null,
      path.join(outDir, 'manifest.json'),
    ]);

  const manifest = {
    format: 'dlib-translation-export',
    version: 1,
    batch: batchId,
    lang,
    created_at: nowIso(),
    options: {
      types: validTypes,
      lang,
      all,
      include_changed: includeChanged,
      since_last_export: sinceLastExport,
      chunk_size: chunkSize,
    },
    counts: {},
    files: {},
  };

  for (const type of validTypes) {
    const entries = targets[type];
    manifest.counts[type] = entries.length;
    manifest.files[type] = [];
    if (entries.length === 0) continue;
    // 청크 분할은 제목에만 적용한다(태그·시리즈는 한 파일로 내보낸다).
    const chunks = type === 'titles' ? chunkArray(entries, chunkSize) : [entries];
    chunks.forEach((entriesChunk, i) => {
      const filename = `${type}-${pad(i + 1, 3)}.md`;
      const md = renderTranslationMarkdown(type, entriesChunk, {
        batch: batchId,
        chunk: i + 1,
        chunks: chunks.length,
      });
      fs.writeFileSync(path.join(outDir, filename), md, 'utf8');
      manifest.files[type].push({ file: filename, count: entriesChunk.length, ids: entriesChunk.map((e) => e.id) });
    });
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const anyExported = validTypes.some((t) => targets[t].length > 0);
  if (anyExported && historyDir) {
    fs.mkdirSync(historyDir, { recursive: true });
    const history = {
      batch: batchId,
      lang,
      created_at: manifest.created_at,
      types: Object.fromEntries(validTypes.map((t) => [t, targets[t].map((e) => e.id)])),
    };
    fs.writeFileSync(path.join(historyDir, `${batchId}.json`), `${JSON.stringify(history, null, 2)}\n`, 'utf8');
  }

  return { batch: batchId, outDir, manifest, targets, counts: manifest.counts };
}

// ---------- 가져오기 ----------

export function collectImportFiles(inputs) {
  const files = [];
  for (const input of inputs) {
    const st = fs.statSync(input);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(input).sort()) {
        if (/\.md$/i.test(name) && !/^readme\.md$/i.test(name)) files.push(path.join(input, name));
      }
    } else {
      files.push(input);
    }
  }
  return files;
}

function emptyCounters() {
  return { entries: 0, new: 0, update: 0, unchanged: 0, skipped: 0 };
}

export function planTranslationImport(db, files, { overwrite = false, lang = 'ko' } = {}) {
  const byType = {
    titles: emptyCounters(),
    tags: emptyCounters(),
    series: emptyCounters(),
  };
  const totals = emptyCounters();
  const actions = [];
  const skipped = [];
  const fileReports = [];
  const seen = new Set();

  const skip = (entry, reason, detail = null) => {
    totals.skipped += 1;
    if (byType[entry.type]) byType[entry.type].skipped += 1;
    skipped.push({ type: entry.type, id: entry.id, code: entry.code || null, reason, detail, file: entry.file });
  };

  const lookup = {
    titles: (id) => db.prepare('SELECT id, work_code, title FROM works WHERE id = ?').get(id),
    tags: (id) => db.prepare('SELECT id, name FROM tags WHERE id = ?').get(id),
    series: (id) => db.prepare('SELECT id, name FROM series WHERE id = ?').get(id),
  };
  const existingRow = {
    titles: (id) =>
      db
        .prepare('SELECT title_ko AS value, source_title AS source FROM work_title_translations WHERE work_id = ? AND lang = ?')
        .get(id, lang),
    tags: (id) =>
      db.prepare('SELECT name_ko AS value, source_name AS source FROM tag_translations WHERE tag_id = ? AND lang = ?').get(id, lang),
    series: (id) =>
      db
        .prepare('SELECT name_ko AS value, source_name AS source FROM series_translations WHERE series_id = ? AND lang = ?')
        .get(id, lang),
  };

  for (const file of files) {
    // 파일은 디스크 경로 문자열 또는 메모리의 { name, text } (앱 내 업로드) 모두 허용한다.
    const label = typeof file === 'string' ? file : String(file?.name ?? '(업로드 파일)');
    let text;
    if (typeof file === 'string') {
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (err) {
        fileReports.push({ file: label, type: null, entries: 0, error: `read-error: ${err.message}` });
        totals.skipped += 1;
        skipped.push({ type: null, id: null, reason: 'read-error', detail: err.message, file: label });
        continue;
      }
    } else {
      text = String(file?.text ?? '');
    }
    const parsed = parseTranslationMarkdown(text);
    fileReports.push({ file: label, type: parsed.type, entries: parsed.entries.length, error: null });
    if (!parsed.type || parsed.entries.length === 0) {
      skipped.push({ type: null, id: null, reason: 'no-entries', detail: '내보내기 마커를 찾지 못했습니다.', file: label });
      continue;
    }

    for (const raw of parsed.entries) {
      const entry = { ...raw, file: label };
      if (!TRANSLATION_TYPES.includes(entry.type)) {
        skip(entry, 'unknown-type');
        continue;
      }
      totals.entries += 1;
      byType[entry.type].entries += 1;

      if (entry.error === 'missing-markers') {
        skip(entry, 'missing-markers', 'dlib:ko:start/end 마커가 없습니다.');
        continue;
      }
      if (entry.error === 'empty' || isPlaceholderTranslation(entry.value)) {
        skip(entry, 'empty-or-placeholder');
        continue;
      }

      const row = lookup[entry.type](entry.id);
      if (!row) {
        skip(entry, `${entry.type === 'titles' ? 'work' : entry.type.slice(0, -1)}-not-found`);
        continue;
      }
      let source;
      let key;
      if (entry.type === 'titles') {
        if (!entry.code || row.work_code.toUpperCase() !== entry.code.toUpperCase()) {
          skip(entry, 'work-code-mismatch', `DB=${row.work_code} / 파일=${entry.code ?? '(없음)'}`);
          continue;
        }
        source = row.title;
        key = row.work_code;
        // 제목은 원문 그대로면 미번역으로 간주한다(태그·시리즈는 원문=번역이 정상일 수 있어 허용).
        if (entry.value === source) {
          skip(entry, 'same-as-source');
          continue;
        }
      } else {
        source = row.name;
        key = row.name;
      }

      const dedupeKey = `${entry.type}:${row.id}`;
      if (seen.has(dedupeKey)) {
        skip(entry, 'duplicate');
        continue;
      }
      seen.add(dedupeKey);

      const existing = existingRow[entry.type](row.id);
      if (!existing) {
        actions.push({
          type: entry.type,
          id: row.id,
          lang,
          key,
          value: entry.value,
          source,
          previous: null,
          action: 'new',
          refreshSource: false,
        });
        totals.new += 1;
        byType[entry.type].new += 1;
      } else if (existing.value === entry.value) {
        actions.push({
          type: entry.type,
          id: row.id,
          lang,
          key,
          value: entry.value,
          source,
          previous: existing.value,
          action: 'unchanged',
          refreshSource: existing.source !== source,
        });
        totals.unchanged += 1;
        byType[entry.type].unchanged += 1;
      } else if (overwrite) {
        actions.push({
          type: entry.type,
          id: row.id,
          lang,
          key,
          value: entry.value,
          source,
          previous: existing.value,
          action: 'update',
          refreshSource: false,
        });
        totals.update += 1;
        byType[entry.type].update += 1;
      } else {
        skip(entry, 'existing-different', '기존 번역과 다릅니다. 덮어쓰려면 --overwrite 를 사용하세요.');
      }
    }
  }

  return { lang, files: fileReports, totals, byType, actions, skipped };
}

function nextBackupFile(dir, now) {
  fs.mkdirSync(dir, { recursive: true });
  const base = fileStamp(now);
  let name = `translations-before-${base}.json`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i += 1) name = `translations-before-${base}-${i}.json`;
  return path.join(dir, name);
}

export function applyTranslationImport(db, plan, { backupDir = null, backupDbPath = null, now = new Date() } = {}) {
  const planLang = plan.lang || 'ko';
  const toApply = plan.actions.filter(
    (a) => a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource),
  );
  let backupFile = null;
  let dbBackupFile = null;

  // 전체 DB 스냅샷(선택) — WAL 내용까지 포함하는 일관된 사본
  if (backupDbPath && toApply.length > 0) {
    const target = path.resolve(backupDbPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    dbBackupFile = target;
  }

  if (toApply.length === 0) {
    return { applied: 0, ftsRebuilt: 0, backupFile, dbBackupFile };
  }

  if (backupDir) {
    backupFile = nextBackupFile(backupDir, now);
    const existing = { titles: [], tags: [], series: [] };
    const selectOld = {
      titles: () =>
        db.prepare(
          'SELECT work_id AS id, lang, title_ko AS value, source_title AS source, updated_at FROM work_title_translations WHERE work_id = ? AND lang = ?',
        ),
      tags: () =>
        db.prepare(
          'SELECT tag_id AS id, lang, name_ko AS value, source_name AS source, updated_at FROM tag_translations WHERE tag_id = ? AND lang = ?',
        ),
      series: () =>
        db.prepare(
          'SELECT series_id AS id, lang, name_ko AS value, source_name AS source, updated_at FROM series_translations WHERE series_id = ? AND lang = ?',
        ),
    };
    for (const a of toApply) {
      const prev = selectOld[a.type]().get(a.id, a.lang || planLang);
      if (prev) existing[a.type].push(prev);
    }
    fs.writeFileSync(
      backupFile,
      `${JSON.stringify(
        {
          created_at: nowIso(),
          note: '적용 전 기존 번역 행. 복원: existing 행을 UPDATE, existing 에 없던 신규 항목은 DELETE.',
          existing,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  const ts = nowIso();
  const ftsWorks = new Set();
  let applied = 0;

  tx(db, () => {
    const upsertTitle = db.prepare(
      `INSERT INTO work_title_translations (work_id, lang, title_ko, source_title, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(work_id, lang) DO UPDATE SET
         title_ko = excluded.title_ko, source_title = excluded.source_title, updated_at = excluded.updated_at`,
    );
    const upsertTag = db.prepare(
      `INSERT INTO tag_translations (tag_id, lang, name_ko, source_name, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tag_id, lang) DO UPDATE SET
         name_ko = excluded.name_ko, source_name = excluded.source_name, updated_at = excluded.updated_at`,
    );
    const upsertSeries = db.prepare(
      `INSERT INTO series_translations (series_id, lang, name_ko, source_name, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(series_id, lang) DO UPDATE SET
         name_ko = excluded.name_ko, source_name = excluded.source_name, updated_at = excluded.updated_at`,
    );
    const tagWorks = db.prepare('SELECT work_id FROM work_tags WHERE tag_id = ?');
    const seriesWorks = db.prepare('SELECT id AS work_id FROM works WHERE series_id = ?');

    for (const a of toApply) {
      const aLang = a.lang || planLang;
      if (a.type === 'titles') {
        upsertTitle.run(a.id, aLang, a.value, a.source, ts);
        ftsWorks.add(a.id);
      } else if (a.type === 'tags') {
        upsertTag.run(a.id, aLang, a.value, a.source, ts);
        for (const r of tagWorks.all(a.id)) ftsWorks.add(r.work_id);
      } else {
        upsertSeries.run(a.id, aLang, a.value, a.source, ts);
        for (const r of seriesWorks.all(a.id)) ftsWorks.add(r.work_id);
      }
      applied += 1;
    }
    for (const workId of ftsWorks) rebuildFtsForWork(db, workId);
  });

  return { applied, ftsRebuilt: ftsWorks.size, backupFile, dbBackupFile };
}

// ---------- 앱 내 내보내기 (웹 API 용) ----------
// 모든 파일은 translationsRoot(= DLIB_TRANSLATIONS_DIR, 기본 data/translations) 아래에서만 읽고 쓴다.
// 클라이언트가 보낸 경로는 사용하지 않으며 배치 ID·파일명은 고정 형식만 허용한다.

const BATCH_RE = /^[0-9]{8}-[0-9]{6}(?:-[0-9]+)?$/;
const EXPORT_DIR_RE = /^export-[0-9]{8}-[0-9]{6}(?:-[0-9]+)?$/;
// 청크는 3자리 zero-pad 이지만 1000개 이상이면 자릿수가 늘어난다(titles-1000.md 허용, 0001 같은 선행 0 4자리는 불허).
const EXPORT_MD_RE = /^(?:titles|tags|series)-(?:[0-9]{3}|[1-9][0-9]{3,})\.md$/;
const EXPORT_FILE_RE = /^(?:manifest\.json|(?:titles|tags|series)-(?:[0-9]{3}|[1-9][0-9]{3,})\.md)$/;

export function isValidExportBatch(batch) {
  return typeof batch === 'string' && BATCH_RE.test(batch);
}

export function isValidExportFileName(name) {
  return typeof name === 'string' && EXPORT_FILE_RE.test(name);
}

function readManifest(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (
      manifest &&
      manifest.format === 'dlib-translation-export' &&
      manifest.version === 1 &&
      isValidExportBatch(manifest.batch)
    ) {
      return manifest;
    }
  } catch {
    // 손상된 manifest 는 없는 것으로 간주한다
  }
  return null;
}

function manifestFileNames(manifest) {
  const names = [];
  for (const type of TRANSLATION_TYPES) {
    const list = Array.isArray(manifest?.files?.[type]) ? manifest.files[type] : [];
    for (const f of list) {
      if (f && EXPORT_MD_RE.test(f.file) && !names.includes(f.file)) names.push(f.file);
    }
  }
  return names;
}

export function listExportBatches(translationsRoot) {
  if (!translationsRoot || !fs.existsSync(translationsRoot)) return [];
  const out = [];
  for (const dirName of fs.readdirSync(translationsRoot)) {
    if (!EXPORT_DIR_RE.test(dirName)) continue;
    const dir = path.join(translationsRoot, dirName);
    let st;
    try {
      st = fs.statSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    const manifest = readManifest(dir);
    if (!manifest) continue;
    const files = [];
    let totalBytes = 0;
    for (const type of TRANSLATION_TYPES) {
      const list = Array.isArray(manifest.files?.[type]) ? manifest.files[type] : [];
      for (const f of list) {
        if (!f || typeof f.file !== 'string' || !EXPORT_MD_RE.test(f.file)) continue;
        let size = 0;
        try {
          size = fs.statSync(path.join(dir, f.file)).size;
        } catch {
          // 파일이 사라진 경우 크기 0 으로 표시
        }
        files.push({ type, file: f.file, count: Number(f.count) || 0, size });
        totalBytes += size;
      }
    }
    let manifestSize = 0;
    try {
      manifestSize = fs.statSync(path.join(dir, 'manifest.json')).size;
    } catch {
      // ignore
    }
    totalBytes += manifestSize;
    out.push({
      batch: manifest.batch,
      dir_name: dirName,
      lang: manifest.lang || manifest.options?.lang || 'ko',
      created_at: manifest.created_at || null,
      options: manifest.options || {},
      counts: manifest.counts || {},
      files,
      manifest: { file: 'manifest.json', size: manifestSize },
      total_bytes: totalBytes,
    });
  }
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.dir_name.localeCompare(a.dir_name));
  return out;
}

export function findExportBatch(translationsRoot, batch) {
  if (!translationsRoot || !isValidExportBatch(batch) || !fs.existsSync(translationsRoot)) return null;
  const direct = path.join(translationsRoot, `export-${batch}`);
  const directManifest = readManifest(direct);
  if (directManifest && directManifest.batch === batch) return { dir: direct, manifest: directManifest };
  for (const dirName of fs.readdirSync(translationsRoot)) {
    if (!EXPORT_DIR_RE.test(dirName)) continue;
    const dir = path.join(translationsRoot, dirName);
    const manifest = readManifest(dir);
    if (manifest && manifest.batch === batch) return { dir, manifest };
  }
  return null;
}

// 반환: { path, manifest } 또는 { error: 'invalid-batch' | 'invalid-file' | 'not-found' }
export function resolveExportFile(translationsRoot, batch, fileName) {
  if (!isValidExportBatch(batch)) return { error: 'invalid-batch' };
  if (!isValidExportFileName(fileName)) return { error: 'invalid-file' };
  const found = findExportBatch(translationsRoot, batch);
  if (!found) return { error: 'not-found' };
  if (fileName !== 'manifest.json' && !manifestFileNames(found.manifest).includes(fileName)) {
    return { error: 'not-found' };
  }
  const dirResolved = path.resolve(found.dir);
  const filePath = path.resolve(dirResolved, fileName);
  if (path.dirname(filePath) !== dirResolved) return { error: 'invalid-file' };
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return { error: 'not-found' };
  }
  if (!st.isFile()) return { error: 'not-found' };
  return { path: filePath, manifest: found.manifest };
}

export function buildExportArchive(translationsRoot, batch) {
  const found = findExportBatch(translationsRoot, batch);
  if (!found) return null;
  const entries = [];
  for (const name of [...manifestFileNames(found.manifest), 'manifest.json']) {
    const fp = path.resolve(found.dir, name);
    if (path.dirname(fp) !== path.resolve(found.dir)) continue;
    if (!fs.existsSync(fp)) continue;
    entries.push({ name, data: fs.readFileSync(fp) });
  }
  if (entries.length === 0) return null;
  return {
    filename: `dlib-translation-${batch}.zip`,
    buffer: buildZipStore(entries),
    manifest: found.manifest,
  };
}

// 내보내기 배치 삭제: translationsRoot 바로 아래의 export-<batch>/ 폴더와 history/<batch>.json 을 함께 지운다.
// (이력을 남기면 --since-last-export 가 삭제한 배치의 항목을 계속 제외하므로 이력도 함께 삭제한다.)
// 반환: { deleted: true, batch, folder, history_removed } 또는 { error: 'invalid-batch'|'not-found'|'delete-failed', message? }
export function deleteExportBatch(translationsRoot, batch) {
  if (!isValidExportBatch(batch)) return { error: 'invalid-batch' };
  if (!translationsRoot || !fs.existsSync(translationsRoot)) return { error: 'not-found' };
  const found = findExportBatch(translationsRoot, batch);
  if (!found) return { error: 'not-found' };
  const rootResolved = path.resolve(translationsRoot);
  const dirResolved = path.resolve(found.dir);
  // translationsRoot 바로 아래의 export-<...> 폴더만 삭제한다(다른 위치·다른 이름 폴더 보호).
  if (path.dirname(dirResolved) !== rootResolved || !EXPORT_DIR_RE.test(path.basename(dirResolved))) {
    return { error: 'not-found' };
  }
  try {
    fs.rmSync(dirResolved, { recursive: true, force: false });
  } catch (err) {
    return { error: 'delete-failed', message: err?.code || err?.message || 'unknown' };
  }
  let historyRemoved = false;
  const historyPath = path.resolve(rootResolved, 'history', `${batch}.json`);
  if (path.dirname(historyPath) === path.resolve(rootResolved, 'history')) {
    try {
      if (fs.existsSync(historyPath) && fs.statSync(historyPath).isFile()) {
        fs.unlinkSync(historyPath);
        historyRemoved = true;
      }
    } catch {
      historyRemoved = false;
    }
  }
  return { deleted: true, batch, folder: path.basename(dirResolved), history_removed: historyRemoved };
}

// 웹 API 용 내보내기 실행: translationsRoot 아래 export-<batch>/ 와 history/<batch>.json 을 만든다.
export function createExport(db, opts = {}) {
  const {
    translationsRoot,
    types = TRANSLATION_TYPES,
    all = false,
    includeChanged = false,
    sinceLastExport = false,
    chunkSize = DEFAULT_CHUNK_SIZE,
    lang = 'ko',
    now = new Date(),
  } = opts;
  if (!translationsRoot) throw new Error('translationsRoot 가 필요합니다.');
  const root = path.resolve(translationsRoot);
  const historyDir = path.join(root, 'history');
  const base = fileStamp(now);
  // 폴더명과 배치 ID 를 항상 일치시킨다(기존 폴더·이력과 겹치지 않을 때까지 접미사 증가).
  let batch = base;
  for (let i = 2; fs.existsSync(path.join(root, `export-${batch}`)) || fs.existsSync(path.join(historyDir, `${batch}.json`)); i += 1) {
    batch = `${base}-${i}`;
  }
  const res = exportTranslations(db, {
    outDir: path.join(root, `export-${batch}`),
    historyDir,
    types,
    all,
    includeChanged,
    sinceLastExport,
    chunkSize,
    batch,
    lang,
    now,
  });
  if (!res.batch) {
    return { created: false, batch: null, folder: null, counts: res.counts, manifest: null };
  }
  return {
    created: true,
    batch: res.batch,
    folder: `export-${res.batch}`,
    counts: res.counts,
    manifest: res.manifest,
  };
}

// ---------- 앱 내 가져오기 (웹 API 용) ----------
// 서버 배치(translationsRoot 아래 export-<batch>) 또는 업로드된 .md/.zip(메모리)만 처리한다.
// 클라이언트가 보낸 경로는 사용하지 않는다.

export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
export const IMPORT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// 서버 배치의 manifest 에 나열된 MD 파일만 읽는다. 반환: { files: [{name,text}] } 또는 { error }
export function collectBatchImportFiles(translationsRoot, batch) {
  if (!isValidExportBatch(batch)) return { error: 'invalid-batch' };
  const found = findExportBatch(translationsRoot, batch);
  if (!found) return { error: 'not-found' };
  const dirResolved = path.resolve(found.dir);
  const files = [];
  for (const name of manifestFileNames(found.manifest)) {
    const fp = path.resolve(dirResolved, name);
    if (path.dirname(fp) !== dirResolved) continue;
    let st;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > IMPORT_MAX_ENTRY_BYTES) continue;
    files.push({ name, text: stripBom(fs.readFileSync(fp, 'utf8')) });
  }
  if (files.length === 0) return { error: 'no-files' };
  return { files };
}

// 업로드 파일(브라우저의 .md / .zip)을 메모리에서 풀어 [{name,text}] 로 만든다.
// 잘못된 입력은 400 VALIDATION_ERROR 로 응답하도록 validationError 를 던진다.
export function extractUploadedImportFiles(uploads) {
  const files = [];
  const ignored = [];
  let totalBytes = 0;
  const addMd = (name, text) => {
    if (files.length >= IMPORT_MAX_FILES) {
      throw validationError(`가져올 파일이 너무 많습니다. (최대 ${IMPORT_MAX_FILES}개)`);
    }
    files.push({ name, text: stripBom(text) });
  };
  for (const up of uploads) {
    const filename = String(up.filename || '').replace(/\\/g, '/');
    const base = filename.split('/').pop() || '';
    if (/\.md$/i.test(base)) {
      if (up.data.length > IMPORT_MAX_ENTRY_BYTES) {
        throw validationError(`파일이 너무 큽니다: ${base} (최대 ${IMPORT_MAX_ENTRY_BYTES / 1024 / 1024}MB)`);
      }
      totalBytes += up.data.length;
      if (totalBytes > IMPORT_MAX_TOTAL_BYTES) throw validationError('업로드한 파일의 전체 크기가 너무 큽니다.');
      if (/^readme\.md$/i.test(base)) {
        ignored.push({ name: filename, reason: 'readme' });
        continue;
      }
      addMd(filename, up.data.toString('utf8'));
    } else if (/\.zip$/i.test(base)) {
      let entries;
      try {
        entries = readZipEntries(up.data, {
          maxEntries: IMPORT_MAX_FILES,
          maxEntryBytes: IMPORT_MAX_ENTRY_BYTES,
          maxTotalBytes: IMPORT_MAX_TOTAL_BYTES,
        });
      } catch (err) {
        if (err instanceof ZipReadError) throw validationError(`ZIP 파일을 읽을 수 없습니다: ${base} — ${err.message}`);
        throw err;
      }
      for (const entry of entries) {
        const name = entry.name.replace(/\\/g, '/');
        const segments = name.split('/');
        const entryBase = segments[segments.length - 1] || '';
        const unsafe = name.startsWith('/') || segments.some((s) => s === '' || s === '.' || s === '..' || s === '__MACOSX');
        if (unsafe || entryBase.startsWith('.') || /^readme\.md$/i.test(entryBase) || !/\.md$/i.test(entryBase)) {
          if (/\.md$/i.test(entryBase)) ignored.push({ name: `${base}:${name}`, reason: unsafe ? 'unsafe-path' : 'readme-or-hidden' });
          continue;
        }
        addMd(name, entry.data.toString('utf8'));
      }
    } else {
      ignored.push({ name: filename, reason: 'unsupported-extension' });
    }
  }
  if (files.length === 0) throw validationError('가져올 수 있는 .md 또는 .zip 파일이 없습니다.');
  return { files, ignored };
}

// 미리보기 응답용 요약(목록은 200건까지 자른다). 실제 적용은 서버에 보관된 plan 으로만 한다.
export function summarizeImportPlan(plan) {
  const skippedByReason = {};
  for (const s of plan.skipped) skippedByReason[s.reason] = (skippedByReason[s.reason] || 0) + 1;
  const applicable = plan.actions.filter(
    (a) => a.action === 'new' || a.action === 'update' || (a.action === 'unchanged' && a.refreshSource),
  ).length;
  return {
    lang: plan.lang || 'ko',
    files: plan.files,
    totals: plan.totals,
    byType: plan.byType,
    applicable,
    actions: plan.actions.slice(0, 200),
    actions_total: plan.actions.length,
    skipped: plan.skipped.slice(0, 200),
    skipped_total: plan.skipped.length,
    skipped_by_reason: skippedByReason,
  };
}

// 적용 전 기존 번역 백업 폴더(backup/pre-title-import-<stamp>[-N]) — CLI 와 같은 명명 규칙
export function uniqueImportBackupDir(backupRoot, now = new Date()) {
  const base = path.join(backupRoot, `pre-title-import-${fileStamp(now)}`);
  let dir = base;
  for (let i = 2; fs.existsSync(dir); i += 1) dir = `${base}-${i}`;
  return dir;
}
