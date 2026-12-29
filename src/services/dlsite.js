// DLsite 비공식 product.json 수집기.
// - 요청 간 최소 간격(기본 1200ms)을 두고, 결과는 fetch_logs 에 기록한다.
// - 응답 필드는 작품 유형/시점에 따라 달라질 수 있으므로 방어적으로 매핑한다.
// - 비밀값(쿠키/토큰)은 저장하거나 전송하지 않는다.

import { tx, nowIso } from '../db.js';
import { rebuildFtsForWork } from './fts.js';
import { PRIMARY_TYPES } from './files.js';
import { logFetch } from './fetchlog.js';
import { downloadAssetsForWork } from './assets.js';

export { logFetch };

const DEFAULT_ENDPOINT = 'https://www.dlsite.com/maniax/api/=/product.json';
const USER_AGENT = 'dlsite-library/0.1 (+local personal library metadata fetcher)';

let lastRequestAt = 0;
let queue = Promise.resolve();

// 429/403 백오프 + 서킷브레이커 상태 (대량 수집 중 차단 확산 방지)
const rateLimitState = { consecutive: 0, cooldownUntil: 0, circuitUntil: 0 };

export function resetDlsiteStateForTests() {
  lastRequestAt = 0;
  queue = Promise.resolve();
  rateLimitState.consecutive = 0;
  rateLimitState.cooldownUntil = 0;
  rateLimitState.circuitUntil = 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 동시 호출이어도 최소 간격을 지키도록 직렬화. 429 백오프 쿨다운도 여기서 함께 기다린다.
function acquireSlot(minIntervalMs) {
  const p = queue.then(async () => {
    const target = Math.max(lastRequestAt + minIntervalMs, rateLimitState.cooldownUntil);
    const wait = target - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  });
  queue = p.catch(() => {});
  return p;
}

function asArray(v) {
  if (v === null || v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function nameOf(item) {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object') {
    const n = item.name ?? item.work_name ?? item.text;
    return typeof n === 'string' ? n.trim() : '';
  }
  return '';
}

// 실제 product.json 응답 확인 결과: work_type 은 'SOU' 같은 약어 코드이고,
// work_type_string 이 'ボイス・ASMR' 같은 표시용 문자열이다 (예: RJ01218656 → SOU / ボイス・ASMR).
const DLSITE_CODE_TO_PRIMARY = {
  SOU: 'audio', // 音声・ボイス・ASMR
  MUS: 'audio', // 音楽
  MOV: 'video', // 動画
  MNG: 'image', // 漫画
  CG: 'image', // CG
  PIC: 'image', // 画像
  ICG: 'image', // アイコン/CG
  GAM: 'game', // ゲーム
  SOFT: 'game',
};

export function mapDlsiteWorkType(workType, workTypeString = '') {
  const raw = String(workType ?? '').trim();
  const upper = raw.toUpperCase();
  if (DLSITE_CODE_TO_PRIMARY[upper]) return DLSITE_CODE_TO_PRIMARY[upper];

  const t = `${raw} ${String(workTypeString ?? '')}`.toLowerCase();
  if (t.trim() === '') return null;
  if (/(ボイス|音声|asmr|audio|voice|music|sound|サウンド)/.test(t)) return 'audio';
  if (/(動画|video|anime|movie|animation)/.test(t)) return 'video';
  if (/(漫画|コミック|cg|イラスト|画像|manga|comic|illust|image|photo|book)/.test(t)) return 'image';
  if (/(ゲーム|game|soft|ソフト|ツール|アプリ|app|tool)/.test(t)) return 'game';
  if (PRIMARY_TYPES.includes(t.trim())) return t.trim();
  return 'other';
}

function mapAgeRating(data) {
  const raw = data.age_category ?? data.age_rating ?? data.age;
  const s = String(raw ?? '').toLowerCase();
  if (['1', 'all', 'general', 'all_ages'].includes(s)) return 'all';
  if (['2', 'r15'].includes(s)) return 'r15';
  if (['3', 'r18', 'adult', 'nsfw'].includes(s)) return 'r18';
  return 'unknown';
}

function normalizeDate(raw) {
  if (typeof raw !== 'string') return null;
  const m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

function upsertNamed(db, table, source, externalId, name) {
  const ext = externalId === null || externalId === undefined ? '' : String(externalId);
  let row = db.prepare(`SELECT id FROM ${table} WHERE source = ? AND name = ?`).get(source, name);
  if (row) {
    if (ext) db.prepare(`UPDATE ${table} SET external_id = ? WHERE id = ? AND external_id = ''`).run(ext, row.id);
    return row.id;
  }
  const info = db.prepare(`INSERT INTO ${table} (source, external_id, name) VALUES (?, ?, ?)`).run(source, ext, name);
  return Number(info.lastInsertRowid);
}

export function applyDlsiteMeta(db, workId, rawText, data) {
  tx(db, () => {
    const now = nowIso();
    const title = nameOf(data.work_name ?? data.title) || nameOf(data.work_name_kana) || null;
    const titleKana = nameOf(data.work_name_kana ?? data.kana) || null;

    // 서클 / 시리즈
    let circleId = null;
    const makerName = nameOf(data.maker_name ?? data.circle_name ?? data.circle);
    if (makerName) {
      const makerId = data.maker_id ?? data.circle_id ?? null;
      circleId = upsertNamed(db, 'circles', 'dlsite', makerId, makerName);
    }
    let seriesId = null;
    const seriesName = nameOf(data.series_name ?? data.series);
    if (seriesName) {
      seriesId = upsertNamed(db, 'series', 'dlsite', data.series_id ?? null, seriesName);
    }

    const dlsiteType = typeof data.work_type === 'string' ? data.work_type : (data.work_type_id != null ? String(data.work_type_id) : null);
    const mappedType = mapDlsiteWorkType(
      data.work_type ?? data.work_type_name ?? data.category,
      data.work_type_string ?? data.work_type_special ?? '',
    );
    const age = mapAgeRating(data);
    const release = normalizeDate(data.regist_date ?? data.release_date ?? data.work_date ?? data.date);
    const summary = typeof data.intro_s === 'string' ? data.intro_s : (typeof data.summary === 'string' ? data.summary : null);

    db.prepare(
      `UPDATE works SET
         title = COALESCE(?, title),
         title_kana = COALESCE(?, title_kana),
         circle_id = COALESCE(?, circle_id),
         series_id = COALESCE(?, series_id),
         primary_type = CASE WHEN primary_type_override = 1 THEN primary_type ELSE COALESCE(?, primary_type) END,
         dlsite_work_type = ?,
         age_rating = ?,
         release_date = COALESCE(?, release_date),
         summary = COALESCE(?, summary),
         meta_status = 'ok',
         raw_meta_json = ?,
         updated_at = ?
       WHERE id = ?`,
    ).run(title, titleKana, circleId, seriesId, mappedType, dlsiteType, age, release, summary, rawText, now, workId);

    // 공식 태그: 기존 dlsite 출처 연결만 교체 (사용자 태그 유지)
    db.prepare(
      `DELETE FROM work_tags WHERE work_id = ?
         AND tag_id IN (SELECT id FROM tags WHERE source = 'dlsite')`,
    ).run(workId);
    const genreItems = asArray(data.genres ?? data.genre ?? data.tags);
    for (const g of genreItems) {
      const name = nameOf(g);
      if (!name) continue;
      const extId = g && typeof g === 'object' ? (g.genre_id ?? g.id ?? g.tag_id ?? '') : '';
      let tag = db.prepare("SELECT id FROM tags WHERE source = 'dlsite' AND name = ?").get(name);
      let tagId;
      if (tag) {
        tagId = tag.id;
        if (extId !== '' && extId !== null && extId !== undefined) {
          db.prepare("UPDATE tags SET external_id = ? WHERE id = ? AND external_id = ''").run(String(extId), tagId);
        }
      } else {
        const info = db
          .prepare("INSERT INTO tags (source, external_id, name, category) VALUES ('dlsite', ?, ?, 'genre')")
          .run(extId === null || extId === undefined ? '' : String(extId), name);
        tagId = Number(info.lastInsertRowid);
      }
      db.prepare('INSERT OR IGNORE INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(workId, tagId);
    }

    // 인물: work_people 는 출처 구분 컬럼이 없으므로 작품 단위로 교체
    db.prepare('DELETE FROM work_people WHERE work_id = ?').run(workId);
    const creaters = data.creaters ?? {};
    const roleMap = [
      ['voice_by', 'voice'],
      ['illust_by', 'illustrator'],
      ['scenario_by', 'scenario'],
      ['music_by', 'music'],
      ['other_by', 'other'],
    ];
    for (const [key, role] of roleMap) {
      for (const item of asArray(creaters[key])) {
        const name = nameOf(item);
        if (!name) continue;
        let person = db.prepare('SELECT id FROM people WHERE name = ?').get(name);
        let personId;
        if (person) personId = person.id;
        else {
          const info = db.prepare('INSERT INTO people (name) VALUES (?)').run(name);
          personId = Number(info.lastInsertRowid);
        }
        db.prepare('INSERT OR IGNORE INTO work_people (work_id, person_id, role) VALUES (?, ?, ?)').run(workId, personId, role);
      }
    }

    rebuildFtsForWork(db, workId);
  });
}

function markMetaFailure(db, workId, metaStatus) {
  db.prepare("UPDATE works SET meta_status = ?, updated_at = ? WHERE id = ?").run(metaStatus, nowIso(), workId);
}

// 단건 DLsite 메타데이터 수집. 결과: { status, http_status, message, assets? }
// 429/403 를 받으면 지수 백오프로 대기하고, 연속 rateLimitThreshold 회에 도달하면
// circuitCooldownMs 동안 서킷을 열어 즉시 circuit_open 을 반환한다(대량 수집 자동 중단용).
export async function fetchWorkMeta(db, work, opts = {}) {
  const {
    jobId = null,
    minIntervalMs = 1200,
    timeoutMs = 15000,
    endpoint = DEFAULT_ENDPOINT,
    assetsDir,
    assetIntervalMs = 300,
    assetTimeoutMs,
    maxSamples = 5,
    rateLimitThreshold = 5,
    rateLimitBaseMs = 5000,
    rateLimitMaxMs = 60000,
    circuitCooldownMs = 300000,
  } = opts;
  const workId = work.id;
  const code = work.work_code;
  const url = `${endpoint}?workno=${encodeURIComponent(code)}`;

  // 서킷 상태 확인: 열려 있으면 네트워크 요청 없이 중단 신호를 반환한다.
  if (rateLimitState.circuitUntil) {
    if (Date.now() < rateLimitState.circuitUntil) {
      return { status: 'rate_limited', http_status: null, message: 'circuit breaker open', circuit_open: true };
    }
    rateLimitState.circuitUntil = 0;
    rateLimitState.consecutive = 0;
    rateLimitState.cooldownUntil = 0;
  }

  await acquireSlot(minIntervalMs);

  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'dlsite_fetch',
      status: 'error',
      message: `network error: ${err?.name || 'Error'} ${err?.message || ''}`,
    });
    markMetaFailure(db, workId, 'error');
    return { status: 'error', http_status: null, message: 'network error' };
  }

  const httpStatus = res.status;
  if (httpStatus !== 429 && httpStatus !== 403) {
    rateLimitState.consecutive = 0;
    rateLimitState.cooldownUntil = 0;
  }
  let text = '';
  try {
    text = await res.text();
  } catch {
    text = '';
  }

  if (httpStatus === 404) {
    logFetch(db, { jobId, workId, workCode: code, stage: 'dlsite_fetch', status: 'not_found', httpStatus, message: 'HTTP 404' });
    markMetaFailure(db, workId, 'not_found');
    return { status: 'not_found', http_status: httpStatus, message: 'HTTP 404' };
  }
  if (httpStatus === 410) {
    logFetch(db, { jobId, workId, workCode: code, stage: 'dlsite_fetch', status: 'deleted', httpStatus, message: 'HTTP 410' });
    markMetaFailure(db, workId, 'deleted');
    return { status: 'deleted', http_status: httpStatus, message: 'HTTP 410' };
  }
  if (httpStatus === 429 || httpStatus === 403) {
    rateLimitState.consecutive += 1;
    const backoffMs = Math.min(rateLimitMaxMs, rateLimitBaseMs * 2 ** (rateLimitState.consecutive - 1));
    rateLimitState.cooldownUntil = Date.now() + backoffMs;
    const tripped = rateLimitState.consecutive >= rateLimitThreshold;
    if (tripped) rateLimitState.circuitUntil = Date.now() + circuitCooldownMs;
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'dlsite_fetch',
      status: 'rate_limited',
      httpStatus,
      message: `HTTP ${httpStatus} (rate limited/blocked) consecutive=${rateLimitState.consecutive} backoff_ms=${backoffMs}${tripped ? ' circuit_open' : ''}`,
    });
    markMetaFailure(db, workId, 'error');
    return {
      status: 'rate_limited',
      http_status: httpStatus,
      message: `HTTP ${httpStatus}`,
      ...(tripped ? { circuit_open: true } : {}),
    };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    logFetch(db, { jobId, workId, workCode: code, stage: 'dlsite_fetch', status: 'error', httpStatus, message: `HTTP ${httpStatus}` });
    markMetaFailure(db, workId, 'error');
    return { status: 'error', http_status: httpStatus, message: `HTTP ${httpStatus}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'dlsite_fetch',
      status: 'error',
      httpStatus,
      message: 'invalid JSON response',
    });
    markMetaFailure(db, workId, 'error');
    return { status: 'error', http_status: httpStatus, message: 'invalid JSON response' };
  }

  let data = Array.isArray(parsed) ? parsed[0] : parsed;
  if (data && typeof data === 'object' && !data.work_name && data.work && typeof data.work === 'object') {
    data = data.work;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    logFetch(db, { jobId, workId, workCode: code, stage: 'dlsite_fetch', status: 'not_found', httpStatus, message: 'empty product.json response' });
    markMetaFailure(db, workId, 'not_found');
    return { status: 'not_found', http_status: httpStatus, message: 'empty response' };
  }
  if (!data.work_name) {
    const isDeleted = data.deleted === true || data.is_deleted === true || Number(data.deleted) === 1;
    const status = isDeleted ? 'deleted' : 'not_found';
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'dlsite_fetch',
      status,
      httpStatus,
      message: isDeleted ? 'deleted work' : 'work_name missing in response',
    });
    markMetaFailure(db, workId, status);
    return { status, http_status: httpStatus, message: isDeleted ? 'deleted work' : 'work_name missing' };
  }

  try {
    applyDlsiteMeta(db, workId, text, data);
  } catch (err) {
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'dlsite_fetch',
      status: 'error',
      httpStatus,
      message: `apply failed: ${err?.message || 'unknown'}`,
    });
    markMetaFailure(db, workId, 'error');
    return { status: 'error', http_status: httpStatus, message: 'apply failed' };
  }

  logFetch(db, { jobId, workId, workCode: code, stage: 'dlsite_fetch', status: 'ok', httpStatus, message: null });

  // 메타 수집 성공 시 이미지 자산(커버·샘플 최대 maxSamples·로컬 썸네일)도 자동으로 캐시한다.
  let assets;
  try {
    assets = await downloadAssetsForWork(db, work, data, {
      jobId,
      assetsDir,
      maxSamples,
      intervalMs: assetIntervalMs,
      timeoutMs: assetTimeoutMs ?? timeoutMs,
    });
  } catch (err) {
    logFetch(db, {
      jobId,
      workId,
      workCode: code,
      stage: 'asset_download',
      status: 'error',
      message: `asset pipeline failed: ${err?.message || err}`,
    });
    assets = { downloaded: 0, failed: 1 };
  }
  return { status: 'ok', http_status: httpStatus, message: null, assets };
}
