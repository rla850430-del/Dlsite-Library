// DLsite 이미지 자산(커버·샘플)을 로컬 캐시로 다운로드하고, 커버에서 로컬 리사이즈 썸네일을 생성한다.
// - 저장 위치: storage_roots(name='assets', is_active=0) 아래 <work_code>/...
// - 원본(cover/sample)은 DLsite URL 에서 그대로 받고, thumb 은 sharp 로 생성한다.
// - 이미지 요청도 직렬화 + 최소 간격을 지킨다.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { tx } from '../db.js';
import { probeImageSize } from './probe.js';
import { logFetch } from './fetchlog.js';

const USER_AGENT = 'dlsite-library/0.1 (+local personal library asset cache)';
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const ASSET_ROOT_NAME = 'assets';

let lastAssetAt = 0;
let assetQueue = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function acquireAssetSlot(minIntervalMs) {
  const p = assetQueue.then(async () => {
    const wait = lastAssetAt + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastAssetAt = Date.now();
  });
  assetQueue = p.catch(() => {});
  return p;
}

export function resetAssetStateForTests() {
  lastAssetAt = 0;
  assetQueue = Promise.resolve();
}

export function normalizeDlsiteImageUrl(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('//')) s = `https:${s}`;
  if (!/^https?:\/\//i.test(s)) return null;
  return s;
}

