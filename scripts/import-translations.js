// 번역 결과 가져오기 (MD 파일 또는 폴더). 기본은 미리보기(dry-run), 실제 반영은 --apply.
// 사용법:
//   node scripts/import-translations.js data/translations/export-...            # 미리보기
//   node scripts/import-translations.js data/translations/export-... --apply    # 반영
//   node scripts/import-translations.js <파일.md> --apply --overwrite           # 기존 번역 덮어쓰기(재번역)
// 옵션: --overwrite  --backup-db  --no-backup  --db <경로>  --backup-root <폴더>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/db.js';
import {
  TRANSLATION_TYPES,
  applyTranslationImport,
  collectImportFiles,
  planTranslationImport,
} from '../src/services/translations.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELP = `사용법: node scripts/import-translations.js <파일 또는 폴더>... [옵션]
  (기본)              미리보기(dry-run) — DB 변경 없음
  --apply             실제로 DB 에 반영 (백업 후 트랜잭션 적용 + 검색 색인 갱신)
  --overwrite         기존 번역과 다른 값이면 덮어쓰기 (미지정 시 건너뛰고 보고)
  --backup-db         적용 전 전체 DB 스냅샷도 backup 폴더에 생성 (VACUUM INTO)
  --no-backup         적용 전 기존 번역 행 백업(JSON) 생략
  --db <경로>         DB 경로 (기본 DLIB_DB 또는 data/library.db)
  --backup-root <폴더>  백업 위치 (기본 backup/)
  --lang <언어>       번역 언어: ko(기본)/zh/ja/en (해당 언어의 번역으로 적용)
  --help              이 도움말`;

function parseArgs(argv) {
  const opts = {
    apply: false,
    overwrite: false,
    backupDb: false,
    backup: true,
    db: null,
    backupRoot: null,
    lang: 'ko',
    inputs: [],
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} 옵션에 값이 필요합니다.`);
      i += 1;
      return v;
    };
    if (a === '--apply') opts.apply = true;
    else if (a === '--overwrite') opts.overwrite = true;
    else if (a === '--backup-db') opts.backupDb = true;
    else if (a === '--no-backup') opts.backup = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--db') opts.db = next();
    else if (a === '--backup-root') opts.backupRoot = next();
    else if (a === '--lang') {
      const v = next().toLowerCase();
      if (!['ko', 'zh', 'ja', 'en'].includes(v)) throw new Error('--lang 은 ko, zh, ja, en 중 하나여야 합니다.');
      opts.lang = v;
    } else if (a.startsWith('--')) throw new Error(`알 수 없는 옵션입니다: ${a}`);
    else opts.inputs.push(a);
  }
  return opts;
}

function stamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function uniqueDir(base) {
  if (!fs.existsSync(base)) return base;
  for (let i = 2; ; i += 1) {
    const candidate = `${base}-${i}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
}

export function runImport(argv, { log = console.log, now = new Date() } = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    log(HELP);
    return 0;
  }
  if (opts.inputs.length === 0) {
    log(HELP);
    return 1;
  }
  const dbPath = opts.db || process.env.DLIB_DB || path.join(projectRoot, 'data', 'library.db');
  const db = initDb(dbPath);
  try {
    const files = collectImportFiles(opts.inputs);
    if (files.length === 0) {
      log('[가져오기] 처리할 .md 파일이 없습니다.');
      return 1;
    }
    const plan = planTranslationImport(db, files, { overwrite: opts.overwrite, lang: opts.lang });
    log(`[가져오기] ${opts.apply ? '적용' : '미리보기(dry-run) — 실제 반영하려면 --apply'} · 파일 ${files.length}개 · lang=${opts.lang}`);
    for (const f of plan.files) {
      const rel = path.basename(f.file);
      log(`  파일 ${rel}: ${f.error ? f.error : `${f.type ?? '-'} ${f.entries}항목`}`);
    }
    const t = plan.totals;
    log(
      `  합계: 항목 ${t.entries.toLocaleString()} · 신규 ${t.new.toLocaleString()} · 갱신 ${t.update.toLocaleString()} · 변경없음 ${t.unchanged.toLocaleString()} · 건너뜀 ${t.skipped.toLocaleString()}`,
    );
    for (const type of TRANSLATION_TYPES) {
      const c = plan.byType[type];
      if (c.entries === 0 && c.skipped === 0) continue;
      log(`  - ${type}: 신규 ${c.new} · 갱신 ${c.update} · 변경없음 ${c.unchanged} · 건너뜀 ${c.skipped}`);
    }
    if (plan.skipped.length > 0) {
      const byReason = new Map();
      for (const s of plan.skipped) byReason.set(s.reason, (byReason.get(s.reason) || 0) + 1);
      log(`  건너뜀 사유: ${[...byReason.entries()].map(([r, n]) => `${r} ${n}`).join(', ')}`);
      for (const s of plan.skipped.slice(0, 20)) {
        log(`    · ${s.type ?? '-'} #${s.id ?? '-'} ${s.reason}${s.detail ? ` (${s.detail})` : ''} [${path.basename(s.file)}]`);
      }
      if (plan.skipped.length > 20) log(`    … 외 ${plan.skipped.length - 20}건`);
    }

    if (!opts.apply) {
      const actionable = plan.actions.filter((a) => a.action === 'new' || a.action === 'update').length;
      log(`[미리보기] 반영 예정 ${actionable.toLocaleString()}건. 실제로 반영하려면 --apply 를 붙여 다시 실행하세요.`);
      return 0;
    }

    const backupRoot = opts.backupRoot || path.join(projectRoot, 'backup');
    const backupDir = opts.backup ? uniqueDir(path.join(backupRoot, `pre-title-import-${stamp(now)}`)) : null;
    const dbBackupPath = opts.backupDb ? path.join(backupDir || uniqueDir(path.join(backupRoot, `pre-title-import-${stamp(now)}`)), 'library.db') : null;
    const res = applyTranslationImport(db, plan, { backupDir, backupDbPath: dbBackupPath, now });
    log(`  적용: ${res.applied.toLocaleString()}건 · 검색 색인 갱신 ${res.ftsRebuilt.toLocaleString()}작품`);
    if (res.backupFile) log(`  기존 번역 백업: ${res.backupFile}`);
    if (res.dbBackupFile) log(`  DB 스냅샷: ${res.dbBackupFile}`);
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runImport(process.argv.slice(2));
  } catch (err) {
    console.error(`[오류] ${err.message}`);
    process.exitCode = 1;
  }
}
