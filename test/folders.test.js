import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, startServer, api } from './helpers.js';

function insertWork(db, rootId, code, relPath, title, isMissing = 0) {
  return Number(
    db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, meta_status, is_missing, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, 'audio', 'r18', 'ok', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run(code, rootId, relPath, title, isMissing).lastInsertRowid,
  );
}

test('폴더 탐색 API: 루트·하위 폴더·작품 목록·개수·경로 검증', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const w1 = insertWork(db, rootId, 'RJ10000001', 'A-Z/W/Whisp/Whisp] 작품1 RJ10000001', '원제1');
    const w2 = insertWork(db, rootId, 'RJ10000002', 'A-Z/W/Whisp/Whisp] 작품2 RJ10000002', '원제2');
    const w3 = insertWork(db, rootId, 'RJ10000003', 'A-Z/W/Other/Other] 작품3 RJ10000003', '원제3');
    const w4 = insertWork(db, rootId, 'RJ10000004', '일본어 서클/あ,ア/サークル/サークル] 작품4 RJ10000004', '원제4');
    insertWork(db, rootId, 'RJ10000005', 'A-Z/W/Whisp/누락 RJ10000005', '누락', 1);

    const srv = await startServer(env);
    try {
      const root = await api(srv.baseUrl, 'GET', '/api/v1/folders');
      assert.equal(root.status, 200);
      assert.equal(root.json.path, '');
      assert.equal(root.json.parent, null);
      assert.deepEqual(root.json.breadcrumbs, [{ name: '전체', path: '' }]);
      assert.equal(root.json.total_works, 4);
      assert.deepEqual(root.json.works, []);
      const rootFolders = Object.fromEntries(root.json.folders.map((f) => [f.name, f]));
      assert.deepEqual(Object.keys(rootFolders).sort(), ['A-Z', '일본어 서클'].sort());
      assert.equal(rootFolders['A-Z'].work_count, 3);
      assert.equal(rootFolders['A-Z'].path, 'A-Z');
      assert.equal(rootFolders['일본어 서클'].work_count, 1);

      const level1 = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent('A-Z')}`);
      assert.equal(level1.status, 200);
      assert.deepEqual(level1.json.folders.map((f) => [f.name, f.work_count]), [['W', 3]]);
      assert.equal(level1.json.parent, '');
      assert.deepEqual(
        level1.json.breadcrumbs.map((b) => [b.name, b.path]),
        [
          ['전체', ''],
          ['A-Z', 'A-Z'],
        ],
      );

      const level2 = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent('A-Z/W')}`);
      assert.equal(level2.status, 200);
      assert.deepEqual(level2.json.folders.map((f) => [f.name, f.work_count]), [['Other', 1], ['Whisp', 2]]);
      assert.equal(level2.json.parent, 'A-Z');
      assert.deepEqual(level2.json.works, []);

      const circle = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent('A-Z/W/Whisp')}`);
      assert.equal(circle.status, 200);
      assert.equal(circle.json.total_works, 2);
      assert.deepEqual(circle.json.folders, []);
      assert.equal(circle.json.parent, 'A-Z/W');
      assert.deepEqual(circle.json.breadcrumbs.map((b) => b.name), ['전체', 'A-Z', 'W', 'Whisp']);
      assert.deepEqual(circle.json.works.map((w) => w.id).sort((a, b) => a - b), [w1, w2]);
      const first = circle.json.works.find((w) => w.id === w1);
      assert.equal(first.folder_name, 'Whisp] 작품1 RJ10000001');
      assert.equal(first.title, '원제1');
      assert.ok(first.thumb_url === null || typeof first.thumb_url === 'string');
      assert.equal(first.cover_url, null);
      for (const w of circle.json.works) assert.notEqual(w.id, w4);

      const jp = await api(
        srv.baseUrl,
        'GET',
        `/api/v1/folders?path=${encodeURIComponent('일본어 서클/あ,ア/サークル')}`,
      );
      assert.equal(jp.status, 200);
      assert.equal(jp.json.works.length, 1);
      assert.equal(jp.json.works[0].id, w4);
      assert.equal(jp.json.works[0].folder_name, 'サークル] 작품4 RJ10000004');

      // 전체 작품 수(재귀)는 3번째 폴더에도 반영된다
      const az = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent('A-Z')}`);
      assert.equal(az.json.total_works, 3);
      assert.equal(w3 > 0, true);

      // 잘못된 경로는 400, 없는 폴더는 404
      for (const bad of ['..', 'A-Z/../W', 'A-Z/./W', 'A-Z//W', 'A-Z\\W', '/..']) {
        const r = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent(bad)}`);
        assert.equal(r.status, 400, `${bad} -> ${r.status} ${r.text}`);
        assert.equal(r.json.error.code, 'VALIDATION_ERROR', bad);
      }
      for (const missing of ['A-Z/Nope', '없는 폴더']) {
        const r = await api(srv.baseUrl, 'GET', `/api/v1/folders?path=${encodeURIComponent(missing)}`);
        assert.equal(r.status, 404, missing);
        assert.equal(r.json.error.code, 'NOT_FOUND', missing);
      }

      // 작품 폴더 자체(리프)는 탐색 폴더가 아니므로 404
      const leaf = await api(
        srv.baseUrl,
        'GET',
        `/api/v1/folders?path=${encodeURIComponent('A-Z/W/Whisp/Whisp] 작품1 RJ10000001')}`,
      );
      assert.equal(leaf.status, 404);
      assert.equal(leaf.json.error.code, 'NOT_FOUND');
    } finally {
      await srv.close();
    }
  } finally {
    env.cleanup();
  }
});
