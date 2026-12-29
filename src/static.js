// web/dist 정적 SPA 서빙 (방식 B: 단일 포트 8787)
// - `/api` 및 `/api/*` 는 API 라우터로 넘긴다(여기서 처리하지 않음).
// - dist 안의 실제 파일이 있으면 그대로 서빙, 확장자 없는 경로는 index.html 로 SPA 폴백.
// - dist/index.html 이 없으면 아무것도 하지 않고 false 반환(기존 API 404 JSON 유지).

import fs from 'node:fs';
import path from 'node:path';
import { sendError } from './http.js';
import { notFound } from './errors.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function mimeFor(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function safeDecode(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function isInsideDir(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sendFile(req, res, filePath, { immutable = false } = {}) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  const etag = `"s-${st.size}-${Math.floor(st.mtimeMs)}"`;
  const headers = {
    'Content-Type': mimeFor(filePath),
    'Content-Length': st.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
  };
  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').map((s) => s.trim()).includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, headers);
  if ((req.method || 'GET').toUpperCase() === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {
      // ignore
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
  return true;
}

// 반환값: true = 응답을 보냈음, false = API 라우터로 넘김
export function serveStatic(req, res, { pathname, method = 'GET', webDistDir } = {}) {
  if (!webDistDir) return false;
  const m = String(method).toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  if (!pathname || pathname === '/api' || pathname.startsWith('/api/')) return false;

  const distRoot = path.resolve(webDistDir);
  const indexFile = path.join(distRoot, 'index.html');
  if (!fs.existsSync(indexFile)) return false;

  const decoded = safeDecode(pathname);
  if (decoded === null || decoded.includes('\0')) {
    sendError(res, notFound('요청한 경로를 찾을 수 없습니다.'));
    return true;
  }
  const relPath = decoded.replace(/^\/+/, '');
  const candidate = path.resolve(distRoot, relPath);
  if (!isInsideDir(distRoot, candidate)) {
    sendError(res, notFound('요청한 경로를 찾을 수 없습니다.'));
    return true;
  }

  // 1) 실제 정적 파일
  if (relPath !== '' && !decoded.endsWith('/')) {
    let st = null;
    try {
      st = fs.statSync(candidate);
    } catch {
      // not found
    }
    if (st && st.isFile()) {
      const immutable = relPath.startsWith('assets/');
      return sendFile(req, res, candidate, { immutable });
    }
  }

  // 2) 확장자가 있는 경로의 누락 파일은 404 (API 와 동일한 JSON 형식)
  if (path.extname(relPath) !== '') {
    sendError(res, notFound('요청한 경로를 찾을 수 없습니다.'));
    return true;
  }

  // 3) SPA 폴백
  return sendFile(req, res, indexFile);
}
