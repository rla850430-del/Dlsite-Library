// 저장소 루트 등록/수정
// 사용법: node scripts/add-root.js <name> <base_path> [--db <dbPath>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/db.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let dbPath = process.env.DLIB_DB || path.resolve(projectRoot, 'data', 'library.db');
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') {
    dbPath = args[i + 1];
    i += 1;
  } else {
    positional.push(args[i]);
  }
}
const [name, rawPath] = positional;
if (!name || !rawPath) {
  console.error('사용법: node scripts/add-root.js <name> <base_path> [--db <dbPath>]');
  process.exit(1);
}
const basePath = path.resolve(rawPath);
if (!fs.existsSync(basePath) || !fs.statSync(basePath).isDirectory()) {
  console.error(`디렉터리가 존재하지 않습니다: ${basePath}`);
  process.exit(1);
}

const db = initDb(dbPath);
const existing = db.prepare('SELECT id FROM storage_roots WHERE name = ?').get(name);
if (existing) {
  db.prepare('UPDATE storage_roots SET base_path = ?, is_active = 1 WHERE id = ?').run(basePath, existing.id);
  console.log(`updated storage_root #${existing.id} name=${name} base_path=${basePath}`);
} else {
  try {
    const info = db.prepare('INSERT INTO storage_roots (name, base_path) VALUES (?, ?)').run(name, basePath);
    console.log(`inserted storage_root #${Number(info.lastInsertRowid)} name=${name} base_path=${basePath}`);
  } catch (err) {
    console.error(`등록 실패: ${err.message}`);
    process.exit(1);
  }
}
db.close();
