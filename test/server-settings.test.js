import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';
import { loadConfig } from '../src/server.js';
import {
  checkPortAvailable,
  parsePortNumber,
  readConfigJson,
  writeConfigPort,
} from '../src/services/server-settings.js';

function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function holdPort(host = '127.0.0.1') {
  const srv = net.createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen({ port: 0, host }, resolve);
  });
  return {
    port: srv.address().port,
    close: () => new Promise((resolve) => srv.close(() => resolve())),
  };
}

test('server-settings 서비스: 포트 검증·config.json 보존 저장·가용성 확인', async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '.', 'dlib-ss-'));
  try {
    assert.equal(parsePortNumber(8787), 8787);
    assert.equal(parsePortNumber(1), 1);
    assert.equal(parsePortNumber(65535), 65535);
    for (const bad of [0, 65536, -1, 1.5, NaN, '8787', null, undefined, true, []]) {
      assert.throws(() => parsePortNumber(bad), (err) => err.status === 400 && err.code === 'VALIDATION_ERROR', String(bad));
    }

    // 없는 파일 → {} 로 읽고, 쓰면 port 만 있는 새 config.json 생성
    const cfgPath = path.join(dir, 'sub', 'config.json');
    assert.deepEqual(readConfigJson(cfgPath), {});
    writeConfigPort(cfgPath, 9001);
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), '{\n  "port": 9001\n}\n');

    // 기존 키(알 수 없는 키 포함)는 그대로 보존, port 만 정수로 갱신
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ host: '0.0.0.0', port: 9001, admin_token: 'secret', backup_dir: 'D:\\backup', custom: { a: 1 } }, null, 2),
      'utf8',
    );
    writeConfigPort(cfgPath, 9002);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), {
      host: '0.0.0.0',
      port: 9002,
      admin_token: 'secret',
      backup_dir: 'D:\\backup',
      custom: { a: 1 },
    });
    assert.equal(readConfigJson(cfgPath).custom.a, 1);

    // 잘못된 JSON·객체 아님 → CONFIG_INVALID(저장하지 않음)
    fs.writeFileSync(cfgPath, '{ not json', 'utf8');
    assert.throws(() => readConfigJson(cfgPath), (err) => err.status === 500 && err.code === 'CONFIG_INVALID');
    assert.throws(() => writeConfigPort(cfgPath, 9003), (err) => err.status === 500 && err.code === 'CONFIG_INVALID');
    fs.writeFileSync(cfgPath, '[1,2]', 'utf8');
    assert.throws(() => readConfigJson(cfgPath), (err) => err.code === 'CONFIG_INVALID');

    // 가용성: 비어 있는 포트 true, 사용 중인 포트 false
    const p = await freePort();
    assert.equal(await checkPortAvailable(p, '127.0.0.1'), true);
    const held = await holdPort();
    try {
      assert.equal(await checkPortAvailable(held.port, '127.0.0.1'), false);
      // 127.0.0.1 리스너가 있어도 0.0.0.0 바인딩이 성공할 수 있으므로 연결 확인으로 잡아야 한다
      assert.equal(await checkPortAvailable(held.port, '0.0.0.0'), false);
    } finally {
      await held.close();
    }
    // 반대 방향: 0.0.0.0 리스너가 있으면 127.0.0.1 설정에서도 사용 불가로 판정(Windows 바인딩 공유 함정)
    const heldAll = await holdPort('0.0.0.0');
    try {
      assert.equal(await checkPortAvailable(heldAll.port, '127.0.0.1'), false);
      assert.equal(await checkPortAvailable(heldAll.port, '0.0.0.0'), false);
    } finally {
      await heldAll.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadConfig: DLIB_CONFIG 가 있으면 configPath 로 사용하고, 없으면 프로젝트 루트 config.json', () => {
  const withEnv = loadConfig({ DLIB_CONFIG: 'C:\\custom\\config.json', DLIB_PORT: '9100' });
  assert.equal(withEnv.configPath, 'C:\\custom\\config.json');
  assert.equal(withEnv.port, 9100);
  const def = loadConfig({});
  assert.equal(def.port, 8787);
  assert.match(def.configPath, /config\.json$/);
  assert.equal(path.basename(def.configPath), 'config.json');
});

