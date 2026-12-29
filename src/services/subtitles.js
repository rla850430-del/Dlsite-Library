// 자막 인코딩 자동 감지 + WebVTT 변환 (UTF-8 / UTF-16 BOM / Shift_JIS / EUC-KR(CP949) 등)

function scoreDecoded(text) {
  let score = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0xfffd) score -= 20;
    else if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) score -= 10;
    else if (c === 0x7f) score -= 5;
    else if (c >= 0x3040 && c <= 0x30ff) score += 3; // 히라가나/가타카나
    else if (c >= 0xac00 && c <= 0xd7a3) score += 2; // 한글 음절
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) score += 1; // 한자
    else if ((c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef)) score += 0.5; // CJK 문장부호/전각
    else if (c >= 0x20 && c < 0x7f) score += 0.5;
  }
  return score;
}

function looksLikeUtf16(buf, littleEndian) {
  const sample = Math.min(buf.length - (buf.length % 2), 4096);
  if (sample < 4) return false;
  let zeroAtExpected = 0;
  let pairs = 0;
  for (let i = 0; i + 1 < sample; i += 2) {
    pairs += 1;
    const zeroByte = littleEndian ? buf[i + 1] : buf[i];
    if (zeroByte === 0) zeroAtExpected += 1;
  }
  return pairs > 0 && zeroAtExpected / pairs > 0.3;
}

export function decodeSubtitleBuffer(buf) {
  if (!buf || buf.length === 0) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  if (looksLikeUtf16(buf, true)) {
    return new TextDecoder('utf-16le').decode(buf);
  }
  if (looksLikeUtf16(buf, false)) {
    return new TextDecoder('utf-16be').decode(buf);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // UTF-8 아님 → 후보 인코딩 점수 비교 (동점 시 Shift_JIS 우선)
  }
  const candidates = ['shift_jis', 'euc-kr', 'gbk', 'big5', 'windows-1252'];
  let best = null;
  let bestScore = -Infinity;
  for (const enc of candidates) {
    let text;
    try {
      text = new TextDecoder(enc).decode(buf);
    } catch {
      continue;
    }
    const score = scoreDecoded(text) / Math.max(1, text.length);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  }
  return best ?? new TextDecoder('utf-8').decode(buf);
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

export function formatVttTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const milli = total % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
}

function escapeCueText(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseSrtTime(str) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(str.trim());
  if (!m) return null;
  const h = Number(m[1] || 0);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  return ((h * 60 + min) * 60 + sec) * 1000 + ms;
}

const SRT_TIME_RE = /^\s*(\d{1,3}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}:\d{2}[,.]\d{1,3})/;

export function parseSrt(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    const m = SRT_TIME_RE.exec(lines[i]);
    if (!m) {
      i += 1;
      continue;
    }
    const start = parseSrtTime(m[1]);
    const end = parseSrtTime(m[2]);
    i += 1;
    const textLines = [];
    while (i < lines.length && lines[i].trim() !== '' && !SRT_TIME_RE.test(lines[i])) {
      if (/^\d+$/.test(lines[i].trim()) && i + 1 < lines.length && SRT_TIME_RE.test(lines[i + 1])) break;
      textLines.push(lines[i]);
      i += 1;
    }
    if (start !== null && end !== null) {
      cues.push({ start, end, text: textLines.join('\n') });
    }
  }
  return cues;
}

const ASS_TIME_RE = /^(\d+):(\d{2}):(\d{2})[.:](\d{2})$/;

function parseAssTime(str) {
  const m = ASS_TIME_RE.exec(str.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const cs = Number(m[4]) * 10;
  return ((h * 60 + min) * 60 + sec) * 1000 + cs;
}

function cleanAssText(raw) {
  return raw
    .replace(/\{[^}]*\}/g, '') // {\pos(...)} 등 오버라이드 태그 제거
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/\\/g, '');
}

export function parseAss(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  let inEvents = false;
  let fields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      inEvents = line.toLowerCase() === '[events]';
      continue;
    }
    if (!inEvents) continue;
    if (/^Format:/i.test(line)) {
      fields = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((s) => s.trim());
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;
    const rest = line.slice(line.indexOf(':') + 1).trimStart();
    const parts = [];
    let remaining = rest;
    for (let idx = 0; idx < fields.length - 1; idx += 1) {
      const comma = remaining.indexOf(',');
      if (comma === -1) break;
      parts.push(remaining.slice(0, comma));
      remaining = remaining.slice(comma + 1);
    }
    parts.push(remaining);
    const get = (name) => {
      const i = fields.findIndex((f) => f.toLowerCase() === name.toLowerCase());
      return i >= 0 ? parts[i] : undefined;
    };
    const start = parseAssTime(get('Start') ?? '');
    const end = parseAssTime(get('End') ?? '');
    const textRaw = get('Text') ?? '';
    if (start === null || end === null) continue;
    cues.push({ start, end, text: cleanAssText(textRaw) });
  }
  return cues;
}

export function cuesToVtt(cues) {
  const out = ['WEBVTT', ''];
  for (const cue of cues) {
    const body = escapeCueText(cue.text).trim();
    if (body === '') continue;
    out.push(`${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}`);
    out.push(body);
    out.push('');
  }
  return `${out.join('\n')}\n`;
}

export function convertSubtitleToVtt(buffer, ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  const text = decodeSubtitleBuffer(buffer);
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (e === 'vtt' || /^\s*WEBVTT\b/.test(normalized)) {
    if (/^\s*WEBVTT\b/.test(normalized)) {
      return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
    }
    // 확장자만 vtt 이고 내용이 srt 인 경우 폴백
    return cuesToVtt(parseSrt(normalized));
  }
  if (e === 'ass' || e === 'ssa') {
    return cuesToVtt(parseAss(normalized));
  }
  if (e === 'srt' || e === 'sub') {
    return cuesToVtt(parseSrt(normalized));
  }
  return null;
}
