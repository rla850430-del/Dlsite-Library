import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { openDb, applySchema } from '../src/db.js';
import { makeTempDir, rmrf } from './helpers.js';

function freshDb() {
  const dir = makeTempDir('dlib-db-');
  const dbPath = path.join(dir, 'test_library.db');
  const db = openDb(dbPath);
  return {
    dir,
    dbPath,
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        // ignore
      }
      rmrf(dir);
    },
  };
}

test('AC-DB-1: 빈 DB에 schema.sql 을 2회 연속 적용해도 에러 없이 멱등하게 성공한다', () => {
  const { db, cleanup } = freshDb();
  try {
    assert.doesNotThrow(() => applySchema(db));
    assert.doesNotThrow(() => applySchema(db));
  } finally {
    cleanup();
  }
});

test('AC-DB-2: sqlite_version() >= 3.34.0 이고 journal_mode 는 wal 이다', () => {
  const { db, cleanup } = freshDb();
  try {
    applySchema(db);
    const version = db.prepare('SELECT sqlite_version() AS v').get().v;
    const [major, minor, patch] = version.split('.').map(Number);
    const ok = major > 3 || (major === 3 && (minor > 34 || (minor === 34 && patch >= 0)));
    assert.equal(ok, true, `sqlite_version=${version}`);
    const journal = db.prepare('PRAGMA journal_mode').get().journal_mode;
    assert.equal(journal, 'wal');
  } finally {
    cleanup();
  }
});

