import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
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
    // 관리 화면에서 포트를 바꿀 때 저장할 설정 파일 경로(launcher 가 DLIB_CONFIG 로 넘겨준다).
    configPath: env.DLIB_CONFIG || path.resolve(projectRoot, 'config.json'),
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

// 포트 변경 후 재기동: 응답이 브라우저에 도착할 시간을 두고(스크립트에서 대기) 이전 프로세스를 끝낸 뒤
// launcher.ps1 start 로 새 포트(config.json) 서버를 다시 띄운다. 숨김 PowerShell 로 띄우며,
// detached:true 는 Windows 에서 PowerShell 이 스크립트를 실행하지 않고 바로 끝나는 문제가 있어 쓰지 않는다
// (부모 node 가 종료되어도 자식 PowerShell 은 계속 실행된다).
function scheduleRestart({ oldPort, newPort, configPath }) {
  const script = path.join(projectRoot, 'scripts', 'restart-server.ps1');
  if (!fs.existsSync(script)) {
    console.error(`[server-settings] 재시작 스크립트를 찾을 수 없습니다: ${script}`);
    return false;
  }
  const env = { ...process.env, DLIB_CONFIG: configPath };
  delete env.DLIB_PORT;
  delete env.DLIB_HOST;
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        script,
        '-OldPid',
        String(process.pid),
        '-OldPort',
        String(oldPort ?? 0),
        '-NewPort',
        String(newPort),
        '-ConfigPath',
        configPath,
      ],
      { stdio: 'ignore', windowsHide: true, cwd: projectRoot, env },
    );
    child.on('error', (err) => console.error(`[server-settings] 재시작 스크립트 실행 실패: ${err.message}`));
    child.unref();
    return true;
  } catch (err) {
    console.error(`[server-settings] 재시작 스크립트 실행 실패: ${err.message}`);
    return false;
  }
}

if (isMain) {
  const config = loadConfig();
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    console.error('DLIB_PORT 값이 올바르지 않습니다.');
    process.exit(1);
  }
  const db = initDb(config.dbPath);
  const stale = failStaleJobs(db);
  if (stale > 0) console.warn(`[startup] 이전 프로세스에서 남은 작업 ${stale}건을 failed 로 정리했습니다.`);

  // 실행 중인 서버의 실제 PID·포트를 기록한다(launcher·tray 가 config.json 을 수정한 경우에도 실제 서버를 찾도록).
  const statePath = path.join(path.dirname(config.dbPath), 'server.state.json');
  const writeState = () => {
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const state = { pid: process.pid, port: config.port, host: config.host, started_at: new Date().toISOString() };
      fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    } catch (err) {
      console.warn(`[startup] 서버 상태 파일을 쓰지 못했습니다: ${err.message}`);
    }
  };
  const removeState = () => {
    try {
      const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (Number(s?.pid) === process.pid) fs.unlinkSync(statePath);
    } catch {
      // ignore
    }
  };

  const app = createApp({ db, config, restartServer: scheduleRestart });
  const server = app.handler;
  const httpServer = (await import('node:http')).createServer(server);

  httpServer.listen(config.port, config.host, () => {
    console.log(`[dlsite-library] listening on http://${config.host}:${config.port} (db: ${config.dbPath})`);
    writeState();
  });

  const shutdown = () => {
    removeState();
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
