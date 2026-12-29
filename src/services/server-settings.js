// 서버 설정(포트) 변경: config.json 의 port 만 바꿔 저장하고, 실제 재기동은 호출자(server.js/launcher)가 처리한다.
// - config.json 의 다른 키(host·admin_token 등)와 알 수 없는 키는 그대로 보존한다.
// - 새 포트가 비어 있는지 미리 바인딩해 확인한다(실패 시 설정 파일을 건드리지 않는다).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { AppError, validationError } from '../errors.js';

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

// 1~65535 사이의 정수만 허용한다. 문자열·불리언·소수·범위 밖은 400.
export function parsePortNumber(value, field = 'port') {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_PORT || value > MAX_PORT) {
    throw validationError(`${field} 는 ${MIN_PORT}~${MAX_PORT} 사이의 정수여야 합니다.`, {
      field,
      min: MIN_PORT,
      max: MAX_PORT,
    });
  }
  return value;
}

export function readConfigJson(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw new AppError(500, 'CONFIG_READ_FAILED', `설정 파일을 읽지 못했습니다: ${err.message}`);
  }
  if (raw.replace(/^\uFEFF/, '').trim() === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new AppError(500, 'CONFIG_INVALID', `설정 파일(config.json)의 JSON 형식이 올바르지 않습니다: ${err.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError(500, 'CONFIG_INVALID', '설정 파일(config.json)은 JSON 객체여야 합니다.');
  }
  return parsed;
}

// 기존 config.json 내용을 유지한 채 port 만 바꿔 저장한다(임시 파일에 쓰고 교체).
export function writeConfigPort(configPath, port) {
  parsePortNumber(port);
  const current = readConfigJson(configPath);
  const next = { ...current, port };
  const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, configPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw new AppError(500, 'CONFIG_WRITE_FAILED', `설정 파일을 저장하지 못했습니다: ${err.message}`);
  }
  return next;
}

// loopback 등으로 실제 연결을 시도해 이미 리스너가 있는지 확인한다.
// (Windows 는 0.0.0.0:port 리스너가 있어도 127.0.0.1:port 바인딩이 성공할 수 있어 바인딩 검사만으로는 부족하다.)
function isPortAccepting(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => resolve(true));
    });
  });
}

// 실제 서버가 바인딩할 host:port 를 사용할 수 있는지 확인한다.
// ① 루프백/설정 호스트로 연결을 시도해 기존 리스너(0.0.0.0 포함)를 잡고, ② 설정 호스트로 직접 바인딩해 본다.
export async function checkPortAvailable(port, host = '0.0.0.0') {
  const h = String(host || '0.0.0.0');
  const wildcard = h === '0.0.0.0' || h === '::' || h === '*';
  const probeHosts = new Set(['127.0.0.1']);
  if (!wildcard && h !== '127.0.0.1') probeHosts.add(h);
  if (h.includes(':')) probeHosts.add('::1');
  for (const probeHost of probeHosts) {
    if (await isPortAccepting(probeHost, port)) return false;
  }
  const bindHost = wildcard ? (h === '::' ? '::' : '0.0.0.0') : h;
  return canBind(port, bindHost);
}

// 화면(API)에 내려줄 현재 서버 설정 요약.
export function describeServerSettings(config) {
  const portNum = Number(config?.port);
  const configPath = typeof config?.configPath === 'string' ? config.configPath : '';
  return {
    port: Number.isInteger(portNum) && portNum >= MIN_PORT && portNum <= MAX_PORT ? portNum : null,
    host: typeof config?.host === 'string' ? config.host : '',
    can_change_port: configPath !== '',
  };
}