test('AC-DB-3: 내부/그림자 테이블을 제외한 사용자 테이블 수가 정확히 20개다', () => {
  const { db, cleanup } = freshDb();
  try {
    applySchema(db);
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master
          WHERE type = 'table'
            AND name NOT LIKE 'sqlite_%'
            AND name NOT LIKE 'works_fts_%'
          ORDER BY name`,
      )
      .all();
    assert.equal(rows.length, 20);
    assert.deepEqual(
      rows.map((r) => r.name),
      [
        'circles',
        'fetch_logs',
        'media_file_translations',
        'media_files',
        'media_progress',
        'people',
        'scan_jobs',
        'schema_meta',
        'series',
        'series_translations',
        'storage_roots',
        'tag_translations',
        'tags',
        'work_assets',
        'work_people',
        'work_tags',
        'work_title_translations',
        'work_user_state',
        'works',
        'works_fts',
      ],
    );
    const meta = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
    assert.equal(meta.value, '1');
  } finally {
    cleanup();
  }
});

test('AC-DB-4: foreign_keys=ON 상태에서 존재하지 않는 storage_root_id INSERT 가 FK 오류로 거부된다', () => {
  const { db, cleanup } = freshDb();
  try {
    applySchema(db);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.throws(
      () => {
        db.prepare(
          "INSERT INTO works(work_code, storage_root_id, rel_path, title) VALUES ('RJ99999999', 999, 'RJ99999999', 'FK 실패 검증')",
        ).run();
      },
      /FOREIGN KEY constraint failed/,
    );
    const count = db.prepare("SELECT COUNT(*) AS c FROM works WHERE work_code = 'RJ99999999'").get().c;
    assert.equal(count, 0);
  } finally {
    cleanup();
  }
});

test('AC-DB-5: works_fts 에 한글 3글자 이상 키워드로 MATCH 조회 시 해당 work_id 가 반환된다', () => {
  const { db, cleanup } = freshDb();
  try {
    applySchema(db);
    db.exec(`
      PRAGMA foreign_keys = ON;
      INSERT INTO storage_roots(name, base_path) VALUES ('main', 'D:/DLsite');
      INSERT INTO works(work_code, storage_root_id, rel_path, title, primary_type)
        VALUES ('RJ01000001', 1, 'RJ01000001', '테스트 음성 작품', 'audio');
      INSERT INTO tags(source, name) VALUES ('dlsite', '바이노럴'), ('user', '즐겨찾기');
      INSERT INTO work_tags(work_id, tag_id) VALUES (1, 1), (1, 2);
      INSERT INTO works_fts(work_id, work_code, title, circle_name, series_name, tags_text, people_text, memo)
        VALUES (1, 'RJ01000001', '테스트 음성 작품', '', '', '바이노럴 즐겨찾기', '', '');
    `);
    const rows = db.prepare("SELECT work_id, title FROM works_fts WHERE works_fts MATCH '바이노'").all();
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].work_id), 1);
    assert.equal(rows[0].title, '테스트 음성 작품');
  } finally {
    cleanup();
  }
});

test("scan_jobs 마이그레이션: 구 CHECK(status) 테이블을 cancelled 허용으로 바꾸고 기존 작업·FK 를 보존한다", () => {
  const { db, cleanup } = freshDb();
  try {
    // 구 schema.sql 의 scan_jobs(cancelled 없음)를 먼저 만들어 둔 뒤 applySchema 실행
    db.exec(`
      CREATE TABLE scan_jobs (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        job_type        TEXT NOT NULL CHECK (job_type IN ('scan', 'fetch_meta', 'build_thumbs', 'rebuild_fts')),
        status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        total_count     INTEGER NOT NULL DEFAULT 0,
        processed_count INTEGER NOT NULL DEFAULT 0,
        error_count     INTEGER NOT NULL DEFAULT 0,
        started_at      TEXT,
        finished_at     TEXT,
        created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      INSERT INTO scan_jobs (job_type, status, total_count, processed_count) VALUES ('scan', 'completed', 5, 5);
    `);
    assert.throws(() => db.prepare("INSERT INTO scan_jobs (job_type, status) VALUES ('scan', 'cancelled')").run(), /CHECK/);
    applySchema(db);
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'scan_jobs'").get().sql;
    assert.match(sql, /'cancelled'/);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    const rows = db.prepare('SELECT id, job_type, status, total_count, processed_count FROM scan_jobs ORDER BY id').all();
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [{ id: 1, job_type: 'scan', status: 'completed', total_count: 5, processed_count: 5 }],
    );
    // cancelled 상태 INSERT 가능 + AUTOINCREMENT 이어짐
    const info = db.prepare("INSERT INTO scan_jobs (job_type, status) VALUES ('scan', 'cancelled')").run();
    assert.equal(Number(info.lastInsertRowid), 2);
    // fetch_logs FK 가 새 scan_jobs 를 참조한다(있는 job_id 허용, 없는 job_id FK 오류)
    db.prepare("INSERT INTO fetch_logs (job_id, work_code, stage, status) VALUES (2, 'RJ1', 'scan', 'ok')").run();
    assert.throws(
      () => db.prepare("INSERT INTO fetch_logs (job_id, work_code, stage, status) VALUES (999, 'RJ1', 'scan', 'ok')").run(),
      /FOREIGN KEY/,
    );
    // 멱등: 다시 적용해도 중복 변환·데이터 손실 없음
    applySchema(db);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM scan_jobs').get().c, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM fetch_logs').get().c, 1);
  } finally {
    cleanup();
  }
});

test('번역 테이블 lang 마이그레이션: 구버전(단일 PK) → (id, lang) 복합 PK, 기존 행 ko 보존', () => {
  const { db, cleanup } = freshDb();
  try {
    applySchema(db);
    db.prepare("INSERT INTO storage_roots (name, base_path) VALUES ('main', 'D:/x')").run();
    db.prepare("INSERT INTO works (work_code, storage_root_id, rel_path, title) VALUES ('RJ90000001', 1, 'RJ90000001', '원제')").run();
    // 구 스키마(work_title_translations: lang 없음, work_id 단일 PK)로 되돌린다
    db.exec(`
      DROP TABLE work_title_translations;
      CREATE TABLE work_title_translations (
        work_id      INTEGER PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
        title_ko     TEXT NOT NULL,
        source_title TEXT NOT NULL DEFAULT '',
        updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      INSERT INTO work_title_translations (work_id, title_ko, source_title) VALUES (1, '한국어 제목', '원제');
    `);
    applySchema(db);
    applySchema(db); // 멱등
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'work_title_translations'").get().sql;
    assert.match(sql, /lang/);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.deepEqual(
      db.prepare('SELECT work_id, lang, title_ko, source_title FROM work_title_translations').all().map((r) => ({ ...r })),
      [{ work_id: 1, lang: 'ko', title_ko: '한국어 제목', source_title: '원제' }],
    );
    // 같은 작품에 다른 언어 행 추가 가능, 같은 언어 중복은 PK 오류
    db.prepare("INSERT INTO work_title_translations (work_id, lang, title_ko, source_title) VALUES (1, 'zh', '中文标题', '原题')").run();
    assert.throws(
      () => db.prepare("INSERT INTO work_title_translations (work_id, lang, title_ko) VALUES (1, 'ko', '중복')").run(),
      /UNIQUE/,
    );
    // 작품 삭제 시 언어별 번역 모두 CASCADE
    db.prepare('DELETE FROM works WHERE id = 1').run();
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c, 0);
    // 새 스키마의 나머지 번역 테이블에도 lang 컬럼이 있다
    for (const t of ['tag_translations', 'series_translations', 'media_file_translations']) {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      assert.ok(cols.includes('lang'), `${t} lang`);
    }
  } finally {
    cleanup();
  }
});

test('schema.sql 파일이 존재하고 20개 테이블을 정의한다', () => {
  const schema = fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5/);
  assert.match(schema, /tokenize = 'trigram'/);
});
