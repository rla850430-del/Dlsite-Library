import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createEnv, startServer, api } from './helpers.js';
import {
  extractUploadedImportFiles,
  planTranslationImport,
  summarizeImportPlan,
  uniqueImportBackupDir,
} from '../src/services/translations.js';
import { ZipReadError, buildZipStore, crc32, readZipEntries } from '../src/services/zip.js';
import { getMultipartBoundary, parseMultipart } from '../src/multipart.js';
import {
  IMPORT_PREVIEW_MAX,
  createImportSession,
  deleteImportSession,
  getImportSession,
  isValidPreviewId,
} from '../src/services/import-sessions.js';

function insertWork(db, rootId, code, relPath, title) {
  return Number(
    db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, release_date,
                            meta_status, is_missing, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, 'audio', 'r18', '2026-01-01', 'ok', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run(code, rootId, relPath, title).lastInsertRowid,
  );
}

// `dlib:ko:start` ~ `dlib:ko:end` 블록을 values 순서대로 채운다(null/'' 이면 그대로 둠)
function fillBlocks(md, values) {
  let i = 0;
  return md.replace(/(<!-- dlib:ko:start -->)([\s\S]*?)(<!-- dlib:ko:end -->)/g, (whole, s, _body, e) => {
    const v = values[i];
    i += 1;
    return v ? `${s}\n${v}\n${e}` : whole;
  });
}

// Node 내장 zlib 로 DEFLATE ZIP 을 만드는 테스트용 생성기(업로드 ZIP 검증용)
function buildZip(entries, { method = 8, flags = 0x0800 } = {}) {
  const local = [];
  const central = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 29;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const name = Buffer.from(e.name, 'utf8');
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(flags, 6);
    l.writeUInt16LE(method, 8);
    l.writeUInt16LE(dosTime, 10);
    l.writeUInt16LE(dosDate, 12);
    l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(data.length, 18);
    l.writeUInt32LE(raw.length, 22);
    l.writeUInt16LE(name.length, 26);
    l.writeUInt16LE(0, 28);
    local.push(l, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += l.length + name.length + data.length;
  }
  const centralSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, eocd]);
}

