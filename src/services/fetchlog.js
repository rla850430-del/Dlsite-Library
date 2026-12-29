// fetch_logs 기록 헬퍼 (dlsite 수집기 / 자산 다운로더 / 잡 공용)

import { nowIso } from '../db.js';

function truncate(s, n = 500) {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n)}…` : str;
}

export function logFetch(db, { jobId = null, workId = null, workCode, stage, status, httpStatus = null, message = null }) {
  db.prepare(
    `INSERT INTO fetch_logs (job_id, work_id, work_code, stage, status, http_status, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(jobId, workId, workCode, stage, status, httpStatus, message === null ? null : truncate(message), nowIso());
}
