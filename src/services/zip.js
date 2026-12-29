// 의존성 없는 최소 ZIP 생성기 (STORE, 무압축) — 번역 목록 일괄 다운로드용.
// UTF-8 파일명 플래그(0x0800)를 사용하며, 수 MB 이하 텍스트 파일 묶음에 적합하다.
// 읽기는 번역 파일 업로드용으로 STORE(0) + DEFLATE(8) 만 지원한다(암호화·ZIP64·분할 ZIP 불허).
import { inflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
}

// entries: [{ name: string, data: Buffer|string }]
export function buildZipStore(entries, { date = new Date() } = {}) {
  const { dosTime, dosDate } = dosDateTime(date);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const name = Buffer.from(String(entry.name), 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename
    local.writeUInt16LE(0, 8); // method: store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export class ZipReadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipReadError';
    this.code = code;
  }
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

// entries: [{ name, data }] — 디렉터리 항목은 제외하고, 손상/미지원/용량 초과는 ZipReadError 로 중단한다.
export function readZipEntries(
  buffer,
  { maxEntries = 500, maxEntryBytes = 8 * 1024 * 1024, maxTotalBytes = 64 * 1024 * 1024 } = {},
) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new ZipReadError('INVALID_ZIP', 'ZIP 파일 형식을 인식하지 못했습니다.');

  // EOCD 는 파일 끝(주석 최대 65535바이트)에서 찾는다.
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipReadError('INVALID_ZIP', 'ZIP 파일 형식을 인식하지 못했습니다.');

  const diskNo = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const countDisk = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ZipReadError('UNSUPPORTED_ZIP', 'ZIP64 형식은 지원하지 않습니다.');
  }
  if (diskNo !== 0 || cdDisk !== 0 || countDisk !== count) {
    throw new ZipReadError('UNSUPPORTED_ZIP', '분할 ZIP 파일은 지원하지 않습니다.');
  }
  if (cdOffset + cdSize > eocd) throw new ZipReadError('INVALID_ZIP', 'ZIP 중앙 디렉터리가 손상되었습니다.');
  if (count > maxEntries) throw new ZipReadError('ZIP_LIMIT', `ZIP 항목이 너무 많습니다. (최대 ${maxEntries}개)`);

  const entries = [];
  let total = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > cdOffset + cdSize || buf.readUInt32LE(p) !== CENTRAL_SIG) {
      throw new ZipReadError('INVALID_ZIP', 'ZIP 중앙 디렉터리가 손상되었습니다.');
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cdOffset + cdSize) throw new ZipReadError('INVALID_ZIP', 'ZIP 중앙 디렉터리가 손상되었습니다.');
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p = next;

    if (name.endsWith('/')) continue; // 디렉터리 항목
    if (flags & 0x0001) throw new ZipReadError('UNSUPPORTED_ZIP', `암호화된 ZIP 항목은 지원하지 않습니다: ${name}`);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new ZipReadError('UNSUPPORTED_ZIP', 'ZIP64 형식은 지원하지 않습니다.');
    }
    if (uncompSize > maxEntryBytes) {
      throw new ZipReadError('ZIP_LIMIT', `ZIP 항목이 너무 큽니다: ${name}`);
    }
    if (total + uncompSize > maxTotalBytes) {
      throw new ZipReadError('ZIP_LIMIT', 'ZIP 압축을 푼 전체 용량이 너무 큽니다.');
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
      throw new ZipReadError('INVALID_ZIP', `ZIP 항목 헤더가 손상되었습니다: ${name}`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) {
      throw new ZipReadError('INVALID_ZIP', `ZIP 항목 데이터가 손상되었습니다: ${name}`);
    }
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = Buffer.from(comp);
    } else if (method === 8) {
      try {
        data = inflateRawSync(comp, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than/.test(String(err.message)))) {
          throw new ZipReadError('ZIP_LIMIT', `ZIP 항목이 너무 큽니다: ${name}`);
        }
        throw new ZipReadError('INVALID_ZIP', `ZIP 항목 압축을 풀지 못했습니다: ${name}`);
      }
    } else {
      throw new ZipReadError('UNSUPPORTED_ZIP', `지원하지 않는 ZIP 압축 방식입니다: ${name}`);
    }
    if (data.length !== uncompSize) {
      throw new ZipReadError('INVALID_ZIP', `ZIP 항목 크기가 일치하지 않습니다: ${name}`);
    }
    if (crc32(data) !== crc) throw new ZipReadError('INVALID_ZIP', `ZIP 항목 CRC 가 일치하지 않습니다: ${name}`);
    total += data.length;
    if (total > maxTotalBytes) throw new ZipReadError('ZIP_LIMIT', 'ZIP 압축을 푼 전체 용량이 너무 큽니다.');
    entries.push({ name, data });
  }
  return entries;
}
