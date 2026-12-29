import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';
import { rebuildFtsForWork } from '../src/services/fts.js';
import { logFetch } from '../src/services/dlsite.js';
import { isLoopbackAddress } from '../src/app.js';

// CP949(×) → EUC-KR/CP949 로 인코딩된 한글 SRT 샘플 바이트
const CP949_SRT = Buffer.from([
  49, 13, 10, 48, 48, 58, 48, 48, 58, 48, 49, 44, 48, 48, 48, 32, 45, 45, 62, 32, 48, 48, 58, 48, 48, 58, 48, 50, 44, 48,
  48, 48, 13, 10, 190, 200, 179, 231, 199, 207, 188, 188, 191, 228, 13, 10, 13, 10, 50, 13, 10, 48, 48, 58, 48, 48, 58,
  48, 51, 44, 48, 48, 48, 32, 45, 45, 62, 32, 48, 48, 58, 48, 48, 58, 48, 52, 44, 53, 48, 48, 13, 10, 181, 206, 32, 185,
  248, 194, 176, 32, 193, 217, 13, 10,
]);

function mediaUrl(fid, suffix) {
  return `/api/v1/files/${fid}/${suffix}`;
}

function setup() {
  const env = createEnv();
  const { db, rootId, mediaDir, outsideDir } = env;

  const write = (rel, data) => {
    const abs = path.join(mediaDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    return abs;
  };
  const insertWork = (code, relPath, title, opts = {}) => {
    const info = db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, title_kana, circle_id, series_id,
                            primary_type, primary_type_override, dlsite_work_type, age_rating, release_date, summary,
                            meta_status, is_missing, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        code,
        rootId,
        relPath,
        title,
        opts.titleKana ?? null,
        opts.circleId ?? null,
        opts.seriesId ?? null,
        opts.primaryType ?? 'other',
        opts.override ?? 0,
        opts.dlsiteWorkType ?? null,
        opts.ageRating ?? 'unknown',
        opts.releaseDate ?? null,
        opts.summary ?? null,
        opts.metaStatus ?? 'ok',
        opts.isMissing ?? 0,
        opts.addedAt ?? '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z',
      );
    return Number(info.lastInsertRowid);
  };
  const addMedia = (workId, rel, opts = {}) => {
    const fileName = path.posix.basename(rel);
    const ext = path.posix.extname(fileName).replace(/^\./, '');
    const info = db
      .prepare(
        `INSERT INTO media_files (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind,
                                  mime_type, size_bytes, mtime_epoch, disc_no, sort_order, paired_media_id, lang, is_hidden, is_missing)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 1700000000, ?, ?, ?, ?, 0, 0)`,
      )
      .run(
        workId,
        rootId,
        rel,
        opts.fileName ?? fileName,
        ext,
        opts.kind,
        opts.mime ?? 'application/octet-stream',
        opts.size ?? 0,
        opts.discNo ?? 0,
        opts.sortOrder ?? 0,
        opts.paired ?? null,
        opts.lang ?? null,
      );
    return Number(info.lastInsertRowid);
  };

  // --- 기준 데이터 ---
  const circleA = Number(db.prepare("INSERT INTO circles (source, external_id, name) VALUES ('dlsite', 'maker1', '서클A')").run().lastInsertRowid);
  const series1 = Number(db.prepare("INSERT INTO series (source, external_id, name) VALUES ('dlsite', 's1', '시리즈1')").run().lastInsertRowid);
  const tagId = {};
  for (const [key, source, name] of [
    ['binaural', 'dlsite', '바이노럴'],
    ['fav', 'user', '즐겨찾기'],
    ['asmr', 'dlsite', 'ASMR'],
    ['new', 'dlsite', '신작'],
    ['limited', 'dlsite', '한정'],
    ['excluded', 'dlsite', '제외'],
  ]) {
    tagId[key] = Number(db.prepare('INSERT INTO tags (source, name) VALUES (?, ?)').run(source, name).lastInsertRowid);
  }

  const w1 = insertWork('RJ01000001', 'RJ01000001', '테스트 음성 작품', {
    titleKana: 'テストオンセイ',
    circleId: circleA,
    seriesId: series1,
    primaryType: 'audio',
    dlsiteWorkType: 'audio',
    ageRating: 'r18',
    releaseDate: '2026-10-01',
    summary: '요약',
  });
  const w2 = insertWork('RJ01000002', 'RJ01000002', '두번째 영상 작품', {
    circleId: circleA,
    primaryType: 'video',
    ageRating: 'all',
    releaseDate: '2026-09-01',
  });
  const w3 = insertWork('RJ01000003', 'RJ01000003', '세번째 이미지 작품', {
    primaryType: 'image',
    releaseDate: '2025-01-01',
  });
  const w4 = insertWork('RJ01000004', 'RJ01000004', '네번째 게임 작품', { primaryType: 'game' });
  const w5 = insertWork('RJ01000005', 'RJ01000005', '누락된 작품', { primaryType: 'other', isMissing: 1 });
  const w6 = insertWork('VJ01234567', 'VJ01234567', 'VJ 코드 작품', {
    primaryType: 'audio',
    metaStatus: 'pending',
    ageRating: 'r15',
  });

  const linkTag = (w, t) => db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w, t);
  linkTag(w1, tagId.binaural);
  linkTag(w1, tagId.fav);
  linkTag(w2, tagId.binaural);
  linkTag(w2, tagId.new);
  linkTag(w2, tagId.limited);
  linkTag(w3, tagId.binaural);
  linkTag(w3, tagId.asmr);
  linkTag(w3, tagId.new);
  linkTag(w4, tagId.excluded);
  linkTag(w5, tagId.binaural);

  db.prepare(
    "INSERT INTO work_user_state (work_id, status, rating, memo, play_count, updated_at) VALUES (?, 'in_progress', 5, '잠자기 전 듣기', 2, '2026-01-02T00:00:00Z')",
  ).run(w1);
  db.prepare("INSERT INTO work_user_state (work_id, status, rating, memo) VALUES (?, 'favorite', 4, NULL)").run(w3);
  db.prepare("INSERT INTO work_user_state (work_id, status, rating, memo) VALUES (?, 'done', 3, NULL)").run(w4);

  const voice = Number(db.prepare("INSERT INTO people (name) VALUES ('성우하나')").run().lastInsertRowid);
  const ill = Number(db.prepare("INSERT INTO people (name) VALUES ('일러레둘')").run().lastInsertRowid);
  db.prepare("INSERT INTO work_people (work_id, person_id, role) VALUES (?, ?, 'voice')").run(w1, voice);
  db.prepare("INSERT INTO work_people (work_id, person_id, role) VALUES (?, ?, 'voice')").run(w2, voice);
  db.prepare("INSERT INTO work_people (work_id, person_id, role) VALUES (?, ?, 'illustrator')").run(w1, ill);

  // W1 미디어: 오디오 3개(자연어 정렬 검증용), 자막(CP949), 이미지
  const audioData = Buffer.alloc(4096);
  for (let i = 0; i < audioData.length; i += 1) audioData[i] = i % 251;
  write('RJ01000001/e34_10.mp3', Buffer.from('ten-'));
  write('RJ01000001/e34_02.mp3', Buffer.from('two-'));
  write('RJ01000001/e34_01_たっぷり.mp3', audioData);
  write('RJ01000001/e34_01.srt', CP949_SRT);
  write('RJ01000001/poster.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const f1 = addMedia(w1, 'RJ01000001/e34_01_たっぷり.mp3', { kind: 'audio', mime: 'audio/mpeg', size: 4096 });
  const f2 = addMedia(w1, 'RJ01000001/e34_02.mp3', { kind: 'audio', mime: 'audio/mpeg', size: 4 });
  const f3 = addMedia(w1, 'RJ01000001/e34_10.mp3', { kind: 'audio', mime: 'audio/mpeg', size: 4 });
  const s1 = addMedia(w1, 'RJ01000001/e34_01.srt', { kind: 'subtitle', mime: 'text/plain', size: CP949_SRT.length, paired: f1, lang: 'ko' });
  const img1 = addMedia(w1, 'RJ01000001/poster.jpg', { kind: 'image', mime: 'image/jpeg', size: 4 });

  // W2 비디오
  write('RJ01000002/sample.mp4', Buffer.from('0123456789'));
  const v1 = addMedia(w2, 'RJ01000002/sample.mp4', { kind: 'video', mime: 'video/mp4', size: 10 });

  // W3 이미지
  write('RJ01000003/001.jpg', Buffer.from('img'));
  write('RJ01000003/002.jpg', Buffer.from('img'));
  const i1 = addMedia(w3, 'RJ01000003/001.jpg', { kind: 'image', mime: 'image/jpeg', size: 3 });
  const i2 = addMedia(w3, 'RJ01000003/002.jpg', { kind: 'image', mime: 'image/jpeg', size: 3 });

  // 자산 (커버)
  write('covers/w1.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));
  const a1 = Number(
    db
      .prepare(
        "INSERT INTO work_assets (work_id, asset_kind, storage_root_id, rel_path, mime_type, width, height, sort_order) VALUES (?, 'cover', ?, 'covers/w1.jpg', 'image/jpeg', 800, 600, 0)",
      )
      .run(w1, rootId).lastInsertRowid,
  );

  for (const w of [w1, w2, w3, w4, w5, w6]) rebuildFtsForWork(db, w);

  return {
    env,
    write,
    ids: { circleA, series1, tagId, w1, w2, w3, w4, w5, w6, f1, f2, f3, s1, img1, v1, i1, i2, a1, voice, ill },
    audioData,
    outsideDir,
    mediaDir,
    db,
    rootId,
  };
}

async function withApp(fn, opts = {}) {
  const ctx = setup();
  const srv = await startServer(ctx.env, opts);
  try {
    await fn({ ...ctx, srv, base: srv.baseUrl });
  } finally {
    await srv.close();
    ctx.env.cleanup();
  }
}

test('AC-API-1: tags_all + tags_any + tags_not 조합 검색이 중복 없이 정확한 total 을 반환한다', async () => {
  await withApp(async ({ base, ids }) => {
    const all3 = await api(base, 'GET', `/api/v1/works?tags_all=${ids.tagId.binaural},${ids.tagId.asmr}&tags_any=${ids.tagId.new},${ids.tagId.limited}&tags_not=${ids.tagId.excluded}`);
    assert.equal(all3.status, 200);
    assert.equal(all3.json.total, 1);
    assert.equal(all3.json.items.length, 1);
    assert.equal(all3.json.items[0].id, ids.w3);

    const any = await api(base, 'GET', `/api/v1/works?tags_all=${ids.tagId.binaural}&tags_any=${ids.tagId.new},${ids.tagId.limited}`);
    assert.equal(any.json.total, 2);
    assert.deepEqual(any.json.items.map((i) => i.id).sort((a, b) => a - b), [ids.w2, ids.w3]);

    const not = await api(base, 'GET', `/api/v1/works?tags_not=${ids.tagId.binaural}`);
    assert.equal(not.json.total, 2);
    assert.deepEqual(not.json.items.map((i) => i.id).sort((a, b) => a - b), [ids.w4, ids.w6]);

    // 누락 작품(W5)은 기본 제외
    const allBinaural = await api(base, 'GET', `/api/v1/works?tags_all=${ids.tagId.binaural}`);
    assert.equal(allBinaural.json.total, 3);

    // 목록 항목 구조 확인
    const item = allBinaural.json.items.find((i) => i.id === ids.w1);
    assert.equal(item.work_code, 'RJ01000001');
    assert.equal(item.title, '테스트 음성 작품');
    assert.equal(item.folder_name, 'RJ01000001');
    assert.equal(item.primary_type, 'audio');
    assert.deepEqual(item.circle, { id: ids.circleA, name: '서클A' });
    assert.equal(item.release_date, '2026-10-01');
    assert.equal(item.cover_url, `/api/v1/assets/${ids.a1}`);
    assert.deepEqual(item.media_counts, { audio: 3, subtitle: 1, image: 1 });
    assert.equal(item.tags.length, 2);
    assert.deepEqual(item.user_state, { status: 'in_progress', rating: 5 });
  });
});

test('AC-API-2: q 3글자 이상은 FTS5, 1~2글자는 LIKE 폴백으로 검색된다', async () => {
  await withApp(async ({ base, ids }) => {
    const fts = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('바이노')}`);
    assert.equal(fts.status, 200);
    assert.equal(fts.json.total, 3);
    assert.deepEqual(fts.json.items.map((i) => i.id).sort((a, b) => a - b), [ids.w1, ids.w2, ids.w3].sort((a, b) => a - b));

    // 제목 FTS
    const ftsTitle = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('테스트')}`);
    assert.equal(ftsTitle.json.total, 1);
    assert.equal(ftsTitle.json.items[0].id, ids.w1);

    // 작품 코드 FTS
    const ftsCode = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('VJ0123')}`);
    assert.equal(ftsCode.json.total, 1);
    assert.equal(ftsCode.json.items[0].id, ids.w6);

    // 2글자 LIKE: 제목
    const like = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('영상')}`);
    assert.equal(like.status, 200);
    assert.equal(like.json.total, 1);
    assert.equal(like.json.items[0].id, ids.w2);

    // 1글자 LIKE: 메모
    const oneChar = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('잠')}`);
    assert.equal(oneChar.json.total, 1);
    assert.equal(oneChar.json.items[0].id, ids.w1);

    // 2글자 LIKE: 태그/인물
    const tagLike = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('성우')}`);
    assert.equal(tagLike.json.total, 2);

    // LIKE 와일드카드 이스케이프: '%' 는 리터럴로만 매칭
    const wildcard = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('%')}`);
    assert.equal(wildcard.status, 200);
    assert.equal(wildcard.json.total, 0);
    const underscore = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('_')}`);
    assert.equal(underscore.json.total, 0);

    // FTS 예약어/따옴표 포함 검색이 500 없이 처리
    const quote = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('"바이노" OR')}`);
    assert.equal(quote.status, 200);

    // 정렬/페이징 검증
    const paged = await api(base, 'GET', '/api/v1/works?sort=rating_desc&limit=2&page=1');
    assert.equal(paged.json.items.length, 2);
    assert.equal(paged.json.items[0].id, ids.w1);
    assert.equal(paged.json.total, 5);
    const page2 = await api(base, 'GET', '/api/v1/works?sort=rating_desc&limit=2&page=2');
    assert.equal(page2.json.items[0].id, ids.w4);
    assert.equal(page2.json.page, 2);

    const byType = await api(base, 'GET', '/api/v1/works?type=video,image');
    assert.equal(byType.json.total, 2);
    const byStatus = await api(base, 'GET', '/api/v1/works?status=unseen');
    assert.deepEqual(byStatus.json.items.map((i) => i.id).sort((a, b) => a - b), [ids.w2, ids.w6]);
    const minRating = await api(base, 'GET', '/api/v1/works?min_rating=4');
    assert.deepEqual(minRating.json.items.map((i) => i.id).sort((a, b) => a - b), [ids.w1, ids.w3]);
    const age = await api(base, 'GET', '/api/v1/works?age_rating=r18');
    assert.equal(age.json.total, 1);
    const person = await api(base, 'GET', `/api/v1/works?person_id=${ids.voice}&role=voice`);
    assert.equal(person.json.total, 2);
    const personIll = await api(base, 'GET', `/api/v1/works?person_id=${ids.ill}&role=voice`);
    assert.equal(personIll.json.total, 0);

    for (const bad of ['sort=bad', 'limit=0', 'limit=101', 'page=0', 'tags_all=abc', 'type=bad', 'status=bad', 'role=bad', 'min_rating=6', 'age_rating=bad']) {
      const r = await api(base, 'GET', `/api/v1/works?${bad}`);
      assert.equal(r.status, 400, bad);
      assert.equal(r.json.error.code, 'VALIDATION_ERROR', bad);
      assert.ok(r.json.error.message, bad);
    }
  });
});

test('상세 조회 / by-code / 404', async () => {
  await withApp(async ({ base, ids }) => {
    const d = await api(base, 'GET', `/api/v1/works/${ids.w1}`);
    assert.equal(d.status, 200);
    assert.equal(d.json.work_code, 'RJ01000001');
    assert.equal(d.json.title, '테스트 음성 작품');
    assert.equal(d.json.folder_name, 'RJ01000001');
    assert.equal(d.json.primary_type, 'audio');
    assert.equal(d.json.primary_type_override, false);
    assert.equal(d.json.user_state.status, 'in_progress');
    assert.equal(d.json.user_state.memo, '잠자기 전 듣기');
    assert.equal(d.json.tags.length, 2);
    assert.deepEqual(d.json.people.map((p) => `${p.name}:${p.role}`).sort(), ['성우하나:voice', '일러레둘:illustrator']);
    assert.equal(d.json.assets.length, 1);
    assert.equal(d.json.assets[0].url, `/api/v1/assets/${ids.a1}`);
    // 자연어 숫자 정렬: e34_01 -> e34_02 -> e34_10
    assert.deepEqual(d.json.media_files.audio.map((f) => f.id), [ids.f1, ids.f2, ids.f3]);
    assert.equal(d.json.media_files.subtitle.length, 1);
    const sub = d.json.media_files.subtitle[0];
    assert.equal(sub.id, ids.s1);
    assert.equal(sub.paired_media_id, ids.f1);
    assert.equal(sub.subtitle_url, `/api/v1/files/${ids.s1}/subtitle?format=vtt`);
    const audio1 = d.json.media_files.audio[0];
    assert.deepEqual(audio1.subtitle_file_ids, [ids.s1]);
    assert.equal(audio1.stream_url, `/api/v1/files/${ids.f1}/stream`);
    assert.equal(audio1.download_url, `/api/v1/files/${ids.f1}/download`);
    assert.equal(audio1.progress, null);

    // 대문자/소문자 코드 모두 허용
    const byCode = await api(base, 'GET', '/api/v1/works/by-code/rj01000001');
    assert.equal(byCode.status, 200);
    assert.equal(byCode.json.id, ids.w1);
    const byCodeUpper = await api(base, 'GET', '/api/v1/works/by-code/RJ01000001');
    assert.equal(byCodeUpper.json.id, ids.w1);

    const noCode = await api(base, 'GET', '/api/v1/works/by-code/RJ99999999');
    assert.equal(noCode.status, 404);
    assert.equal(noCode.json.error.code, 'NOT_FOUND');
    const noId = await api(base, 'GET', '/api/v1/works/99999');
    assert.equal(noId.status, 404);
    const badId = await api(base, 'GET', '/api/v1/works/abc');
    assert.equal(badId.status, 400);
    const unknownPath = await api(base, 'GET', '/api/v1/nope');
    assert.equal(unknownPath.status, 404);
    assert.equal(unknownPath.json.error.code, 'NOT_FOUND');
  });
});

test('AC-API-3: state PATCH / 태그 추가·해제 후 works_fts 가 즉시 동기화된다', async () => {
  await withApp(async ({ base, ids }) => {
    // W2 는 user_state 행이 없음 → PATCH 로 생성
    const patched = await api(base, 'PATCH', `/api/v1/works/${ids.w2}/state`, {
      body: { status: 'in_progress', rating: 4, memo: '메모FTS검색키워드' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.user_state.status, 'in_progress');
    assert.equal(patched.json.user_state.rating, 4);
    assert.equal(patched.json.user_state.memo, '메모FTS검색키워드');

    const memoSearch = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('메모FTS')}`);
    assert.equal(memoSearch.json.total, 1);
    assert.equal(memoSearch.json.items[0].id, ids.w2);

    // primary_type 수동 오버라이드
    const typeOverride = await api(base, 'PATCH', `/api/v1/works/${ids.w2}/state`, { body: { primary_type: 'audio' } });
    assert.equal(typeOverride.status, 200);
    assert.equal(typeOverride.json.primary_type, 'audio');
    assert.equal(typeOverride.json.primary_type_override, true);
    const audioType = await api(base, 'GET', '/api/v1/works?type=audio');
    assert.ok(audioType.json.items.some((i) => i.id === ids.w2));

    // rating 초기화(null)
    const cleared = await api(base, 'PATCH', `/api/v1/works/${ids.w2}/state`, { body: { rating: null } });
    assert.equal(cleared.json.user_state.rating, null);

    // 사용자 태그 추가
    const added = await api(base, 'POST', `/api/v1/works/${ids.w2}/tags`, { body: { name: '커스텀태그' } });
    assert.equal(added.status, 201);
    assert.equal(added.json.tag.source, 'user');
    assert.equal(added.json.tag.name, '커스텀태그');
    const newTagId = added.json.tag.id;

    const tagSearch = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('커스텀태')}`);
    assert.equal(tagSearch.json.total, 1);
    assert.equal(tagSearch.json.items[0].id, ids.w2);
    assert.ok(tagSearch.json.items[0].tags.some((t) => t.id === newTagId));

    // 같은 태그 재연결은 중복 없이 처리
    const again = await api(base, 'POST', `/api/v1/works/${ids.w2}/tags`, { body: { name: '커스텀태그' } });
    assert.equal(again.status, 201);
    assert.equal(again.json.tag.id, newTagId);
    const detail = await api(base, 'GET', `/api/v1/works/${ids.w2}`);
    assert.equal(detail.json.tags.filter((t) => t.id === newTagId).length, 1);

    // 태그 연결 해제 → FTS 즉시 반영
    const removed = await api(base, 'DELETE', `/api/v1/works/${ids.w2}/tags/${newTagId}`);
    assert.equal(removed.status, 204);
    const afterRemove = await api(base, 'GET', `/api/v1/works?q=${encodeURIComponent('커스텀태')}`);
    assert.equal(afterRemove.json.total, 0);

    const removedAgain = await api(base, 'DELETE', `/api/v1/works/${ids.w2}/tags/${newTagId}`);
    assert.equal(removedAgain.status, 404);

    // 검증 오류
    for (const body of [{ status: 'bad' }, { rating: 6 }, { rating: 0 }, { rating: 2.5 }, { memo: 123 }, { primary_type: 'bad' }, { unknown: 1 }, {}]) {
      const r = await api(base, 'PATCH', `/api/v1/works/${ids.w1}/state`, { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    const noWork = await api(base, 'PATCH', '/api/v1/works/99999/state', { body: { status: 'done' } });
    assert.equal(noWork.status, 404);
    const badTag = await api(base, 'POST', `/api/v1/works/${ids.w2}/tags`, { body: { name: '   ' } });
    assert.equal(badTag.status, 400);
    const noWorkTag = await api(base, 'POST', '/api/v1/works/99999/tags', { body: { name: 'x' } });
    assert.equal(noWorkTag.status, 404);
  });
});

test('AC-API-4 / AC-API-5: Range 스트리밍 206 정상 응답, 초과 시 416 + 에러 JSON', async () => {
  await withApp(async ({ base, ids, audioData }) => {
    const partial = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=0-1023' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('accept-ranges'), 'bytes');
    assert.equal(partial.headers.get('content-range'), 'bytes 0-1023/4096');
    assert.equal(partial.headers.get('content-length'), '1024');
    assert.equal(partial.headers.get('content-type'), 'audio/mpeg');
    assert.deepEqual(partial.body, audioData.subarray(0, 1024));

    // 열린 범위: bytes=4000-
    const open = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=4000-' } });
    assert.equal(open.status, 206);
    assert.equal(open.headers.get('content-range'), 'bytes 4000-4095/4096');
    assert.equal(open.headers.get('content-length'), '96');
    assert.deepEqual(open.body, audioData.subarray(4000));

    // 접미 범위: bytes=-10
    const suffix = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=-10' } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), 'bytes 4086-4095/4096');
    assert.deepEqual(suffix.body, audioData.subarray(4086));

    // 끝 범위가 파일 크기 초과 → 마지막 바이트로 클램프
    const clamp = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=4000-99999' } });
    assert.equal(clamp.status, 206);
    assert.equal(clamp.headers.get('content-range'), 'bytes 4000-4095/4096');

    // Range 없음 → 200 전체
    const full = await api(base, 'GET', mediaUrl(ids.f1, 'stream'));
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('content-length'), '4096');
    assert.deepEqual(full.body, audioData);

    // 파일 크기를 벗어나는 Range → 416 + RANGE_NOT_SATISFIABLE + Content-Range: bytes */size
    const over = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=999999999999-' } });
    assert.equal(over.status, 416);
    assert.equal(over.headers.get('content-range'), 'bytes */4096');
    assert.equal(over.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(over.json.error.code, 'RANGE_NOT_SATISFIABLE');
    assert.ok(over.json.error.message);

    const over2 = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=5000-6000' } });
    assert.equal(over2.status, 416);
    assert.equal(over2.json.error.code, 'RANGE_NOT_SATISFIABLE');

    const malformed = await api(base, 'GET', mediaUrl(ids.f1, 'stream'), { headers: { Range: 'bytes=abc-def' } });
    assert.equal(malformed.status, 416);

    const missingFile = await api(base, 'GET', mediaUrl(99999, 'stream'));
    assert.equal(missingFile.status, 404);
    assert.equal(missingFile.json.error.code, 'NOT_FOUND');
  });
});

test('AC-API-6: 자막 WebVTT 변환은 text/vtt; charset=utf-8 와 WEBVTT 로 시작한다 (CP949 자동 감지)', async () => {
  await withApp(async ({ base, ids }) => {
    const r = await api(base, 'GET', mediaUrl(ids.s1, 'subtitle') + '?format=vtt');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/vtt; charset=utf-8');
    assert.ok(r.text.startsWith('WEBVTT'));
    assert.match(r.text, /00:00:01\.000 --> 00:00:02\.000/);
    assert.match(r.text, /안녕하세요/);
    assert.match(r.text, /두 번째 줄/);
    assert.match(r.text, /00:00:03\.000 --> 00:00:04\.500/);

    // format 생략 시 기본 vtt
    const noFormat = await api(base, 'GET', mediaUrl(ids.s1, 'subtitle'));
    assert.equal(noFormat.status, 200);
    assert.ok(noFormat.text.startsWith('WEBVTT'));

    const badFormat = await api(base, 'GET', mediaUrl(ids.s1, 'subtitle') + '?format=srt');
    assert.equal(badFormat.status, 400);
    assert.equal(badFormat.json.error.code, 'VALIDATION_ERROR');

    const notSubtitle = await api(base, 'GET', mediaUrl(ids.f1, 'subtitle') + '?format=vtt');
    assert.equal(notSubtitle.status, 400);
  });
});

test('다운로드: Content-Disposition RFC5987 파일명과 원본 바이트 반환', async () => {
  await withApp(async ({ base, ids, audioData }) => {
    const r = await api(base, 'GET', mediaUrl(ids.f1, 'download'));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-length'), '4096');
    const cd = r.headers.get('content-disposition');
    assert.ok(cd.startsWith('attachment;'));
    assert.ok(cd.includes(`filename*=UTF-8''${encodeURIComponent('e34_01_たっぷり.mp3')}`), cd);
    assert.match(cd, /filename="[^"]+"/);
    assert.deepEqual(r.body, audioData);
  });
});

test('AC-API-7: 진행률 저장 후 재조회·이어보기(/continue)에 반영된다', async () => {
  await withApp(async ({ base, ids }) => {
    const put = await api(base, 'PUT', mediaUrl(ids.v1, 'progress'), {
      body: { position_sec: 12.5, page_index: 0, page_total: null, is_completed: false },
    });
    assert.equal(put.status, 200);
    assert.equal(put.json.progress.position_sec, 12.5);
    assert.equal(put.json.progress.is_completed, false);
    assert.ok(put.json.progress.updated_at);

    const cont = await api(base, 'GET', '/api/v1/continue');
    assert.equal(cont.status, 200);
    assert.equal(cont.json.items.length, 1);
    const entry = cont.json.items[0];
    assert.equal(entry.work.id, ids.w2);
    assert.equal(entry.file.id, ids.v1);
    assert.equal(entry.progress.position_sec, 12.5);
    assert.equal(entry.progress.is_completed, false);

    // 상세 재조회 시 파일 진행률 유지
    const detail = await api(base, 'GET', `/api/v1/works/${ids.w2}`);
    assert.equal(detail.json.media_files.video[0].progress.position_sec, 12.5);

    // last_opened_at 이 갱신되어 last_opened_desc 정렬에서 W2 가 맨 앞
    const sorted = await api(base, 'GET', '/api/v1/works?sort=last_opened_desc');
    assert.equal(sorted.json.items[0].id, ids.w2);

    // 페이지형 진행률 (완료 처리)
    const page = await api(base, 'PUT', mediaUrl(ids.i1, 'progress'), {
      body: { page_index: 3, page_total: 10, is_completed: true },
    });
    assert.equal(page.status, 200);
    assert.equal(page.json.progress.page_index, 3);
    assert.equal(page.json.progress.page_total, 10);
    assert.equal(page.json.progress.is_completed, true);
    const cont2 = await api(base, 'GET', '/api/v1/continue');
    assert.deepEqual(cont2.json.items.map((i) => i.file.id), [ids.v1]);

    // 완료로 갱신하면 이어보기에서 제외
    const done = await api(base, 'PUT', mediaUrl(ids.v1, 'progress'), { body: { is_completed: true } });
    assert.equal(done.status, 200);
    const cont3 = await api(base, 'GET', '/api/v1/continue');
    assert.equal(cont3.json.items.length, 0);

    // 검증 오류
    for (const body of [{ position_sec: -1 }, { page_index: -1 }, { page_index: 1.5 }, { page_total: 'x' }, { is_completed: 'yes' }, { unknown: 1 }, {}]) {
      const r = await api(base, 'PUT', mediaUrl(ids.v1, 'progress'), { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    const missing = await api(base, 'PUT', mediaUrl(99999, 'progress'), { body: { position_sec: 1 } });
    assert.equal(missing.status, 404);
  });
});

test('AC-API-8: Path Traversal 은 403 PATH_OUTSIDE_ROOT, 비-loopback open-local 은 403 FORBIDDEN_REMOTE_ACTION', async () => {
  const opened = [];
  const ctx = setup();
  const srv = await startServer(ctx.env, { openLocal: (dir) => opened.push(dir) });
  try {
    const { ids, db, rootId, outsideDir, mediaDir } = ctx;
    const base = srv.baseUrl;
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret');

    // 1) '../' 로 루트 외부를 가리키는 DB 레코드
    const traversalRel = '../outside/secret.txt';
    const travFile = Number(
      db
        .prepare(
          "INSERT INTO media_files (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind, mime_type, size_bytes) VALUES (?, ?, ?, '', 'secret.txt', 'txt', 'document', 'text/plain', 10)",
        )
        .run(ids.w1, rootId, traversalRel).lastInsertRowid,
    );
    const trav = await api(base, 'GET', mediaUrl(travFile, 'stream'));
    assert.equal(trav.status, 403);
    assert.equal(trav.json.error.code, 'PATH_OUTSIDE_ROOT');
    assert.equal(typeof trav.json.error.message, 'string');
    assert.equal(typeof trav.json.error.details, 'object');

    const travDown = await api(base, 'GET', mediaUrl(travFile, 'download'));
    assert.equal(travDown.status, 403);
    assert.equal(travDown.json.error.code, 'PATH_OUTSIDE_ROOT');

    const travAsset = Number(
      db
        .prepare("INSERT INTO work_assets (work_id, asset_kind, storage_root_id, rel_path, mime_type) VALUES (?, 'sample', ?, ?, 'image/jpeg')")
        .run(ids.w1, rootId, traversalRel).lastInsertRowid,
    );
    const assetRes = await api(base, 'GET', `/api/v1/assets/${travAsset}`);
    assert.equal(assetRes.status, 403);
    assert.equal(assetRes.json.error.code, 'PATH_OUTSIDE_ROOT');

    // 2) 루트 밖을 가리키는 심볼릭 링크 (권한이 있으면 검증, 없으면 생략)
    let symlinkCreated = false;
    try {
      fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(mediaDir, 'evil_link.txt'), 'file');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const linkFile = Number(
        db
          .prepare(
            "INSERT INTO media_files (work_id, storage_root_id, rel_path, archive_entry_path, file_name, ext, media_kind, mime_type, size_bytes) VALUES (?, ?, 'evil_link.txt', '', 'evil_link.txt', 'txt', 'document', 'text/plain', 10)",
          )
          .run(ids.w1, rootId).lastInsertRowid,
      );
      const linkRes = await api(base, 'GET', mediaUrl(linkFile, 'stream'));
      assert.equal(linkRes.status, 403);
      assert.equal(linkRes.json.error.code, 'PATH_OUTSIDE_ROOT');
    } else {
      console.log('[AC-API-8] symlink 생성 권한 없음 → symlink 탈출 검증은 생략');
    }

    // 3) open-local: loopback 허용 (spawn 은 스텁)
    const okOpen = await api(base, 'POST', `/api/v1/works/${ids.w1}/open-local`);
    assert.equal(okOpen.status, 200);
    assert.equal(okOpen.json.opened, true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0], fs.realpathSync.native(path.join(mediaDir, 'RJ01000001')));

    const noWork = await api(base, 'POST', '/api/v1/works/99999/open-local');
    assert.equal(noWork.status, 404);

    // 4) 비-loopback 요청 차단: LAN IPv4 로 접속 (불가한 환경이면 단위 검증만)
    const lanIps = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal) lanIps.push(a.address);
      }
    }
    let remoteTested = false;
    for (const ip of lanIps) {
      const srvAll = await startServer(ctx.env, { host: '0.0.0.0', openLocal: (dir) => opened.push(dir) });
      try {
        const r = await api(`http://${ip}:${srvAll.port}`, 'POST', `/api/v1/works/${ids.w1}/open-local`);
        remoteTested = true;
        assert.equal(r.status, 403);
        assert.equal(r.json.error.code, 'FORBIDDEN_REMOTE_ACTION');
        assert.equal(opened.length, 1, '원격 요청에서는 openLocal 이 호출되면 안 된다');
        break;
      } catch (err) {
        if (err instanceof assert.AssertionError) throw err;
        // 네트워크 접근 불가 → 다음 IP 시도
      } finally {
        await srvAll.close();
      }
    }
    if (!remoteTested) {
      console.log('[AC-API-8] 비-loopback 네트워크 접속 불가 → isLoopbackAddress 단위 검증으로 대체');
    }
    assert.equal(isLoopbackAddress('127.0.0.1'), true);
    assert.equal(isLoopbackAddress('127.0.0.5'), true);
    assert.equal(isLoopbackAddress('::1'), true);
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackAddress('192.168.0.10'), false);
    assert.equal(isLoopbackAddress('::ffff:192.168.0.10'), false);
    assert.equal(isLoopbackAddress('10.0.0.1'), false);
    assert.equal(isLoopbackAddress(''), false);
  } finally {
    await srv.close();
    ctx.env.cleanup();
  }
});

