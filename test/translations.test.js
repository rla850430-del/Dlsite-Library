import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';
import { rebuildAllFts } from '../src/services/fts.js';
import { getWorkDetailById, listWorks } from '../src/services/works.js';
import { applyFileTranslationBatch } from '../src/services/file-translations.js';
import {
  applyTranslationImport,
  buildExportArchive,
  collectExportedIds,
  exportTranslations,
  getTranslationStats,
  isPlaceholderTranslation,
  isValidExportBatch,
  isValidExportFileName,
  listExportBatches,
  parseTranslationMarkdown,
  planTranslationImport,
  resolveExportFile,
  selectExportTargets,
} from '../src/services/translations.js';
import { crc32 } from '../src/services/zip.js';

// STORE 방식 ZIP 을 풀어 항목 목록을 검증한다(로컬 헤더·중앙 디렉터리·CRC 확인).
function parseZipStore(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, 'ZIP EOCD 를 찾지 못했습니다');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory signature');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, 'local header signature');
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = Buffer.from(buf.subarray(dataStart, dataStart + compSize));
    entries.push({ name, flags, method, crc, compSize, uncompSize, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function insertWork(db, rootId, code, relPath, title, extra = {}) {
  return Number(
    db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, release_date,
                            series_id, meta_status, is_missing, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, ?, 'r18', '2026-01-01', ?, ?, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run(code, rootId, relPath, title, extra.primaryType ?? 'audio', extra.seriesId ?? null, extra.metaStatus ?? 'ok')
      .lastInsertRowid,
  );
}

// k번째 `dlib:ko:start` ~ `dlib:ko:end` 블록을 values[k] 로 채운다(null/'' 이면 그대로 둠)
function fillBlocks(md, values) {
  let i = 0;
  return md.replace(/(<!-- dlib:ko:start -->)([\s\S]*?)(<!-- dlib:ko:end -->)/g, (whole, s, _body, e) => {
    const v = values[i];
    i += 1;
    return v ? `${s}\n${v}\n${e}` : whole;
  });
}

function entryBlock(type, id, code, value, { markers = true } = {}) {
  const key = type === 'titles' ? `<!-- dlib:titles:${id}:${code} -->` : `<!-- dlib:${type}:${id} -->`;
  const block = markers ? `<!-- dlib:ko:start -->\n${value}\n<!-- dlib:ko:end -->` : value;
  return `${key}\n${block}\n`;
}

function header(type, count) {
  return `<!-- dlib-translation-export v1 | type=${type} | batch=test | chunk=1/1 | count=${count} -->\n\n`;
}

test('번역 내보내기: 유형별 파일 분리·청크·미번역만·재내보내기 신규만·since-last-export', () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ10000001', 'A-Z/X/서클/폴더 하나 RJ10000001', '원제 하나', { seriesId: s1 });
    const w2 = insertWork(db, rootId, 'RJ10000002', 'A-Z/X/서클/폴더 둘 RJ10000002', '원제 둘');
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t1);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w2, t2);

    const hist = path.join(env.dir, 'history');
    const out1 = path.join(env.dir, 'out1');
    const now = new Date('2026-12-29T10:00:00');
    const res1 = exportTranslations(db, { outDir: out1, historyDir: hist, chunkSize: 1, now });
    assert.equal(res1.counts.titles, 2);
    assert.equal(res1.counts.tags, 2);
    assert.equal(res1.counts.series, 1);

    // 제목은 청크별 파일, 태그·시리즈는 각자 별도 파일로 분리된다
    assert.deepEqual(fs.readdirSync(out1).sort(), [
      'manifest.json',
      'series-001.md',
      'tags-001.md',
      'titles-001.md',
      'titles-002.md',
    ]);
    const title1md = fs.readFileSync(path.join(out1, 'titles-001.md'), 'utf8');
    const title2md = fs.readFileSync(path.join(out1, 'titles-002.md'), 'utf8');
    const tagsmd = fs.readFileSync(path.join(out1, 'tags-001.md'), 'utf8');
    const seriesmd = fs.readFileSync(path.join(out1, 'series-001.md'), 'utf8');
    assert.match(title1md, new RegExp(`<!-- dlib:titles:${w1}:RJ10000001 -->`));
    assert.match(title1md, /- 원제: 원제 하나/);
    assert.match(title1md, /- 폴더명: 폴더 하나 RJ10000001/);
    assert.doesNotMatch(title1md, /dlib:tags:/);
    assert.doesNotMatch(tagsmd, /dlib:titles:/);
    assert.doesNotMatch(seriesmd, /dlib:titles:/);
    assert.deepEqual(
      [...tagsmd.matchAll(/<!-- dlib:tags:(\d+) -->/g)].map((m) => Number(m[1])),
      [t1, t2],
    );
    assert.match(seriesmd, new RegExp(`<!-- dlib:series:${s1} -->`));

    const manifest = JSON.parse(fs.readFileSync(path.join(out1, 'manifest.json'), 'utf8'));
    assert.equal(manifest.format, 'dlib-translation-export');
    assert.equal(manifest.counts.titles, 2);
    assert.deepEqual(manifest.files.titles.map((f) => [f.file, f.count, f.ids]), [
      ['titles-001.md', 1, [w1]],
      ['titles-002.md', 1, [w2]],
    ]);
    assert.equal(manifest.files.tags[0].count, 2);
    assert.equal(manifest.files.series[0].count, 1);

    // 빈 블록은 미번역으로 파싱된다
    const parsed = parseTranslationMarkdown(title1md);
    assert.equal(parsed.type, 'titles');
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].id, w1);
    assert.equal(parsed.entries[0].code, 'RJ10000001');
    assert.equal(parsed.entries[0].error, 'empty');

    // 일부만 번역해서 가져오기 (w1 제목, 태그 t1, 시리즈 s1)
    const filledDir = path.join(env.dir, 'filled');
    fs.mkdirSync(filledDir);
    fs.writeFileSync(path.join(filledDir, 'titles-001.md'), fillBlocks(title1md, ['한국어 제목 하나']), 'utf8');
    fs.writeFileSync(path.join(filledDir, 'titles-002.md'), title2md, 'utf8');
    fs.writeFileSync(path.join(filledDir, 'tags-001.md'), fillBlocks(tagsmd, ['귀파기', '']), 'utf8');
    fs.writeFileSync(path.join(filledDir, 'series-001.md'), fillBlocks(seriesmd, ['시리즈 에이']), 'utf8');
    const files1 = ['titles-001.md', 'titles-002.md', 'tags-001.md', 'series-001.md'].map((f) =>
      path.join(filledDir, f),
    );
    const plan = planTranslationImport(db, files1, { overwrite: false });
    assert.equal(plan.totals.entries, 5);
    assert.equal(plan.totals.new, 3);
    assert.equal(plan.totals.skipped, 2);
    assert.deepEqual(plan.skipped.map((s) => s.reason), ['empty-or-placeholder', 'empty-or-placeholder']);

    const applied = applyTranslationImport(db, plan, { backupDir: path.join(env.dir, 'backup'), now });
    assert.equal(applied.applied, 3);
    assert.equal(applied.ftsRebuilt, 1);
    assert.ok(applied.backupFile && fs.existsSync(applied.backupFile));

    const ftsRow = db.prepare('SELECT * FROM works_fts WHERE CAST(work_id AS INTEGER) = ?').get(w1);
    assert.match(ftsRow.title, /원제 하나/);
    assert.match(ftsRow.title, /한국어 제목 하나/);
    assert.match(ftsRow.tags_text, /귀파기/);
    assert.match(ftsRow.series_name, /시리즈 에이/);
    const ftsHit = db
      .prepare('SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ?')
      .all('"한국어 제목"');
    assert.deepEqual(ftsHit.map((r) => r.id), [w1]);

    const stats = getTranslationStats(db);
    assert.deepEqual(stats.titles, { total: 2, translated: 1, untranslated: 1, changed: 0 });
    assert.deepEqual(stats.tags, { total: 2, translated: 1, untranslated: 1, changed: 0 });
    assert.deepEqual(stats.series, { total: 1, translated: 1, untranslated: 0, changed: 0 });

    // 재내보내기: 이미 번역된 항목은 빠지고 미번역만 남는다
    const out2 = path.join(env.dir, 'out2');
    const res2 = exportTranslations(db, { outDir: out2, historyDir: hist, now });
    assert.equal(res2.counts.titles, 1);
    assert.equal(res2.counts.tags, 1);
    assert.equal(res2.counts.series, 0);
    assert.deepEqual(fs.readdirSync(out2).sort(), ['manifest.json', 'tags-001.md', 'titles-001.md']);
    const title2nd = fs.readFileSync(path.join(out2, 'titles-001.md'), 'utf8');
    assert.match(title2nd, new RegExp(`<!-- dlib:titles:${w2}:RJ10000002 -->`));
    assert.doesNotMatch(title2nd, new RegExp(`dlib:titles:${w1}:`));
    assert.match(fs.readFileSync(path.join(out2, 'tags-001.md'), 'utf8'), new RegExp(`<!-- dlib:tags:${t2} -->`));

    // 새 작품 추가 후 --since-last-export: 이미 내보낸 w2·t2 는 제외되고 신규만 나온다
    const w3 = insertWork(db, rootId, 'RJ10000003', 'A-Z/X/서클/폴더 셋 RJ10000003', '원제 셋');
    const out3 = path.join(env.dir, 'out3');
    const res3 = exportTranslations(db, { outDir: out3, historyDir: hist, sinceLastExport: true, now });
    assert.equal(res3.counts.titles, 1);
    assert.equal(res3.counts.tags, 0);
    assert.equal(res3.counts.series, 0);
    assert.match(fs.readFileSync(path.join(out3, 'titles-001.md'), 'utf8'), new RegExp(`<!-- dlib:titles:${w3}:RJ10000003 -->`));
    const exported = collectExportedIds(hist);
    assert.ok(exported.titles.has(w1) && exported.titles.has(w2) && exported.titles.has(w3));
    assert.ok(exported.tags.has(t1) && exported.tags.has(t2));

    // 내보낼 것이 없으면 출력 폴더를 만들지 않는다
    const out4 = path.join(env.dir, 'out4');
    const res4 = exportTranslations(db, { outDir: out4, historyDir: hist, sinceLastExport: true, now });
    assert.equal(res4.batch, null);
    assert.equal(fs.existsSync(out4), false);

    // --all 은 번역된 것도 다시 내보낸다
    const out5 = path.join(env.dir, 'out5');
    const res5 = exportTranslations(db, { outDir: out5, historyDir: hist, all: true, types: ['tags'], now });
    assert.equal(res5.counts.tags, 2);
    assert.equal(res5.targets.tags.length, 2);
  } finally {
    env.cleanup();
  }
});

