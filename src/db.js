import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(__dirname, '..', 'db', 'schema.sql');

export function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// 연결할 때마다 적용해야 하는 PRAGMA (foreign_keys, busy_timeout)
export function configureConnection(db) {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  configureConnection(db);
  return db;
}

// 기존 DB 의 scan_jobs 는 status CHECK 에 'cancelled' 가 없어(초기 schema.sql) 작업 중단을 저장할 수 없다.
// schema.sql 은 IF NOT EXISTS 라 테이블을 바꾸지 못하므로, 구 CHECK 제약이면 새 테이블로 옮긴다(멱등).
// fetch_logs.job_id FK 는 이름(scan_jobs)을 참조하므로 foreign_keys=OFF 상태에서 DROP → RENAME 한다.
function migrateScanJobsStatus(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'scan_jobs'").get();
  if (!row || !row.sql || row.sql.includes("'cancelled'")) return false;
  const fkWasOn = db.prepare('PRAGMA foreign_keys').get().foreign_keys === 1;
  if (fkWasOn) db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE scan_jobs_new (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          job_type        TEXT NOT NULL CHECK (job_type IN ('scan', 'fetch_meta', 'build_thumbs', 'rebuild_fts')),
          status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
          total_count     INTEGER NOT NULL DEFAULT 0,
          processed_count INTEGER NOT NULL DEFAULT 0,
          error_count     INTEGER NOT NULL DEFAULT 0,
          started_at      TEXT,
          finished_at     TEXT,
          created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );
        INSERT INTO scan_jobs_new (id, job_type, status, total_count, processed_count, error_count, started_at, finished_at, created_at)
          SELECT id, job_type, status, total_count, processed_count, error_count, started_at, finished_at, created_at FROM scan_jobs;
        DROP TABLE scan_jobs;
        ALTER TABLE scan_jobs_new RENAME TO scan_jobs;
      `);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  } finally {
    if (fkWasOn) db.exec('PRAGMA foreign_keys = ON;');
  }
  return true;
}

// 번역 테이블에 lang 컬럼(언어별 행)이 없던 구버전 DB 를 새 스키마(PK: id+lang)로 옮긴다(기존 행은 lang='ko').
const LANG_TABLE_SPECS = [
  { name: 'work_title_translations', idCol: 'work_id', valueCol: 'title_ko', sourceCol: 'source_title', parent: 'works' },
  { name: 'tag_translations', idCol: 'tag_id', valueCol: 'name_ko', sourceCol: 'source_name', parent: 'tags' },
  { name: 'series_translations', idCol: 'series_id', valueCol: 'name_ko', sourceCol: 'source_name', parent: 'series' },
  { name: 'media_file_translations', idCol: 'media_file_id', valueCol: 'file_name_ko', sourceCol: 'source_file_name', parent: 'media_files' },
];

function migrateTranslationLangs(db) {
  const pending = [];
  for (const spec of LANG_TABLE_SPECS) {
    const exists = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(spec.name);
    if (!exists) continue;
    const cols = db.prepare(`PRAGMA table_info(${spec.name})`).all().map((c) => c.name);
    if (cols.includes('lang')) continue;
    pending.push(spec);
  }
  if (pending.length === 0) return false;
  const fkWasOn = db.prepare('PRAGMA foreign_keys').get().foreign_keys === 1;
  if (fkWasOn) db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const s of pending) {
        db.exec(`
          CREATE TABLE ${s.name}_new (
            ${s.idCol} INTEGER NOT NULL REFERENCES ${s.parent}(id) ON DELETE CASCADE,
            lang TEXT NOT NULL DEFAULT 'ko',
            ${s.valueCol} TEXT NOT NULL,
            ${s.sourceCol} TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
            PRIMARY KEY (${s.idCol}, lang)
          );
          INSERT INTO ${s.name}_new (${s.idCol}, lang, ${s.valueCol}, ${s.sourceCol}, updated_at)
            SELECT ${s.idCol}, 'ko', ${s.valueCol}, ${s.sourceCol}, updated_at FROM ${s.name};
          DROP TABLE ${s.name};
          ALTER TABLE ${s.name}_new RENAME TO ${s.name};
        `);
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  } finally {
    if (fkWasOn) db.exec('PRAGMA foreign_keys = ON;');
  }
  return true;
}

// schema.sql 은 IF NOT EXISTS 기반이라 반복 실행해도 멱등하다.
export function applySchema(db) {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(sql);
  configureConnection(db);
  migrateScanJobsStatus(db);
  migrateTranslationLangs(db);
}

export function initDb(dbPath) {
  const db = openDb(dbPath);
  applySchema(db);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}