test('자산 서빙: ETag / Cache-Control / 304 / 404', async () => {
  await withApp(async ({ base, ids, db, rootId, ...ctx }) => {
    const r = await api(base, 'GET', `/api/v1/assets/${ids.a1}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=86400');
    const etag = r.headers.get('etag');
    assert.ok(etag);
    assert.equal(r.body.length, 8);

    const cached = await api(base, 'GET', `/api/v1/assets/${ids.a1}`, { headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.body.length, 0);

    const missing = await api(base, 'GET', '/api/v1/assets/99999');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, 'NOT_FOUND');

    // DB 레코드는 있으나 디스크 파일 누락 → 404
    const goneId = Number(
      db
        .prepare("INSERT INTO work_assets (work_id, asset_kind, storage_root_id, rel_path, mime_type) VALUES (?, 'sample', ?, 'covers/missing.jpg', 'image/jpeg')")
        .run(ids.w1, rootId).lastInsertRowid,
    );
    const gone = await api(base, 'GET', `/api/v1/assets/${goneId}`);
    assert.equal(gone.status, 404);
    assert.equal(gone.json.error.code, 'NOT_FOUND');
  });
});

test('패싯·통계·관리 API 검증', async () => {
  await withApp(async ({ base, ids, db }) => {
    // /tags
    const tags = await api(base, 'GET', '/api/v1/tags?sort=count_desc');
    assert.equal(tags.status, 200);
    const binaural = tags.json.items.find((t) => t.id === ids.tagId.binaural);
    assert.equal(binaural.work_count, 3);
    assert.equal(binaural.source, 'dlsite');
    const userTags = await api(base, 'GET', '/api/v1/tags?source=user');
    assert.deepEqual(userTags.json.items.map((t) => t.name), ['즐겨찾기']);
    const tagsQ = await api(base, 'GET', `/api/v1/tags?q=${encodeURIComponent('바이노')}`);
    assert.equal(tagsQ.json.items.length, 1);
    assert.equal((await api(base, 'GET', '/api/v1/tags?source=bad')).status, 400);

    // /circles
    const circles = await api(base, 'GET', '/api/v1/circles');
    assert.equal(circles.json.items.length, 1);
    assert.equal(circles.json.items[0].name, '서클A');
    assert.equal(circles.json.items[0].work_count, 2);
    const circleQ = await api(base, 'GET', `/api/v1/circles?q=${encodeURIComponent('없는서클')}`);
    assert.equal(circleQ.json.items.length, 0);

    // /people
    const people = await api(base, 'GET', '/api/v1/people?role=voice');
    assert.equal(people.json.items.length, 1);
    assert.equal(people.json.items[0].name, '성우하나');
    assert.equal(people.json.items[0].work_count, 2);
    const peopleAll = await api(base, 'GET', '/api/v1/people');
    assert.equal(peopleAll.json.items.length, 2);
    assert.equal(peopleAll.json.items[0].work_count, 2);
    assert.equal((await api(base, 'GET', '/api/v1/people?role=bad')).status, 400);

    // /series
    const series = await api(base, 'GET', '/api/v1/series');
    assert.equal(series.json.items.length, 1);
    assert.equal(series.json.items[0].name, '시리즈1');
    assert.equal(series.json.items[0].work_count, 1);

    // /stats
    const stats = await api(base, 'GET', '/api/v1/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.works_total, 5);
    assert.equal(stats.json.by_primary_type.audio, 2);
    assert.equal(stats.json.by_primary_type.video, 1);
    assert.equal(stats.json.by_primary_type.image, 1);
    assert.equal(stats.json.by_primary_type.game, 1);
    assert.equal(stats.json.by_primary_type.other, 0);
    assert.equal(stats.json.missing_works, 1);
    assert.equal(stats.json.meta.ok, 5);
    assert.equal(stats.json.meta.pending, 1);
    assert.equal(stats.json.last_scan_at, null);

    // fetch-logs: 기본은 실패/삭제/차단만
    logFetch(db, { workCode: 'RJ01000001', stage: 'dlsite_fetch', status: 'ok', httpStatus: 200 });
    logFetch(db, { workCode: 'RJ01000002', stage: 'dlsite_fetch', status: 'not_found', httpStatus: 404, message: 'HTTP 404' });
    logFetch(db, { workCode: 'RJ01000003', stage: 'dlsite_fetch', status: 'deleted', httpStatus: 410, message: 'HTTP 410' });
    logFetch(db, { workCode: 'RJ01000004', stage: 'dlsite_fetch', status: 'rate_limited', httpStatus: 429, message: 'HTTP 429' });
    logFetch(db, { workCode: 'RJ01000006', stage: 'dlsite_fetch', status: 'error', httpStatus: 500, message: 'HTTP 500' });

    const logs = await api(base, 'GET', '/api/v1/admin/fetch-logs');
    assert.equal(logs.status, 200);
    assert.equal(logs.json.total, 4);
    assert.ok(logs.json.items.every((l) => l.status !== 'ok'));
    const logsOk = await api(base, 'GET', '/api/v1/admin/fetch-logs?status=ok');
    assert.equal(logsOk.json.total, 1);
    const logsCode = await api(base, 'GET', '/api/v1/admin/fetch-logs?status=error,not_found&work_code=RJ01000002');
    assert.equal(logsCode.json.items.length, 1);
    assert.equal(logsCode.json.items[0].status, 'not_found');
    const logsLimit = await api(base, 'GET', '/api/v1/admin/fetch-logs?limit=2');
    assert.equal(logsLimit.json.items.length, 2);
    assert.equal(logsLimit.json.total, 4);
    assert.equal((await api(base, 'GET', '/api/v1/admin/fetch-logs?status=bad')).status, 400);

    const noJob = await api(base, 'GET', '/api/v1/admin/jobs/99999');
    assert.equal(noJob.status, 404);
    assert.equal(noJob.json.error.code, 'NOT_FOUND');

    const badScan = await api(base, 'POST', '/api/v1/admin/scan', { body: { root_id: 99999 } });
    assert.equal(badScan.status, 404);
    const badScanField = await api(base, 'POST', '/api/v1/admin/scan', { body: { nope: 1 } });
    assert.equal(badScanField.status, 400);

    // 2단계 예약 엔드포인트(archive-entries)는 1단계에서 404
    const archive = await api(base, 'GET', `/api/v1/works/${ids.w1}/archive-entries?file_id=${ids.f1}`);
    assert.equal(archive.status, 404);
  });
});
