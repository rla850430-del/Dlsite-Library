import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';

function makeDist(env) {
  const dist = path.join(env.dir, 'web-dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root">SPA</div>');
  fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log("ok");');
  fs.writeFileSync(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  return dist;
}

test('정적 SPA 서빙: 루트 · SPA 폴백 · 자산 캐시 헤더 · 경로 탈출 차단 · API 우선', async () => {
  const env = createEnv();
  const dist = makeDist(env);
  const envOutside = path.join(env.dir, 'secret.txt');
  fs.writeFileSync(envOutside, 'TOP SECRET');
  const srv = await startServer(env, { webDistDir: dist });
  try {
    const root = await api(srv.baseUrl, 'GET', '/');
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type'), /text\/html/);
    assert.equal(root.headers.get('cache-control'), 'no-cache');
    assert.match(root.text, /SPA/);

    const spa = await api(srv.baseUrl, 'GET', '/works/123');
    assert.equal(spa.status, 200);
    assert.match(spa.headers.get('content-type'), /text\/html/);
    assert.match(spa.text, /SPA/);

    const js = await api(srv.baseUrl, 'GET', '/assets/app-abc123.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.match(js.headers.get('cache-control'), /immutable/);
    assert.equal(js.text, 'console.log("ok");');

    const head = await api(srv.baseUrl, 'HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);

    const etag = js.headers.get('etag');
    const again = await api(srv.baseUrl, 'GET', '/assets/app-abc123.js', { headers: { 'If-None-Match': etag } });
    assert.equal(again.status, 304);

    // 확장자가 있는 누락 파일은 SPA 폴백이 아니라 404 JSON
    const missing = await api(srv.baseUrl, 'GET', '/assets/nope-xyz.js');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, 'NOT_FOUND');

    // 경로 탈출 시도는 dist 밖 파일을 절대 내주지 않는다
    for (const p of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const r = await api(srv.baseUrl, 'GET', p);
      assert.ok(r.status === 404 || r.status === 400, `${p} -> ${r.status}`);
      assert.ok(!r.text.includes('TOP SECRET'), `${p} leaked secret`);
    }

    // /api/* 는 정적 서빙보다 API 라우터가 우선, 미존재 API 는 JSON 404
    const apiMissing = await api(srv.baseUrl, 'GET', '/api/v1/nope');
    assert.equal(apiMissing.status, 404);
    assert.match(apiMissing.headers.get('content-type'), /application\/json/);
    assert.equal(apiMissing.json.error.code, 'NOT_FOUND');

    const stats = await api(srv.baseUrl, 'GET', '/api/v1/stats');
    assert.equal(stats.status, 200);

    // POST 비-API 경로는 SPA 로 폴백하지 않는다
    const post = await api(srv.baseUrl, 'POST', '/works/1', { body: {} });
    assert.equal(post.status, 404);
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('web/dist 가 없으면 기존처럼 비-API 경로는 JSON 404', async () => {
  const env = createEnv();
  const srv = await startServer(env);
  try {
    const r = await api(srv.baseUrl, 'GET', '/');
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'NOT_FOUND');
  } finally {
    await srv.close();
    env.cleanup();
  }
});

test('목록·continue 응답에 thumb_url 포함 (thumb 우선, 없으면 cover 폴백)', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const assetsRoot = db
      .prepare("INSERT INTO storage_roots (name, base_path, is_active) VALUES ('assets', ?, 0)")
      .run(env.assetsDir);
    const assetsRootId = Number(assetsRoot.lastInsertRowid);

    const insertWork = (code) =>
      Number(
        db
          .prepare(
            `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, meta_status, added_at, updated_at)
             VALUES (?, 'dlsite', ?, ?, ?, 'audio', 'r18', 'ok', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
          )
          .run(code, rootId, code, `작품 ${code}`).lastInsertRowid,
      );
    const addAsset = (workId, kind, rel, sort = 0) =>
      Number(
        db
          .prepare(
            "INSERT INTO work_assets (work_id, asset_kind, storage_root_id, rel_path, mime_type, sort_order) VALUES (?, ?, ?, ?, 'image/jpeg', ?)",
          )
          .run(workId, kind, assetsRootId, rel, sort).lastInsertRowid,
      );

    const wBoth = insertWork('RJ01111111');
    const cover1 = addAsset(wBoth, 'cover', 'RJ01111111/cover.jpg');
    const thumb1 = addAsset(wBoth, 'thumb', 'RJ01111111/thumb.jpg');
    const wCoverOnly = insertWork('RJ02222222');
    const cover2 = addAsset(wCoverOnly, 'cover', 'RJ02222222/cover.jpg');
    const wThumbOnly = insertWork('RJ03333333');
    const thumb3 = addAsset(wThumbOnly, 'thumb', 'RJ03333333/thumb.jpg');
    const wNone = insertWork('RJ04444444');

    const fileInfo = db
      .prepare(
        `INSERT INTO media_files (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind,
                                  mime_type, size_bytes, mtime_epoch, disc_no, sort_order, is_hidden, is_missing)
         VALUES (?, ?, ?, '', 'a.mp3', 'mp3', 'audio', 'audio/mpeg', 10, 1700000000, 0, 0, 0, 0)`,
      )
      .run(wBoth, rootId, 'RJ01111111/a.mp3');
    db.prepare(
      "INSERT INTO media_progress (media_file_id, position_sec, page_index, page_total, is_completed, updated_at) VALUES (?, 12, 0, NULL, 0, '2026-01-02T00:00:00Z')",
    ).run(Number(fileInfo.lastInsertRowid));

    const srv = await startServer(env);
    try {
      const list = await api(srv.baseUrl, 'GET', '/api/v1/works?limit=10');
      assert.equal(list.status, 200);
      const byCode = Object.fromEntries(list.json.items.map((w) => [w.work_code, w]));
      assert.equal(byCode.RJ01111111.cover_url, `/api/v1/assets/${cover1}`);
      assert.equal(byCode.RJ01111111.thumb_url, `/api/v1/assets/${thumb1}`);
      assert.equal(byCode.RJ02222222.cover_url, `/api/v1/assets/${cover2}`);
      assert.equal(byCode.RJ02222222.thumb_url, `/api/v1/assets/${cover2}`);
      assert.equal(byCode.RJ03333333.cover_url, `/api/v1/assets/${thumb3}`);
      assert.equal(byCode.RJ03333333.thumb_url, `/api/v1/assets/${thumb3}`);
      assert.equal(byCode.RJ04444444.cover_url, null);
      assert.equal(byCode.RJ04444444.thumb_url, null);
      // 표시용 폴더명(rel_path 마지막 구간)이 목록에도 포함된다
      assert.equal(byCode.RJ01111111.folder_name, 'RJ01111111');

      const cont = await api(srv.baseUrl, 'GET', '/api/v1/continue');
      assert.equal(cont.status, 200);
      assert.equal(cont.json.items.length, 1);
      assert.equal(cont.json.items[0].work.cover_url, `/api/v1/assets/${cover1}`);
      assert.equal(cont.json.items[0].work.thumb_url, `/api/v1/assets/${thumb1}`);
      // 이어보기 카드도 R18 블러 대상 판정에 쓸 수 있도록 age_rating 을 포함한다
      assert.equal(cont.json.items[0].work.age_rating, 'r18');
      assert.equal(cont.json.items[0].work.folder_name, 'RJ01111111');
    } finally {
      await srv.close();
    }
  } finally {
    env.cleanup();
  }
});

test('folder_name 은 rel_path 마지막 폴더명이고 폴더명으로 검색된다', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  try {
    const rel = '0-9,특수문자/#ハチゼロニ/[#ハチゼロニ] 폴더 제목 RJ345272';
    const workId = Number(
      db
        .prepare(
          `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, meta_status, added_at, updated_at)
           VALUES ('RJ345272', 'dlsite', ?, ?, 'DLsite 원제', 'audio', 'r18', 'not_found', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
        )
        .run(rootId, rel).lastInsertRowid,
    );
    const srv = await startServer(env);
    try {
      const d = await api(srv.baseUrl, 'GET', `/api/v1/works/${workId}`);
      assert.equal(d.status, 200);
      assert.equal(d.json.title, 'DLsite 원제');
      assert.equal(d.json.folder_name, '[#ハチゼロニ] 폴더 제목 RJ345272');
      assert.equal(d.json.rel_path, rel);

      // DLsite 원제에는 없는 폴더명 조각으로도 검색된다(FTS 경로 + rel_path LIKE)
      const byFolder = await api(srv.baseUrl, 'GET', `/api/v1/works?q=${encodeURIComponent('ハチゼロニ')}`);
      assert.equal(byFolder.status, 200);
      assert.equal(byFolder.json.total, 1);
      assert.equal(byFolder.json.items[0].id, workId);
      assert.equal(byFolder.json.items[0].folder_name, '[#ハチゼロニ] 폴더 제목 RJ345272');
    } finally {
      await srv.close();
    }
  } finally {
    env.cleanup();
  }
});
