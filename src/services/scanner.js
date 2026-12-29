// 폴더 스캔 + DLsite 메타 수집 비동기 작업

import fs from 'node:fs';
import path from 'node:path';
import { tx, nowIso } from '../db.js';
import { conflict } from '../errors.js';
import { rebuildFtsForWork } from './fts.js';
import { classifyExt, naturalCompare } from './files.js';
import { probeImageSize } from './probe.js';
import { fetchWorkMeta, logFetch } from './dlsite.js';
import {
  createJob,
  getJob,
  markJobRunning,
  updateJobProgress,
  markJobCompleted,
  markJobFailed,
  markJobCancelled,
} from './jobs.js';

// 실행 중인 스캔 작업의 중단 토큰 (jobId -> { cancelled: boolean }). cancelScanJob 이 true 로 바꾼다.
const activeScanJobs = new Map();

// RJ/VJ/BJ + 6~10자리 숫자. 폴더명 어디에 붙어 있어도(한글·일본어·영문·기호 뒤/앞) 추출하며 여러 개면 마지막 것을 사용.
// 예: "作品名RJ01234567", "TitleRJ01234567", "[RJ01234567] 作品名" 모두 인식. 뒤에 숫자가 더 붙으면 코드가 아닌 것으로 본다.
const WORK_CODE_RE = /(?:RJ|VJ|BJ)\d{6,10}(?!\d)/gi;
// 작품 코드가 없는 중간 폴더는 작품 코드가 나올 때까지 재귀 탐색(과도한 깊이만 방지).
const MAX_DISCOVERY_DEPTH = 32;

export function findWorkCode(folderName) {
  const matches = [...String(folderName).matchAll(WORK_CODE_RE)].map((m) => m[0].toUpperCase());
  return matches.length ? matches[matches.length - 1] : null;
}

