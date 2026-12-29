import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';

test('패싯 이름 조회(ids): 태그·서클·인물을 ID 로 조회, 잘못된 ids 는 400', async () => {
  const env = createEnv();
  const { db } = env;
  let srv;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    db.prepare("INSERT INTO tag_translations (tag_id, name_ko, source_name, updated_at) VALUES (?, '귀청소', '耳かき', 'x')").run(t1);
    const c1 = Number(db.prepare("INSERT INTO circles (source, name) VALUES ('dlsite', '서클 하나')").run().lastInsertRowid);
    const c2 = Number(db.prepare("INSERT INTO circles (source, name) VALUES ('dlsite', '서클 둘')").run().lastInsertRowid);
    const p1 = Number(db.prepare("INSERT INTO people (name) VALUES ('성우갑')").run().lastInsertRowid);
    const p2 = Number(db.prepare("INSERT INTO people (name) VALUES ('작가을')").run().lastInsertRowid);
    srv = await startServer(env);

    // 태그: name_ko 포함, 없는 ID 는 무시
    const tags = await api(srv.baseUrl, 'GET', `/api/v1/tags?ids=${t1},${t2},99999&limit=10`);
    assert.equal(tags.status, 200, tags.text);
    assert.equal(tags.json.total, 2);
    assert.deepEqual(tags.json.items.map((t) => t.id).sort((a, b) => a - b), [t1, t2]);
    const tag1 = tags.json.items.find((t) => t.id === t1);
    assert.equal(tag1.name, '耳かき');
    assert.equal(tag1.name_ko, '귀청소');
    // q 와 함께 쓰면 AND
    const tagsQ = await api(srv.baseUrl, 'GET', `/api/v1/tags?ids=${t1},${t2}&q=ASMR`);
    assert.deepEqual(tagsQ.json.items.map((t) => t.id), [t2]);
    // 없는 ID 만 → 빈 목록
    const tagsNone = await api(srv.baseUrl, 'GET', '/api/v1/tags?ids=99999');
    assert.equal(tagsNone.status, 200);
    assert.deepEqual(tagsNone.json.items, []);
    assert.equal(tagsNone.json.total, 0);

    const circles = await api(srv.baseUrl, 'GET', `/api/v1/circles?ids=${c2},${c1},99999`);
    assert.equal(circles.status, 200, circles.text);
    assert.equal(circles.json.total, 2);
    assert.deepEqual(circles.json.items.map((c) => c.name).sort(), ['서클 둘', '서클 하나']);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/circles?ids=99999')).json.total, 0);

    const people = await api(srv.baseUrl, 'GET', `/api/v1/people?ids=${p1},${p2},99999`);
    assert.equal(people.status, 200, people.text);
    assert.equal(people.json.total, 2);
    assert.deepEqual(people.json.items.map((p) => p.name).sort(), ['성우갑', '작가을']);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/people?ids=99999')).json.total, 0);

    // ids 없으면 기존과 동일(전체)
    const all = await api(srv.baseUrl, 'GET', '/api/v1/tags?limit=10');
    assert.equal(all.json.total, 2);

    // 잘못된 ids → 400
    for (const bad of ['abc', '0', '-1', '1.5', '1,abc', new Array(201).fill(1).map((_, i) => i + 1).join(',')]) {
      const r = await api(srv.baseUrl, 'GET', `/api/v1/tags?ids=${encodeURIComponent(bad)}`);
      assert.equal(r.status, 400, bad.slice(0, 30));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/circles?ids=abc')).status, 400);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/people?ids=0')).status, 400);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('저장소(스캔) 폴더 관리: 목록·추가·검증·중복·활성 토글·특정 루트 스캔, 비표준 폴더명 코드 파싱', async () => {
  const env = createEnv();
  const { db } = env;
  let srv;
  try {
    const dir2 = path.join(env.dir, 'library2');
    const dir3 = path.join(env.dir, 'library3');
    // 비표준 구조 + 폴더명에 붙은 코드(영문 인접·소문자·깊은 중첩)
    for (const [rel, file] of [
      ['어떤폴더/TitleRJ72000001', '01.mp3'],
      ['d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/작품명rj72000002', '02.mp3'],
      ['기타', 'readme.txt'],
    ]) {
      const d = path.join(dir2, rel);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, file), Buffer.alloc(8));
    }
    for (const [rel, file] of [
      ['작품명RJ72000003', '01.mp3'],
      ['RJ72000004/특별', 'extra.txt'],
    ]) {
      const d = path.join(dir3, rel);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, file), Buffer.alloc(8));
    }
    const notDir = path.join(env.dir, 'not-a-dir.txt');
    fs.writeFileSync(notDir, 'x');
    const dir4 = path.join(env.dir, 'library4');
    fs.mkdirSync(dir4, { recursive: true });
    // 자산(커버·샘플·썸네일) 캐시 폴더도 storage_roots 에 등록되어 있지만 스캔 폴더 목록에서는 보이지 않아야 한다
    const assetRootId = Number(
      db.prepare("INSERT INTO storage_roots (name, base_path, is_active) VALUES ('assets', ?, 0)").run(env.assetsDir).lastInsertRowid,
    );

    // 폴더 선택 창(Windows 기본 탐색기)은 테스트에서 가짜 함수로 대체
    let pickResult = { selected: false, path: null };
    let pickCalls = 0;
    let holdPick = false;
    let releasePick = null;
    const pickFolder = async () => {
      pickCalls += 1;
      if (holdPick) await new Promise((resolve) => { releasePick = resolve; });
      return pickResult;
    };

    srv = await startServer(env, { adminToken: 'adm-secret', pickFolder });
    const H = { 'X-Admin-Token': 'adm-secret' };

    // 목록(토큰 없이)
    const list0 = await api(srv.baseUrl, 'GET', '/api/v1/admin/roots');
    assert.equal(list0.status, 200, list0.text);
    assert.equal(list0.json.items.length, 1);
    assert.deepEqual(
      { name: list0.json.items[0].name, is_active: list0.json.items[0].is_active, exists: list0.json.items[0].exists, work_count: list0.json.items[0].work_count },
      { name: 'main', is_active: true, exists: true, work_count: 0 },
    );

    // 추가: 토큰 없음 401
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: dir2 } })).status, 401);
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: {}, headers: H })).status, 400);
    for (const body of [
      { base_path: 'relative/path' },
      { base_path: path.join(env.dir, 'does-not-exist') },
      { base_path: notDir },
      { base_path: path.parse(dir2).root }, // 드라이브 루트 자체
      { base_path: env.assetsDir }, // 자산 캐시 폴더
      { base_path: dir2, extra: 1 },
      { base_path: dir2, name: 5 },
      { base_path: dir2, name: 'x'.repeat(101) },
    ]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body, headers: H });
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/admin/roots')).json.items.length, 1);

    // 정상 추가(이름 생략 → 폴더명)
    const add2 = await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: dir2 }, headers: H });
    assert.equal(add2.status, 201, add2.text);
    const root2 = add2.json.root;
    assert.equal(root2.name, 'library2');
    assert.equal(root2.base_path, path.resolve(dir2));
    assert.equal(root2.is_active, true);
    assert.equal(root2.exists, true);
    assert.equal(root2.work_count, 0);
    // 중복 경로 → 409
    const dup = await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: path.join(dir2, '.') }, headers: H });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'CONFLICT');
    // 같은 이름(library2)으로 다른 폴더 추가 → 409, 이름 없이 추가 → library3
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: dir3, name: 'library2' }, headers: H })).status, 409);
    const add3 = await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: dir3 }, headers: H });
    assert.equal(add3.status, 201, add3.text);
    const root3 = add3.json.root;
    assert.equal(root3.name, 'library3');

    // 활성 토글: 토큰 없음 401, 잘못된 본문 400, 없는 ID 404
    assert.equal((await api(srv.baseUrl, 'PATCH', `/api/v1/admin/roots/${root2.id}`, { body: { is_active: false } })).status, 401);
    assert.equal((await api(srv.baseUrl, 'PATCH', `/api/v1/admin/roots/${root2.id}`, { body: { is_active: 'no' }, headers: H })).status, 400);
    assert.equal((await api(srv.baseUrl, 'PATCH', `/api/v1/admin/roots/${root2.id}`, { body: { is_active: false, extra: 1 }, headers: H })).status, 400);
    assert.equal((await api(srv.baseUrl, 'PATCH', '/api/v1/admin/roots/9999', { body: { is_active: false }, headers: H })).status, 404);
    // 자산 캐시 루트는 스캔 폴더 API 에서 조회·변경되지 않는다
    assert.equal((await api(srv.baseUrl, 'PATCH', `/api/v1/admin/roots/${assetRootId}`, { body: { is_active: true }, headers: H })).status, 404);
    assert.equal(db.prepare('SELECT is_active FROM storage_roots WHERE id = ?').get(assetRootId).is_active, 0);
    const off = await api(srv.baseUrl, 'PATCH', `/api/v1/admin/roots/${root2.id}`, { body: { is_active: false }, headers: H });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.root.is_active, false);
    assert.equal(off.json.root.work_count, 0);

    const waitScan = async (jobId) => {
      for (let i = 0; i < 150; i += 1) {
        const j = await api(srv.baseUrl, 'GET', `/api/v1/admin/jobs/${jobId}`);
        if (j.json.status === 'completed' || j.json.status === 'failed') return j.json;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('scan job timeout');
    };

    // 기본 스캔(활성 폴더만): main(비어 있음) + library3(2건) → root2(library2, 제외됨)는 스캔하지 않는다
    const s1 = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false }, headers: H });
    assert.equal(s1.status, 202, s1.text);
    const job1 = await waitScan(s1.json.job_id);
    assert.equal(job1.status, 'completed');
    assert.equal(job1.total_count, 2);
    assert.equal(job1.processed_count, 2);
    assert.equal(job1.error_count, 0);
    const codes = () => db.prepare('SELECT work_code FROM works ORDER BY work_code').all().map((r) => r.work_code);
    assert.deepEqual(codes(), ['RJ72000003', 'RJ72000004']);
    const work3 = db.prepare("SELECT * FROM works WHERE work_code = 'RJ72000003'").get();
    assert.equal(work3.storage_root_id, root3.id);
    assert.equal(work3.title, '작품명');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE work_code IN ('RJ72000001','RJ72000002')").get().c, 0);

    // 특정 폴더(root_id) 지정 스캔: 비활성(root2)이어도 지정하면 스캔된다
    const s2 = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false, root_id: root2.id }, headers: H });
    assert.equal(s2.status, 202, s2.text);
    const job2 = await waitScan(s2.json.job_id);
    assert.equal(job2.status, 'completed');
    assert.equal(job2.total_count, 2);
    assert.equal(job2.processed_count, 2);
    assert.equal(job2.error_count, 0);
    assert.deepEqual(codes(), ['RJ72000001', 'RJ72000002', 'RJ72000003', 'RJ72000004']);
    const w1 = db.prepare("SELECT * FROM works WHERE work_code = 'RJ72000001'").get();
    const w2 = db.prepare("SELECT * FROM works WHERE work_code = 'RJ72000002'").get();
    assert.equal(w1.storage_root_id, root2.id);
    assert.equal(w1.title, 'Title');
    assert.equal(w1.rel_path, '어떤폴더/TitleRJ72000001');
    assert.equal(w2.title, '작품명');
    assert.equal(w2.rel_path, 'd1/d2/d3/d4/d5/d6/d7/d8/d9/d10/작품명rj72000002');

    // 폴더별 작품 수 반영
    const list1 = await api(srv.baseUrl, 'GET', '/api/v1/admin/roots');
    assert.deepEqual(
      list1.json.items.map((r) => [r.name, r.is_active, r.work_count]),
      [
        ['main', true, 0],
        ['library2', false, 2],
        ['library3', true, 2],
      ],
    );

    // 수집 현황 통계에 에셋 수가 포함된다(자산 캐시 폴더는 스캔 폴더가 아니라 수집 현황 쪽에서 보여줌)
    const statsRes = await api(srv.baseUrl, 'GET', '/api/v1/stats');
    assert.equal(typeof statsRes.json.assets_total, 'number');

    // 스캔 폴더 삭제: 토큰 필요, 빈 폴더는 바로 삭제, 작품이 연결된 폴더는 force 없이 409 확인 요구 후 force=true 로 작품째 삭제
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root2.id}`)).status, 401);
    assert.equal((await api(srv.baseUrl, 'DELETE', '/api/v1/admin/roots/abc', { headers: H })).status, 400);
    const delUsed = await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root2.id}`, { headers: H });
    assert.equal(delUsed.status, 409, delUsed.text);
    assert.equal(delUsed.json.error.code, 'CONFLICT');
    assert.equal(delUsed.json.error.details.work_count, 2);
    assert.equal(delUsed.json.error.details.confirm_required, true);
    assert.ok((await api(srv.baseUrl, 'GET', '/api/v1/admin/roots')).json.items.some((r) => r.id === root2.id));
    // 자산 캐시 루트는 삭제 대상이 아니다
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${assetRootId}`, { headers: H })).status, 404);
    const add4 = await api(srv.baseUrl, 'POST', '/api/v1/admin/roots', { body: { base_path: dir4 }, headers: H });
    assert.equal(add4.status, 201, add4.text);
    const root4 = add4.json.root;
    assert.equal(root4.name, 'library4');
    const delEmpty = await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root4.id}`, { headers: H });
    assert.equal(delEmpty.status, 200, delEmpty.text);
    assert.deepEqual(delEmpty.json, { deleted: true, id: root4.id, name: 'library4', base_path: path.resolve(dir4), deleted_works: 0 });
    const afterDel = await api(srv.baseUrl, 'GET', '/api/v1/admin/roots');
    assert.ok(!afterDel.json.items.some((r) => r.id === root4.id));
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM storage_roots WHERE id = ?').get(root4.id).c, 0);
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root4.id}`, { headers: H })).status, 404);
    // force 값 검증 + force=true: root2(library2)의 작품 2개와 딸린 데이터(파일·사용자 상태·FTS)를 함께 삭제, 다른 폴더(root3) 작품은 유지
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root2.id}?force=maybe`, { headers: H })).status, 400);
    const lib2Ids = db.prepare('SELECT id FROM works WHERE storage_root_id = ? ORDER BY id').all(root2.id).map((w) => w.id);
    assert.equal(lib2Ids.length, 2);
    db.prepare("INSERT INTO work_user_state (work_id, status, rating, memo) VALUES (?, 'done', 5, '메모')").run(lib2Ids[0]);
    db.prepare("INSERT INTO works_fts (work_id, work_code, title) VALUES (?, 'RJ72000001', 'x')").run(String(lib2Ids[0]));
    db.prepare("INSERT INTO works_fts (work_id, work_code, title) VALUES (?, 'RJ72000002', 'y')").run(String(lib2Ids[1]));
    assert.ok(db.prepare('SELECT COUNT(*) AS c FROM media_files WHERE work_id IN (?, ?)').get(lib2Ids[0], lib2Ids[1]).c > 0);
    const delForced = await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root2.id}?force=true`, { headers: H });
    assert.equal(delForced.status, 200, delForced.text);
    assert.deepEqual(delForced.json, {
      deleted: true,
      id: root2.id,
      name: 'library2',
      base_path: path.resolve(dir2),
      deleted_works: 2,
    });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM storage_roots WHERE id = ?').get(root2.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM works WHERE storage_root_id = ?').get(root2.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM media_files WHERE work_id IN (?, ?)').get(lib2Ids[0], lib2Ids[1]).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_user_state WHERE work_id IN (?, ?)').get(lib2Ids[0], lib2Ids[1]).c, 0);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS c FROM works_fts WHERE CAST(work_id AS INTEGER) IN (?, ?)').get(lib2Ids[0], lib2Ids[1]).c,
      0,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM works WHERE storage_root_id = ?').get(root3.id).c, 2);
    assert.equal((await api(srv.baseUrl, 'DELETE', `/api/v1/admin/roots/${root2.id}`, { headers: H })).status, 404);
    assert.ok(!(await api(srv.baseUrl, 'GET', '/api/v1/admin/roots')).json.items.some((r) => r.id === root2.id));
    // 연결된 폴더 자체(원본 디스크)는 건드리지 않는다
    assert.equal(fs.existsSync(path.join(dir2, '어떤폴더')), true);

    // 폴더 선택 창(Windows 기본 탐색기): 관리자 토큰 필요, 선택/취소/검증/동시 실행 방지
    assert.equal(pickCalls, 0);
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {} })).status, 401);
    pickResult = { selected: false, path: null };
    const cancelled = await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {}, headers: H });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.deepEqual(cancelled.json, { selected: false, path: null });
    assert.equal(pickCalls, 1);
    pickResult = { selected: true, path: dir3 };
    const picked = await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: { title: '스캔할 폴더 선택' }, headers: H });
    assert.equal(picked.status, 200, picked.text);
    assert.deepEqual(picked.json, { selected: true, path: path.resolve(dir3) });
    assert.equal(pickCalls, 2);
    pickResult = { selected: true, path: path.join(env.dir, 'no-such-dir') };
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {}, headers: H })).status, 400);
    pickResult = { selected: true, path: notDir };
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {}, headers: H })).status, 400);
    for (const body of [{ extra: 1 }, { title: 5 }, { title: 'x'.repeat(101) }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body, headers: H });
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 40));
    }
    // 동시에 하나만 열린다(두 번째 요청 409)
    holdPick = true;
    pickResult = { selected: false, path: null };
    const firstPick = api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {}, headers: H });
    for (let i = 0; i < 100 && !releasePick; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(releasePick, 'picker not started');
    const secondPick = await api(srv.baseUrl, 'POST', '/api/v1/admin/fs/pick', { body: {}, headers: H });
    assert.equal(secondPick.status, 409);
    assert.equal(secondPick.json.error.code, 'CONFLICT');
    releasePick();
    const firstRes = await firstPick;
    assert.equal(firstRes.status, 200);
    holdPick = false;
    releasePick = null;
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('관리 API: 작업 목록·스캔/재수집 토큰 보호(DLIB_ADMIN_TOKEN)', async () => {
  const env = createEnv();
  const { db } = env;
  let srv;
  let mock;
  try {
    // 스캔 대상 폴더 2개(작품 코드 포함)
    for (const [code, folder] of [
      ['RJ71000001', 'A-Z/T/서클/작품 하나 RJ71000001'],
      ['RJ71000002', 'A-Z/T/서클/작품 둘 RJ71000002'],
    ]) {
      const dir = path.join(env.mediaDir, folder);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '01.mp3'), Buffer.alloc(16));
    }
    const sample = {
      work_id: 'RJ71000002',
      work_name: '모의 DLsite 작품',
      work_name_kana: 'モギ',
      maker_name: '모의 서클',
      maker_id: 'RG1',
      series_name: '모의 시리즈',
      series_id: 'SER1',
      work_type: 'audio',
      age_category: '3',
      regist_date: '2026-08-15 00:00:00',
      intro_s: '소개문입니다.',
      genres: [{ genre_id: '301', name: '바이노럴' }],
      creaters: { voice_by: [{ name: '성우갑' }], illust_by: [], scenario_by: [], music_by: [], other_by: [] },
    };
    mock = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://localhost');
      if (u.searchParams.get('workno') === 'RJ71000002') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([sample]));
      } else {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('not found');
      }
    });
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const mockUrl = `http://127.0.0.1:${mock.address().port}/product.json`;

    srv = await startServer(env, { adminToken: 'adm-secret', config: { dlsiteEndpoint: mockUrl } });
    const H = { 'X-Admin-Token': 'adm-secret' };

    // 작업 목록(토큰 없이 조회 가능) — 처음엔 비어 있음
    const jobs0 = await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs');
    assert.equal(jobs0.status, 200, jobs0.text);
    assert.deepEqual(jobs0.json, { items: [] });
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs?limit=0')).status, 400);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs?limit=51')).status, 400);

    // 스캔 시작: 토큰 없음/오류 → 401, 작업 생성 안 됨
    for (const headers of [{}, { 'X-Admin-Token': 'wrong' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false }, headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
    }
    assert.deepEqual((await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs')).json.items, []);

    // 올바른 토큰으로 파일 스캔(fetch_meta:false → DLsite 요청 없음)
    const start1 = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false }, headers: H });
    assert.equal(start1.status, 202, start1.text);
    const job1 = start1.json.job_id;
    let done = null;
    for (let i = 0; i < 100; i += 1) {
      const j = await api(srv.baseUrl, 'GET', `/api/v1/admin/jobs/${job1}`);
      if (j.json.status === 'completed' || j.json.status === 'failed') {
        done = j.json;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(done, 'job did not finish');
    assert.equal(done.status, 'completed');
    assert.equal(done.job_type, 'scan');
    assert.equal(done.total_count, 2);
    assert.equal(done.processed_count, 2);
    assert.equal(done.error_count, 0);

    const list1 = await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs?limit=5');
    assert.equal(list1.status, 200);
    assert.equal(list1.json.items.length, 1);
    assert.deepEqual(
      { id: list1.json.items[0].id, status: list1.json.items[0].status, total: list1.json.items[0].total_count },
      { id: job1, status: 'completed', total: 2 },
    );
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs?limit=1')).json.items.length, 1);

    // 작품별 재수집: 토큰 없음 → 401, 토큰 있으면 모의 DLsite 응답으로 메타 수집
    const w2 = db.prepare("SELECT id FROM works WHERE work_code = 'RJ71000002'").get();
    const w1 = db.prepare("SELECT id FROM works WHERE work_code = 'RJ71000001'").get();
    const noTok = await api(srv.baseUrl, 'POST', `/api/v1/works/${w2.id}/refetch`);
    assert.equal(noTok.status, 401);
    assert.equal(noTok.json.error.code, 'UNAUTHORIZED');
    assert.equal(db.prepare('SELECT meta_status FROM works WHERE id = ?').get(w2.id).meta_status, 'pending');

    const r2 = await api(srv.baseUrl, 'POST', `/api/v1/works/${w2.id}/refetch`, { headers: H });
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.fetch_status, 'ok');
    assert.equal(r2.json.meta_status, 'ok');
    const w2row = db.prepare('SELECT title, meta_status FROM works WHERE id = ?').get(w2.id);
    assert.deepEqual({ ...w2row }, { title: '모의 DLsite 작품', meta_status: 'ok' });

    // 모의 서버가 404 → not_found 로 기록
    const r1 = await api(srv.baseUrl, 'POST', `/api/v1/works/${w1.id}/refetch`, { headers: H });
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.fetch_status, 'not_found');
    const fl = await api(srv.baseUrl, 'GET', '/api/v1/admin/fetch-logs?limit=10');
    assert.equal(fl.status, 200);
    assert.ok(fl.json.items.length >= 1);
    assert.ok(fl.json.items.some((x) => x.status === 'not_found' && x.work_code === 'RJ71000001'));
  } finally {
    if (srv) await srv.close();
    if (mock) await new Promise((resolve) => mock.close(resolve));
    env.cleanup();
  }
});

