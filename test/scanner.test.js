import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createEnv, startServer, api, waitForJob } from './helpers.js';
import { findWorkCode, titleFromFolder, runScanJob } from '../src/services/scanner.js';
import { createJob, getJob } from '../src/services/jobs.js';
import { fetchWorkMeta, mapDlsiteWorkType } from '../src/services/dlsite.js';

function writeFile(base, rel, data) {
  const abs = path.join(base, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  return abs;
}

function fakePng(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

test('작품 코드 추출: 폴더명 어디에 있어도 RJ/VJ/BJ + 숫자를 찾고 여러 개면 마지막을 쓴다', () => {
  assert.equal(findWorkCode('Whisp] J〇フェラチオ教育プログラム♪ ～◯年3組のクラス委員長～ RJ01236277'), 'RJ01236277');
  assert.equal(findWorkCode('[Whisp] 4年目の... ASMR~ RJ304748'), 'RJ304748');
  assert.equal(findWorkCode('RJ01058580'), 'RJ01058580');
  assert.equal(findWorkCode('vj01234567 extra'), 'VJ01234567');
  assert.equal(findWorkCode('Game BJ123456'), 'BJ123456');
  assert.equal(findWorkCode('제목 없음'), null);
  // 폴더명에 다른 글자와 붙어 있어도 RJ/VJ/BJ 코드만 파싱한다(영문·한글·일본어·기호 인접 허용)
  assert.equal(findWorkCode('ABCDRJ01234567'), 'RJ01234567');
  assert.equal(findWorkCode('作品名RJ01234567'), 'RJ01234567');
  assert.equal(findWorkCode('RJ01234567作品名'), 'RJ01234567');
  assert.equal(findWorkCode('Title_rj123456'), 'RJ123456');
  assert.equal(findWorkCode('RJ12345'), null); // 5자리는 코드가 아님
  assert.equal(findWorkCode('RJ012345678901'), null); // 숫자가 10자리를 넘어 이어지면 코드가 아님
  assert.equal(findWorkCode('RJ01234567 RJ01000001'), 'RJ01000001');

  assert.equal(titleFromFolder('[서클] 작품명 (RJ01234567)', 'RJ01234567'), '[서클] 작품명');
  assert.equal(titleFromFolder('作品名RJ01234567', 'RJ01234567'), '作品名');
  assert.equal(titleFromFolder('ABCDRJ01234567', 'RJ01234567'), 'ABCD');
  assert.equal(titleFromFolder('RJ01234567', 'RJ01234567'), 'RJ01234567');
});

test('POST /admin/scan: 폴더 스캔 비동기 작업, 작업 중복 시 409, 파일 동기화·누락 표시·타입 추론', async () => {
  const env = createEnv();
  const srv = await startServer(env);
  try {
    const { db, mediaDir, baseUrl } = { ...env, baseUrl: srv.baseUrl };

    // --- 라이브러리 구조 ---
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/01_트랙.mp3', Buffer.from('a'));
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/02_트랙.mp3', Buffer.from('b'));
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/10_트랙.mp3', Buffer.from('c'));
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/poster.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/台詞あり/001.srt', Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nhi\n'));
    writeFile(mediaDir, 'Whisp/작품A RJ01234567/台詞あり/001.txt', Buffer.from('text'));
    writeFile(mediaDir, 'Other/RJ01000001/sub/dir/02.png', fakePng(100, 50));
    writeFile(mediaDir, 'Other/RJ01000001/sub/dir/01.png', fakePng(20, 10));
    writeFile(mediaDir, 'Other/RJ01000001/03.png', fakePng(30, 15));
    writeFile(mediaDir, '그냥폴더/RJ01000002/readme.txt', Buffer.from('hello'));
    writeFile(mediaDir, 'Games/Game BJ123456/game.exe', Buffer.from('MZ'));
    writeFile(mediaDir, 'Games/Game BJ123456/data.zip', Buffer.from('PK'));
    fs.mkdirSync(path.join(mediaDir, 'Empty RJ01000003'), { recursive: true });
    writeFile(mediaDir, 'misc/random.txt', Buffer.from('no code'));
    // 다른 경로의 중복 코드 → 스캔 오류 로그 후 건너뜀
    writeFile(mediaDir, 'ZzDup/RJ01234567/a.mp3', Buffer.from('dup'));

    const start = await api(baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false } });
    assert.equal(start.status, 202);
    const jobId = start.json.job_id;
    assert.ok(Number.isInteger(jobId));

    // 동일 유형 작업이 queued/running 이면 409 CONFLICT
    const again = await api(baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false } });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'CONFLICT');
    assert.equal(again.json.error.details.job_id, jobId);

    const job = await waitForJob(baseUrl, jobId);
    assert.equal(job.status, 'completed');
    assert.equal(job.total_count, 5);
    assert.equal(job.processed_count, 5);
    assert.equal(job.error_count, 0);
    assert.ok(job.started_at && job.finished_at);

    const list = await api(baseUrl, 'GET', '/api/v1/works?limit=100');
    assert.equal(list.json.total, 5);
    const byCode = Object.fromEntries(list.json.items.map((i) => [i.work_code, i]));

    // 타입 추론
    assert.equal(byCode.RJ01234567.primary_type, 'audio');
    assert.equal(byCode.RJ01234567.title, '작품A');
    assert.equal(byCode.RJ01234567.circle, null);
    assert.equal(byCode.RJ01234567.meta_status, undefined); // 목록 응답에는 meta_status 미포함
    assert.deepEqual(byCode.RJ01234567.media_counts, { audio: 3, image: 1, subtitle: 1, document: 1 });
    assert.equal(byCode.RJ01000001.primary_type, 'image');
    assert.deepEqual(byCode.RJ01000001.media_counts, { image: 3 });
    assert.equal(byCode.RJ01000002.primary_type, 'other');
    assert.equal(byCode.BJ123456.primary_type, 'game');
    assert.equal(byCode.RJ01000003.primary_type, 'other');
    assert.deepEqual(byCode.RJ01000003.media_counts, {});

    // 상세: 자연어 정렬(01 -> 02 -> 10), 중첩 폴더 포함, 이미지 크기 추출
    const detailA = await api(baseUrl, 'GET', `/api/v1/works/${byCode.RJ01234567.id}`);
    assert.deepEqual(detailA.json.media_files.audio.map((f) => f.file_name), ['01_트랙.mp3', '02_트랙.mp3', '10_트랙.mp3']);
    assert.equal(detailA.json.media_files.subtitle[0].file_name, '001.srt');
    assert.equal(detailA.json.meta_status, 'pending');

    const detailImg = await api(baseUrl, 'GET', `/api/v1/works/${byCode.RJ01000001.id}`);
    assert.deepEqual(detailImg.json.media_files.image.map((f) => f.file_name), ['01.png', '02.png', '03.png']);
    assert.equal(detailImg.json.media_files.image[0].width, 20);
    assert.equal(detailImg.json.media_files.image[0].height, 10);
    assert.equal(detailImg.json.media_files.image[1].width, 100);
    assert.equal(detailImg.json.media_files.image[1].height, 50);

    // 중복 코드 오류 로그
    const logs = await api(baseUrl, 'GET', '/api/v1/admin/fetch-logs?status=error&work_code=RJ01234567');
    assert.equal(logs.json.total, 1);
    assert.match(logs.json.items[0].message, /duplicate work_code/);

    // stats 에 마지막 스캔 시각 반영
    const stats = await api(baseUrl, 'GET', '/api/v1/stats');
    assert.equal(stats.json.works_total, 5);
    assert.ok(stats.json.last_scan_at);

    // --- 재스캔: 파일 삭제 → is_missing, 새 파일 추가 → 반영, 수동 타입 오버라이드 유지 ---
    fs.rmSync(path.join(mediaDir, 'Whisp/작품A RJ01234567/01_트랙.mp3'));
    writeFile(mediaDir, '그냥폴더/RJ01000002/new.jpg', fakePng(5, 5));
    await api(baseUrl, 'PATCH', `/api/v1/works/${byCode.RJ01000001.id}/state`, { body: { primary_type: 'game' } });

    const start2 = await api(baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false, root_id: env.rootId } });
    assert.equal(start2.status, 202);
    const job2 = await waitForJob(baseUrl, start2.json.job_id);
    assert.equal(job2.status, 'completed');
    assert.equal(job2.total_count, 5);

    const list2 = await api(baseUrl, 'GET', '/api/v1/works?limit=100');
    assert.equal(list2.json.total, 5);
    const c2 = Object.fromEntries(list2.json.items.map((i) => [i.work_code, i]));
    assert.equal(c2.RJ01000001.primary_type, 'game'); // 오버라이드 유지
    assert.deepEqual(c2.RJ01000002.media_counts, { document: 1, image: 1 });

    const detailA2 = await api(baseUrl, 'GET', `/api/v1/works/${c2.RJ01234567.id}`);
    const missingAudio = detailA2.json.media_files.audio.find((f) => f.file_name === '01_트랙.mp3');
    assert.equal(missingAudio.is_missing, true);
    assert.equal(detailA2.json.media_files.audio.length, 3);
    // 정렬에서도 여전히 01 -> 02 -> 10
    assert.deepEqual(detailA2.json.media_files.audio.map((f) => f.file_name), ['01_트랙.mp3', '02_트랙.mp3', '10_트랙.mp3']);

    const stats2 = await api(baseUrl, 'GET', '/api/v1/stats');
    assert.equal(stats2.json.media_files_missing, 1);

    // 진행률이 있는 파일이 누락되어도 continue 에서 제외된다
    const audio2 = detailA2.json.media_files.audio.find((f) => f.file_name === '02_트랙.mp3');
    const missingId = missingAudio.id;
    await api(baseUrl, 'PUT', `/api/v1/files/${audio2.id}/progress`, { body: { position_sec: 5 } });
    await api(baseUrl, 'PUT', `/api/v1/files/${missingId}/progress`, { body: { position_sec: 3 } });
    const cont = await api(baseUrl, 'GET', '/api/v1/continue');
    assert.deepEqual(cont.json.items.map((i) => i.file.id), [audio2.id]);

    // jobs 조회 404
    const noJob = await api(baseUrl, 'GET', '/api/v1/admin/jobs/99999');
    assert.equal(noJob.status, 404);
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('스캔 + DLsite 메타 수집(모의 서버): 매핑·태그·인물·FTS·실패 로그', async () => {
  const env = createEnv();
  const { db, mediaDir } = env;
  writeFile(mediaDir, 'RJ02000001/a.mp3', Buffer.from('a'));
  writeFile(mediaDir, 'RJ02000002/b.mp3', Buffer.from('b'));
  writeFile(mediaDir, 'RJ02000003/c.mp3', Buffer.from('c'));

  const sample = {
    workno: 'RJ02000001',
    work_name: '모의 DLsite 작품',
    work_name_kana: 'モギ',
    maker_name: '모의 서클',
    maker_id: 'RG12345',
    series_name: '모의 시리즈',
    series_id: 'SER001',
    work_type: 'audio',
    age_category: '3',
    regist_date: '2026-08-15 00:00:00',
    intro_s: '소개문입니다.',
    genres: [
      { genre_id: '301', name: '바이노럴' },
      { genre_id: '302', name: 'ASMR' },
    ],
    creaters: {
      voice_by: [{ name: '성우갑' }],
      illust_by: [{ name: '일러갑' }],
      scenario_by: [],
      music_by: [{ name: '작곡갑' }],
    },
  };

  const requested = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const workno = u.searchParams.get('workno');
    requested.push(workno);
    if (workno === 'RJ02000001') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([sample]));
    } else if (workno === 'RJ02000002') {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('not found');
    } else if (workno === 'RJ02000003') {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      res.end('too many requests');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown' }));
    }
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mock.address().port}/product.json`;

  try {
    const jobId = createJob(db, 'scan');
    await runScanJob(db, jobId, { fetchMeta: true, minIntervalMs: 1, endpoint: mockUrl });
    const job = getJob(db, jobId);
    assert.equal(job.status, 'completed');
    assert.equal(job.total_count, 3);
    assert.equal(job.processed_count, 3);
    assert.equal(job.error_count, 1); // 429 만 error 로 집계
    assert.equal(requested.length, 3);

    // 성공 작품
    const w = db.prepare("SELECT * FROM works WHERE work_code = 'RJ02000001'").get();
    assert.equal(w.title, '모의 DLsite 작품');
    assert.equal(w.title_kana, 'モギ');
    assert.equal(w.primary_type, 'audio');
    assert.equal(w.dlsite_work_type, 'audio');
    assert.equal(w.age_rating, 'r18');
    assert.equal(w.release_date, '2026-08-15');
    assert.equal(w.summary, '소개문입니다.');
    assert.equal(w.meta_status, 'ok');
    assert.match(w.raw_meta_json, /모의 DLsite 작품/);

    const circle = db.prepare('SELECT * FROM circles WHERE id = ?').get(w.circle_id);
    assert.equal(circle.name, '모의 서클');
    assert.equal(circle.source, 'dlsite');
    assert.equal(circle.external_id, 'RG12345');
    const series = db.prepare('SELECT * FROM series WHERE id = ?').get(w.series_id);
    assert.equal(series.name, '모의 시리즈');
    assert.equal(series.external_id, 'SER001');

    const tags = db
      .prepare('SELECT t.name, t.source, t.external_id FROM work_tags wt JOIN tags t ON t.id = wt.tag_id WHERE wt.work_id = ? ORDER BY t.name')
      .all(w.id);
    assert.deepEqual(
      tags.map((t) => ({ ...t })),
      [
        { name: 'ASMR', source: 'dlsite', external_id: '302' },
        { name: '바이노럴', source: 'dlsite', external_id: '301' },
      ],
    );
    const people = db
      .prepare('SELECT p.name, wp.role FROM work_people wp JOIN people p ON p.id = wp.person_id WHERE wp.work_id = ? ORDER BY wp.role')
      .all(w.id);
    assert.deepEqual(
      people.map((p) => `${p.role}:${p.name}`).sort(),
      ['illustrator:일러갑', 'music:작곡갑', 'voice:성우갑'],
    );

    // FTS 동기화 확인 (제목/태그/서클)
    const ftsTitle = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ?").all('"DLsite"');
    assert.deepEqual(ftsTitle.map((r) => r.id), [w.id]);
    const ftsTag = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ?").all('"바이노"');
    assert.deepEqual(ftsTag.map((r) => r.id), [w.id]);
    const ftsCircle = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ?").all('"모의 서클"');
    assert.deepEqual(ftsCircle.map((r) => r.id), [w.id]);

    // 실패 작품들
    const w2 = db.prepare("SELECT * FROM works WHERE work_code = 'RJ02000002'").get();
    assert.equal(w2.meta_status, 'not_found');
    const w3 = db.prepare("SELECT * FROM works WHERE work_code = 'RJ02000003'").get();
    assert.equal(w3.meta_status, 'error');

    const logs = db
      .prepare("SELECT work_code, status, http_status FROM fetch_logs WHERE job_id = ? AND stage = 'dlsite_fetch' ORDER BY work_code")
      .all(jobId)
      .map((r) => ({ ...r }));
    assert.deepEqual(logs, [
      { work_code: 'RJ02000001', status: 'ok', http_status: 200 },
      { work_code: 'RJ02000002', status: 'not_found', http_status: 404 },
      { work_code: 'RJ02000003', status: 'rate_limited', http_status: 429 },
    ]);

    // 재스캔 시 meta_status 가 ok 인 작품은 다시 요청하지 않는다
    requested.length = 0;
    const jobId2 = createJob(db, 'scan');
    await runScanJob(db, jobId2, { fetchMeta: true, minIntervalMs: 1, endpoint: mockUrl });
    assert.equal(requested.includes('RJ02000001'), false);
    assert.equal(requested.includes('RJ02000003'), true); // error 상태는 재시도

    // refetch API (모의 서버)
    const srv = await startServer(env, { config: { dlsiteEndpoint: mockUrl } });
    try {
      // RJ02000001 은 스캔당시 source ok → refetch 하면 다시 수집
      const r = await api(srv.baseUrl, 'POST', `/api/v1/works/${w.id}/refetch`);
      assert.equal(r.status, 200);
      assert.equal(r.json.fetch_status, 'ok');
      assert.equal(r.json.meta_status, 'ok');
      // 429 대상 refetch → fetch_status rate_limited
      const r3 = await api(srv.baseUrl, 'POST', `/api/v1/works/${w3.id}/refetch`);
      assert.equal(r3.status, 200);
      assert.equal(r3.json.fetch_status, 'rate_limited');
      assert.equal(r3.json.meta_status, 'error');
      const noWork = await api(srv.baseUrl, 'POST', '/api/v1/works/99999/refetch');
      assert.equal(noWork.status, 404);

      // fetch-logs 조회에도 반영
      const fl = await api(srv.baseUrl, 'GET', '/api/v1/admin/fetch-logs?status=rate_limited');
      assert.ok(fl.json.total >= 2);
    } finally {
      await srv.close();
    }
  } finally {
    await new Promise((resolve) => mock.close(resolve));
    env.cleanup();
  }
});

test('fetchWorkMeta 실패 시나리오: 누락 work_name / 잘못된 JSON / deleted 플래그 / 네트워크 오류', async () => {
  const env = createEnv();
  const { db } = env;
  const work = Number(
    db
      .prepare("INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type) VALUES ('RJ03000001', 'dlsite', ?, 'RJ03000001', 't', 'audio')")
      .run(env.rootId).lastInsertRowid,
  );
  const row = () => db.prepare('SELECT meta_status FROM works WHERE id = ?').get(work).meta_status;

  let mode = 'missing';
  const mock = http.createServer((req, res) => {
    if (mode === 'missing') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    } else if (mode === 'badjson') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('<html>oops');
    } else if (mode === 'deleted') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ deleted: true }));
    }
    // mode === 'hangup' → 응답 없이 끊음
    else if (mode === 'hangup') {
      req.socket.destroy();
    }
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${mock.address().port}/product.json`;

  try {
    const workRow = () => db.prepare('SELECT * FROM works WHERE id = ?').get(work);
    let r = await fetchWorkMeta(db, workRow(), { minIntervalMs: 1, endpoint });
    assert.equal(r.status, 'not_found');
    assert.equal(row(), 'not_found');

    mode = 'badjson';
    r = await fetchWorkMeta(db, workRow(), { minIntervalMs: 1, endpoint });
    assert.equal(r.status, 'error');
    assert.equal(row(), 'error');

    mode = 'deleted';
    r = await fetchWorkMeta(db, workRow(), { minIntervalMs: 1, endpoint });
    assert.equal(r.status, 'deleted');
    assert.equal(row(), 'deleted');

    mode = 'hangup';
    r = await fetchWorkMeta(db, workRow(), { minIntervalMs: 1, endpoint, timeoutMs: 2000 });
    assert.equal(r.status, 'error');
    assert.equal(row(), 'error');

    const logs = db.prepare('SELECT status FROM fetch_logs WHERE work_id = ? ORDER BY id').all(work).map((x) => x.status);
    assert.deepEqual(logs, ['not_found', 'error', 'deleted', 'error']);
  } finally {
    await new Promise((resolve) => mock.close(resolve));
    env.cleanup();
  }
});