// multipart/form-data 본문 생성: parts = [{ name, value } | { name, filename, data, contentType? }]
function multipart(parts, boundary = '----dlibtestboundary') {
  const chunks = [];
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"`;
    if (p.filename !== undefined) {
      head += `; filename="${p.filename}"\r\nContent-Type: ${p.contentType || 'application/octet-stream'}`;
    }
    head += '\r\n\r\n';
    const data = p.value !== undefined ? Buffer.from(String(p.value), 'utf8') : p.data;
    chunks.push(Buffer.from(head, 'utf8'), Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function upload(baseUrl, urlPath, parts, headers = {}) {
  const { body, contentType } = multipart(parts);
  return api(baseUrl, 'POST', urlPath, { raw: body, headers: { 'Content-Type': contentType, ...headers } });
}

test('앱 내 가져오기 API: 업로드 MD/ZIP 미리보기 → 적용 → 백업·FTS·기존 번역 보호', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ30000001', 'A-Z/A/서클/작품 하나 RJ30000001', '원제 하나');
    const w2 = insertWork(db, rootId, 'RJ30000002', 'A-Z/A/서클/작품 둘 RJ30000002', '원제 둘');
    const w3 = insertWork(db, rootId, 'RJ30000003', 'A-Z/A/서클/작품 셋 RJ30000003', '원제 셋');
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t1);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w2, t2);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w3, t1);
    db.prepare('UPDATE works SET series_id = ? WHERE id = ?').run(s1, w1);

    srv = await startServer(env);
    const tdir = path.join(env.dir, 'translations');
    const bdir = path.join(env.dir, 'backup');
    const settings = await api(srv.baseUrl, 'GET', '/api/v1/translations/settings');
    assert.equal(settings.status, 200);
    assert.deepEqual(settings.json, { token_required: false });

    const exp = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
      body: { types: ['titles', 'tags', 'series'], chunk_size: 2 },
    });
    assert.equal(exp.status, 201);
    const batch = exp.json.batch;
    const edir = path.join(tdir, `export-${batch}`);
    const titles1 = fs.readFileSync(path.join(edir, 'titles-001.md'), 'utf8');
    const titles2 = fs.readFileSync(path.join(edir, 'titles-002.md'), 'utf8');
    const tagsMd = fs.readFileSync(path.join(edir, 'tags-001.md'), 'utf8');
    const seriesMd = fs.readFileSync(path.join(edir, 'series-001.md'), 'utf8');
    const editedTitles1 = fillBlocks(titles1, ['한국어 제목 하나', '']);
    const editedTitles2 = fillBlocks(titles2, ['셋째 작품 제목']);
    const editedTags = fillBlocks(tagsMd, ['귀파기', 'ASMR']);
    const editedSeries = fillBlocks(seriesMd, ['시리즈 하나']);

    const countTranslations = () =>
      db.prepare('SELECT (SELECT COUNT(*) FROM work_title_translations) + (SELECT COUNT(*) FROM tag_translations) + (SELECT COUNT(*) FROM series_translations) AS c').get().c;

    // 업로드: MD 2개 + ZIP(편집한 tags/series MD, readme, mac 메타, 비MD 파일 포함)
    const zipData = buildZip([
      { name: 'export-20261229/tags-001.md', data: editedTags },
      { name: 'export-20261229/series-001.md', data: editedSeries },
      { name: 'export-20261229/readme.md', data: '# readme' },
      { name: 'export-20261229/notes.txt', data: 'not markdown' },
      { name: '__MACOSX/._tags-001.md', data: 'junk' },
      { name: 'export-20261229/sub/', data: '' },
    ]);
    const pv = await upload(srv.baseUrl, '/api/v1/translations/import/preview', [
      { name: 'overwrite', value: 'false' },
      { name: 'files', filename: 'titles-001.md', data: editedTitles1 },
      { name: 'files', filename: 'titles-002.md', data: editedTitles2 },
      { name: 'files', filename: 'edited.zip', data: zipData },
    ]);
    assert.equal(pv.status, 200, pv.text);
    const p = pv.json;
    assert.match(p.preview_id, /^[0-9a-f]{32}$/);
    assert.equal(p.source, 'upload');
    assert.equal(p.batch, null);
    assert.equal(p.overwrite, false);
    assert.equal(p.files_count, 4);
    assert.equal(p.expires_in_sec, 900);
    assert.deepEqual(p.totals, { entries: 6, new: 5, update: 0, unchanged: 0, skipped: 1 });
    assert.equal(p.applicable, 5);
    assert.deepEqual(p.byType.titles, { entries: 3, new: 2, update: 0, unchanged: 0, skipped: 1 });
    assert.deepEqual(p.byType.tags, { entries: 2, new: 2, update: 0, unchanged: 0, skipped: 0 });
    assert.deepEqual(p.byType.series, { entries: 1, new: 1, update: 0, unchanged: 0, skipped: 0 });
    assert.deepEqual(p.skipped_by_reason, { 'empty-or-placeholder': 1 });
    assert.equal(p.skipped.length, 1);
    assert.equal(p.skipped[0].reason, 'empty-or-placeholder');
    assert.equal(p.actions_total, 5);
    assert.ok(p.ignored.some((i) => i.reason === 'readme-or-hidden' || i.reason === 'readme'));
    // 미리보기는 DB 를 바꾸지 않는다
    assert.equal(countTranslations(), 0);

    // 적용
    const ap = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', { body: { preview_id: p.preview_id } });
    assert.equal(ap.status, 200, ap.text);
    assert.equal(ap.json.applied, 5);
    assert.equal(ap.json.ftsRebuilt, 3);
    assert.match(ap.json.backup_file, /^pre-title-import-\d{8}-\d{6}(?:-\d+)?\/translations-before-[\d-]+\.json$/);
    assert.equal(ap.json.db_backup_file, null);
    assert.ok(fs.existsSync(path.join(bdir, ap.json.backup_file)));
    const backupJson = JSON.parse(fs.readFileSync(path.join(bdir, ap.json.backup_file), 'utf8'));
    assert.deepEqual(backupJson.existing, { titles: [], tags: [], series: [] });
    assert.deepEqual(ap.json.stats.titles, { total: 3, translated: 2, untranslated: 1, changed: 0 });
    assert.deepEqual(ap.json.stats.tags, { total: 2, translated: 2, untranslated: 0, changed: 0 });
    assert.deepEqual(ap.json.stats.series, { total: 1, translated: 1, untranslated: 0, changed: 0 });

    const row = (id) => {
      const r = db.prepare('SELECT title_ko, source_title FROM work_title_translations WHERE work_id = ?').get(id);
      return r ? { ...r } : undefined;
    };
    assert.deepEqual(row(w1), { title_ko: '한국어 제목 하나', source_title: '원제 하나' });
    assert.equal(row(w2), undefined);
    assert.deepEqual(row(w3), { title_ko: '셋째 작품 제목', source_title: '원제 셋' });
    assert.equal(db.prepare('SELECT name_ko FROM tag_translations WHERE tag_id = ?').get(t1).name_ko, '귀파기');
    assert.equal(db.prepare('SELECT name_ko FROM tag_translations WHERE tag_id = ?').get(t2).name_ko, 'ASMR');
    assert.equal(db.prepare('SELECT name_ko FROM series_translations WHERE series_id = ?').get(s1).name_ko, '시리즈 하나');
    // FTS 재색인 확인
    const hits = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ? ORDER BY id").all('"한국어 제목"');
    assert.deepEqual(hits.map((r) => r.id), [w1]);
    const asmrHits = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ? ORDER BY id").all('"귀파기"');
    assert.deepEqual(asmrHits.map((r) => r.id), [w1, w3]);

    // 같은 미리보기는 한 번만 적용된다
    const again = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', { body: { preview_id: p.preview_id } });
    assert.equal(again.status, 404);
    assert.equal(again.json.error.code, 'NOT_FOUND');

    // 기존 번역과 다른 값: 기본은 건너뛰고, overwrite 시 갱신 + 이전 값 백업
    const diff = fillBlocks(titles1, ['다른 제목 하나', '']);
    const pvNo = await upload(srv.baseUrl, '/api/v1/translations/import/preview', [
      { name: 'files', filename: 'titles-001.md', data: diff },
    ]);
    assert.equal(pvNo.status, 200, pvNo.text);
    assert.equal(pvNo.json.applicable, 0);
    assert.deepEqual(pvNo.json.skipped_by_reason, { 'existing-different': 1, 'empty-or-placeholder': 1 });
    assert.equal(pvNo.json.actions_total, 0);
    const apNo = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', { body: { preview_id: pvNo.json.preview_id } });
    assert.equal(apNo.status, 200);
    assert.equal(apNo.json.applied, 0);
    assert.equal(apNo.json.backup_file, null);
    assert.equal(row(w1).title_ko, '한국어 제목 하나');

    const pvOver = await upload(srv.baseUrl, '/api/v1/translations/import/preview', [
      { name: 'overwrite', value: 'true' },
      { name: 'files', filename: 'titles-001.md', data: diff },
    ]);
    assert.equal(pvOver.status, 200, pvOver.text);
    assert.equal(pvOver.json.overwrite, true);
    assert.equal(pvOver.json.applicable, 1);
    assert.equal(pvOver.json.byType.titles.update, 1);
    assert.equal(pvOver.json.actions[0].previous, '한국어 제목 하나');
    const apOver = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', {
      body: { preview_id: pvOver.json.preview_id, backup_db: true },
    });
    assert.equal(apOver.status, 200, apOver.text);
    assert.equal(apOver.json.applied, 1);
    assert.match(apOver.json.db_backup_file, /^pre-title-import-\d{8}-\d{6}(?:-\d+)?\/library\.db$/);
    const dbSnap = fs.readFileSync(path.join(bdir, apOver.json.db_backup_file));
    assert.equal(dbSnap.subarray(0, 15).toString('latin1'), 'SQLite format 3');
    const backup2 = JSON.parse(fs.readFileSync(path.join(bdir, apOver.json.backup_file), 'utf8'));
    assert.deepEqual(
      backup2.existing.titles.map((r) => [r.id, r.value, r.source]),
      [[w1, '한국어 제목 하나', '원제 하나']],
    );
    assert.equal(row(w1).title_ko, '다른 제목 하나');

    // 서버 배치 선택(JSON): 디스크의 원본(미입력) 파일을 대상으로 미리보기
    const pvBatch = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/preview', { body: { batch } });
    assert.equal(pvBatch.status, 200, pvBatch.text);
    assert.equal(pvBatch.json.source, 'batch');
    assert.equal(pvBatch.json.batch, batch);
    assert.equal(pvBatch.json.files_count, 4);
    assert.equal(pvBatch.json.applicable, 0);
    assert.equal(pvBatch.json.totals.entries, 6);
    assert.equal(pvBatch.json.skipped_by_reason['empty-or-placeholder'], 6);
    assert.equal(pvBatch.json.totals.new, 0);

    // 잘못된 미리보기 요청
    for (const [body, status] of [
      [{ batch: 'not-a-batch' }, 400],
      [{ batch: '20000101-000000' }, 404],
    ]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/preview', { body });
      assert.equal(r.status, status, JSON.stringify(body));
    }
    for (const body of [{ batch, extra: 1 }, { batch, overwrite: 'true' }, { overwrite: true }, { batch: '../../etc' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/preview', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const badJsonRaw = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/preview', {
      raw: '{bad',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(badJsonRaw.status, 400);

    // 잘못된 업로드 요청
    const badUploads = [
      [{ name: 'overwrite', value: 'false' }], // 파일 없음
      [{ name: 'files', filename: 'notes.txt', data: 'x' }], // 지원하지 않는 확장자
      [{ name: 'files', filename: 'broken.zip', data: 'this is not a zip file at all' }],
      [{ name: 'files', filename: 'titles-001.md', data: 'x' }, { name: 'other', filename: 'b.md', data: 'y' }],
      [{ name: 'overwrite', value: 'maybe' }, { name: 'files', filename: 'titles-001.md', data: 'x' }],
      [{ name: 'extra', value: '1' }, { name: 'files', filename: 'titles-001.md', data: 'x' }],
    ];
    for (const parts of badUploads) {
      const r = await upload(srv.baseUrl, '/api/v1/translations/import/preview', parts);
      assert.equal(r.status, 400, JSON.stringify(parts.map((x) => x.filename || x.name)));
    }
    // 멀티파트인데 boundary 가 없으면 JSON 으로 해석 시도 → 400
    const noBoundary = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/preview', {
      raw: Buffer.from('--x\r\n'),
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    assert.equal(noBoundary.status, 400);

    // 잘못된 적용 요청
    for (const body of [{}, { preview_id: 'nope' }, { preview_id: 'a'.repeat(32), extra: true }, { preview_id: 'a'.repeat(32), backup_db: 'yes' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const notFoundApply = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', {
      body: { preview_id: 'f'.repeat(32) },
    });
    assert.equal(notFoundApply.status, 404);
    assert.equal(notFoundApply.json.error.code, 'NOT_FOUND');
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('앱 내 가져오기: 관리자 토큰(DLIB_ADMIN_TOKEN) 설정 시 쓰기 API 보호', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const w1 = insertWork(db, rootId, 'RJ30000011', 'A-Z/A/서클/작품 하나 RJ30000011', '원제 하나');
    srv = await startServer(env, { adminToken: 's3cret-token' });
    const token = 's3cret-token';
    const wire = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
      body: {},
      headers: { 'X-Admin-Token': 's3cret-token' },
    });
    assert.equal(wire.status, 201, wire.text);
    const batch = wire.json.batch;
    const edir = path.join(env.dir, 'translations', `export-${batch}`);
    const titlesMd = fs.readFileSync(path.join(edir, 'titles-001.md'), 'utf8');
    const edited = fillBlocks(titlesMd, ['한국어 제목 하나']);

    const settings = await api(srv.baseUrl, 'GET', '/api/v1/translations/settings');
    assert.deepEqual(settings.json, { token_required: true });
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/stats')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/exports')).status, 200);

    // 내보내기 생성: 토큰 없음/오류 → 401, 올바르면 201
    for (const headers of [{}, { 'X-Admin-Token': 'wrong' }, { Authorization: 'Bearer wrong' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', { body: {}, headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
      assert.match(r.headers.get('www-authenticate') || '', /Bearer/);
    }
    assert.equal(fs.readdirSync(path.join(env.dir, 'translations')).filter((n) => n.startsWith('export-')).length, 1);
    // 올바른 토큰(X-Admin-Token, 앞뒤 공백 허용) → 201 생성
    const okHeader = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
      body: {},
      headers: { 'X-Admin-Token': `  ${token}  ` },
    });
    assert.equal(okHeader.status, 201, okHeader.text);
    assert.equal(okHeader.json.created, true);
    // Authorization: Bearer + 내보낼 항목 없음 → 200 created:false
    const okBearer = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
      body: { types: ['tags'] },
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(okBearer.status, 200, okBearer.text);
    assert.equal(okBearer.json.created, false);

    // 미리보기는 토큰 없이 허용
    const pv = await upload(srv.baseUrl, '/api/v1/translations/import/preview', [
      { name: 'files', filename: 'titles-001.md', data: edited },
    ]);
    assert.equal(pv.status, 200, pv.text);
    assert.equal(pv.json.applicable, 1);
    const previewId = pv.json.preview_id;

    // 적용: 토큰 없음/오류 → 401, 미리보기는 유지되어 올바른 토큰으로 재시도 가능
    for (const headers of [{}, { 'X-Admin-Token': 'wrong' }, { Authorization: 'Bearer wrong' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', {
        body: { preview_id: previewId },
        headers,
      });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c, 0);

    // X-Admin-Token 헤더(공백 포함 가능)로 적용
    const ap1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', {
      body: { preview_id: previewId },
      headers: { 'X-Admin-Token': `  ${token}  ` },
    });
    assert.equal(ap1.status, 200, ap1.text);
    assert.equal(ap1.json.applied, 1);
    assert.equal(db.prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ?').get(w1).title_ko, '한국어 제목 하나');

    // Authorization: Bearer 로도 적용
    const pv2 = await upload(srv.baseUrl, '/api/v1/translations/import/preview', [
      { name: 'overwrite', value: 'true' },
      { name: 'files', filename: 'titles-001.md', data: fillBlocks(titlesMd, ['다른 제목']) },
    ]);
    assert.equal(pv2.status, 200, pv2.text);
    const ap2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/import/apply', {
      body: { preview_id: pv2.json.preview_id },
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(ap2.status, 200, ap2.text);
    assert.equal(ap2.json.applied, 1);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('앱 내 내보내기 삭제: 배치 폴더·이력 함께 삭제, 재내보내기 가능, 토큰 보호·검증', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run();
    insertWork(db, rootId, 'RJ70000001', 'A-Z/A/서클/작품 하나 RJ70000001', '원제 하나');
    insertWork(db, rootId, 'RJ70000002', 'A-Z/A/서클/작품 둘 RJ70000002', '원제 둘');
    const tdir = path.join(env.dir, 'translations');
    const hdir = path.join(tdir, 'history');
    srv = await startServer(env, { adminToken: 'del-secret' });
    const H = { 'X-Admin-Token': 'del-secret' };

    const e1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', { body: {}, headers: H });
    assert.equal(e1.status, 201, e1.text);
    const e2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', { body: {}, headers: H });
    assert.equal(e2.status, 201, e2.text);
    const b1 = e1.json.batch;
    const b2 = e2.json.batch;
    assert.notEqual(b1, b2);
    fs.writeFileSync(path.join(tdir, 'keep.txt'), 'x', 'utf8');
    fs.mkdirSync(path.join(tdir, 'not-an-export'));
    const list0 = await api(srv.baseUrl, 'GET', '/api/v1/translations/exports');
    assert.equal(list0.json.items.length, 2);

    // 토큰 없음/오류 → 401, 삭제되지 않음
    for (const headers of [{}, { 'X-Admin-Token': 'wrong' }, { Authorization: 'Bearer wrong' }]) {
      const r = await api(srv.baseUrl, 'DELETE', `/api/v1/translations/exports/${b1}`, { headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
    }
    assert.ok(fs.existsSync(path.join(tdir, `export-${b1}`)));
    // 잘못된 배치 ID/경로 이탈 → 400, 없는 배치 → 404
    for (const [p, status] of [
      ['/api/v1/translations/exports/not-a-batch', 400],
      ['/api/v1/translations/exports/..%2F..%2Fetc', 400],
      ['/api/v1/translations/exports/export-20261229-112611', 400],
      ['/api/v1/translations/exports/20000101-000000', 404],
    ]) {
      const r = await api(srv.baseUrl, 'DELETE', p, { headers: H });
      assert.equal(r.status, status, p);
    }
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/exports')).json.items.length, 2);

    // 삭제: 폴더 + 이력 파일 함께 제거
    const del1 = await api(srv.baseUrl, 'DELETE', `/api/v1/translations/exports/${b1}`, { headers: H });
    assert.equal(del1.status, 200, del1.text);
    assert.deepEqual(del1.json, { deleted: true, batch: b1, folder: `export-${b1}`, history_removed: true });
    assert.equal(fs.existsSync(path.join(tdir, `export-${b1}`)), false);
    assert.equal(fs.existsSync(path.join(hdir, `${b1}.json`)), false);
    const list1 = await api(srv.baseUrl, 'GET', '/api/v1/translations/exports');
    assert.deepEqual(list1.json.items.map((x) => x.batch), [b2]);
    assert.equal((await api(srv.baseUrl, 'GET', `/api/v1/translations/exports/${b1}/archive`)).status, 404);
    assert.equal((await api(srv.baseUrl, 'GET', `/api/v1/translations/exports/${b1}/files/manifest.json`)).status, 404);
    // 같은 배치를 다시 삭제 → 404
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/translations/exports/${b1}`, { headers: H })).status, 404);
    // 다른 파일·폴더는 유지
    assert.ok(fs.existsSync(path.join(tdir, 'keep.txt')));
    assert.ok(fs.existsSync(path.join(tdir, 'not-an-export')));
    assert.ok(fs.existsSync(path.join(tdir, `export-${b2}`)));

    // 이력 파일이 이미 없는 배치는 history_removed:false 로 폴더만 삭제
    fs.unlinkSync(path.join(hdir, `${b2}.json`));
    const del2 = await api(srv.baseUrl, 'DELETE', `/api/v1/translations/exports/${b2}`, { headers: H });
    assert.equal(del2.status, 200, del2.text);
    assert.deepEqual(del2.json, { deleted: true, batch: b2, folder: `export-${b2}`, history_removed: false });
    assert.equal(fs.existsSync(path.join(tdir, `export-${b2}`)), false);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/exports')).json.items.length, 0);

    // 이력도 지워졌으므로 since_last_export 재내보내기에 이전 항목이 다시 나온다
    const again = await api(srv.baseUrl, 'POST', '/api/v1/translations/exports', {
      body: { types: ['titles'], since_last_export: true },
      headers: H,
    });
    assert.equal(again.status, 201, again.text);
    assert.deepEqual(again.json.counts, { titles: 2 });
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('ZIP 읽기: STORE/DEFLATE 해제·디렉터리 제외·CRC/형식/용량/미지원 오류', () => {
  // buildZipStore 산출물(한글 파일명) 읽기
  const storeZip = buildZipStore([
    { name: 'titles-001.md', data: '# 제목 하나\n' },
    { name: 'manifest.json', data: '{"ok":true}\n' },
  ]);
  assert.deepEqual(
    readZipEntries(storeZip).map((e) => [e.name, e.data.toString('utf8')]),
    [
      ['titles-001.md', '# 제목 하나\n'],
      ['manifest.json', '{"ok":true}\n'],
    ],
  );

  // DEFLATE 해제 + 디렉터리 항목 제외
  const defZip = buildZip([
    { name: 'export-1/', data: '' },
    { name: 'export-1/titles-001.md', data: '한국어 내용 '.repeat(50) },
    { name: 'export-1/tags-001.md', data: 'ASMR' },
  ]);
  const entries = readZipEntries(defZip);
  assert.deepEqual(entries.map((e) => e.name), ['export-1/titles-001.md', 'export-1/tags-001.md']);
  assert.equal(entries[0].data.toString('utf8'), '한국어 내용 '.repeat(50));
  assert.equal(entries[1].data.toString('utf8'), 'ASMR');

  const expectErr = (fn, code) => {
    assert.throws(fn, (err) => err instanceof ZipReadError && err.code === code);
  };
  // 손상/비ZIP
  expectErr(() => readZipEntries(Buffer.from('not a zip')), 'INVALID_ZIP');
  expectErr(() => readZipEntries(storeZip.subarray(0, 10)), 'INVALID_ZIP');
  // CRC 불일치(데이터 1바이트 변조)
  const crcZip = buildZip([{ name: 'a.md', data: 'hello world' }], { method: 0 });
  const tampered = Buffer.from(crcZip);
  const di = tampered.indexOf(Buffer.from('hello world'));
  tampered[di] = 0x48;
  expectErr(() => readZipEntries(tampered), 'INVALID_ZIP');
  // 압축 방식 미지원 / 암호화
  expectErr(() => readZipEntries(buildZip([{ name: 'a.md', data: 'x' }], { method: 12 })), 'UNSUPPORTED_ZIP');
  expectErr(() => readZipEntries(buildZip([{ name: 'a.md', data: 'x' }], { flags: 0x0801 })), 'UNSUPPORTED_ZIP');
  // 용량/항목 수 제한
  expectErr(() => readZipEntries(buildZip([{ name: 'a.md', data: 'hello world' }]), { maxEntryBytes: 3 }), 'ZIP_LIMIT');
  expectErr(() => readZipEntries(buildZip([{ name: 'a.md', data: '12345' }, { name: 'b.md', data: '12345' }]), { maxTotalBytes: 8 }), 'ZIP_LIMIT');
  expectErr(
    () => readZipEntries(buildZip([{ name: 'a.md', data: '1' }, { name: 'b.md', data: '2' }, { name: 'c.md', data: '3' }]), { maxEntries: 2 }),
    'ZIP_LIMIT',
  );
});

test('앱 내 가져오기 보조: multipart 파서·업로드 추출·미리보기 요약·미리보기 세션·백업 폴더', () => {
  // boundary 추출
  assert.equal(getMultipartBoundary('multipart/form-data; boundary=abc123'), 'abc123');
  assert.equal(getMultipartBoundary('multipart/form-data; boundary="quoted-boundary"'), 'quoted-boundary');
  assert.equal(getMultipartBoundary('application/json'), null);
  assert.equal(getMultipartBoundary('multipart/form-data'), null);

  // multipart 파싱: 필드 + 바이너리(CRLF 포함) + 한글 파일명
  const binary = Buffer.from([0x50, 0x4b, 0x0d, 0x0a, 0x00, 0xff, 0x0d, 0x0a]);
  const { body, contentType } = multipart(
    [
      { name: 'overwrite', value: 'true' },
      { name: 'files', filename: 'titles-001.md', data: Buffer.from('# 한글\r\n<!-- x -->', 'utf8') },
      { name: 'files', filename: 'edited.zip', data: binary, contentType: 'application/zip' },
    ],
    'b0undary-123',
  );
  assert.equal(getMultipartBoundary(contentType), 'b0undary-123');
  const parsed = parseMultipart(body, 'b0undary-123');
  assert.deepEqual(parsed.fields, { overwrite: 'true' });
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].field, 'files');
  assert.equal(parsed.files[0].filename, 'titles-001.md');
  assert.equal(parsed.files[0].data.toString('utf8'), '# 한글\r\n<!-- x -->');
  assert.equal(parsed.files[1].filename, 'edited.zip');
  assert.deepEqual(parsed.files[1].data, binary);

  // filename*=UTF-8'' 인코딩 파일명
  const encoded = Buffer.from(
    '--b\r\nContent-Disposition: form-data; name="files"; filename*=UTF-8\'\'%ED%95%9C%EA%B8%80.md\r\n\r\nx\r\n--b--\r\n',
    'latin1',
  );
  // latin1 로 ASCII 만 담았으므로 UTF-8 퍼센트 인코딩이 그대로 보존된다
  const parsedEnc = parseMultipart(encoded, 'b');
  assert.equal(parsedEnc.files[0].filename, '한글.md');

  const mdText = '<!-- dlib-translation-export v1 | type=tags | count=1 -->\n<!-- dlib:tags:1 -->\n<!-- dlib:ko:start -->\n귀파기\n<!-- dlib:ko:end -->\n';
  const uploadZip = buildZip([
    { name: 'export-20261229/tags-001.md', data: mdText },
    { name: 'export-20261229/readme.md', data: 'readme' },
    { name: 'export-20261229/._hidden.md', data: 'hidden' },
    { name: '../evil.md', data: 'evil' },
    { name: '/abs.md', data: 'abs' },
    { name: 'export-20261229/notes.txt', data: 'txt' },
  ]);
  const extracted = extractUploadedImportFiles([
    { filename: 'C:\\Users\\x\\series-001.md', data: Buffer.from(mdText, 'utf8') },
    { filename: 'README.md', data: Buffer.from('readme', 'utf8') },
    { filename: 'edited.zip', data: uploadZip },
  ]);
  assert.deepEqual(extracted.files.map((f) => f.name), ['C:/Users/x/series-001.md', 'export-20261229/tags-001.md']);
  assert.ok(extracted.ignored.some((i) => i.name === 'README.md' && i.reason === 'readme'));
  assert.ok(extracted.ignored.some((i) => i.reason === 'unsafe-path'));
  assert.ok(extracted.ignored.some((i) => i.reason === 'readme-or-hidden'));
  // BOM 제거
  const bom = extractUploadedImportFiles([{ filename: 'a.md', data: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(mdText, 'utf8')]) }]);
  assert.equal(bom.files[0].text.charCodeAt(0) !== 0xfeff, true);

  const badInput = (fn) => assert.throws(fn, (err) => err.status === 400 && err.code === 'VALIDATION_ERROR');
  badInput(() => extractUploadedImportFiles([{ filename: 'notes.txt', data: Buffer.from('x') }]));
  badInput(() => extractUploadedImportFiles([{ filename: 'readme.md', data: Buffer.from('x') }]));
  badInput(() => extractUploadedImportFiles([{ filename: 'broken.zip', data: Buffer.from('nope') }]));
  badInput(() => extractUploadedImportFiles([]));

  // 메모리 파일로 planTranslationImport 동작 + summarizeImportPlan 요약
  const env = createEnv();
  try {
    const { db, rootId } = env;
    const w1 = insertWork(db, rootId, 'RJ30000021', 'A-Z/A/서클/작품 하나 RJ30000021', '원제 하나');
    const titlesMd =
      '<!-- dlib-translation-export v1 | type=titles | count=1 -->\n' +
      `<!-- dlib:titles:${w1}:RJ30000021 -->\n<!-- dlib:ko:start -->\n한국어 하나\n<!-- dlib:ko:end -->\n`;
    const plan = planTranslationImport(db, [{ name: 'titles-001.md', text: titlesMd }], { overwrite: false });
    assert.equal(plan.totals.new, 1);
    assert.equal(plan.files[0].file, 'titles-001.md');
    assert.equal(plan.actions[0].key, 'RJ30000021');
    assert.equal(plan.actions[0].value, '한국어 하나');
    const summary = summarizeImportPlan(plan);
    assert.equal(summary.applicable, 1);
    assert.equal(summary.actions_total, 1);
    assert.equal(summary.skipped_total, 0);
    assert.deepEqual(summary.skipped_by_reason, {});

    // uniqueImportBackupDir: 같은 시각이면 -2, -3 접미사
    const now = new Date('2026-12-29T10:20:30');
    const d1 = uniqueImportBackupDir(path.join(env.dir, 'backup'), now);
    assert.equal(path.basename(d1), 'pre-title-import-20261229-102030');
    fs.mkdirSync(d1, { recursive: true });
    const d2 = uniqueImportBackupDir(path.join(env.dir, 'backup'), now);
    assert.equal(path.basename(d2), 'pre-title-import-20261229-102030-2');
    fs.mkdirSync(d2, { recursive: true });
    const d3 = uniqueImportBackupDir(path.join(env.dir, 'backup'), now);
    assert.equal(path.basename(d3), 'pre-title-import-20261229-102030-3');
  } finally {
    env.cleanup();
  }

  // 미리보기 세션: 생성/조회/만료/삭제/최대 보관 수
  assert.equal(isValidPreviewId('a'.repeat(32)), true);
  assert.equal(isValidPreviewId('A'.repeat(32)), false);
  assert.equal(isValidPreviewId('../' + 'a'.repeat(29)), false);
  const t0 = 1_000_000;
  const id = createImportSession({ plan: { totals: {} }, meta: { source: 'upload' } }, { now: t0 });
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(getImportSession(id, { now: t0 + 1000 }).meta.source, 'upload');
  assert.equal(getImportSession(id, { now: t0 + 15 * 60 * 1000 }), null); // 만료
  const id2 = createImportSession({ plan: {}, meta: {} }, { now: t0 });
  deleteImportSession(id2);
  assert.equal(getImportSession(id2, { now: t0 }), null);
  const ids = [];
  for (let i = 0; i < IMPORT_PREVIEW_MAX + 3; i += 1) {
    ids.push(createImportSession({ plan: {}, meta: { i } }, { now: t0 + 200000000 + i }));
  }
  assert.equal(getImportSession(ids[0], { now: t0 + 200000000 }), null); // 오래된 것부터 제거
  assert.ok(getImportSession(ids[ids.length - 1], { now: t0 + 200000000 }));
});