test('스캔 작업: 아직 스캔 안 된 새 작품만(only_new)·메타 미수집만(meta_only)·진행 중 중단(cancel)', async () => {
  const env = createEnv();
  const { db } = env;
  let srv;
  let mock;
  try {
    const mockCodes = new Set();
    const addMockWork = (code) => {
      mockCodes.add(code);
      const dir = path.join(env.mediaDir, 'library', `작품 ${code}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '01.mp3'), Buffer.alloc(16));
    };
    for (const code of ['RJ73000001', 'RJ73000002', 'RJ73000003', 'RJ73000004']) addMockWork(code);
    // 모의 DLsite: 300ms 지연 응답(중단 테스트에서 작업이 진행 중일 시간을 확보)
    mock = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://localhost');
      const code = u.searchParams.get('workno');
      setTimeout(() => {
        if (mockCodes.has(code)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([{ work_id: code, work_name: `작품 ${code}`, work_type: 'SOU', age_category: '1' }]));
        } else {
          res.writeHead(404);
          res.end('not found');
        }
      }, 300);
    });
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const mockUrl = `http://127.0.0.1:${mock.address().port}/product.json`;
    srv = await startServer(env, {
      adminToken: 'adm-secret',
      config: { dlsiteEndpoint: mockUrl, dlsiteMinIntervalMs: 10, assetIntervalMs: 0 },
    });
    const H = { 'X-Admin-Token': 'adm-secret' };
    const waitJobs = async (id, statuses = ['completed', 'failed', 'cancelled']) => {
      for (let i = 0; i < 500; i += 1) {
        const j = await api(srv.baseUrl, 'GET', `/api/v1/admin/jobs/${id}`);
        if (statuses.includes(j.json.status)) return j.json;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      throw new Error(`job ${id} timeout`);
    };
    const startScan = async (body) => {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body, headers: H });
      assert.equal(r.status, 202, r.text);
      return r.json.job_id;
    };

    // 본문 검증 + 중단 API 검증(토큰 없음 401, 잘못된 ID 400, 없는 ID 404)
    for (const body of [
      { only_new: 'yes' },
      { meta_only: 'yes' },
      { meta_only: true, fetch_meta: false },
      { meta_only: true, only_new: true },
    ]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body, headers: H });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/jobs/1/cancel')).status, 401);
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/jobs/abc/cancel', { headers: H })).status, 400);
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/admin/jobs/9999/cancel', { headers: H })).status, 404);

    // 파일 스캔 4건(pending)
    const j1 = await waitJobs(await startScan({ fetch_meta: false }));
    assert.equal(j1.status, 'completed');
    assert.equal(j1.total_count, 4);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'pending'").get().c, 4);

    // only_new: 이미 등록된 4건은 건너뛰어 0건
    const j2 = await waitJobs(await startScan({ fetch_meta: false, only_new: true }));
    assert.equal(j2.status, 'completed');
    assert.equal(j2.total_count, 0);
    assert.equal(j2.processed_count, 0);
    // 새 작품 추가 후 only_new: 새 1건만 처리
    addMockWork('RJ73000005');
    const j3 = await waitJobs(await startScan({ fetch_meta: false, only_new: true }));
    assert.equal(j3.status, 'completed');
    assert.equal(j3.total_count, 1);
    assert.equal(j3.processed_count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM works').get().c, 5);
    assert.equal((await waitJobs(await startScan({ fetch_meta: false, only_new: true }))).total_count, 0);
    // only_new + fetch_meta: 새 작품 1건만 스캔·메타 수집(기존 pending 4건은 그대로)
    addMockWork('RJ73000006');
    const j5 = await waitJobs(await startScan({ fetch_meta: true, only_new: true }));
    assert.equal(j5.status, 'completed');
    assert.equal(j5.total_count, 1);
    assert.equal(j5.processed_count, 1);
    assert.equal(db.prepare("SELECT meta_status FROM works WHERE work_code = 'RJ73000006'").get().meta_status, 'ok');
    // 기존 pending 4건 + 파일만 스캔한 RJ73000005 1건 = pending 5건
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'pending'").get().c, 5);

    // meta_only: 파일 재스캔 없이 pending 4건만 대상. 첫 작품 처리 후 중단 요청 → 현재 작품 마치고 cancelled
    const m1 = await startScan({ fetch_meta: true, meta_only: true });
    let running = null;
    for (let i = 0; i < 200; i += 1) {
      const j = await api(srv.baseUrl, 'GET', `/api/v1/admin/jobs/${m1}`);
      if (j.json.status === 'running' && j.json.processed_count >= 1) {
        running = j.json;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.ok(running, 'meta_only job did not reach processed>=1');
    assert.equal(running.total_count, 5);
    assert.ok(running.processed_count < 5, 'job finished before cancel');
    // 진행 중에는 같은 유형 작업 시작 불가(409)
    const dupStart = await api(srv.baseUrl, 'POST', '/api/v1/admin/scan', { body: { fetch_meta: false }, headers: H });
    assert.equal(dupStart.status, 409);
    const c1 = await api(srv.baseUrl, 'POST', `/api/v1/admin/jobs/${m1}/cancel`, { headers: H });
    assert.equal(c1.status, 202, c1.text);
    assert.equal(c1.json.job_id, m1);
    assert.equal(c1.json.cancel_requested, true);
    const m1done = await waitJobs(m1);
    assert.equal(m1done.status, 'cancelled');
    assert.ok(m1done.finished_at);
    assert.ok(
      m1done.processed_count > running.processed_count && m1done.processed_count < 5,
      `${running.processed_count} -> ${m1done.processed_count}`,
    );
    // 중단 시점까지 처리한 작품만 ok, 남은 작품은 pending 유지(재개 가능)
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'ok'").get().c, 1 + m1done.processed_count);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'pending'").get().c, 5 - m1done.processed_count);
    // 작업 목록에 cancelled 상태가 보인다
    const list = await api(srv.baseUrl, 'GET', '/api/v1/admin/jobs?limit=20');
    assert.equal(list.json.items.find((j) => j.id === m1).status, 'cancelled');

    // meta_only 재실행: 남은 pending 만 이어서 수집(이미 처리한 작품은 다시 요청하지 않음)
    const m2 = await waitJobs(await startScan({ fetch_meta: true, meta_only: true }));
    assert.equal(m2.status, 'completed');
    assert.equal(m2.total_count, 5 - m1done.processed_count);
    assert.equal(m2.processed_count, 5 - m1done.processed_count);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'pending'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM works WHERE meta_status = 'ok'").get().c, 6);
    // 미수집이 없으면 0건 완료, 이미 끝난(중단된) 작업의 취소는 409
    const m3 = await waitJobs(await startScan({ fetch_meta: true, meta_only: true }));
    assert.equal(m3.status, 'completed');
    assert.equal(m3.total_count, 0);
    const cDone = await api(srv.baseUrl, 'POST', `/api/v1/admin/jobs/${m1}/cancel`, { headers: H });
    assert.equal(cDone.status, 409);
    assert.equal(cDone.json.error.code, 'CONFLICT');
    const cCompleted = await api(srv.baseUrl, 'POST', `/api/v1/admin/jobs/${m3.id}/cancel`, { headers: H });
    assert.equal(cCompleted.status, 409);
    assert.equal(db.prepare('SELECT status FROM scan_jobs WHERE id = ?').get(m1).status, 'cancelled');
    // 중단 후에는 새 작업을 다시 시작할 수 있다(409 해소)
    const jAfter = await waitJobs(await startScan({ fetch_meta: false, only_new: true }));
    assert.equal(jAfter.status, 'completed');
    assert.equal(jAfter.total_count, 0);
  } finally {
    if (srv) await srv.close();
    if (mock) await new Promise((resolve) => mock.close(resolve));
    env.cleanup();
  }
});
