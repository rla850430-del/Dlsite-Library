// DB 초기화: schema.sql 을 적용하고 버전/테이블 수를 확인한다.
// 사용법: node scripts/init-db.js [dbPath]   (기본값: DLIB_DB 또는 data/library.db)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/db.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.argv[2] || process.env.DLIB_DB || path.resolve(projectRoot, 'data', 'library.db');

const db = initDb(dbPath);
const version = db.prepare('SELECT sqlite_version() AS v').get().v;
const journal = db.prepare('PRAGMA journal_mode').get().journal_mode;
const tables = db
  .prepare(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'works_fts_%'
      ORDER BY name`,
  )
  .all()
  .map((r) => r.name);
console.log(`db: ${dbPath}`);
console.log(`sqlite_version: ${version}`);
console.log(`journal_mode: ${journal}`);
console.log(`user tables (${tables.length}): ${tables.join(', ')}`);
db.close();