test('관리 API: 서버 설정 조회·포트 변경 검증·config 저장·재시작 예약·진행 중 작업 거부', async () => {
  const env = createEnv();
  let srv;
  try {
    const { db } = env;
    const configPath = path.join(env.dir, 'config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({ host: '127.0.0.1', port: 18013, admin_token: 'keep-token', backup_dir: 'D:\\bk' }, null, 2),
      'utf8',
    );
    const restarts = [];
    srv = await startServer(env, {
      config: { port: 18013, host: '127.0.0.1', configPath },
      restartServer: (info) => {
        restarts.push(info);
        return true;
      },
    });

    const before = await api(srv.baseUrl, 'GET', '/api/v1/admin/server-settings');
    assert.equal(before.status, 200, before.text);
    assert.deepEqual(before.json, {
      port: 18013,
      host: '127.0.0.1',
      can_change_port: true,
      restart_supported: true,
    });

    // 잘못된 본문·포트 값 → 400, 설정/재시작 없음
    for (const body of [
      {},
      { port: 0 },
      { port: 65536 },
      { port: 1.5 },
      { port: '19000' },
      { port: null },
      { port: true },
      { port: 19000, extra: 1 },
    ]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    assert.deepEqual(restarts, []);
    assert.equal(readConfigJson(configPath).port, 18013);

    // 현재 포트와 같으면 변경 없음(설정 파일 그대로, 재시작 없음)
    const same = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: 18013 } });
    assert.equal(same.status, 200, same.text);
    assert.equal(same.json.changed, false);
    assert.equal(same.json.restart_scheduled, false);
    assert.deepEqual(restarts, []);
    assert.equal(readConfigJson(configPath).port, 18013);

    // 사용 중인 포트 → 409, 설정/재시작 없음
    const held = await holdPort();
    try {
      const busy = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', {
        body: { port: held.port },
      });
      assert.equal(busy.status, 409, busy.text);
      assert.equal(busy.json.error.code, 'CONFLICT');
      assert.deepEqual(restarts, []);
      assert.equal(readConfigJson(configPath).port, 18013);
    } finally {
      await held.close();
    }

    // 진행 중인 스캔 작업이 있으면 409 JOBS_RUNNING
    const jobId = Number(
      db
        .prepare("INSERT INTO scan_jobs (job_type, status, total_count, processed_count, error_count, created_at) VALUES ('scan', 'running', 10, 1, 0, '2026-01-01T00:00:00Z')")
        .run().lastInsertRowid,
    );
    const newPort = await freePort();
    const blocked = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: newPort } });
    assert.equal(blocked.status, 409, blocked.text);
    assert.equal(blocked.json.error.code, 'JOBS_RUNNING');
    assert.equal(blocked.json.error.details.running_scan_jobs, 1);
    assert.deepEqual(restarts, []);
    assert.equal(readConfigJson(configPath).port, 18013);
    db.prepare("UPDATE scan_jobs SET status = 'completed' WHERE id = ?").run(jobId);

    // 정상 변경: config.json 의 port 만 갱신(다른 키 보존) + 재시작 예약
    const ok = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: newPort } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.changed, true);
    assert.equal(ok.json.port, newPort);
    assert.equal(ok.json.old_port, 18013);
    assert.equal(ok.json.restart_scheduled, true);
    assert.equal(ok.json.restart_required, false);
    assert.equal(restarts.length, 1);
    assert.deepEqual(restarts[0], { oldPort: 18013, newPort, configPath });
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(saved, { host: '127.0.0.1', port: newPort, admin_token: 'keep-token', backup_dir: 'D:\\bk' });
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('관리 API: 관리자 토큰 필요, 재시작 미지원/실패 시 수동 재시작 안내, configPath 없으면 거부', async () => {
  const env = createEnv();
  let srv;
  try {
    const configPath = path.join(env.dir, 'config.json');
    // configPath 없음(직접 실행) → 조회는 가능하지만 변경은 400 PORT_UNSUPPORTED
    srv = await startServer(env, { config: { port: 8787 } });
    const s0 = await api(srv.baseUrl, 'GET', '/api/v1/admin/server-settings');
    assert.equal(s0.status, 200, s0.text);
    assert.equal(s0.json.can_change_port, false);
    assert.equal(s0.json.restart_supported, false);
    const r0 = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: 19001 } });
    assert.equal(r0.status, 400, r0.text);
    assert.equal(r0.json.error.code, 'PORT_UNSUPPORTED');
    await srv.close();
    srv = null;

    // 관리자 토큰: GET 은 토큰 없이, POST 는 토큰 필요
    srv = await startServer(env, {
      adminToken: 'top-secret',
      config: { port: 18020, host: '127.0.0.1', configPath },
      restartServer: () => {
        throw new Error('spawn failed');
      },
    });
    const g = await api(srv.baseUrl, 'GET', '/api/v1/admin/server-settings');
    assert.equal(g.status, 200, g.text);
    const noTok = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: 19002 } });
    assert.equal(noTok.status, 401, noTok.text);
    assert.equal(noTok.json.error.code, 'UNAUTHORIZED');
    assert.equal(fs.existsSync(configPath), false);
    const wrongTok = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', {
      headers: { 'X-Admin-Token': 'nope' },
      body: { port: 19002 },
    });
    assert.equal(wrongTok.status, 401);
    assert.equal(fs.existsSync(configPath), false);

    // 재시작 핸들러가 예외 → 그래도 설정은 저장하고 수동 재시작 안내
    const p1 = await freePort();
    const errRestart = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', {
      headers: { 'X-Admin-Token': 'top-secret' },
      body: { port: p1 },
    });
    assert.equal(errRestart.status, 200, errRestart.text);
    assert.equal(errRestart.json.changed, true);
    assert.equal(errRestart.json.restart_scheduled, false);
    assert.equal(errRestart.json.restart_required, true);
    assert.match(errRestart.json.message, /수동/);
    assert.equal(readConfigJson(configPath).port, p1);
    await srv.close();
    srv = null;

    // restartServer 미주입 → 저장만 하고 restart_scheduled:false
    srv = await startServer(env, { config: { port: p1, host: '127.0.0.1', configPath } });
    const p2 = await freePort();
    const noRestart = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: p2 } });
    assert.equal(noRestart.status, 200, noRestart.text);
    assert.equal(noRestart.json.restart_scheduled, false);
    assert.equal(noRestart.json.restart_required, true);
    assert.equal(readConfigJson(configPath).port, p2);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});