test('mapDlsiteWorkType 매핑 (실제 응답 코드 SOU + 표시 문자열 포함)', () => {
  // RJ01218656 실제 응답: work_type='SOU', work_type_string='ボイス・ASMR'
  assert.equal(mapDlsiteWorkType('SOU', 'ボイス・ASMR'), 'audio');
  assert.equal(mapDlsiteWorkType('SOU'), 'audio');
  assert.equal(mapDlsiteWorkType('MOV', '動画'), 'video');
  assert.equal(mapDlsiteWorkType('MNG', '漫画'), 'image');
  assert.equal(mapDlsiteWorkType('CG', 'CG'), 'image');
  assert.equal(mapDlsiteWorkType('GAM', 'ゲーム'), 'game');
  assert.equal(mapDlsiteWorkType('MUS', '音楽'), 'audio');
  assert.equal(mapDlsiteWorkType('', '動画作品'), 'video');
  assert.equal(mapDlsiteWorkType('audio'), 'audio');
  assert.equal(mapDlsiteWorkType('voice'), 'audio');
  assert.equal(mapDlsiteWorkType('manga'), 'image');
  assert.equal(mapDlsiteWorkType('video'), 'video');
  assert.equal(mapDlsiteWorkType('game'), 'game');
  assert.equal(mapDlsiteWorkType('unknown_kind'), 'other');
  assert.equal(mapDlsiteWorkType(null), null);
});