test('번역 가져오기 검증: 불일치·빈값·원문동일·중복 건너뛰기, 덮어쓰기, 원문 변경 감지', () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ20000001', 'A-Z/A/서클/작품 하나 RJ20000001', '원제 하나');
    const w2 = insertWork(db, rootId, 'RJ20000002', 'A-Z/A/서클/작품 둘 RJ20000002', '원제 둘');
    const w3 = insertWork(db, rootId, 'RJ20000003', 'A-Z/A/서클/작품 셋 RJ20000003', '원제 셋', { metaStatus: 'not_found' });
    const w4 = insertWork(db, rootId, 'RJ20000004', 'A-Z/A/서클/작품 넷 RJ20000004', '원제 넷');

    assert.equal(isPlaceholderTranslation(''), true);
    assert.equal(isPlaceholderTranslation('   '), true);
    assert.equal(isPlaceholderTranslation('번역 필요'), true);
    assert.equal(isPlaceholderTranslation('TODO'), true);
    assert.equal(isPlaceholderTranslation('...'), true);
    assert.equal(isPlaceholderTranslation('ASMR'), false);
    assert.equal(isPlaceholderTranslation('한국어 제목 하나'), false);

    const dir = path.join(env.dir, 'md');
    fs.mkdirSync(dir);
    const titlesMd =
      header('titles', 8) +
      entryBlock('titles', w1, 'RJ20000001', '한국어 하나') +
      entryBlock('titles', w1, 'RJ20000001', '한국어 하나 둘') +
      entryBlock('titles', w2, 'RJ99999999', '코드 불일치') +
      entryBlock('titles', 99999, 'RJ00099999', '없는 작품') +
      entryBlock('titles', w2, 'RJ20000002', '원제 둘') +
      entryBlock('titles', w3, 'RJ20000003', '번역 필요') +
      entryBlock('titles', w3, 'RJ20000003', '...') +
      entryBlock('titles', w4, 'RJ20000004', '마커 없음', { markers: false });
    const tagsMd =
      header('tags', 2) + entryBlock('tags', t1, null, 'ASMR') + entryBlock('tags', t2, null, '');
    const seriesMd = header('series', 1) + entryBlock('series', s1, null, '시리즈 하나');
    const fTitles = path.join(dir, 'titles-001.md');
    const fTags = path.join(dir, 'tags-001.md');
    const fSeries = path.join(dir, 'series-001.md');
    fs.writeFileSync(fTitles, titlesMd, 'utf8');
    fs.writeFileSync(fTags, tagsMd, 'utf8');
    fs.writeFileSync(fSeries, seriesMd, 'utf8');

    const plan = planTranslationImport(db, [fTitles, fTags, fSeries], { overwrite: false });
    assert.equal(plan.totals.entries, 11);
    assert.equal(plan.totals.new, 3);
    assert.equal(plan.totals.skipped, 8);
    assert.deepEqual(
      plan.skipped.map((s) => s.reason).sort(),
      [
        'duplicate',
        'empty-or-placeholder',
        'empty-or-placeholder',
        'empty-or-placeholder',
        'missing-markers',
        'same-as-source',
        'work-code-mismatch',
        'work-not-found',
      ],
    );
    assert.deepEqual(
      plan.actions.map((a) => [a.type, a.id, a.value]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]),
      [
        ['series', s1, '시리즈 하나'],
        ['tags', t1, 'ASMR'],
        ['titles', w1, '한국어 하나'],
      ].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]),
    );

    const backupDir1 = path.join(env.dir, 'backup1');
    const applied = applyTranslationImport(db, plan, { backupDir: backupDir1 });
    assert.equal(applied.applied, 3);
    const b1 = JSON.parse(fs.readFileSync(applied.backupFile, 'utf8'));
    assert.deepEqual(b1.existing, { titles: [], tags: [], series: [] });
    const titleRow = db.prepare('SELECT title_ko, source_title FROM work_title_translations WHERE work_id = ?').get(w1);
    assert.equal(titleRow.title_ko, '한국어 하나');
    assert.equal(titleRow.source_title, '원제 하나');
    assert.equal(db.prepare('SELECT name_ko FROM tag_translations WHERE tag_id = ?').get(t1).name_ko, 'ASMR');
    assert.equal(db.prepare('SELECT name_ko FROM series_translations WHERE series_id = ?').get(s1).name_ko, '시리즈 하나');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tag_translations').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM series_translations').get().c, 1);
    // 원문 변경이 없는 지금은 --include-changed 대상이 없다
    assert.equal(selectExportTargets(db, { changed: true }).titles.some((e) => e.id === w1), false);
    assert.equal(selectExportTargets(db, { changed: true }).titles.length, 3); // 미번역 w2, w3, w4

    // 기존 번역과 다른 값: --overwrite 없이는 건너뛰고, 있으면 갱신 + 이전 값 백업
    const fDiff = path.join(dir, 'title-diff.md');
    fs.writeFileSync(fDiff, header('titles', 1) + entryBlock('titles', w1, 'RJ20000001', '다른 번역'), 'utf8');
    const planNo = planTranslationImport(db, [fDiff], { overwrite: false });
    assert.equal(planNo.totals.update, 0);
    assert.equal(planNo.totals.skipped, 1);
    assert.equal(planNo.skipped[0].reason, 'existing-different');
    const planOver = planTranslationImport(db, [fDiff], { overwrite: true });
    assert.equal(planOver.totals.update, 1);
    const applied2 = applyTranslationImport(db, planOver, { backupDir: backupDir1 });
    assert.equal(applied2.applied, 1);
    const b2 = JSON.parse(fs.readFileSync(applied2.backupFile, 'utf8'));
    assert.deepEqual(
      b2.existing.titles.map((r) => [r.id, r.value, r.source]),
      [[w1, '한국어 하나', '원제 하나']],
    );
    assert.equal(db.prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ?').get(w1).title_ko, '다른 번역');

    // 원문이 바뀌면 changed 로 잡히고, 재번역 가져오기 후 해제된다
    db.prepare('UPDATE works SET title = ? WHERE id = ?').run('원제 하나 변경', w1);
    assert.equal(getTranslationStats(db).titles.changed, 1);
    const changedTargets = selectExportTargets(db, { changed: true }).titles;
    assert.ok(changedTargets.some((e) => e.id === w1 && e.title === '원제 하나 변경'));

    const fChanged = path.join(dir, 'title-changed.md');
    fs.writeFileSync(fChanged, header('titles', 1) + entryBlock('titles', w1, 'RJ20000001', '변경된 번역'), 'utf8');
    const planChanged = planTranslationImport(db, [fChanged], { overwrite: true });
    assert.equal(planChanged.totals.update, 1);
    applyTranslationImport(db, planChanged, { backupDir: backupDir1 });
    const row = db.prepare('SELECT title_ko, source_title FROM work_title_translations WHERE work_id = ?').get(w1);
    assert.deepEqual({ ...row }, { title_ko: '변경된 번역', source_title: '원제 하나 변경' });
    assert.equal(getTranslationStats(db).titles.changed, 0);

    // 적용할 내용이 없으면 백업 파일도 만들지 않는다
    const applied3 = applyTranslationImport(db, planNo, { backupDir: path.join(env.dir, 'backup-empty') });
    assert.equal(applied3.applied, 0);
    assert.equal(applied3.backupFile, null);
  } finally {
    env.cleanup();
  }
});