export function titleFromFolder(folderName, code) {
  const stripped = String(folderName)
    .replace(WORK_CODE_RE, ' ')
    .replace(/[\(\[（【]\s*[\)\]）】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped || code;
}

function toPosixRel(rootAbs, abs) {
  return path.relative(rootAbs, abs).split(path.sep).join('/');
}

// 루트 하위를 재귀 탐색: 폴더명에 작품 코드가 있으면 작품 폴더로 취급하고 더 내려가지 않는다.
function discoverWorks(rootAbs) {
  const found = [];
  const visited = new Set();

  function walk(dirAbs, depth) {
    let real;
    try {
      real = fs.realpathSync.native(dirAbs);
    } catch {
      return;
    }
    if (visited.has(real.toLowerCase())) return;
    visited.add(real.toLowerCase());
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => naturalCompare(a.name, b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const abs = path.join(dirAbs, entry.name);
      const code = findWorkCode(entry.name);
      if (code) {
        found.push({ absDir: abs, folderName: entry.name, code, relPath: toPosixRel(rootAbs, abs) });
      } else if (depth < MAX_DISCOVERY_DEPTH) {
        walk(abs, depth + 1);
      }
    }
  }

  walk(rootAbs, 0);
  return found;
}

function listFilesRecursive(workAbs) {
  const out = [];
  const visited = new Set();
  function walk(dirAbs) {
    let real;
    try {
      real = fs.realpathSync.native(dirAbs);
    } catch {
      return;
    }
    if (visited.has(real.toLowerCase())) return;
    visited.add(real.toLowerCase());
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        let st;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        out.push({ abs, name: entry.name, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  walk(workAbs);
  return out;
}

function readHead(abs, bytes = 65536) {
  let fd;
  try {
    fd = fs.openSync(abs, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function inferPrimaryType(counts, hasExecutable) {
  if (hasExecutable) return 'game';
  if (counts.audio > 0 && counts.audio >= (counts.video || 0)) return 'audio';
  if (counts.video > 0) return 'video';
  if (counts.image > 0) return 'image';
  return 'other';
}

function syncWorkFiles(db, workRow, rootAbs, workAbs) {
  const files = listFilesRecursive(workAbs);
  const rootId = workRow.storage_root_id;
  const now = nowIso();

  const existingRows = db
    .prepare("SELECT id, rel_path, size_bytes, mtime_epoch, is_missing, media_kind, ext FROM media_files WHERE work_id = ? AND archive_entry_path = ''")
    .all(workRow.id);
  const existingByRel = new Map(existingRows.map((r) => [r.rel_path, r]));

  const seenRel = new Set();
  const records = [];

  const selectStmt = db.prepare(
    "SELECT id FROM media_files WHERE storage_root_id = ? AND rel_path = ? AND archive_entry_path = ''",
  );
  const insertStmt = db.prepare(
    `INSERT INTO media_files
       (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind, mime_type,
        size_bytes, mtime_epoch, width, height, disc_no, sort_order, is_hidden, is_missing)
     VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0)`,
  );
  const updateStmt = db.prepare(
    `UPDATE media_files
        SET work_id = ?, file_name = ?, ext = ?, media_kind = ?, mime_type = ?, size_bytes = ?, mtime_epoch = ?,
            width = ?, height = ?, is_hidden = 0, is_missing = 0
      WHERE id = ?`,
  );
  const reviveStmt = db.prepare('UPDATE media_files SET is_missing = 0 WHERE id = ?');

  for (const f of files) {
    const rel = toPosixRel(rootAbs, f.abs);
    if (seenRel.has(rel)) continue;
    seenRel.add(rel);
    const ext = path.extname(f.name).replace(/^\./, '').toLowerCase();
    const { media_kind, mime_type } = classifyExt(ext);
    const mtimeEpoch = Math.floor(f.mtimeMs / 1000);

    let width = null;
    let height = null;
    if (media_kind === 'image') {
      const head = readHead(f.abs, 65536);
      const size = head ? probeImageSize(head) : null;
      if (size) {
        width = size.width;
        height = size.height;
      }
    }

    // 다른 작품에 같은 rel_path 가 이미 있는지 (storage_root_id, rel_path UNIQUE)
    const byRel = existingByRel.get(rel) || selectStmt.get(rootId, rel);
    let id;
    if (!byRel) {
      const info = insertStmt.run(workRow.id, rootId, rel, f.name, ext, media_kind, mime_type, f.size, mtimeEpoch, width, height);
      id = Number(info.lastInsertRowid);
    } else {
      id = byRel.id;
      const prev = db.prepare('SELECT work_id, size_bytes, mtime_epoch, is_missing FROM media_files WHERE id = ?').get(id);
      if (
        prev.work_id !== workRow.id ||
        prev.size_bytes !== f.size ||
        prev.mtime_epoch !== mtimeEpoch ||
        prev.is_missing === 1
      ) {
        if (prev.work_id !== workRow.id) {
          // 이동/복사된 파일: 기존 진행률을 보존하기 어렵지만 UNIQUE 충돌을 피하기 위해 소유권 이전
          logFetch(db, {
            workCode: workRow.work_code,
            stage: 'scan',
            status: 'ok',
            message: `media file reassigned to work ${workRow.work_code}: ${f.name}`,
          });
        }
        updateStmt.run(workRow.id, f.name, ext, media_kind, mime_type, f.size, mtimeEpoch, width, height, id);
      } else {
        reviveStmt.run(id);
      }
    }
    records.push({ id, file_name: f.name, media_kind });
  }

  // 디스크에서 사라진 파일은 삭제하지 않고 is_missing = 1 로 표시
  for (const row of existingRows) {
    if (!seenRel.has(row.rel_path)) {
      db.prepare('UPDATE media_files SET is_missing = 1 WHERE id = ?').run(row.id);
    }
  }

  // 같은 media_kind 안에서 자연어 숫자 정렬 순서를 sort_order 로 부여
  const byKind = new Map();
  for (const r of records) {
    if (!byKind.has(r.media_kind)) byKind.set(r.media_kind, []);
    byKind.get(r.media_kind).push(r);
  }
  const sortStmt = db.prepare('UPDATE media_files SET sort_order = ?, disc_no = ? WHERE id = ?');
  for (const list of byKind.values()) {
    list.sort((a, b) => naturalCompare(a.file_name, b.file_name));
    list.forEach((r, idx) => sortStmt.run(idx, 0, r.id));
  }

  const counts = {};
  for (const r of records) counts[r.media_kind] = (counts[r.media_kind] || 0) + 1;
  return { counts, total: records.length, now };
}

function metaFetchOpts(opts) {
  return {
    minIntervalMs: opts.minIntervalMs ?? 1200,
    ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.assetsDir ? { assetsDir: opts.assetsDir } : {}),
    ...(opts.assetIntervalMs !== undefined ? { assetIntervalMs: opts.assetIntervalMs } : {}),
    ...(opts.maxSamples !== undefined ? { maxSamples: opts.maxSamples } : {}),
    ...(opts.rateLimitThreshold !== undefined ? { rateLimitThreshold: opts.rateLimitThreshold } : {}),
    ...(opts.rateLimitBaseMs !== undefined ? { rateLimitBaseMs: opts.rateLimitBaseMs } : {}),
    ...(opts.rateLimitMaxMs !== undefined ? { rateLimitMaxMs: opts.rateLimitMaxMs } : {}),
    ...(opts.circuitCooldownMs !== undefined ? { circuitCooldownMs: opts.circuitCooldownMs } : {}),
  };
}

async function processWork(db, root, item, opts, jobId) {
  const existing = db.prepare('SELECT * FROM works WHERE work_code = ?').get(item.code);
  let workId;

  if (existing) {
    if (existing.storage_root_id !== root.id || existing.rel_path !== item.relPath) {
      logFetch(db, {
        jobId,
        workId: existing.id,
        workCode: item.code,
        stage: 'scan',
        status: 'error',
        message: `duplicate work_code at different path: ${item.relPath}`,
      });
      return { error: true };
    }
    workId = existing.id;
    db.prepare('UPDATE works SET is_missing = 0, updated_at = ? WHERE id = ?').run(nowIso(), workId);
  } else {
    const info = db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, meta_status, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, 'other', 'pending', ?, ?)`,
      )
      .run(item.code, root.id, item.relPath, titleFromFolder(item.folderName, item.code), nowIso(), nowIso());
    workId = Number(info.lastInsertRowid);
  }

  let workRow = db.prepare('SELECT * FROM works WHERE id = ?').get(workId);
  const { counts } = syncWorkFiles(db, workRow, path.resolve(root.base_path), item.absDir);

  if (workRow.primary_type_override !== 1) {
    const inferred = inferPrimaryType(counts, (counts.executable || 0) > 0);
    if (inferred !== workRow.primary_type) {
      db.prepare('UPDATE works SET primary_type = ?, updated_at = ? WHERE id = ?').run(inferred, nowIso(), workId);
    }
  }
  rebuildFtsForWork(db, workId);

  if (opts.fetchMeta !== false && workRow.source === 'dlsite') {
    workRow = db.prepare('SELECT * FROM works WHERE id = ?').get(workId);
    if (workRow.meta_status === 'pending' || workRow.meta_status === 'error') {
      const result = await fetchWorkMeta(db, workRow, { jobId, ...metaFetchOpts(opts) });
      if (result.circuit_open) {
        // 서킷이 열림: 이 작업(방금 429 를 받은 작품)은 오류로 집계하고 스캔 루프를 중단한다.
        return { error: result.http_status !== null && result.http_status !== undefined, stop: 'circuit_open' };
      }
      if (result.status === 'error' || result.status === 'rate_limited') return { error: true };
    }
  }
  return { error: false };
}

function logCircuitStop(db, jobId, stopped, processed, total) {
  logFetch(db, {
    jobId,
    workCode: '',
    stage: 'dlsite_fetch',
    status: 'rate_limited',
    message: `${stopped}: stopped at processed=${processed}/${total}; remaining works stay pending`,
  });
}

function finishCancelled(db, jobId, processed, total) {
  logFetch(db, {
    jobId,
    workCode: '',
    stage: 'scan',
    status: 'ok',
    message: `cancelled by user at processed=${processed}/${total}; remaining works were not processed`,
  });
  markJobCancelled(db, jobId);
}

// 메타 미수집(pending/error) 작품만 파일 재스캔 없이 DLsite 메타·자산을 수집한다.
async function runMetaOnlyLoop(db, jobId, opts, token) {
  const roots = opts.rootId
    ? db.prepare('SELECT id FROM storage_roots WHERE id = ?').all(opts.rootId)
    : db.prepare('SELECT id FROM storage_roots WHERE is_active = 1 ORDER BY id').all();
  const rootIds = new Set(roots.map((r) => r.id));
  const works = db
    .prepare("SELECT * FROM works WHERE source = 'dlsite' AND meta_status IN ('pending', 'error') ORDER BY id")
    .all()
    .filter((w) => rootIds.has(w.storage_root_id));

  const total = works.length;
  let processed = 0;
  let errors = 0;
  updateJobProgress(db, jobId, { total, processed, errors });

  let stopped = null;
  let cancelled = false;
  for (const work of works) {
    if (token.cancelled) {
      cancelled = true;
      break;
    }
    try {
      const result = await fetchWorkMeta(db, work, { jobId, ...metaFetchOpts(opts) });
      if (result.circuit_open) {
        // 서킷이 열림: 이 작업(방금 429 를 받은 작품)은 오류로 집계하고 수집을 중단한다.
        if (result.http_status !== null && result.http_status !== undefined) errors += 1;
        processed += 1;
        stopped = 'circuit_open';
        break;
      }
      if (result.status === 'error' || result.status === 'rate_limited') errors += 1;
    } catch (err) {
      errors += 1;
      logFetch(db, {
        jobId,
        workId: work.id,
        workCode: work.work_code,
        stage: 'dlsite_fetch',
        status: 'error',
        message: `meta fetch failed: ${err?.message || err}`,
      });
    }
    processed += 1;
    updateJobProgress(db, jobId, { total, processed, errors });
    if (token.cancelled) {
      cancelled = true;
      break;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  updateJobProgress(db, jobId, { total, processed, errors });
  if (cancelled) {
    finishCancelled(db, jobId, processed, total);
    return;
  }
  if (stopped) {
    logCircuitStop(db, jobId, stopped, processed, total);
    markJobFailed(db, jobId);
    return;
  }
  markJobCompleted(db, jobId);
}

export async function runScanJob(db, jobId, opts = {}) {
  const token = { cancelled: false };
  activeScanJobs.set(jobId, token);
  try {
    markJobRunning(db, jobId);
    // 시작 전(queued)에 취소된 작업은 running 으로 되살리지 않고 그대로 끝낸다.
    if (getJob(db, jobId).status !== 'running') return;
    if (token.cancelled) {
      finishCancelled(db, jobId, 0, 0);
      return;
    }
    if (opts.metaOnly) {
      await runMetaOnlyLoop(db, jobId, opts, token);
      return;
    }

    const roots = opts.rootId
      ? db.prepare('SELECT * FROM storage_roots WHERE id = ?').all(opts.rootId)
      : db.prepare('SELECT * FROM storage_roots WHERE is_active = 1 ORDER BY id').all();

    // 1) 발견 단계
    const discovered = [];
    const seenCodes = new Set();
    for (const root of roots) {
      const rootAbs = path.resolve(root.base_path);
      if (!fs.existsSync(rootAbs)) continue;
      for (const item of discoverWorks(rootAbs)) {
        if (seenCodes.has(item.code)) {
          logFetch(db, {
            jobId,
            workCode: item.code,
            stage: 'scan',
            status: 'error',
            message: `duplicate work_code in scan: ${item.relPath}`,
          });
          continue;
        }
        seenCodes.add(item.code);
        discovered.push({ root, ...item });
      }
    }

    // 아직 스캔 안 된 새 작품만(onlyNew): 이미 works 에 등록된 작품 코드는 건너뛴다.
    let items = discovered;
    if (opts.onlyNew) {
      const existsStmt = db.prepare('SELECT 1 AS found FROM works WHERE work_code = ?');
      items = discovered.filter((it) => !existsStmt.get(it.code));
    }

    let processed = 0;
    let errors = 0;
    const total = items.length;
    updateJobProgress(db, jobId, { total, processed, errors });

    let stopped = null;
    let cancelled = false;
    for (const item of items) {
      if (token.cancelled) {
        cancelled = true;
        break;
      }
      try {
        const r = await processWork(db, item.root, item, opts, jobId);
        if (r.error) errors += 1;
        if (r.stop) {
          processed += 1;
          stopped = r.stop;
        }
      } catch (err) {
        errors += 1;
        logFetch(db, {
          jobId,
          workCode: item.code,
          stage: 'scan',
          status: 'error',
          message: `scan failed: ${err?.message || err}`,
        });
      }
      if (stopped) break;
      processed += 1;
      updateJobProgress(db, jobId, { total, processed, errors });
      if (token.cancelled) {
        cancelled = true;
        break;
      }
      // 이벤트 루프 양보 (API 응답성 유지)
      await new Promise((resolve) => setImmediate(resolve));
    }

    updateJobProgress(db, jobId, { total, processed, errors });
    if (cancelled) {
      finishCancelled(db, jobId, processed, total);
      return;
    }
    if (stopped) {
      // DLsite 429/403 연속 발생으로 자동 중단: 남은 작품은 pending 으로 두어 재실행 시 이어서 수집
      logCircuitStop(db, jobId, stopped, processed, total);
      markJobFailed(db, jobId);
      return;
    }
    markJobCompleted(db, jobId);
  } finally {
    activeScanJobs.delete(jobId);
  }
}

// 스캔 작업 중단 요청. 실행 중이면 루프가 현재 작품을 마친 뒤 cancelled 로 끝나게 표시하고,
// 아직 시작 전(queued)이거나 실행 토큰이 없으면 바로 cancelled 로 기록한다.
export function cancelScanJob(db, jobId) {
  const job = getJob(db, jobId);
  if (job.job_type !== 'scan') {
    throw conflict('스캔 작업만 중단할 수 있습니다.', { job_id: jobId, job_type: job.job_type });
  }
  if (job.status !== 'queued' && job.status !== 'running') {
    throw conflict('이미 끝난 작업은 중단할 수 없습니다.', { job_id: jobId, status: job.status });
  }
  const token = activeScanJobs.get(jobId);
  if (token) token.cancelled = true;
  else markJobCancelled(db, jobId);
  return { job_id: jobId, cancel_requested: true, job: getJob(db, jobId) };
}

export function startScanJob(db, opts = {}) {
  const jobId = createJob(db, 'scan');
  setImmediate(() => {
    runScanJob(db, jobId, opts).catch((err) => markJobFailed(db, jobId, err));
  });
  return jobId;
}

// 스키마 v1 의 rebuild_fts 작업 유형 지원
export async function runRebuildFtsJob(db, jobId) {
  markJobRunning(db, jobId);
  const works = db.prepare('SELECT id FROM works ORDER BY id').all();
  updateJobProgress(db, jobId, { total: works.length, processed: 0, errors: 0 });
  let processed = 0;
  let errors = 0;
  for (const { id } of works) {
    try {
      tx(db, () => rebuildFtsForWork(db, id));
    } catch (err) {
      errors += 1;
      logFetch(db, { jobId, workCode: '', stage: 'scan', status: 'error', message: `rebuild_fts failed: ${err?.message || err}` });
    }
    processed += 1;
    updateJobProgress(db, jobId, { total: works.length, processed, errors });
  }
  markJobCompleted(db, jobId);
}

export function startRebuildFtsJob(db) {
  const jobId = createJob(db, 'rebuild_fts');
  setImmediate(() => {
    runRebuildFtsJob(db, jobId).catch((err) => markJobFailed(db, jobId, err));
  });
  return jobId;
}
