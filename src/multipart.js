// 의존성 없는 최소 multipart/form-data 파서 — 번역 파일(MD/ZIP) 업로드 전용.
// 본문 전체를 메모리 버퍼로 받은 뒤 경계(boundary)로 파트를 분리한다.
// 파일 파트는 Buffer 로 files 에, 일반 필드는 UTF-8 문자열로 fields 에 담는다.
import { validationError } from './errors.js';

export function getMultipartBoundary(contentType) {
  if (typeof contentType !== 'string') return null;
  const m = /^multipart\/form-data\s*;(.*)$/i.exec(contentType.trim());
  if (!m) return null;
  const bm = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(m[1]);
  const boundary = bm ? (bm[1] ?? bm[2]) : null;
  if (!boundary || boundary.length > 200 || /[\r\n]/.test(boundary)) return null;
  return boundary;
}

function decodeFilename(raw) {
  // RFC 5987 filename*=UTF-8''... 우선, 없으면 일반 filename 값(브라우저는 UTF-8 바이트를 그대로 보낸다)
  const ext = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(raw);
  if (ext) {
    try {
      return decodeURIComponent(ext[2].trim().replace(/^"|"$/g, ''));
    } catch {
      // fall through
    }
  }
  const plain = /(?:^|;)\s*filename="([^"]*)"/i.exec(raw) || /(?:^|;)\s*filename=([^;]+)/i.exec(raw);
  return plain ? plain[1].trim() : null;
}

// boundary: getMultipartBoundary() 결과. 반환: { fields: {name: string}, files: [{ field, filename, contentType, data }] }
export function parseMultipart(buffer, boundary) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  const fields = {};
  const files = [];

  let pos = buf.indexOf(delimiter);
  if (pos < 0) throw validationError('멀티파트 본문 형식이 올바르지 않습니다.');
  let closed = false;
  while (pos >= 0) {
    let start = pos + delimiter.length;
    if (buf[start] === 0x2d && buf[start + 1] === 0x2d) {
      closed = true;
      break;
    }
    if (buf[start] !== 0x0d || buf[start + 1] !== 0x0a) {
      throw validationError('멀티파트 본문 형식이 올바르지 않습니다.');
    }
    start += 2;
    const next = buf.indexOf(delimiter, start);
    if (next < 0) throw validationError('멀티파트 본문이 끝나지 않았습니다.');
    let end = next;
    if (end >= start + 2 && buf[end - 2] === 0x0d && buf[end - 1] === 0x0a) end -= 2;
    const part = buf.subarray(start, Math.max(start, end));
    const hEnd = part.indexOf(headerSep);
    if (hEnd < 0) throw validationError('멀티파트 파트 헤더가 올바르지 않습니다.');
    const headerText = part.subarray(0, hEnd).toString('utf8');
    const data = part.subarray(hEnd + headerSep.length);
    const headers = {};
    for (const line of headerText.split('\r\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    const disposition = headers['content-disposition'] || '';
    if (!/^form-data\b/i.test(disposition)) {
      throw validationError('멀티파트 Content-Disposition 이 올바르지 않습니다.');
    }
    const nameMatch = /(?:^|;)\s*name="([^"]*)"/i.exec(disposition) || /(?:^|;)\s*name=([^;]+)/i.exec(disposition);
    if (!nameMatch) throw validationError('멀티파트 파트 이름이 없습니다.');
    const field = nameMatch[1].trim();
    if (/(?:^|;)\s*filename\*?=/i.test(disposition)) {
      const filename = decodeFilename(disposition);
      if (filename === null) throw validationError('멀티파트 파일 이름이 올바르지 않습니다.');
      files.push({ field, filename, contentType: headers['content-type'] || '', data: Buffer.from(data) });
    } else if (!(field in fields)) {
      fields[field] = data.toString('utf8');
    }
    pos = next;
  }
  if (!closed) throw validationError('멀티파트 본문이 끝나지 않았습니다.');
  return { fields, files };
}
