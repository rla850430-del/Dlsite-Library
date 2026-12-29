import { AppError, validationError } from './errors.js';

const MAX_BODY_BYTES = 1024 * 1024;

export function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    ...headers,
  });
  if (res.req && res.req.method === 'HEAD') {
    res.end();
  } else {
    res.end(payload);
  }
}

export function sendError(res, err) {
  if (res.headersSent) {
    try {
      res.destroy();
    } catch {
      // ignore
    }
    return;
  }
  const payload = Buffer.from(JSON.stringify(err.toJSON()), 'utf8');
  res.writeHead(err.status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    ...(err.headers || {}),
  });
  res.end(payload);
}

export async function readBodyBuffer(req, maxBytes, message = '요청 본문이 너무 큽니다.') {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new AppError(413, 'PAYLOAD_TOO_LARGE', message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw validationError('요청 본문이 너무 큽니다.');
    }
    chunks.push(chunk);
  }
  if (total === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationError('요청 본문이 올바른 JSON이 아닙니다.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw validationError('요청 본문은 JSON 객체여야 합니다.');
  }
  return parsed;
}

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const keys = [];
    const source = pattern
      .split('/')
      .map((seg) => {
        if (seg.startsWith(':')) {
          keys.push(seg.slice(1));
          return '([^/]+)';
        }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    const regex = new RegExp(`^${source}$`);
    this.routes.push({ method: method.toUpperCase(), regex, keys, handler, pattern });
  }

  get(pattern, handler) {
    this.add('GET', pattern, handler);
  }
  post(pattern, handler) {
    this.add('POST', pattern, handler);
  }
  put(pattern, handler) {
    this.add('PUT', pattern, handler);
  }
  patch(pattern, handler) {
    this.add('PATCH', pattern, handler);
  }
  delete(pattern, handler) {
    this.add('DELETE', pattern, handler);
  }

  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        params[k] = decodeURIComponent(m[i + 1]);
      });
      return { route: r, params };
    }
    return { route: null, pathMatched };
  }
}

export async function handleRequest(router, req, res, baseCtx) {
  res.req = req;
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    sendError(res, new AppError(400, 'VALIDATION_ERROR', '잘못된 요청 URL입니다.'));
    return;
  }
  // pathname 은 라우팅용으로 정규화(퍼센트 인코딩 유지, 중복 슬래시 정리)
  let pathname = url.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);

  let method = req.method.toUpperCase();
  // HEAD 는 GET 으로 처리하되 본문 전송 생략
  if (method === 'HEAD') method = 'GET';

  let matched;
  try {
    matched = router.match(method, pathname);
  } catch {
    sendError(res, new AppError(400, 'VALIDATION_ERROR', '경로 파라미터 인코딩이 올바르지 않습니다.'));
    return;
  }
  const { route, params, pathMatched } = matched;
  if (!route) {
    if (pathMatched) {
      sendError(res, new AppError(405, 'VALIDATION_ERROR', '허용되지 않은 메서드입니다.'));
    } else {
      sendError(res, new AppError(404, 'NOT_FOUND', '요청한 경로를 찾을 수 없습니다.'));
    }
    return;
  }

  const ctx = {
    ...baseCtx,
    req,
    res,
    url,
    pathname,
    params,
    query: url.searchParams,
    remoteAddress: req.socket?.remoteAddress || '',
  };

  try {
    const result = await route.handler(ctx);
    if (result === undefined || result === null || res.headersSent || res.writableEnded) return;
    const { status = 200, body = null, headers = {} } = result;
    if (status === 204) {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    sendJson(res, status, body, headers);
  } catch (err) {
    if (err instanceof AppError) {
      sendError(res, err);
    } else {
      console.error('[internal error]', err);
      sendError(res, new AppError(500, 'INTERNAL_ERROR', '서버 내부 오류가 발생했습니다.'));
    }
  }
}

// ---- query helpers ----

export function parseListParam(query, name) {
  const values = query.getAll(name);
  const out = [];
  for (const v of values) {
    for (const part of String(v).split(',')) {
      const t = part.trim();
      if (t !== '') out.push(t);
    }
  }
  return out;
}

export function parseIdList(query, name) {
  const raw = parseListParam(query, name);
  const ids = [];
  for (const v of raw) {
    if (!/^\d+$/.test(v)) {
      throw validationError(`${name} 파라미터는 양의 정수 ID 목록이어야 합니다.`, { param: name });
    }
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw validationError(`${name} 파라미터는 양의 정수 ID 목록이어야 합니다.`, { param: name });
    }
    ids.push(n);
  }
  return [...new Set(ids)];
}

export function parseOptionalInt(query, name, { min, max } = {}) {
  const raw = query.get(name);
  if (raw === null || raw === '') return null;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw validationError(`${name} 파라미터는 정수여야 합니다.`, { param: name });
  }
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n)) {
    throw validationError(`${name} 파라미터는 정수여야 합니다.`, { param: name });
  }
  if (min !== undefined && n < min) {
    throw validationError(`${name} 파라미터는 ${min} 이상이어야 합니다.`, { param: name });
  }
  if (max !== undefined && n > max) {
    throw validationError(`${name} 파라미터는 ${max} 이하여야 합니다.`, { param: name });
  }
  return n;
}

export function parseIntParam(params, name) {
  const raw = params[name];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw validationError(`${name} 경로 파라미터는 양의 정수여야 합니다.`, { param: name });
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw validationError(`${name} 경로 파라미터는 양의 정수여야 합니다.`, { param: name });
  }
  return n;
}
