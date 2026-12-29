// 번역 대상 내보내기 (MD). 유형별로 파일이 분리된다: titles-001.md / tags-001.md / series-001.md
// 사용법:
//   node scripts/export-translations.js                 # 미번역만(제목+태그+시리즈) → data/translations/export-<시각>/
//   node scripts/export-translations.js --status        # 번역 현황
//   node scripts/export-translations.js --since-last-export   # 아직 내보내지 않은 미번역만
//   node scripts/export-translations.js --include-changed     # 미번역 + 원문이 바뀐 기존 번역
//   node scripts/export-translations.js --all --type titles   # 전체 제목 재추출
// 옵션: --out <폴더> --chunk-size <N> --db <경로> --history <폴더>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/db.js';
import {
  DEFAULT_CHUNK_SIZE,
  TRANSLATION_TYPES,
  exportTranslations,
  getTranslationStats,
} from '../src/services/translations.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELP = `사용법: node scripts/export-translations.js [옵션]
  (기본)                 미번역 항목만 내보내기 (titles / tags / series 각각 별도 파일)
  --all                  번역 여부와 관계없이 전체 내보내기
  --include-changed      미번역 + 원문이 바뀐 기존 번역도 함께 내보내기
  --since-last-export    이전에 내보낸 이력이 있는 항목은 제외 (가져오기 전 재내보내기 중복 방지)
  --type <목록>          titles,tags,series 중 선택 (쉼표 구분, 기본 전체)
  --chunk-size <N>       titles 파일당 항목 수 (기본 ${DEFAULT_CHUNK_SIZE})
  --out <폴더>           출력 폴더 (기본 data/translations/export-<시각>)
  --history <폴더>       내보내기 이력 폴더 (기본 data/translations/history)
  --db <경로>            DB 경로 (기본 DLIB_DB 또는 data/library.db)
  --lang <언어>          번역 언어: ko(기본)/zh/ja/en (해당 언어 기준으로 내보내기·현황 표시)
  --status               번역 현황만 출력하고 종료
  --help                 이 도움말`;

function parseArgs(argv) {
  const opts = {
    all: false,
    includeChanged: false,
    sinceLastExport: false,
    status: false,
    help: false,
    types: TRANSLATION_TYPES,
    chunkSize: DEFAULT_CHUNK_SIZE,
    out: null,
    history: null,
    db: null,
    lang: 'ko',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} 옵션에 값이 필요합니다.`);
      i += 1;
      return v;
    };
    if (a === '--all') opts.all = true;
    else if (a === '--include-changed') opts.includeChanged = true;
    else if (a === '--since-last-export') opts.sinceLastExport = true;
    else if (a === '--status') opts.status = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--out') opts.out = next();
    else if (a === '--history') opts.history = next();
    else if (a === '--db') opts.db = next();
    else if (a === '--lang') {
      const v = next().toLowerCase();
      if (!['ko', 'zh', 'ja', 'en'].includes(v)) throw new Error('--lang 은 ko, zh, ja, en 중 하나여야 합니다.');
      opts.lang = v;
    } else if (a === '--chunk-size') {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) throw new Error('--chunk-size 는 1 이상의 정수여야 합니다.');
      opts.chunkSize = n;
    } else if (a === '--type') {
      const parts = next()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const normalized = parts.map((p) => (p === 'title' ? 'titles' : p === 'tag' ? 'tags' : p));
      const bad = normalized.filter((p) => !TRANSLATION_TYPES.includes(p));
      if (bad.length) throw new Error(`허용되지 않은 --type 값: ${bad.join(', ')} (허용: ${TRANSLATION_TYPES.join(', ')})`);
      opts.types = [...new Set(normalized)];
    } else {
      throw new Error(`알 수 없는 옵션입니다: ${a}`);
    }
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

export function runExport(argv, { log = console.log } = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    log(HELP);
    return 0;
  }
  const dbPath = opts.db || process.env.DLIB_DB || path.join(projectRoot, 'data', 'library.db');
  const db = initDb(dbPath);
  try {
    if (opts.status) {
      const s = getTranslationStats(db, opts.lang);
      log(`[번역 현황 · lang=${opts.lang}]`);
      log(`  제목   : ${s.titles.translated.toLocaleString()} / ${s.titles.total.toLocaleString()} (미번역 ${s.titles.untranslated.toLocaleString()}, 원문 변경 ${s.titles.changed.toLocaleString()})`);
      log(`  태그   : ${s.tags.translated.toLocaleString()} / ${s.tags.total.toLocaleString()} (미번역 ${s.tags.untranslated.toLocaleString()}, 원문 변경 ${s.tags.changed.toLocaleString()})`);
      log(`  시리즈 : ${s.series.translated.toLocaleString()} / ${s.series.total.toLocaleString()} (미번역 ${s.series.untranslated.toLocaleString()}, 원문 변경 ${s.series.changed.toLocaleString()})`);
      return 0;
    }

    const translationsRoot = path.join(projectRoot, 'data', 'translations');
    const historyDir = opts.history || path.join(translationsRoot, 'history');
    const outDir = opts.out || uniqueDir(path.join(translationsRoot, `export-${stamp()}`));
    const res = exportTranslations(db, {
      outDir,
      historyDir,
      types: opts.types,
      all: opts.all,
      includeChanged: opts.includeChanged,
      sinceLastExport: opts.sinceLastExport,
      chunkSize: opts.chunkSize,
      lang: opts.lang,
    });
    const total = Object.values(res.counts).reduce((a, b) => a + b, 0);
    if (total === 0) {
      log('[내보내기] 내보낼 항목이 없습니다. (모든 대상이 번역되었거나 --since-last-export 로 제외됨)');
      return 0;
    }
    log(`[내보내기] batch=${res.batch}`);
    log(`  출력: ${res.outDir}`);
    for (const type of opts.types) {
      const files = res.manifest.files[type] || [];
      const names = files.map((f) => f.file);
      const shown = names.length > 4 ? `${names.slice(0, 3).join(', ')} … (${names.length}개)` : names.join(', ');
      log(`  ${type}: ${(res.counts[type] ?? 0).toLocaleString()}건${names.length ? ` → ${shown}` : ''}`);
    }
    log(`  내보내기 이력: ${historyDir}`);
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runExport(process.argv.slice(2));
  } catch (err) {
    console.error(`[오류] ${err.message}`);
    process.exitCode = 1;
  }
}
