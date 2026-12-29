// storage_roots 의 루트 경로를 상위 폴더로 이전한다. (예: Z:\동인음성\A-Z\W\Whisp → Z:\동인음성)
// 새 base_path 가 기존 base_path 의 상위 경로이면 기존 works/media_files.rel_path 앞에 상대 prefix 를 붙인다.
// 사용: node scripts/migrate-root.js --root-id 1 --new-base "Z:\동인음성" [--name dongin] [--db path] [--dry-run]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from '../src/db.js';
import { isInside } from '../src/services/files.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    dbPath: process.env.DLIB_DB || path.resolve(projectRoot, 'data', 'library.db'),
    rootId: null,
    newBase: null,
    name: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--db') args.dbPath = argv[++i];
    else if (a === '--root-id') args.rootId = Number(argv[++i]);
    else if (a === '--new-base') args.newBase = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  if (!Number.isInteger(args.rootId) || args.rootId < 1) throw new Error('--root-id 가 필요합니다.');
  if (!args.newBase) throw new Error('--new-base 가 필요합니다.');
  return args;
}

const args = parseArgs(process.argv.slice(2));
const newBase = path.resolve(args.newBase);
if (!args.dryRun && !fs.existsSync(newBase)) {
  console.error(`새 base_path 가 존재하지 않습니다: ${newBase}`);
  process.exit(1);
}
const newBaseReal = args.dryRun ? newBase : fs.realpathSync.native(newBase);

const db = openDb(args.dbPath);
const root = db.prepare('SELECT * FROM storage_roots WHERE id = ?').get(args.rootId);
if (!root) {
  console.error(`storage_root #${args.rootId} 를 찾을 수 없습니다.`);
  process.exit(1);
}
const oldBase = path.resolve(root.base_path);
if (!isInside(newBase, oldBase)) {
  console.error(`새 base(${newBase})가 기존 base(${oldBase})의 상위 경로가 아닙니다. rel_path 를 안전하게 변환할 수 없습니다.`);
  process.exit(1);
}
const oldRel = path.relative(newBase, oldBase);
const prefix = oldRel ? oldRel.split(path.sep).join('/') : '';
console.log(`root #${root.id} "${root.name}": ${oldBase} → ${newBase} (prefix="${prefix}")`);

// UNIQUE(base_path) 충돌 확인
const clash = db.prepare('SELECT id, name FROM storage_roots WHERE base_path = ? AND id != ?').get(newBase, root.id);
if (clash) {
  console.error(`base_path 가 이미 storage_root #${clash.id}(${clash.name})에 사용 중입니다.`);
  process.exit(1);
}

const works = db.prepare('SELECT id, rel_path FROM works WHERE storage_root_id = ?').all(root.id);
const files = db.prepare('SELECT id, rel_path FROM media_files WHERE storage_root_id = ?').all(root.id);
console.log(`대상: works ${works.length}건, media_files ${files.length}건`);

if (args.dryRun) {
  console.log('예시:', works.slice(0, 3).map((w) => `${w.rel_path} → ${prefix ? `${prefix}/${w.rel_path}` : w.rel_path}`));
  db.close();
  process.exit(0);
}

tx(db, () => {
  const updWork = db.prepare('UPDATE works SET rel_path = ? WHERE id = ?');
  for (const w of works) updWork.run(prefix ? `${prefix}/${w.rel_path}` : w.rel_path, w.id);
  const updFile = db.prepare('UPDATE media_files SET rel_path = ? WHERE id = ?');
  for (const f of files) updFile.run(prefix ? `${prefix}/${f.rel_path}` : f.rel_path, f.id);
  if (args.name) db.prepare('UPDATE storage_roots SET base_path = ?, name = ? WHERE id = ?').run(newBaseReal, args.name, root.id);
  else db.prepare('UPDATE storage_roots SET base_path = ? WHERE id = ?').run(newBaseReal, root.id);
});
console.log('완료. 새 root:', db.prepare('SELECT id, name, base_path, is_active FROM storage_roots WHERE id = ?').get(root.id));
db.close();
