import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb, applySchema, openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

export function makeTempDir(prefix = 'dlib-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Windows 파일 잠금 등으로 실패하면 정리를 건너뛴다
  }
}

export function createEnv() {
  const dir = makeTempDir();
  const mediaDir = path.join(dir, 'media');
  const outsideDir = path.join(dir, 'outside');
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const dbPath = path.join(dir, 'test.db');
  const db = initDb(dbPath);
  const rootInfo = db
    .prepare('INSERT INTO storage_roots (name, base_path) VALUES (?, ?)')
    .run('main', mediaDir);
  const rootId = Number(rootInfo.lastInsertRowid);
  return {
    dir,
    mediaDir,
    outsideDir,
    assetsDir,
    dbPath,
    db,
    rootId,
    cleanup() {
      try {
        db.close();
      } catch {
        // ignore
      }
      rmrf(dir);
    },
  };
}

// fetch(undici) 가 요청을 거부하는 포트 목록 — 테스트 서버가 임의 포트(0)로 열 때 이 포트가 걸리면 다시 연다.
const FETCH_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113,
  115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556,
  563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6697, 10080,
]);

export async function startServer(env, opts = {}) {
  const app = createApp({
    db: env.db,
    config: {
      dlsiteMinIntervalMs: opts.dlsiteMinIntervalMs ?? 10,
      assetsDir: env.assetsDir,
      assetIntervalMs: 1,
      assetMaxSamples: 5,
      webDistDir: opts.webDistDir ?? path.join(env.dir, 'no-web-dist'),
      translationsDir: opts.translationsDir ?? path.join(env.dir, 'translations'),
      backupDir: opts.backupDir ?? path.join(env.dir, 'backup'),
      adminToken: opts.adminToken ?? '',
      opencodeBin: opts.opencodeBin ?? '',
      opencodeBatchSize: opts.opencodeBatchSize ?? 20,

      ...(opts.config || {}),
    },
    openLocal: opts.openLocal,
    pickFolder: opts.pickFolder,
    restartServer: opts.restartServer,
  });
  const server = http.createServer(app.handler);
  const host = opts.host || '127.0.0.1';
  let port = opts.port ?? 0;
  for (let attempt = 0; ; attempt += 1) {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    const assigned = server.address().port;
    if (opts.port !== undefined || !FETCH_BLOCKED_PORTS.has(assigned) || attempt >= 8) {
      port = assigned;
      break;
    }
    await new Promise((resolve) => server.close(resolve));
    port = 0;
  }
  return {
    server,
    port,
    host,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export async function api(baseUrl, method, urlPath, { headers = {}, body, raw } = {}) {
  const init = { method, headers: { ...headers } };
  if (raw !== undefined) {
    init.body = raw;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, init);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON body
  }
  return { status: res.status, headers: res.headers, body: buf, text, json };
}

export async function waitForJob(baseUrl, jobId, timeoutMs = 10000) {
  const start = Date.now();
  for (;;) {
    const r = await api(baseUrl, 'GET', `/api/v1/admin/jobs/${jobId}`);
    if (r.status !== 200) throw new Error(`job 조회 실패: ${r.status} ${r.text}`);
    if (r.json.status === 'completed' || r.json.status === 'failed') return r.json;
    if (Date.now() - start > timeoutMs) throw new Error(`job timeout: ${r.text}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export { applySchema, openDb };