test('한국어 번역 API 연동: 목록·상세·이어보기·폴더·패싯·검색(FTS/LIKE)', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const circle1 = Number(db.prepare("INSERT INTO circles (source, name) VALUES ('dlsite', '서클A')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ30000001', 'A-Z/T/서클A/[서클A] 耳かき作品 RJ30000001', '【テスト】耳かき作品', {
      seriesId: s1,
    });
    const w2 = insertWork(db, rootId, 'RJ30000002', 'A-Z/T/서클A/[서클A] 無関係な作品 RJ30000002', '無関係な作品');
    db.prepare('UPDATE works SET circle_id = ? WHERE id IN (?, ?)').run(circle1, w1, w2);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t1);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t2);

    // 이어보기용 미디어/진행률
    const fileId = Number(
      db
        .prepare(
          `INSERT INTO media_files (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind,
                                    mime_type, size_bytes, disc_no, sort_order)
           VALUES (?, ?, 'A-Z/T/서클A/[서클A] 耳かき作品 RJ30000001/01.mp3', '', '01.mp3', 'mp3', 'audio', 'audio/mpeg', 10, 1, 1)`,
        )
        .run(w1, rootId).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO media_progress (media_file_id, position_sec, page_index, is_completed, updated_at)
       VALUES (?, 12.5, 0, 0, '2026-01-02T00:00:00Z')`,
    ).run(fileId);

    // 번역 반영 (내보내기→가져오기와 같은 테이블에 직접 저장) 후 FTS 재색인
    db.prepare(
      `INSERT INTO work_title_translations (work_id, title_ko, source_title, updated_at) VALUES (?, ?, ?, '2026-01-03T00:00:00Z')`,
    ).run(w1, '한국어 음성 작품', '【テスト】耳かき作品');
    db.prepare(
      `INSERT INTO tag_translations (tag_id, name_ko, source_name, updated_at) VALUES (?, ?, ?, '2026-01-03T00:00:00Z')`,
    ).run(t1, '바이노럴', '耳かき');
    db.prepare(
      `INSERT INTO series_translations (series_id, name_ko, source_name, updated_at) VALUES (?, ?, ?, '2026-01-03T00:00:00Z')`,
    ).run(s1, '시리즈 하나', 'シリーズA');
    rebuildAllFts(db);

    const srv = await startServer(env);
    try {
      // 목록
      const list = await api(srv.baseUrl, 'GET', '/api/v1/works?limit=100');
      assert.equal(list.status, 200);
      const item1 = list.json.items.find((w) => w.id === w1);
      const item2 = list.json.items.find((w) => w.id === w2);
      assert.equal(item1.title, '【テスト】耳かき作品');
      assert.equal(item1.title_ko, '한국어 음성 작품');
      assert.equal(item1.tags.find((t) => t.id === t1).name_ko, '바이노럴');
      assert.equal(item1.tags.find((t) => t.id === t2).name_ko, null);
      assert.equal(item1.series.name_ko, '시리즈 하나');
      assert.equal(item2.title_ko, null);

      // 상세
      const detail = await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}`);
      assert.equal(detail.status, 200);
      assert.equal(detail.json.title, '【テスト】耳かき作品');
      assert.equal(detail.json.title_ko, '한국어 음성 작품');
      assert.equal(detail.json.tags.find((t) => t.id === t1).name_ko, '바이노럴');
      assert.equal(detail.json.series.name, 'シリーズA');
      assert.equal(detail.json.series.name_ko, '시리즈 하나');

      // 이어보기
      const cont = await api(srv.baseUrl, 'GET', '/api/v1/continue');
      assert.equal(cont.status, 200);
      assert.equal(cont.json.items.length, 1);
      assert.equal(cont.json.items[0].work.title_ko, '한국어 음성 작품');

      // 폴더 탐색
      const folder = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent('A-Z/T/서클A')}`);
      assert.equal(folder.status, 200);
      assert.equal(folder.json.works.find((w) => w.id === w1).title_ko, '한국어 음성 작품');

      // 패싯: 한국어 이름으로 검색되고 name_ko 를 함께 반환
      const tags = await api(srv.baseUrl, 'GET', `/api/v1/tags?q=${encodeURIComponent('바이노')}`);
      assert.equal(tags.status, 200);
      assert.equal(tags.json.total, 1);
      assert.equal(tags.json.items[0].id, t1);
      assert.equal(tags.json.items[0].name_ko, '바이노럴');
      assert.equal(tags.json.items[0].name, '耳かき');
      const series = await api(srv.baseUrl, 'GET', `/api/v1/series?q=${encodeURIComponent('하나')}`);
      assert.equal(series.status, 200);
      assert.equal(series.json.items.length, 1);
      assert.equal(series.json.items[0].name_ko, '시리즈 하나');

      // 검색: 한국어 제목(3글자 이상 FTS), 한국어 태그(FTS), 짧은 2글자(LIKE 경로)
      for (const q of ['한국어', '바이노럴', '음성', '하나']) {
        const r = await api(srv.baseUrl, 'GET', `/api/v1/works?q=${encodeURIComponent(q)}&limit=100`);
        assert.equal(r.status, 200, q);
        assert.deepEqual(r.json.items.map((w) => w.id), [w1], `q=${q}`);
      }
      // 원문 검색도 그대로 동작한다
      const jp = await api(srv.baseUrl, 'GET', `/api/v1/works?q=${encodeURIComponent('耳かき')}&limit=100`);
      assert.deepEqual(jp.json.items.map((w) => w.id), [w1]);
      const unrelated = await api(srv.baseUrl, 'GET', `/api/v1/works?q=${encodeURIComponent('無関係')}&limit=100`);
      assert.deepEqual(unrelated.json.items.map((w) => w.id), [w2]);
    } finally {
      await srv.close();
    }
  } finally {
    env.cleanup();
  }
});

test('앱 내 번역 내보내기 API: 현황·생성·목록·파일/ZIP 다운로드·검증·중복 배치', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ40000001', 'A-Z/E/서클/폴더 하나 RJ40000001', '원제 하나', { seriesId: s1 });
    const w2 = insertWork(db, rootId, 'RJ40000002', 'A-Z/E/서클/폴더 둘 RJ40000002', '원제 둘');
    const w3 = insertWork(db, rootId, 'RJ40000003', 'A-Z/E/서클/폴더 셋 RJ40000003', '원제 셋');
    const tdir = path.join(env.dir, 'translations');
    const exportDirs = () => (fs.existsSync(tdir) ? fs.readdirSync(tdir).filter((n) => n.startsWith('export-')) : []);
    const srv = await startServer(env, { translationsDir: tdir });
    try {
      // 현황
      const stats0 = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats');
      assert.equal(stats0.status, 200);
      const zeroKind = { total: 0, translated: 0, untranslated: 0, changed: 0 };
      assert.deepEqual(stats0.json, {
        lang: 'ko',
        titles: { total: 3, translated: 0, untranslated: 3, changed: 0 },
        tags: { total: 1, translated: 0, untranslated: 1, changed: 0 },
        series: { total: 1, translated: 0, untranslated: 1, changed: 0 },
        files: {
          total: 0,
          translated: 0,
          untranslated: 0,
          changed: 0,
          by_kind: { audio: zeroKind, video: zeroKind, subtitle: zeroKind, image: zeroKind, document: zeroKind },
        },
      });

      // 내보낸 목록이 비어 있다
      const empty = await api(srv.baseUrl, 'GET', '/api/v1/translations/exports');
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.json.items, []);

      // 생성: 제목은 2건씩 청크로 나뉜다
      const created = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        body: { types: ['titles', 'tags', 'series'], chunk_size: 2 },
      });
      assert.equal(created.status, 201);
      assert.equal(created.json.created, true);
      const batch1 = created.json.batch;
      assert.match(batch1, /^\d{8}-\d{6}$/);
      assert.equal(created.json.folder, `export-${batch1}`);
      assert.deepEqual(created.json.counts, { titles: 3, tags: 1, series: 1 });
      const dir1 = path.join(tdir, `export-${batch1}`);
      assert.deepEqual(fs.readdirSync(dir1).sort(), [
        'manifest.json',
        'series-001.md',
        'tags-001.md',
        'titles-001.md',
        'titles-002.md',
      ]);
      assert.ok(fs.existsSync(path.join(tdir, 'history', `${batch1}.json`)));
      assert.match(
        fs.readFileSync(path.join(dir1, 'titles-001.md'), 'utf8'),
        new RegExp(`<!-- dlib:titles:${w1}:RJ40000001 -->`),
      );
      assert.match(fs.readFileSync(path.join(dir1, 'titles-002.md'), 'utf8'), new RegExp(`<!-- dlib:titles:${w3}:RJ40000003 -->`));

      // 목록: 파일 크기·건수·옵션·manifest 크기
      const list = await api(srv.baseUrl, 'GET', '/api/v1/translations/exports');
      assert.equal(list.status, 200);
      assert.equal(list.json.items.length, 1);
      const item = list.json.items[0];
      assert.equal(item.batch, batch1);
      assert.equal(item.dir_name, `export-${batch1}`);
      assert.deepEqual(item.counts, { titles: 3, tags: 1, series: 1 });
      assert.equal(item.lang, 'ko');
      assert.deepEqual(item.options, {
        types: ['titles', 'tags', 'series'],
        lang: 'ko',
        all: false,
        include_changed: false,
        since_last_export: false,
        chunk_size: 2,
      });
      assert.deepEqual(
        item.files.map((f) => [f.type, f.file, f.count]),
        [
          ['titles', 'titles-001.md', 2],
          ['titles', 'titles-002.md', 1],
          ['tags', 'tags-001.md', 1],
          ['series', 'series-001.md', 1],
        ],
      );
      for (const f of item.files) assert.equal(f.size, fs.statSync(path.join(dir1, f.file)).size, f.file);
      assert.equal(item.manifest.size, fs.statSync(path.join(dir1, 'manifest.json')).size);
      assert.equal(item.total_bytes, item.files.reduce((sum, f) => sum + f.size, 0) + item.manifest.size);

      // 개별 파일 다운로드
      const fileRes = await api(srv.baseUrl, 'GET', `/api/v1/translations/exports/${batch1}/files/tags-001.md`);
      assert.equal(fileRes.status, 200);
      assert.equal(fileRes.headers.get('content-type'), 'text/markdown; charset=utf-8');
      assert.equal(fileRes.headers.get('content-disposition'), 'attachment; filename="tags-001.md"');
      assert.equal(fileRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(fileRes.headers.get('cache-control'), 'no-store');
      assert.deepEqual(fileRes.body, fs.readFileSync(path.join(dir1, 'tags-001.md')));

      const manRes = await api(srv.baseUrl, 'GET', `/api/v1/translations/exports/${batch1}/files/manifest.json`);
      assert.equal(manRes.status, 200);
      assert.equal(manRes.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(manRes.headers.get('content-disposition'), 'attachment; filename="manifest.json"');
      assert.equal(manRes.json.batch, batch1);
      assert.equal(manRes.json.format, 'dlib-translation-export');

      // HEAD: 본문 없이 헤더만
      const headRes = await api(srv.baseUrl, 'HEAD', `/api/v1/translations/exports/${batch1}/files/titles-001.md`);
      assert.equal(headRes.status, 200);
      assert.equal(Number(headRes.headers.get('content-length')), fs.statSync(path.join(dir1, 'titles-001.md')).size);
      assert.equal(headRes.body.length, 0);

      // 전체 ZIP 다운로드: 구성 파일과 바이트가 일치하고 CRC 가 맞다
      const zipRes = await api(srv.baseUrl, 'GET', `/api/v1/translations/exports/${batch1}/archive`);
      assert.equal(zipRes.status, 200);
      assert.equal(zipRes.headers.get('content-type'), 'application/zip');
      assert.equal(zipRes.headers.get('content-disposition'), `attachment; filename="dlib-translation-${batch1}.zip"`);
      assert.equal(zipRes.headers.get('x-content-type-options'), 'nosniff');
      const entries = parseZipStore(zipRes.body);
      assert.deepEqual(
        entries.map((e) => e.name),
        ['titles-001.md', 'titles-002.md', 'tags-001.md', 'series-001.md', 'manifest.json'],
      );
      for (const e of entries) {
        assert.equal(e.method, 0);
        assert.ok(e.flags & 0x0800, 'UTF-8 파일명 플래그');
        assert.equal(e.crc, crc32(e.data), e.name);
        assert.equal(e.uncompSize, e.data.length);
        assert.equal(e.compSize, e.data.length);
        assert.deepEqual(e.data, fs.readFileSync(path.join(dir1, e.name)), e.name);
      }
      const zipHead = await api(srv.baseUrl, 'HEAD', `/api/v1/translations/exports/${batch1}/archive`);
      assert.equal(zipHead.status, 200);
      assert.equal(Number(zipHead.headers.get('content-length')), zipRes.body.length);
      assert.equal(zipHead.body.length, 0);

      // 전부 번역되면 기본(미번역만) 내보내기는 만들지 않는다
      db.prepare("INSERT INTO work_title_translations (work_id, title_ko, source_title, updated_at) VALUES (?, '하나', '원제 하나', 'x')").run(w1);
      db.prepare("INSERT INTO work_title_translations (work_id, title_ko, source_title, updated_at) VALUES (?, '둘', '원제 둘', 'x')").run(w2);
      db.prepare("INSERT INTO work_title_translations (work_id, title_ko, source_title, updated_at) VALUES (?, '셋', '원제 셋', 'x')").run(w3);
      db.prepare("INSERT INTO tag_translations (tag_id, name_ko, source_name, updated_at) VALUES (?, '귀파기', '耳かき', 'x')").run(t1);
      db.prepare("INSERT INTO series_translations (series_id, name_ko, source_name, updated_at) VALUES (?, '시리즈 하나', 'シリーズA', 'x')").run(s1);
      const none = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', { body: {} });
      assert.equal(none.status, 200);
      assert.deepEqual(none.json, {
        created: false,
        batch: null,
        folder: null,
        counts: { titles: 0, tags: 0, series: 0 },
        manifest: null,
      });
      assert.deepEqual(exportDirs(), [`export-${batch1}`]);

      // 전체 다시 내보내기(같은 초에 실행되면 배치 ID 에 접미사가 붙는다)
      const all = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        body: { types: ['tags'], all: true },
      });
      assert.equal(all.status, 201);
      const batch2 = all.json.batch;
      assert.notEqual(batch2, batch1);
      assert.match(batch2, /^\d{8}-\d{6}(?:-\d+)?$/);
      assert.deepEqual(all.json.counts, { tags: 1 });
      assert.deepEqual(fs.readdirSync(path.join(tdir, `export-${batch2}`)).sort(), ['manifest.json', 'tags-001.md']);

      // since_last_export: 이력에 있는 항목은 제외되어 내보낼 것이 없다
      const none2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        body: { types: ['titles', 'tags', 'series'], since_last_export: true },
      });
      assert.equal(none2.status, 200);
      assert.equal(none2.json.created, false);
      assert.deepEqual(exportDirs().length, 2);

      // 신규 작품만 추가 → since_last_export 면 신규 1건만 나온다
      const w4 = insertWork(db, rootId, 'RJ40000004', 'A-Z/E/서클/폴더 넷 RJ40000004', '원제 넷');
      const added = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        body: { types: ['titles'], since_last_export: true },
      });
      assert.equal(added.status, 201);
      assert.deepEqual(added.json.counts, { titles: 1 });
      const addedMd = fs.readFileSync(path.join(tdir, `export-${added.json.batch}`, 'titles-001.md'), 'utf8');
      assert.match(addedMd, new RegExp(`<!-- dlib:titles:${w4}:RJ40000004 -->`));
      assert.doesNotMatch(addedMd, /RJ40000001/);
      const list3 = await api(srv.baseUrl, 'GET', '/api/v1/translations/exports');
      assert.equal(list3.json.items.length, 3);

      // 현황에 번역 건수·미번역 건수가 반영된다
      const stats1 = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats');
      assert.deepEqual(stats1.json.titles, { total: 4, translated: 3, untranslated: 1, changed: 0 });

      // 잘못된 요청 본문 → 400, 부작용 없음
      const badBodies = [
        { types: [] },
        { types: ['bogus'] },
        { types: 'titles' },
        { all: 'true' },
        { include_changed: 1 },
        { since_last_export: null },
        { chunk_size: 0 },
        { chunk_size: 2001 },
        { chunk_size: 1.5 },
        { chunk_size: '300' },
        { extra: true },
      ];
      for (const b of badBodies) {
        const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', { body: b });
        assert.equal(r.status, 400, JSON.stringify(b));
        assert.equal(r.json.error.code, 'VALIDATION_ERROR', JSON.stringify(b));
      }
      const arrBody = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        raw: '[1,2]',
        headers: { 'Content-Type': 'application/json' },
      });
      assert.equal(arrBody.status, 400);
      const badJson = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
        raw: '{bad',
        headers: { 'Content-Type': 'application/json' },
      });
      assert.equal(badJson.status, 400);
      assert.equal(exportDirs().length, 3);

      // 잘못된 배치/파일 이름·경로 이탈 → 400, 없는 배치·파일 → 404
      const badPaths = [
        ['/api/v1/translations/exports/not-a-batch/archive', 400],
        ['/api/v1/translations/exports/not-a-batch/files/tags-001.md', 400],
        ['/api/v1/translations/exports/..%2F..%2Fetc/archive', 400],
        ['/api/v1/translations/exports/..%2F..%2Fetc/files/manifest.json', 400],
        [`/api/v1/translations/exports/${batch1}/files/evil.md`, 400],
        [`/api/v1/translations/exports/${batch1}/files/..%2Fmanifest.json`, 400],
        [`/api/v1/translations/exports/${batch1}/files/series-009.md`, 404],
        ['/api/v1/translations/exports/20000101-000000/files/manifest.json', 404],
        ['/api/v1/translations/exports/20000101-000000/archive', 404],
      ];
      for (const [p, status] of badPaths) {
        const r = await api(srv.baseUrl, 'GET', p);
        assert.equal(r.status, status, p);
      }
    } finally {
      await srv.close();
    }
  } finally {
    env.cleanup();
  }
});

test('앱 내 내보내기 파일 검증: 허용 형식·경로 이탈 차단·4자리 청크·손상된 manifest 무시', () => {
  const env = createEnv();
  try {
    const root = path.join(env.dir, 'translations');
    fs.mkdirSync(root, { recursive: true });

    assert.equal(isValidExportBatch('20261229-112611'), true);
    assert.equal(isValidExportBatch('20261229-112611-2'), true);
    assert.equal(isValidExportBatch('../20261229-112611'), false);
    assert.equal(isValidExportBatch('export-20261229-112611'), false);
    assert.equal(isValidExportBatch(null), false);
    assert.equal(isValidExportFileName('manifest.json'), true);
    assert.equal(isValidExportFileName('titles-001.md'), true);
    assert.equal(isValidExportFileName('titles-1000.md'), true);
    assert.equal(isValidExportFileName('tags-001.md'), true);
    assert.equal(isValidExportFileName('series-001.md'), true);
    assert.equal(isValidExportFileName('titles-01.md'), false);
    assert.equal(isValidExportFileName('titles-0001.md'), false);
    assert.equal(isValidExportFileName('other-001.md'), false);
    assert.equal(isValidExportFileName('../manifest.json'), false);
    assert.equal(isValidExportFileName('titles-001.md/..'), false);
    assert.equal(isValidExportFileName(undefined), false);

    // 1000번째 청크(4자리)와 비정상 파일 항목이 섞인 manifest
    const batch = '20990101-000000';
    const dir = path.join(root, `export-${batch}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'titles-1000.md'), '# chunk 1000\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        format: 'dlib-translation-export',
        version: 1,
        batch,
        created_at: '2099-01-01T00:00:00.000Z',
        options: { types: ['titles'], all: false, include_changed: false, since_last_export: false, chunk_size: 1 },
        counts: { titles: 1 },
        files: {
          titles: [
            { file: '../outside.md', count: 1 },
            { file: 'evil-001.md', count: 1 },
            { file: 'titles-1000.md', count: 1 },
            { count: 1 },
          ],
        },
      }),
      'utf8',
    );
    // 손상된 manifest / 다른 형식 / 잘못된 배치 ID / 내보내기 폴더가 아닌 항목은 목록에서 제외된다
    fs.mkdirSync(path.join(root, 'export-20990101-000001'));
    fs.writeFileSync(path.join(root, 'export-20990101-000001', 'manifest.json'), '{broken');
    fs.mkdirSync(path.join(root, 'export-20990101-000002'));
    fs.writeFileSync(
      path.join(root, 'export-20990101-000002', 'manifest.json'),
      JSON.stringify({ format: 'other', version: 1, batch: '20990101-000002' }),
    );
    fs.mkdirSync(path.join(root, 'export-20990101-000003'));
    fs.writeFileSync(
      path.join(root, 'export-20990101-000003', 'manifest.json'),
      JSON.stringify({ format: 'dlib-translation-export', version: 1, batch: '../../evil' }),
    );
    fs.mkdirSync(path.join(root, 'not-an-export'));
    fs.writeFileSync(path.join(root, 'export-20990101-000000.txt'), 'x');

    const items = listExportBatches(root);
    assert.equal(items.length, 1);
    assert.equal(items[0].batch, batch);
    assert.equal(items[0].dir_name, `export-${batch}`);
    assert.deepEqual(
      items[0].files.map((f) => [f.file, f.count]),
      [['titles-1000.md', 1]],
    );
    assert.equal(items[0].manifest.size, fs.statSync(path.join(dir, 'manifest.json')).size);
    assert.deepEqual(listExportBatches(path.join(env.dir, 'missing')), []);

    // 파일 조회: manifest 에 나열된 허용 파일만, 경로 이탈은 형식 단계에서 거부
    const resolved = resolveExportFile(root, batch, 'titles-1000.md');
    assert.equal(resolved.error, undefined);
    assert.equal(path.resolve(resolved.path), path.resolve(dir, 'titles-1000.md'));
    assert.equal(resolveExportFile(root, batch, 'manifest.json').error, undefined);
    assert.equal(resolveExportFile(root, batch, '../outside.md').error, 'invalid-file');
    assert.equal(resolveExportFile(root, batch, '..%2Fmanifest.json').error, 'invalid-file');
    assert.equal(resolveExportFile(root, batch, 'evil-001.md').error, 'invalid-file');
    assert.equal(resolveExportFile(root, batch, 'other-001.md').error, 'invalid-file');
    assert.equal(resolveExportFile(root, batch, 'titles-001.md').error, 'not-found');
    assert.equal(resolveExportFile(root, batch, 'series-001.md').error, 'not-found');
    assert.equal(resolveExportFile(root, '../evil', 'manifest.json').error, 'invalid-batch');
    assert.equal(resolveExportFile(root, '20990101-000001', 'manifest.json').error, 'not-found');
    assert.equal(resolveExportFile(root, '20990101-000002', 'manifest.json').error, 'not-found');
    assert.equal(resolveExportFile(root, '20990101-000003', 'manifest.json').error, 'not-found');

    // ZIP 에는 허용된 파일과 manifest.json 만 들어간다
    const archive = buildExportArchive(root, batch);
    assert.ok(archive);
    assert.equal(archive.filename, `dlib-translation-${batch}.zip`);
    const zipEntries = parseZipStore(archive.buffer);
    assert.deepEqual(
      zipEntries.map((e) => e.name),
      ['titles-1000.md', 'manifest.json'],
    );
    for (const e of zipEntries) {
      assert.equal(e.crc, crc32(e.data));
      assert.deepEqual(e.data, fs.readFileSync(path.join(dir, e.name)));
    }
    assert.equal(buildExportArchive(root, '20990101-000099'), null);
    assert.equal(buildExportArchive(root, '../evil'), null);
  } finally {
    env.cleanup();
  }
});

