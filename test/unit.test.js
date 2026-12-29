import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeSubtitleBuffer,
  convertSubtitleToVtt,
  formatVttTime,
  parseSrt,
  parseAss,
} from '../src/services/subtitles.js';
import { parseRangeHeader, isInside, classifyExt, naturalCompare } from '../src/services/files.js';
import { probeImageSize } from '../src/services/probe.js';
import path from 'node:path';

// CP949 "안녕하세요"
const CP949_HELLO = Buffer.from([190, 200, 179, 231, 199, 207, 188, 188, 191, 228]);
// Shift_JIS "こんにちは"
const SJIS_HELLO = Buffer.from([130, 177, 130, 241, 130, 201, 130, 191, 130, 205]);
// Shift_JIS "テスト"
const SJIS_TEST = Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);

test('자막 인코딩 자동 감지: UTF-8 / BOM / UTF-16 / Shift_JIS / CP949', () => {
  assert.equal(decodeSubtitleBuffer(Buffer.from('안녕하세요', 'utf8')), '안녕하세요');
  assert.equal(decodeSubtitleBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('안녕', 'utf8')])), '안녕');
  assert.equal(decodeSubtitleBuffer(Buffer.from(CP949_HELLO)), '안녕하세요');
  assert.equal(decodeSubtitleBuffer(SJIS_HELLO), 'こんにちは');
  assert.equal(decodeSubtitleBuffer(SJIS_TEST), 'テスト');

  // UTF-16LE BOM
  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('안녕하세요', 'utf16le')]);
  assert.equal(decodeSubtitleBuffer(utf16le), '안녕하세요');
  // UTF-16BE BOM
  const le = Buffer.from('こんにちは', 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1];
    be[i + 1] = le[i];
  }
  assert.equal(decodeSubtitleBuffer(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), 'こんにちは');
});

test('SRT → WebVTT: 타임스탬프 변환, HTML 이스케이프, CRLF 처리', () => {
  const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>안녕</i> & 반가워\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n둘째 줄\r\n셋째 줄\r\n';
  const vtt = convertSubtitleToVtt(Buffer.from(srt, 'utf8'), 'srt');
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt, /00:00:01\.000 --> 00:00:02\.500\n&lt;i&gt;안녕&lt;\/i&gt; &amp; 반가워/);
  assert.match(vtt, /00:00:03\.000 --> 00:00:04\.000\n둘째 줄\n셋째 줄/);
  // CRLF 없음
  assert.equal(vtt.includes('\r'), false);
  const cues = parseSrt(srt);
  assert.equal(cues.length, 2);
});

test('SRT → WebVTT: 빈 줄 없이 이어지는 큐와 인덱스 없는 큐도 처리', () => {
  const srt = '00:00:01,000 --> 00:00:02,000\n첫째\n2\n00:00:03,000 --> 00:00:04,000\n둘째\n';
  const cues = parseSrt(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, '첫째');
  assert.equal(cues[1].text, '둘째');
});

test('ASS/SSA → WebVTT: 오버라이드 태그 제거, \\N 줄바꿈, 시간 변환', () => {
  const ass = `[Script Info]
Title: test

[V4+ Styles]
Format: Name, Fontname

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:03.25,Default,,0,0,0,,{\\an8}첫째 줄\\N둘째 줄
Comment: 0,0:00:04.00,0:00:05.00,Default,,0,0,0,,무시됨
Dialogue: 0,0:01:02.03,0:01:05.00,Default,,0,0,0,,쉼표, 포함, 텍스트
`;
  const vtt = convertSubtitleToVtt(Buffer.from(ass, 'utf8'), 'ass');
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.match(vtt, /00:00:01\.500 --> 00:00:03\.250\n첫째 줄\n둘째 줄/);
  assert.match(vtt, /00:01:02\.030 --> 00:01:05\.000\n쉼표, 포함, 텍스트/);
  assert.equal(vtt.includes('무시됨'), false);
  assert.equal(vtt.includes('{\\an8}'), false);
  assert.equal(parseAss(ass).length, 2);
});

