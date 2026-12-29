// 기존에 메타만 수집된 작품(raw_meta_json 보유)의 이미지 자산을 일괄 캐시한다.
// 사용: node scripts/backfill-assets.js [--db path] [--assets-dir path] [--interval ms] [--max-samples n] [--force] [--limit n] [--work-code CODE]

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { downloadAssetsForWork, resetAssetStateForTests } from '../src/services/assets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    dbPath: process.env.DLIB_DB || path.resolve(projectRoot, 'data', 'library.db'),
    assetsDir: process.env.DLIB_ASSETS_DIR || path.resolve(projectRoot, 'data', 'assets'),
    interval: Number(process.env.DLIB_ASSET_INTERVAL_MS || 300),
    maxSamples: Number(process.env.DLIB_ASSET_MAX_SAMPLES || 5),
    force: false,
    limit: null,
    workCode: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--db') args.dbPath = argv[++i];
    else if (a === '--assets-dir') args.assetsDir = argv[++i];
    else if (a === '--interval') args.interval = Number(argv[++i]);
    else if (a === '--max-samples') args.maxSamples = Number(argv[++i]);
    else if (a === '--force') args.force = true;
    else if (a === '--limit') args.limit = Number(argv[++i]);
    else if (a === '--work-code') args.workCode = argv[++i];
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  return args;
}

function parseProductData(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  let data = Array.isArray(parsed) ? parsed[0] : parsed;
  if (data && typeof data === 'object' && !data.work_name && data.work && typeof data.work === 'object') {
    data = data.work;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data;
}

const args = parseArgs(process.argv.slice(2));
const db = openDb(args.dbPath);
resetAssetStateForTests();

let sql = "SELECT id, work_code, raw_meta_json FROM works WHERE meta_status = 'ok' AND raw_meta_json IS NOT NULL";
const params = [];
if (!args.force) {
  sql += ' AND NOT EXISTS (SELECT 1 FROM work_assets wa WHERE wa.work_id = works.id)';
}
if (args.workCode) {
  sql += ' AND work_code = ?';
  params.push(args.workCode.toUpperCase());
}
sql += ' ORDER BY id';
if (Number.isInteger(args.limit) && args.limit > 0) {
  sql += ' LIMIT ?';
  params.push(args.limit);
}

const works = db.prepare(sql).all(...params);
console.log(`[backfill-assets] 대상 ${works.length}건, assetsDir=${path.resolve(args.assetsDir)}, interval=${args.interval}ms, maxSamples=${args.maxSamples}`);

let totalDownloaded = 0;
let totalFailed = 0;
let skipped = 0;
let processed = 0;
const started = Date.now();

for (const w of works) {
  const data = parseProductData(w.raw_meta_json);
  processed += 1;
  if (!data) {
    skipped += 1;
    continue;
  }
  const r = await downloadAssetsForWork(db, w, data, {
    assetsDir: args.assetsDir,
    maxSamples: args.maxSamples,
    intervalMs: args.interval,
  });
  totalDownloaded += r.downloaded || 0;
  totalFailed += r.failed || 0;
  if (r.skipped) skipped += 1;
  if (processed % 10 === 0 || processed === works.length) {
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[backfill-assets] ${processed}/${works.length} downloaded=${totalDownloaded} failed=${totalFailed} skipped=${skipped} (${elapsed}s)`);
  }
}

console.log(`[backfill-assets] 완료: processed=${processed} downloaded=${totalDownloaded} failed=${totalFailed} skipped=${skipped}`);
db.close();