function intOrNull(v) {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function extOf(item, url) {
  const ok = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
  const fromField = typeof item?.extension === 'string' ? item.extension.toLowerCase().replace(/^\./, '') : '';
  if (ok.has(fromField)) return fromField === 'jpeg' ? 'jpg' : fromField;
  try {
    const e = path.extname(new URL(url).pathname).toLowerCase().replace(/^\./, '');
    if (ok.has(e)) return e === 'jpeg' ? 'jpg' : e;
  } catch {
    // ignore
  }
  return 'jpg';
}

function pickUrl(item) {
  if (typeof item === 'string') return normalizeDlsiteImageUrl(item);
  if (!item || typeof item !== 'object') return null;
  return (
    normalizeDlsiteImageUrl(item.url) ||
    normalizeDlsiteImageUrl(item.resize_url) ||
    normalizeDlsiteImageUrl(item.relative_url)
  );
}

// DLsite product.json 응답에서 다운로드할 자산 목록을 만든다.
// cover = image_main, sample = image_samples (최대 maxSamples 장), thumb 은 커버에서 로컬 생성.
export function extractAssetSpecs(data, { maxSamples = 5 } = {}) {
  const specs = [];
  if (!data || typeof data !== 'object') return specs;

  const mainUrl = pickUrl(data.image_main);
  if (mainUrl) {
    specs.push({
      kind: 'cover',
      url: mainUrl,
      sort_order: 0,
      width: intOrNull(data.image_main?.width),
      height: intOrNull(data.image_main?.height),
      ext: extOf(data.image_main, mainUrl),
    });
  }

  const rawSamples = Array.isArray(data.image_samples)
    ? data.image_samples
    : data.image_samples && typeof data.image_samples === 'object'
      ? [data.image_samples]
      : [];
  const cap = Number.isFinite(Number(maxSamples)) ? Math.max(0, Math.floor(Number(maxSamples))) : 5;
  const seen = new Set();
  let order = 0;
  for (const s of rawSamples) {
    if (order >= cap) break;
    const url = pickUrl(s);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    order += 1;
    specs.push({
      kind: 'sample',
      url,
      sort_order: order,
      width: intOrNull(s?.width),
      height: intOrNull(s?.height),
      ext: extOf(s, url),
    });
  }
  return specs;
}

export function ensureAssetsRoot(db, assetsDir) {
  const abs = path.resolve(assetsDir);
  const existing = db.prepare('SELECT * FROM storage_roots WHERE name = ?').get(ASSET_ROOT_NAME);
  if (existing) {
    fs.mkdirSync(abs, { recursive: true });
    if (path.resolve(existing.base_path) !== abs) {
      db.prepare('UPDATE storage_roots SET base_path = ? WHERE id = ?').run(abs, existing.id);
      return { ...existing, base_path: abs };
    }
    return existing;
  }
  fs.mkdirSync(abs, { recursive: true });
  const info = db
    .prepare('INSERT INTO storage_roots (name, base_path, is_active) VALUES (?, ?, 0)')
    .run(ASSET_ROOT_NAME, abs);
  return db.prepare('SELECT * FROM storage_roots WHERE id = ?').get(Number(info.lastInsertRowid));
}

function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function mimeForExt(ext) {
  if (ext === 'png') return 'image/png';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

async function fetchImage(url, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'image/*,*/*;q=0.8', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { ok: false, status: 'error', httpStatus: null, message: `network error: ${err?.name || 'Error'} ${err?.message || ''}` };
  }

  if (!res.ok) {
    try {
      await res.arrayBuffer();
    } catch {
      // ignore
    }
    const s = res.status;
    if (s === 404 || s === 410) return { ok: false, status: 'not_found', httpStatus: s, message: `HTTP ${s}` };
    if (s === 429 || s === 403) return { ok: false, status: 'rate_limited', httpStatus: s, message: `HTTP ${s} (rate limited/blocked)` };
    return { ok: false, status: 'error', httpStatus: s, message: `HTTP ${s}` };
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let buf;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    return { ok: false, status: 'error', httpStatus: res.status, message: 'failed to read image body' };
  }
  if (buf.length === 0) return { ok: false, status: 'error', httpStatus: res.status, message: 'empty image body' };
  if (buf.length > MAX_IMAGE_BYTES) {
    return { ok: false, status: 'error', httpStatus: res.status, message: `image too large: ${buf.length}` };
  }
  if (contentType && !contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
    return { ok: false, status: 'error', httpStatus: res.status, message: `unexpected content-type: ${contentType}` };
  }
  if (!sniffImageExt(buf)) {
    return { ok: false, status: 'error', httpStatus: res.status, message: 'not an image (magic mismatch)' };
  }
  return { ok: true, buffer: buf, contentType };
}

// 작품 하나의 자산을 내려받아 work_assets 를 교체한다. 실패해도 예외를 던지지 않고 집계만 반환한다.
export async function downloadAssetsForWork(db, work, data, opts = {}) {
  const {
    jobId = null,
    assetsDir = process.env.DLIB_ASSETS_DIR || path.resolve('data', 'assets'),
    maxSamples = 5,
    intervalMs = 300,
    timeoutMs = 30000,
    thumbWidth = 320,
    thumbQuality = 80,
  } = opts;

  const specs = extractAssetSpecs(data, { maxSamples });
  if (specs.length === 0) return { downloaded: 0, failed: 0, skipped: true };
  if (!work || work.id === null || work.id === undefined) return { downloaded: 0, failed: 0, skipped: true };

  const workCode = String(work.work_code || '');
  if (!/^[A-Za-z0-9_-]+$/.test(workCode)) {
    logFetch(db, {
      jobId,
      workId: work.id,
      workCode,
      stage: 'asset_download',
      status: 'error',
      message: 'invalid work_code for asset path',
    });
    return { downloaded: 0, failed: 1 };
  }

  const root = ensureAssetsRoot(db, assetsDir);
  const workDir = path.join(path.resolve(root.base_path), workCode);
  fs.mkdirSync(workDir, { recursive: true });

  const rows = [];
  let downloaded = 0;
  let failed = 0;
  let coverBuffer = null;

  for (const spec of specs) {
    await acquireAssetSlot(intervalMs);
    const result = await fetchImage(spec.url, timeoutMs);
    if (!result.ok) {
      failed += 1;
      logFetch(db, {
        jobId,
        workId: work.id,
        workCode,
        stage: 'asset_download',
        status: result.status,
        httpStatus: result.httpStatus ?? null,
        message: `${spec.kind}: ${result.message}`,
      });
      continue;
    }

    const ext = sniffImageExt(result.buffer) || spec.ext;
    let width = spec.width;
    let height = spec.height;
    if (!width || !height) {
      const size =
        probeImageSize(result.buffer) ||
        (await sharp(result.buffer)
          .metadata()
          .then((m) => (m.width && m.height ? { width: m.width, height: m.height } : null))
          .catch(() => null));
      if (size) {
        width = size.width;
        height = size.height;
      }
    }

    const baseName =
      spec.kind === 'cover' ? 'cover' : `sample_${String(spec.sort_order).padStart(2, '0')}`;
    const relPath = `${workCode}/${baseName}.${ext}`;
    fs.writeFileSync(path.join(workDir, `${baseName}.${ext}`), result.buffer);
    rows.push({
      kind: spec.kind,
      rel_path: relPath,
      mime_type: mimeForExt(ext),
      width,
      height,
      sort_order: spec.sort_order,
      source_url: spec.url,
    });
    downloaded += 1;
    if (spec.kind === 'cover') coverBuffer = result.buffer;
  }

  // 커버에서 로컬 리사이즈 썸네일 생성 (JPEG)
  let coverUrl = null;
  if (coverBuffer) {
    try {
      const thumb = await sharp(coverBuffer)
        .rotate()
        .resize({ width: thumbWidth, height: thumbWidth, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: thumbQuality })
        .toBuffer({ resolveWithObject: true });
      fs.writeFileSync(path.join(workDir, 'thumb.jpg'), thumb.data);
      coverUrl = rows.find((r) => r.kind === 'cover')?.source_url ?? null;
      rows.push({
        kind: 'thumb',
        rel_path: `${workCode}/thumb.jpg`,
        mime_type: 'image/jpeg',
        width: thumb.info.width,
        height: thumb.info.height,
        sort_order: 0,
        source_url: coverUrl,
      });
      downloaded += 1;
    } catch (err) {
      failed += 1;
      logFetch(db, {
        jobId,
        workId: work.id,
        workCode,
        stage: 'asset_download',
        status: 'error',
        message: `thumb generation failed: ${err?.message || err}`,
      });
    }
  }

  if (rows.length > 0) {
    tx(db, () => {
      db.prepare('DELETE FROM work_assets WHERE work_id = ?').run(work.id);
      const ins = db.prepare(
        `INSERT INTO work_assets
           (work_id, asset_kind, storage_root_id, rel_path, mime_type, width, height, sort_order, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of rows) {
        ins.run(work.id, r.kind, root.id, r.rel_path, r.mime_type, r.width, r.height, r.sort_order, r.source_url);
      }
    });
  }

  logFetch(db, {
    jobId,
    workId: work.id,
    workCode,
    stage: 'asset_download',
    status: failed > 0 ? 'error' : 'ok',
    message: `assets downloaded=${downloaded} failed=${failed}`,
  });
  return { downloaded, failed };
}
