import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from './db.js';
import { createApp } from './app.js';
import { failStaleJobs } from './services/jobs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export function loadConfig(env = process.env) {
  return {
    host: env.DLIB_HOST || '127.0.0.1',
    port: Number(env.DLIB_PORT || 8787),
    dbPath: env.DLIB_DB || path.resolve(projectRoot, 'data', 'library.db'),
    assetsDir: env.DLIB_ASSETS_DIR || path.resolve(projectRoot, 'data', 'assets'),
    dlsiteMinIntervalMs: Number(env.DLIB_DLSITE_INTERVAL_MS || 1200),
    assetIntervalMs: Number(env.DLIB_ASSET_INTERVAL_MS || 300),
    assetMaxSamples: Number(env.DLIB_ASSET_MAX_SAMPLES || 5),
    webDistDir: env.DLIB_WEB_DIST || path.resolve(projectRoot, 'web', 'dist'),
    translationsDir: env.DLIB_TRANSLATIONS_DIR || path.resolve(projectRoot, 'data', 'translations'),
    backupDir: env.DLIB_BACKUP_DIR || path.resolve(projectRoot, 'backup'),
    // 설정된 경우에만 내보내기 생성·가져오기 적용·AI 번역 시작/중단에 X-Admin-Token(또는 Authorization: Bearer)을 요구한다.
    adminToken: env.DLIB_ADMIN_TOKEN || '',
    // OpenCode CLI 실행 파일(비우면 데스크톱 CLI 자동 탐색 → PATH 의 opencode)과 호출당 항목 수(1~25)
    opencodeBin: env.DLIB_OPENCODE_BIN || '',
    opencodeBatchSize: Number(env.DLIB_OPENCODE_BATCH_SIZE || 20),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const config = loadConfig();
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    console.error('DLIB_PORT 값이 올바르지 않습니다.');
    process.exit(1);
  }
  const db = initDb(config.dbPath);
  const stale = failStaleJobs(db);
  if (stale > 0) console.warn(`[startup] 이전 프로세스에서 남은 작업 ${stale}건을 failed 로 정리했습니다.`);

  const app = createApp({ db, config });
  const server = app.handler;
  const httpServer = (await import('node:http')).createServer(server);

  httpServer.listen(config.port, config.host, () => {
    console.log(`[dlsite-library] listening on http://${config.host}:${config.port} (db: ${config.dbPath})`);
  });

  const shutdown = () => {
    httpServer.close(() => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
