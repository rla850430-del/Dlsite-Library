import { nowIso } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { logFetch } from './dlsite.js';

export const JOB_TYPES = ['scan', 'fetch_meta', 'build_thumbs', 'rebuild_fts'];
export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];

export function createJob(db, jobType) {
  const running = db
    .prepare("SELECT id FROM scan_jobs WHERE job_type = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1")
    .get(jobType);
  if (running) {
    throw conflict('동일 유형의 작업이 이미 실행 중입니다.', { job_id: running.id, job_type: jobType });
  }
  const info = db
    .prepare("INSERT INTO scan_jobs (job_type, status, total_count, processed_count, error_count, created_at) VALUES (?, 'queued', 0, 0, 0, ?)")
    .run(jobType, nowIso());
  return Number(info.lastInsertRowid);
}

// queued 상태일 때만 running 으로 바꾼다(시작 전에 cancelled 된 작업을 되살리지 않는다).
export function markJobRunning(db, jobId) {
  db.prepare("UPDATE scan_jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").run(nowIso(), jobId);
}

export function updateJobProgress(db, jobId, { total, processed, errors }) {
  db.prepare('UPDATE scan_jobs SET total_count = ?, processed_count = ?, error_count = ? WHERE id = ?').run(
    total,
    processed,
    errors,
    jobId,
  );
}

export function markJobCompleted(db, jobId) {
  db.prepare("UPDATE scan_jobs SET status = 'completed', finished_at = ? WHERE id = ?").run(nowIso(), jobId);
}

// 사용자 중단(queued/running → cancelled). 이미 끝난 작업은 건드리지 않는다.
export function markJobCancelled(db, jobId) {
  db.prepare("UPDATE scan_jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued', 'running')").run(
    nowIso(),
    jobId,
  );
}

export function markJobFailed(db, jobId, err) {
  db.prepare("UPDATE scan_jobs SET status = 'failed', finished_at = ? WHERE id = ?").run(nowIso(), jobId);
  if (err) {
    try {
      logFetch(db, {
        jobId,
        workCode: '',
        stage: 'scan',
        status: 'error',
        message: `job failed: ${err?.message || err}`,
      });
    } catch {
      // ignore logging failure
    }
  }
}

export function getJob(db, jobId) {
  const row = db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId);
  if (!row) throw notFound('작업을 찾을 수 없습니다.');
  return row;
}

// 서버 시작 시, 프로세스가 사라지며 남은 running/queued 작업을 failed 로 정리
export function failStaleJobs(db) {
  const stale = db.prepare("SELECT id FROM scan_jobs WHERE status IN ('queued', 'running')").all();
  for (const { id } of stale) markJobFailed(db, id, new Error('server restarted while job was active'));
  return stale.length;
}
