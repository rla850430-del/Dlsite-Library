// WebVTT 파서 — /api/v1/files/{id}/subtitle?format=vtt 결과를 큐 목록으로 변환한다.
// 렌더링은 항상 텍스트 노드로만 하므로 HTML 주입이 없다.

export interface VttCue {
  start: number;
  end: number;
  text: string;
}

function parseTime(ts: string): number | null {
  const m = ts.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

export function parseVtt(input: string): VttCue[] {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues: VttCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    const first = lines[0].trim();
    if (first.startsWith('WEBVTT') || first.startsWith('NOTE') || first.startsWith('STYLE') || first.startsWith('REGION')) {
      continue;
    }
    let tsIdx = 0;
    if (!lines[0].includes('-->')) {
      tsIdx = 1; // cue identifier line
      if (lines.length < 2) continue;
    }
    const timeLine = lines[tsIdx];
    const arrow = timeLine.indexOf('-->');
    if (arrow < 0) continue;
    const left = timeLine.slice(0, arrow).trim();
    const right = timeLine.slice(arrow + 3).trim().split(/\s+/)[0];
    const start = parseTime(left);
    const end = parseTime(right);
    if (start === null || end === null) continue;
    const body = lines
      .slice(tsIdx + 1)
      .map((l) => l.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' '))
      .join('\n')
      .trim();
    cues.push({ start, end, text: body });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function activeCueIndex(cues: VttCue[], t: number): number {
  // 이진 탐색
  let lo = 0;
  let hi = cues.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (c.start <= t) {
      if (t <= c.end) return mid;
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