test('VTT 입력은 그대로 통과, 지원하지 않는 확장자는 null', () => {
  const vttIn = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhello\n';
  assert.equal(convertSubtitleToVtt(Buffer.from(vttIn, 'utf8'), 'vtt'), vttIn);
  assert.equal(convertSubtitleToVtt(Buffer.from(vttIn, 'utf8'), 'srt'), vttIn);
  assert.equal(convertSubtitleToVtt(Buffer.from('hello'), 'txt'), null);
  assert.equal(convertSubtitleToVtt(Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nhi\n', 'utf8'), 'txt'), null);
});

test('formatVttTime 은 HH:MM:SS.mmm 형식', () => {
  assert.equal(formatVttTime(0), '00:00:00.000');
  assert.equal(formatVttTime(3723004), '01:02:03.004');
  assert.equal(formatVttTime(-5), '00:00:00.000');
});

test('parseRangeHeader: 정상/접미/열린 범위/초과/형식 오류', () => {
  assert.equal(parseRangeHeader(undefined, 100), null);
  assert.deepEqual(parseRangeHeader('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=-500', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=90-500', 100), { start: 90, end: 99 });
  assert.equal(parseRangeHeader('bytes=100-', 100), 'unsatisfiable');
  assert.equal(parseRangeHeader('bytes=999999999999-', 100), 'unsatisfiable');
  assert.equal(parseRangeHeader('bytes=5-2', 100), 'unsatisfiable');
  assert.equal(parseRangeHeader('bytes=0-0', 0), 'unsatisfiable');
  assert.equal(parseRangeHeader('bytes=abc', 100), 'unsatisfiable');
  assert.equal(parseRangeHeader('items=0-5', 100), 'unsatisfiable');
  assert.equal(parseRangeHeader('bytes=0-1,5-6', 100), 'unsatisfiable');
});

test('isInside: 루트 내부/외부 판별 (대소문자 무시)', () => {
  const base = path.resolve('C:/data/lib');
  assert.equal(isInside(base, path.resolve(base, 'a/b.txt')), true);
  assert.equal(isInside(base, path.resolve(base, '..', 'other', 'x.txt')), false);
  assert.equal(isInside(base, path.resolve(base, '..', 'lib2', 'x.txt')), false);
  assert.equal(isInside(base, path.resolve(base, '..lib2', 'x.txt')), true); // 이름이 .. 인 디렉터리가 아니라 '..lib2' 라는 하위 폴더
  assert.equal(isInside(base, base), true);
  if (process.platform === 'win32') {
    assert.equal(isInside(base, path.resolve('c:/DATA/LIB/a.txt')), true);
  }
});

test('classifyExt / naturalCompare', () => {
  assert.deepEqual(classifyExt('MP3'), { media_kind: 'audio', mime_type: 'audio/mpeg' });
  assert.deepEqual(classifyExt('.jpg'), { media_kind: 'image', mime_type: 'image/jpeg' });
  assert.equal(classifyExt('srt').media_kind, 'subtitle');
  assert.equal(classifyExt('cbz').media_kind, 'archive');
  assert.equal(classifyExt('exe').media_kind, 'executable');
  assert.equal(classifyExt('zzz').media_kind, 'other');

  const names = ['10.mp3', '2.mp3', '1.mp3', '01.mp3'];
  assert.deepEqual([...names].sort(naturalCompare), ['1.mp3', '01.mp3', '2.mp3', '10.mp3']);
  assert.ok(naturalCompare('e34_2.mp3', 'e34_10.mp3') < 0);
});

test('probeImageSize: PNG / GIF / JPEG / WebP', () => {
  // PNG
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(probeImageSize(png), { width: 640, height: 480 });

  // GIF
  const gif = Buffer.from('GIF89a\x20\x00\x10\x00', 'latin1');
  assert.deepEqual(probeImageSize(gif), { width: 32, height: 16 });

  // JPEG (SOF0)
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03]);
  assert.deepEqual(probeImageSize(jpg), { width: 640, height: 480 });

  // WebP VP8X
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0, 'ascii');
  webp.write('WEBP', 8, 'ascii');
  webp.write('VP8X', 12, 'ascii');
  webp.writeUIntLE(99, 24, 3); // width 100
  webp.writeUIntLE(49, 27, 3); // height 50
  assert.deepEqual(probeImageSize(webp), { width: 100, height: 50 });

  assert.equal(probeImageSize(Buffer.from('not an image')), null);
});