test('다국어 번역: 언어별 저장·조회·통계·내보내기/가져오기·검색, 기존 ko와 분리', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const w1 = Number(
      db.prepare("INSERT INTO works (work_code, storage_root_id, rel_path, title) VALUES ('RJ91000001', ?, 'A/작품1', '原題1')").run(rootId)
        .lastInsertRowid,
    );
    const w2 = Number(
      db.prepare("INSERT INTO works (work_code, storage_root_id, rel_path, title) VALUES ('RJ91000002', ?, 'A/작품2', '原題2')").run(rootId)
        .lastInsertRowid,
    );
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t1);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズ')").run().lastInsertRowid);
    db.prepare('UPDATE works SET series_id = ? WHERE id = ?').run(s1, w1);
    const f1 = Number(
      db
        .prepare(
          `INSERT INTO media_files (work_id, storage_root_id, rel_path, file_name, ext, media_kind, size_bytes)
           VALUES (?, ?, 'A/トラック.mp3', 'トラック.mp3', 'mp3', 'audio', 10)`,
        )
        .run(w1, rootId).lastInsertRowid,
    );

    // zh 로 가져오기 (제목·태그·시리즈 + md 마커)
    const mdZh = [
      `<!-- dlib:titles:${w1}:RJ91000001 -->`,
      '<!-- dlib:ko:start -->',
      'Chinese Title',
      '<!-- dlib:ko:end -->',
      `<!-- dlib:tags:${t1} -->`,
      '<!-- dlib:ko:start -->',
      '掏耳朵',
      '<!-- dlib:ko:end -->',
      `<!-- dlib:series:${s1} -->`,
      '<!-- dlib:ko:start -->',
      '系列名',
      '<!-- dlib:ko:end -->',
      '',
    ].join('\n');
    const planZh = planTranslationImport(db, [{ name: 'zh.md', text: mdZh }], { lang: 'zh' });
    assert.equal(planZh.lang, 'zh');
    assert.equal(planZh.totals.new, 3);
    const applyZh = applyTranslationImport(db, planZh, { now: new Date('2026-01-01T00:00:00Z') });
    assert.equal(applyZh.applied, 3);
    // ko 는 아직 없음(언어별 분리)
    const detZh = getWorkDetailById(db, w1, 'zh');
    assert.equal(detZh.title_ko, 'Chinese Title');
    assert.equal(detZh.tags[0].name_ko, '掏耳朵');
    assert.equal(detZh.series.name_ko, '系列名');
    assert.equal(getWorkDetailById(db, w1, 'ko').title_ko, null);
    assert.equal(getWorkDetailById(db, w1, 'ko').tags[0].name_ko, null);
    // 통계 분리
    assert.equal(getTranslationStats(db, 'zh').titles.translated, 1);
    assert.equal(getTranslationStats(db, 'ko').titles.translated, 0);
    assert.equal(getTranslationStats(db, 'zh').tags.translated, 1);
    assert.equal(getTranslationStats(db, 'zh').series.translated, 1);
    // 파일명도 언어별로 저장
    applyFileTranslationBatch(db, [{ id: f1, text: 'トラック.mp3', value: '音轨.mp3' }], { lang: 'zh' });
    applyFileTranslationBatch(db, [{ id: f1, text: 'トラック.mp3', value: 'Track KO.mp3' }], { lang: 'ko' });
    assert.equal(getWorkDetailById(db, w1, 'zh').media_files.audio[0].file_name_ko, '音轨.mp3');
    assert.equal(getWorkDetailById(db, w1, 'ko').media_files.audio[0].file_name_ko, 'Track KO.mp3');
    assert.equal(getTranslationStats(db, 'zh').files.translated, 1);
    // FTS/검색은 언어와 무관하게 모든 언어 번역문을 검색한다
    const found = listWorks(db, new URLSearchParams('q=Chinese'), 'ko');
    assert.deepEqual(found.items.map((w) => w.id), [w1]);
    // zh 내보내기: w2 만 미번역, manifest.lang=zh, history.lang=zh
    const root = path.join(env.dir, 'translations-i18n');
    const histZh = path.join(root, 'history');
    const exZh = exportTranslations(db, {
      outDir: path.join(root, 'export-20990101-000001'),
      historyDir: histZh,
      types: ['titles'],
      lang: 'zh',
      batch: '20990101-000001',
      now: new Date('2099-01-01T00:00:00Z'),
    });
    assert.equal(exZh.manifest.lang, 'zh');
    assert.deepEqual(exZh.targets.titles.map((t) => t.id), [w2]);
    // ko since_last_export: zh 이력(histZh)은 ko 를 제외하지 않는다 → ko 번역이 없으므로 w1, w2 모두 대상
    const exKo = exportTranslations(db, {
      outDir: path.join(root, 'export-20990101-000002'),
      historyDir: histZh,
      types: ['titles'],
      lang: 'ko',
      sinceLastExport: true,
      batch: '20990101-000002',
      now: new Date('2099-01-01T00:00:00Z'),
    });
    assert.deepEqual(exKo.targets.titles.map((t) => t.id), [w1, w2]);
    // ko 전체 내보내기(이력과 무관)
    const exKoAll = exportTranslations(db, {
      outDir: path.join(root, 'export-20990101-000003'),
      historyDir: histZh,
      types: ['titles'],
      lang: 'ko',
      batch: '20990101-000003',
      now: new Date('2099-01-01T00:00:00Z'),
    });
    assert.deepEqual(exKoAll.targets.titles.map((t) => t.id), [w1, w2]);
    // zh since_last_export: zh 이력에 이미 내보낸 w2 는 제외 → 내보낼 항목 없음
    const exZh2 = exportTranslations(db, {
      outDir: path.join(root, 'export-20990101-000004'),
      historyDir: histZh,
      types: ['titles'],
      lang: 'zh',
      sinceLastExport: true,
      batch: '20990101-000004',
      now: new Date('2099-01-01T00:00:00Z'),
    });
    assert.equal(exZh2.batch, null);
  } finally {
    env.cleanup();
  }
});
