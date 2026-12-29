// 자산 파이프라인 회귀 테스트: 커버/샘플(최대 maxSamples)/썸네일 다운로드·등록, fetch_logs(stage=asset_download) 기록.
// (버그 회귀 방지: fetch_logs.stage CHECK 제약은 'asset_download' 만 허용)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { createEnv } from './helpers.js';
import { downloadAssetsForWork, extractAssetSpecs, resetAssetStateForTests, normalizeDlsiteImageUrl } from '../src/services/assets.js';

async function makeJpeg(width, height, color) {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();
}

function startImageServer(routes) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    hits.push(url.pathname);
    const body = routes[url.pathname];
    if (!body) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': body.contentType || 'image/jpeg' });
    res.end(body.buf);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}`,
        hits,
        close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
      });
    });
  });
}

test('extractAssetSpecs: cover + 샘플 최대 maxSamples, 중복/빈 URL 제외', () => {
  const specs = extractAssetSpecs(
    {
      image_main: { url: 'https://img.example/main.jpg', width: 800, height: 600 },
      image_samples: [
        { url: 'https://img.example/s1.jpg' },
        { url: 'https://img.example/s1.jpg' },
        { url: '' },
        '//img.example/s2.jpg',
        { url: 'https://img.example/s3.jpg' },
      ],
    },
    { maxSamples: 2 },
  );
  assert.deepEqual(specs.map((s) => `${s.kind}:${s.url}`), [
    'cover:https://img.example/main.jpg',
    'sample:https://img.example/s1.jpg',
    'sample:https://img.example/s2.jpg',
  ]);
  assert.equal(normalizeDlsiteImageUrl('//img.example/x.jpg'), 'https://img.example/x.jpg');
  assert.equal(normalizeDlsiteImageUrl('javascript:alert(1)'), null);
});

test('downloadAssetsForWork: 커버·샘플·썸네일 다운로드, work_assets 등록, asset_download 로그(회귀)', async () => {
  const env = createEnv();
  const srv = await startImageServer({
    '/cover.jpg': { buf: await makeJpeg(800, 600, { r: 120, g: 80, b: 200 }) },
    '/s1.jpg': { buf: await makeJpeg(640, 480, { r: 30, g: 160, b: 90 }) },
    '/s2.jpg': { buf: await makeJpeg(640, 480, { r: 200, g: 180, b: 30 }) },
    '/s3.jpg': { buf: await makeJpeg(640, 480, { r: 10, g: 10, b: 10 }) },
  });
  try {
    resetAssetStateForTests();
    const info = env.db
      .prepare("INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, meta_status) VALUES ('RJ01218656', 'dlsite', ?, 'rj', 't', 'audio', 'ok')")
      .run(env.rootId);
    const work = { id: Number(info.lastInsertRowid), work_code: 'RJ01218656' };
    const data = {
      image_main: { url: `${srv.base}/cover.jpg`, width: 800, height: 600 },
      image_samples: [{ url: `${srv.base}/s1.jpg` }, { url: `${srv.base}/s2.jpg` }, { url: `${srv.base}/s3.jpg` }],
    };

    const r = await downloadAssetsForWork(env.db, work, data, { assetsDir: env.assetsDir, maxSamples: 2, intervalMs: 1 });
    assert.deepEqual(r, { downloaded: 4, failed: 0 });
    assert.equal(srv.hits.includes('/s3.jpg'), false, 'maxSamples 초과 샘플은 요청하지 않는다');
    assert.equal(srv.hits.length, 3);

    const rows = env.db.prepare('SELECT asset_kind, rel_path, mime_type, width, height, storage_root_id FROM work_assets WHERE work_id = ? ORDER BY id').all(work.id);
    assert.deepEqual(rows.map((x) => x.asset_kind), ['cover', 'sample', 'sample', 'thumb']);
    assert.equal(rows[0].rel_path, 'RJ01218656/cover.jpg');
    assert.equal(rows[0].width, 800);
    assert.equal(rows[0].height, 600);
    assert.equal(rows[3].rel_path, 'RJ01218656/thumb.jpg');
    assert.ok(rows[3].width <= 320 && rows[3].height <= 320);
    assert.ok(rows.every((x) => x.storage_root_id === rows[0].storage_root_id));
    const assetsRoot = env.db.prepare("SELECT * FROM storage_roots WHERE name = 'assets'").get();
    assert.equal(assetsRoot.is_active, 0);
    assert.equal(path.resolve(assetsRoot.base_path), path.resolve(env.assetsDir));
    for (const row of rows) assert.ok(fs.existsSync(path.join(env.assetsDir, row.rel_path)), row.rel_path);

    const logs = env.db.prepare("SELECT stage, status, message FROM fetch_logs WHERE work_id = ?").all(work.id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].stage, 'asset_download');
    assert.equal(logs[0].status, 'ok');
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('downloadAssetsForWork: 이미지 404 는 failed 로 집계되고 asset_download/not_found 로그를 남긴다', async () => {
  const env = createEnv();
  const srv = await startImageServer({
    '/cover.jpg': { buf: await makeJpeg(400, 300, { r: 1, g: 2, b: 3 }) },
    // '/missing.jpg' 는 라우트에 없으므로 모의 서버가 404 를 반환한다
  });
  try {
    resetAssetStateForTests();
    const info = env.db
      .prepare("INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, meta_status) VALUES ('RJ09999999', 'dlsite', ?, 'rj2', 't', 'audio', 'ok')")
      .run(env.rootId);
    const work = { id: Number(info.lastInsertRowid), work_code: 'RJ09999999' };
    const data = {
      image_main: { url: `${srv.base}/cover.jpg` },
      image_samples: [{ url: `${srv.base}/missing.jpg` }],
    };
    const r = await downloadAssetsForWork(env.db, work, data, { assetsDir: env.assetsDir, maxSamples: 5, intervalMs: 1 });
    assert.deepEqual(r, { downloaded: 2, failed: 1 });
    const kinds = env.db.prepare('SELECT asset_kind FROM work_assets WHERE work_id = ? ORDER BY id').all(work.id).map((x) => x.asset_kind);
    assert.deepEqual(kinds, ['cover', 'thumb']);
    const logs = env.db.prepare('SELECT stage, status, http_status FROM fetch_logs WHERE work_id = ?').all(work.id);
    assert.ok(logs.some((l) => l.stage === 'asset_download' && l.status === 'not_found' && l.http_status === 404));
    assert.ok(logs.every((l) => l.stage === 'asset_download'));
  } finally {
    await srv.close();
    env.cleanup();
  }
});
