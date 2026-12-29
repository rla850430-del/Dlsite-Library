import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createEnv, startServer, api } from './helpers.js';
import { AiParseError, buildTranslationPrompt, isValidAiJobId, parseTranslationsText, resolveOpenCodeBin } from '../src/services/ai-translate.js';

// 테스트용 가짜 OpenCode CLI. fake-config.json 으로 동작을 바꾸고, generate 호출을 calls.jsonl 에 기록한다.
const FAKE_CLI = `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const cfgPath = path.join(dir, 'fake-config.json');
const readCfg = () => JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const writeCfg = (c) => fs.writeFileSync(cfgPath, JSON.stringify(c, null, 2));
const out = (obj) => { process.stdout.write(JSON.stringify(obj)); process.exit(0); };
const fail = (obj, stderr) => { if (stderr) process.stderr.write(stderr + '\\n'); process.stdout.write(JSON.stringify(obj)); process.exit(1); };

const args = process.argv.slice(2);
const apiPath = args[2] || '';
const dataIdx = args.indexOf('--data');
const payload = dataIdx >= 0 ? JSON.parse(args[dataIdx + 1]) : null;
const cfg = readCfg();

if (apiPath === '/api/model') {
  if (cfg.mode === 'unavailable') fail({ _tag: 'ServiceUnavailableError', message: 'service unavailable' }, 'HTTP 503 Service Unavailable');
  out({
    location: {},
    data: [
      { id: 'model-a', providerID: 'opencode-go', type: 'chat', name: 'Model A', enabled: true },
      { id: 'model-b', providerID: 'opencode-go', type: 'chat', name: 'Model B', enabled: true },
      { id: 'off', providerID: 'opencode-go', type: 'chat', name: 'Off', enabled: false },
      { id: 'pic', providerID: 'opencode-go', type: 'image', name: 'Pic' },
    ],
  });
}
if (apiPath === '/api/model/default') {
  out({ location: {}, data: cfg.noDefault ? null : { id: 'model-a', providerID: 'opencode-go', name: 'Model A' } });
}
if (apiPath === '/api/experimental/generate/text') {
  const prompt = String((payload && payload.prompt) || '');
  const marker = '입력:\\n';
  const idx = prompt.lastIndexOf(marker);
  let items = [];
  try { items = JSON.parse(prompt.slice(idx + marker.length)); } catch { items = []; }
  const cur = readCfg();
  cur.generateCalls = (cur.generateCalls || 0) + 1;
  writeCfg(cur);
  fs.appendFileSync(
    path.join(dir, 'calls.jsonl'),
    JSON.stringify({ model: payload.model || null, itemCount: items.length, ids: items.map((i) => i.id), call: cur.generateCalls }) + '\\n',
  );
  if (cur.mode === 'unavailable') fail({ _tag: 'ServiceUnavailableError', message: 'service unavailable' }, 'HTTP 503 Service Unavailable');
  if (cur.mode === 'rate-limit') fail({ _tag: 'ProviderRequestError', message: 'rate limit exceeded' }, 'HTTP 429 Too Many Requests');
  if (cur.mode === 'slow') {
    setTimeout(() => {
      out({ data: { text: JSON.stringify({ translations: items.map((it) => ({ id: it.id, ko: '번역 ' + it.text })) }) } });
    }, cur.slowMs || 5000);
  } else if (cur.mode === 'bad-json-once' && cur.generateCalls === 1) {
    out({ data: { text: '죄송합니다. JSON 형식이 아닙니다.' } });
  } else if (cur.mode === 'bad-json-always') {
    out({ data: { text: 'not json at all' } });
  } else {
    let list = items.map((it) => ({ id: it.id, ko: (cur.koMap && cur.koMap[String(it.id)]) || (cur.prefix || '번역 ') + it.text }));
    if (cur.omitFirst && list.length > 1) list = list.slice(1);
    out({ data: { text: JSON.stringify({ translations: list }) } });
  }
}
fail({ _tag: 'NotFoundError', message: 'unknown path ' + apiPath }, 'HTTP 404 Not Found');
`;

function setupFake(env, config = {}) {
  const cliPath = path.join(env.dir, 'fake-opencode.mjs');
  fs.writeFileSync(cliPath, FAKE_CLI, 'utf8');
  fs.writeFileSync(path.join(env.dir, 'fake-config.json'), JSON.stringify({ mode: 'ok', ...config }), 'utf8');
  return cliPath;
}

function patchFake(env, patch) {
  const p = path.join(env.dir, 'fake-config.json');
  const cur = JSON.parse(fs.readFileSync(p, 'utf8'));
  fs.writeFileSync(p, JSON.stringify({ ...cur, ...patch }), 'utf8');
}

function readCalls(env) {
  const p = path.join(env.dir, 'calls.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
}

function insertWork(db, rootId, code, relPath, title) {
  return Number(
    db
      .prepare(
        `INSERT INTO works (work_code, source, storage_root_id, rel_path, title, primary_type, age_rating, release_date,
                            meta_status, is_missing, added_at, updated_at)
         VALUES (?, 'dlsite', ?, ?, ?, 'audio', 'r18', '2026-01-01', 'ok', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run(code, rootId, relPath, title).lastInsertRowid,
  );
}

async function waitJob(baseUrl, jobId, timeoutMs = 8000) {
  const start = Date.now();
  for (;;) {
    const r = await api(baseUrl, 'GET', `/api/v1/translations/ai/jobs/${jobId}`);
    assert.equal(r.status, 200, r.text);
    if (r.json.status !== 'running') return r.json;
    if (Date.now() - start > timeoutMs) throw new Error(`AI job timeout: ${r.text}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

test('AI 번역: 상태·모델 목록·작업 실행 → 검증 후 즉시 적용·백업·FTS·증분/원문 변경', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w1 = insertWork(db, rootId, 'RJ60000001', 'A-Z/A/서클/작품 하나 RJ60000001', '원제 하나');
    const w2 = insertWork(db, rootId, 'RJ60000002', 'A-Z/A/서클/작품 둘 RJ60000002', '원제 둘');
    const w3 = insertWork(db, rootId, 'RJ60000003', 'A-Z/A/서클/작품 셋 RJ60000003', '원제 셋');
    const w4 = insertWork(db, rootId, 'RJ60000004', 'A-Z/A/서클/작품 넷 RJ60000004', '원제 넷');
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w1, t1);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w2, t2);

    const cliPath = setupFake(env);
    srv = await startServer(env, { opencodeBin: cliPath, opencodeBatchSize: 2 });

    // 상태·모델 목록(비활성·비채팅 모델 제외)
    const st = await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/status');
    assert.equal(st.status, 200, st.text);
    assert.equal(st.json.available, true);
    assert.equal(st.json.reason, null);
    assert.equal(st.json.default_model, 'opencode-go/model-a');
    assert.equal(st.json.default_name, 'Model A');
    assert.deepEqual(st.json.models.map((m) => m.id), ['opencode-go/model-a', 'opencode-go/model-b']);
    assert.deepEqual(st.json.models[1], { id: 'opencode-go/model-b', name: 'Model B' });

    // 첫 작업: 선택 모델·제목 3건·배치 2 → 호출 2회
    const start1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], scope: 'untranslated', limit: 3, model: 'opencode-go/model-b' },
    });
    assert.equal(start1.status, 202, start1.text);
    assert.equal(start1.json.job_id, start1.json.job.id);
    assert.match(start1.json.job_id, /^ai-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/);
    const job1 = await waitJob(srv.baseUrl, start1.json.job_id);
    assert.equal(job1.status, 'completed');
    assert.equal(job1.model, 'opencode-go/model-b');
    assert.equal(job1.model_source, 'selected');
    assert.equal(job1.total_items, 3);
    assert.equal(job1.done_items, 3);
    assert.equal(job1.applied, 3);
    assert.equal(job1.skipped, 0);
    assert.equal(job1.failed, 0);
    assert.equal(job1.fts_rebuilt, 3);
    assert.equal(job1.batches_total, 2);
    assert.equal(job1.batches_done, 2);
    assert.equal(job1.applied_items.length, 3);
    assert.equal(job1.applied_items[0].action, 'new');
    assert.match(job1.backup_dir, /^pre-title-import-\d{8}-\d{6}(?:-\d+)?$/);
    assert.equal(job1.backup_files.length, 2);
    for (const f of job1.backup_files) assert.ok(fs.existsSync(path.join(env.dir, 'backup', job1.backup_dir, f)), f);
    assert.ok(fs.existsSync(path.join(env.dir, 'backup', job1.backup_dir)));
    assert.equal(job1.finished_at !== null, true);
    assert.deepEqual(job1.skipped_by_reason, {});
    assert.deepEqual(job1.failed_by_reason, {});
    // 작업 결과 파일(사유·내역 포함)이 translationsDir/ai-jobs/<id>.json 으로 저장된다
    const savedJob1 = JSON.parse(fs.readFileSync(path.join(env.dir, 'translations', 'ai-jobs', `${job1.id}.json`), 'utf8'));
    assert.equal(savedJob1.id, job1.id);
    assert.equal(savedJob1.status, 'completed');
    assert.equal(savedJob1.applied, 3);
    assert.deepEqual(savedJob1.skipped_by_reason, {});
    assert.ok(!/apikey|api_key|secret/i.test(JSON.stringify(savedJob1)));
    assert.ok(!JSON.stringify(savedJob1).includes('prompt'));

    const titleRow = (id) => {
      const r = db.prepare('SELECT title_ko, source_title FROM work_title_translations WHERE work_id = ?').get(id);
      return r ? { ...r } : undefined;
    };
    assert.deepEqual(titleRow(w1), { title_ko: '번역 원제 하나', source_title: '원제 하나' });
    assert.deepEqual(titleRow(w2), { title_ko: '번역 원제 둘', source_title: '원제 둘' });
    assert.deepEqual(titleRow(w3), { title_ko: '번역 원제 셋', source_title: '원제 셋' });
    assert.equal(titleRow(w4), undefined);
    const ftsHit = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ? ORDER BY id").all('"번역 원제 하나"');
    assert.deepEqual(ftsHit.map((r) => r.id), [w1]);

    const calls1 = readCalls(env);
    assert.equal(calls1.length, 2);
    assert.deepEqual(calls1.map((c) => c.itemCount), [2, 1]);
    assert.deepEqual(calls1.map((c) => c.ids), [[w1, w2], [w3]]);
    assert.deepEqual(calls1[0].model, { providerID: 'opencode-go', id: 'model-b' });

    // 두 번째 작업: 기본 모델(생략), 남은 미번역 1건만 대상
    const start2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], limit: 5 },
    });
    assert.equal(start2.status, 202, start2.text);
    const job2 = await waitJob(srv.baseUrl, start2.json.job_id);
    assert.equal(job2.status, 'completed');
    assert.equal(job2.model, 'opencode-go/model-a');
    assert.equal(job2.model_source, 'default');
    assert.equal(job2.total_items, 1);
    assert.equal(job2.applied, 1);
    assert.equal(job2.applied_items[0].id, w4);
    const calls2 = readCalls(env);
    assert.equal(calls2.length, 3);
    assert.deepEqual(calls2[2].model, { providerID: 'opencode-go', id: 'model-a' });
    assert.deepEqual(calls2[2].ids, [w4]);

    // 태그·시리즈: 한 번의 호출로 3건
    const start3 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['tags', 'series'], scope: 'untranslated', limit: 5 },
    });
    assert.equal(start3.status, 202, start3.text);
    const job3 = await waitJob(srv.baseUrl, start3.json.job_id);
    assert.equal(job3.status, 'completed');
    assert.equal(job3.total_items, 3);
    assert.equal(job3.applied, 3);
    assert.equal(job3.batches_total, 2);
    assert.equal(db.prepare('SELECT name_ko FROM tag_translations WHERE tag_id = ?').get(t1).name_ko, '번역 耳かき');
    assert.equal(db.prepare('SELECT name_ko FROM tag_translations WHERE tag_id = ?').get(t2).name_ko, '번역 ASMR');
    assert.equal(db.prepare('SELECT name_ko FROM series_translations WHERE series_id = ?').get(s1).name_ko, '번역 シリーズA');

    // 전부 번역된 상태에서 미번역만 → 400
    const none = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles', 'tags', 'series'] } });
    assert.equal(none.status, 400);
    assert.equal(none.json.error.code, 'VALIDATION_ERROR');

    // 원문 변경 포함: 원문이 바뀐 기존 번역을 AI 로 재번역(덮어쓰기)
    db.prepare("UPDATE works SET title = '원제 하나 변경' WHERE id = ?").run(w1);
    const start4 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], scope: 'changed', limit: 5, model: 'opencode-go/model-a' },
    });
    assert.equal(start4.status, 202, start4.text);
    const job4 = await waitJob(srv.baseUrl, start4.json.job_id);
    assert.equal(job4.status, 'completed');
    assert.equal(job4.scope, 'changed');
    assert.equal(job4.total_items, 1);
    assert.equal(job4.applied, 1);
    assert.equal(job4.applied_items[0].action, 'update');
    assert.equal(job4.applied_items[0].id, w1);
    assert.deepEqual(titleRow(w1), { title_ko: '번역 원제 하나 변경', source_title: '원제 하나 변경' });
    const changedUpdated = db.prepare("SELECT CAST(work_id AS INTEGER) AS id FROM works_fts WHERE works_fts MATCH ?").all('"원제 하나 변경"');
    assert.ok(changedUpdated.some((r) => r.id === w1));

    // 목록(최신순)·단건·없는 작업·잘못된 ID
    const list = await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/jobs');
    assert.equal(list.status, 200);
    assert.equal(list.json.items.length, 4);
    assert.equal(list.json.items[0].id, job4.id);
    const one = await api(srv.baseUrl, 'GET', `/api/v1/translations/ai/jobs/${job1.id}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.id, job1.id);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/jobs/ai-20990101-000000-deadbeef')).status, 404);
    const badId = await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/jobs/not-a-job');
    assert.equal(badId.status, 400);
    // 완료된 작업에 대한 중단 요청은 그대로 상태를 반환(멱등)
    const cancelDone = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${job1.id}/cancel`, { body: {} });
    assert.equal(cancelDone.status, 200);
    assert.equal(cancelDone.json.status, 'completed');
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs/ai-20990101-000000-deadbeef/cancel', { body: {} })).status, 404);
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs/bad/cancel', { body: {} })).status, 400);

    // 잘못된 요청 본문
    const badBodies = [
      { types: [] },
      { types: ['bogus'] },
      { types: 'titles' },
      { scope: 'all' },
      { limit: 0 },
      { limit: 1001 },
      { limit: 1.5 },
      { limit: '20' },
      { all: 'true' },
      { all: 1 },
      { all: true, limit: 0 },
      { provider: 'opencode' }, // OpenAI/Codex 제공자 제거됨 — provider 필드는 허용하지 않는다
      { model: 5 },
      { model: 'nope/nope', types: ['titles'], scope: 'changed' },
      { extra: true },
    ];
    for (const body of badBodies) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR', JSON.stringify(body));
    }
    const badJson = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      raw: '{bad',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(badJson.status, 400);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('AI 번역: 전체(all) 옵션과 유형당 최대 1000건 — 남은 항목을 제한 없이 처리', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const t1 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run().lastInsertRowid);
    const t2 = Number(db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', 'ASMR')").run().lastInsertRowid);
    const s1 = Number(db.prepare("INSERT INTO series (source, name) VALUES ('dlsite', 'シリーズA')").run().lastInsertRowid);
    const w = [];
    for (let i = 1; i <= 5; i += 1) {
      w.push(insertWork(db, rootId, `RJ6300000${i}`, `A-Z/D/서클/작품 ${i} RJ6300000${i}`, `원제 ${i}`));
    }
    db.prepare('UPDATE works SET series_id = ? WHERE id = ?').run(s1, w[0]);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w[0], t1);
    db.prepare('INSERT INTO work_tags (work_id, tag_id) VALUES (?, ?)').run(w[1], t2);

    const cliPath = setupFake(env);
    srv = await startServer(env, { opencodeBin: cliPath, opencodeBatchSize: 2 });

    // all:true — 유형당 건수 제한 없이 5건 전부(배치 2 → 3회 호출)
    const s1r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], scope: 'untranslated', all: true },
    });
    assert.equal(s1r.status, 202, s1r.text);
    assert.equal(s1r.json.job.all, true);
    const job1 = await waitJob(srv.baseUrl, s1r.json.job_id);
    assert.equal(job1.status, 'completed');
    assert.equal(job1.all, true);
    assert.equal(job1.total_items, 5);
    assert.equal(job1.done_items, 5);
    assert.equal(job1.applied, 5);
    assert.equal(job1.failed, 0);
    assert.equal(job1.batches_total, 3);
    assert.equal(job1.batches_done, 3);
    assert.deepEqual(job1.applied_items.map((a) => a.id), w);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c, 5);
    const calls1 = readCalls(env);
    assert.deepEqual(calls1.map((c) => c.ids.length), [2, 2, 1]);

    // all:true + 태그·시리즈 — 남은 3건 전부
    const s2r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['tags', 'series'], all: true },
    });
    assert.equal(s2r.status, 202, s2r.text);
    const job2 = await waitJob(srv.baseUrl, s2r.json.job_id);
    assert.equal(job2.status, 'completed');
    assert.equal(job2.all, true);
    assert.equal(job2.total_items, 3);
    assert.equal(job2.applied, 3);
    assert.equal(job2.batches_total, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tag_translations').get().c, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM series_translations').get().c, 1);

    // 남은 항목이 없으면 all:true 도 400
    const none = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { all: true } });
    assert.equal(none.status, 400);
    assert.equal(none.json.error.code, 'VALIDATION_ERROR');

    // limit 1000(최대) 허용: 새 작품 2건 추가 후 limit 1000 → 남은 2건 처리, all:false
    const w6 = insertWork(db, rootId, 'RJ63000006', 'A-Z/D/서클/작품 6 RJ63000006', '원제 6');
    const w7 = insertWork(db, rootId, 'RJ63000007', 'A-Z/D/서클/작품 7 RJ63000007', '원제 7');
    const s3r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], limit: 1000 },
    });
    assert.equal(s3r.status, 202, s3r.text);
    assert.equal(s3r.json.job.all, false);
    const job3 = await waitJob(srv.baseUrl, s3r.json.job_id);
    assert.equal(job3.status, 'completed');
    assert.equal(job3.all, false);
    assert.equal(job3.limit, 1000);
    assert.equal(job3.total_items, 2);
    assert.equal(job3.applied, 2);
    assert.deepEqual(job3.applied_items.map((a) => a.id), [w6, w7]);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('AI 번역: 중복 실행 방지·중단·JSON 파싱 재시도·실패/건너뜀 처리', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const w1 = insertWork(db, rootId, 'RJ61000001', 'A-Z/B/서클/작품 하나 RJ61000001', '원제 하나');
    const w2 = insertWork(db, rootId, 'RJ61000002', 'A-Z/B/서클/작품 둘 RJ61000002', '원제 둘');
    const w3 = insertWork(db, rootId, 'RJ61000003', 'A-Z/B/서클/작품 셋 RJ61000003', '원제 셋');
    const w4 = insertWork(db, rootId, 'RJ61000004', 'A-Z/B/서클/작품 넷 RJ61000004', '원제 넷');
    const w5 = insertWork(db, rootId, 'RJ61000005', 'A-Z/B/서클/작품 다섯 RJ61000005', '원제 다섯');
    const w6 = insertWork(db, rootId, 'RJ61000006', 'A-Z/B/서클/작품 여섯 RJ61000006', '원제 여섯');
    const count = () => db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c;

    const cliPath = setupFake(env, { mode: 'slow', slowMs: 5000 });
    srv = await startServer(env, { opencodeBin: cliPath, opencodeBatchSize: 20 });

    // 실행 중 중복 시작 → 409
    const s1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 2 } });
    assert.equal(s1.status, 202, s1.text);
    const dup = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 1 } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'CONFLICT');
    assert.equal(dup.json.error.details.job_id, s1.json.job_id);

    // 중단 → cancelled, 반영 0
    const cancel = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${s1.json.job_id}/cancel`, { body: {} });
    assert.equal(cancel.status, 200, cancel.text);
    const cancelled = await waitJob(srv.baseUrl, s1.json.job_id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancel_requested, true);
    assert.equal(cancelled.applied, 0);
    assert.equal(count(), 0);
    // 중단 후에는 새 작업 시작 가능
    patchFake(env, { mode: 'bad-json-once', generateCalls: 0 });
    const s2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 2 } });
    assert.equal(s2.status, 202, s2.text);
    const job2 = await waitJob(srv.baseUrl, s2.json.job_id);
    assert.equal(job2.status, 'completed');
    assert.equal(job2.applied, 2);
    assert.equal(job2.failed, 0);
    assert.equal(count(), 2);
    // 호출 로그: 파싱 실패 후 재시도했으므로 같은 두 항목에 대한 호출이 연속 2회(중단된 첫 작업 호출이 기록됐다면 앞에 1회 더)
    const calls = readCalls(env);
    assert.ok(calls.length === 2 || calls.length === 3, `calls=${calls.length}`);
    assert.deepEqual(calls.slice(-2).map((c) => c.ids), [[w1, w2], [w1, w2]]);

    // 항상 JSON 파싱 실패 → 완료됐지만 failed 2·errors 1, DB 미변경
    patchFake(env, { mode: 'bad-json-always', generateCalls: 0 });
    const s3 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 2 } });
    assert.equal(s3.status, 202, s3.text);
    const job3 = await waitJob(srv.baseUrl, s3.json.job_id);
    assert.equal(job3.status, 'completed');
    assert.equal(job3.applied, 0);
    assert.equal(job3.failed, 2);
    assert.equal(job3.errors.length, 1);
    assert.match(job3.errors[0].message, /JSON/);
    assert.deepEqual(job3.failed_items.map((f) => f.reason), ['api-error', 'api-error']);
    assert.deepEqual(job3.failed_by_reason, { 'api-error': 2 });
    assert.equal(count(), 2);

    // 호출 한도 초과 → failed 2·reason rate-limited
    patchFake(env, { mode: 'rate-limit', generateCalls: 0 });
    const s4 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 2 } });
    assert.equal(s4.status, 202, s4.text);
    const job4 = await waitJob(srv.baseUrl, s4.json.job_id);
    assert.equal(job4.status, 'completed');
    assert.equal(job4.applied, 0);
    assert.equal(job4.failed, 2);
    assert.match(job4.errors[0].message, /rate limit/i);
    assert.deepEqual(job4.failed_items.map((f) => f.reason), ['rate-limited', 'rate-limited']);
    assert.deepEqual(job4.failed_by_reason, { 'rate-limited': 2 });
    assert.equal(count(), 2);

    // 응답 누락(missing-response) → 1건 실패, 1건 반영
    patchFake(env, { mode: 'ok', generateCalls: 0, omitFirst: true });
    const s5 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 2 } });
    assert.equal(s5.status, 202, s5.text);
    const job5 = await waitJob(srv.baseUrl, s5.json.job_id);
    assert.equal(job5.status, 'completed');
    assert.equal(job5.applied, 1);
    assert.equal(job5.failed, 1);
    assert.equal(job5.failed_items[0].reason, 'missing-response');
    assert.equal(job5.failed_items[0].id, w3);
    assert.deepEqual(job5.failed_by_reason, { 'missing-response': 1 });
    assert.equal(db.prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ?').get(w4).title_ko, '번역 원제 넷');

    // 자리표시자("TODO") → 건너뜀, 정상 항목은 반영(앞 단계에서 실패한 w3 포함 미번역 3건: w3, w5, w6)
    patchFake(env, { mode: 'ok', generateCalls: 0, omitFirst: false, koMap: { [String(w5)]: 'TODO', [String(w6)]: '  좋은   번역  ' } });
    const s6 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 3 } });
    assert.equal(s6.status, 202, s6.text);
    const job6 = await waitJob(srv.baseUrl, s6.json.job_id);
    assert.equal(job6.status, 'completed');
    assert.equal(job6.total_items, 3);
    assert.equal(job6.applied, 2);
    assert.equal(job6.skipped, 1);
    assert.deepEqual(job6.skipped_items.map((s) => [s.id, s.reason]), [[w5, 'empty-or-placeholder']]);
    assert.deepEqual(job6.skipped_by_reason, { 'empty-or-placeholder': 1 });
    assert.deepEqual(job6.failed_by_reason, {});
    // 실패했던 w3 재시도 성공 + 공백 정규화 적용
    assert.equal(db.prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ?').get(w3).title_ko, '번역 원제 셋');
    assert.equal(db.prepare('SELECT title_ko FROM work_title_translations WHERE work_id = ?').get(w6).title_ko, '좋은 번역');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations WHERE work_id = ?').get(w5).c, 0);
    assert.equal(count(), 5);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('AI 번역: 관리자 토큰 보호(시작·중단)와 OpenCode 미사용(503)', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  let srv2;
  try {
    insertWork(db, rootId, 'RJ62000001', 'A-Z/C/서클/작품 하나 RJ62000001', '원제 하나');
    const cliPath = setupFake(env);
    srv = await startServer(env, { opencodeBin: cliPath, adminToken: 'ai-secret' });

    // 조회는 토큰 없이 허용
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/status')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/jobs')).status, 200);

    for (const headers of [{}, { 'X-Admin-Token': 'wrong' }]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], limit: 1 }, headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM work_title_translations').get().c, 0);

    const started = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], limit: 1 },
      headers: { 'X-Admin-Token': 'ai-secret' },
    });
    assert.equal(started.status, 202, started.text);
    const jobId = started.json.job_id;
    const noTokCancel = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${jobId}/cancel`, { body: {} });
    assert.equal(noTokCancel.status, 401);
    const done = await waitJob(srv.baseUrl, jobId);
    assert.equal(done.status, 'completed');
    assert.equal(done.applied, 1);
    const cancelWithTok = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${jobId}/cancel`, {
      body: {},
      headers: { Authorization: 'Bearer ai-secret' },
    });
    assert.equal(cancelWithTok.status, 200);
    assert.equal(cancelWithTok.json.status, 'completed');

    await srv.close();
    srv = null;

    // OpenCode CLI 가 없는 경우: 상태 available:false, 시작 요청 503
    srv2 = await startServer(env, { opencodeBin: path.join(env.dir, 'no-such-opencode.exe') });
    const st = await api(srv2.baseUrl, 'GET', '/api/v1/translations/ai/status?refresh=1');
    assert.equal(st.status, 200);
    assert.equal(st.json.available, false);
    assert.match(st.json.reason, /찾을 수 없습니다|ENOENT/);
    assert.deepEqual(st.json.models, []);
    const unavailable = await api(srv2.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], scope: 'changed', limit: 1 } });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.json.error.code, 'OPENCODE_UNAVAILABLE');
  } finally {
    if (srv) await srv.close();
    if (srv2) await srv2.close();
    env.cleanup();
  }
});

test('AI 번역 보조: 프롬프트·응답 파싱·작업 ID·CLI 경로', () => {
  const prompt = buildTranslationPrompt('tags', [{ id: 7, text: '耳かき' }, { id: 8, text: 'ASMR' }]);
  assert.match(prompt, /태그명/);
  assert.match(prompt, /"translations"/);
  assert.ok(prompt.endsWith('입력:\n[{"id":7,"text":"耳かき"},{"id":8,"text":"ASMR"}]'));

  // 평문 JSON / 코드펜스 / 앞뒤 설명이 섞여도 파싱, 공백 정규화
  const m1 = parseTranslationsText('{"translations":[{"id":1,"ko":"  한국어   제목 "},{"id":2,"ko":"ASMR"}]}');
  assert.deepEqual([...m1.entries()], [[1, '한국어 제목'], [2, 'ASMR']]);
  const m2 = parseTranslationsText('```json\n{"translations":[{"id":3,"translation":"다른 키"}]}\n```');
  assert.deepEqual([...m2.entries()], [[3, '다른 키']]);
  const m3 = parseTranslationsText('결과입니다: {"translations":[{"id":4,"ko":"넷"},{"id":4,"ko":"중복"},{"id":"x","ko":"무시"},{"id":5,"ko":"   "}]} 끝');
  assert.deepEqual([...m3.entries()], [[4, '넷']]);

  for (const bad of ['', 'JSON 아님', '{"foo":1}', '{"translations":"x"}', '{"translations":[1,2', '[]']) {
    assert.throws(() => parseTranslationsText(bad), (err) => err instanceof AiParseError, bad);
  }

  assert.equal(isValidAiJobId('ai-20261229-101010-deadbeef'), true);
  assert.equal(isValidAiJobId('ai-20261229-101010-DEADBEEF'), false);
  assert.equal(isValidAiJobId('ai-2026-1-1-deadbeef'), false);
  assert.equal(isValidAiJobId(null), false);

  assert.equal(resolveOpenCodeBin({ opencodeBin: 'C:/tools/opencode.exe' }), 'C:/tools/opencode.exe');
  assert.equal(typeof resolveOpenCodeBin({}), 'string');
  assert.ok(resolveOpenCodeBin({}).length > 0);
});

test('AI 번역: 저장된 작업 파일로 재시작 후에도 결과·건너뜀/실패 사유 조회', async () => {
  const env = createEnv();
  let srv;
  try {
    srv = await startServer(env);
    const dir = path.join(env.dir, 'translations', 'ai-jobs');
    fs.mkdirSync(dir, { recursive: true });
    const doneId = 'ai-20990101-010101-abcdef01';
    fs.writeFileSync(
      path.join(dir, `${doneId}.json`),
      JSON.stringify({
        id: doneId,
        status: 'completed',
        model: 'opencode-go/x',
        model_source: 'default',
        types: ['titles'],
        scope: 'untranslated',
        limit: 20,
        all: false,
        total_items: 3,
        done_items: 3,
        applied: 1,
        skipped: 2,
        failed: 0,
        fts_rebuilt: 1,
        batches_total: 1,
        batches_done: 1,
        applied_items: [{ type: 'titles', id: 1, key: 'RJ1', value: '번역', action: 'new' }],
        skipped_items: [{ type: 'titles', id: 2, key: 'RJ2', reason: 'same-as-source', detail: null }],
        failed_items: [],
        skipped_by_reason: { 'same-as-source': 2 },
        failed_by_reason: {},
        errors: [],
        backup_dir: 'pre-title-import-x',
        backup_files: ['a.json'],
        created_at: '2099-01-01T01:01:01.000Z',
        finished_at: '2099-01-01T01:02:00.000Z',
        error: null,
        cancel_requested: false,
      }),
      'utf8',
    );
    const runningId = 'ai-20990101-020202-abcdef02';
    fs.writeFileSync(
      path.join(dir, `${runningId}.json`),
      JSON.stringify({
        id: runningId,
        status: 'running',
        model: 'opencode-go/y',
        model_source: 'default',
        types: ['tags'],
        scope: 'untranslated',
        limit: 20,
        all: false,
        total_items: 10,
        done_items: 4,
        applied: 4,
        skipped: 0,
        failed: 0,
        fts_rebuilt: 0,
        batches_total: 2,
        batches_done: 1,
        applied_items: [],
        skipped_items: [],
        failed_items: [],
        skipped_by_reason: {},
        failed_by_reason: {},
        errors: [],
        backup_dir: null,
        backup_files: [],
        created_at: '2099-01-01T02:02:02.000Z',
        finished_at: null,
        error: null,
        cancel_requested: false,
      }),
      'utf8',
    );
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignore');
    fs.writeFileSync(path.join(dir, 'ai-bad.json'), '{broken');

    const list = await api(srv.baseUrl, 'GET', '/api/v1/translations/ai/jobs');
    assert.equal(list.status, 200, list.text);
    // 최신순(저장 파일이 메모리의 이전 테스트 작업보다 앞에 온다)
    assert.deepEqual(list.json.items.slice(0, 2).map((j) => j.id), [runningId, doneId]);
    const done = await api(srv.baseUrl, 'GET', `/api/v1/translations/ai/jobs/${doneId}`);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json.status, 'completed');
    assert.deepEqual(done.json.skipped_by_reason, { 'same-as-source': 2 });
    assert.deepEqual(done.json.skipped_items.map((s) => s.reason), ['same-as-source']);

    // 저장된 running 작업은 서버 재시작으로 중단된 failed 로 표시
    const running = await api(srv.baseUrl, 'GET', `/api/v1/translations/ai/jobs/${runningId}`);
    assert.equal(running.status, 200);
    assert.equal(running.json.status, 'failed');
    assert.match(running.json.error, /재시작/);

    // 완료/중단된 저장 작업의 cancel 은 상태를 그대로 반환(멱등)
    const c1 = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${doneId}/cancel`, { body: {} });
    assert.equal(c1.status, 200);
    assert.equal(c1.json.status, 'completed');
    const c2 = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${runningId}/cancel`, { body: {} });
    assert.equal(c2.status, 200);
    assert.equal(c2.json.status, 'failed');
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('AI 번역: 파일명(files) 유형·파일 종류 선택·파일명 검증·작품별 파일명 번역', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const cliPath = setupFake(env, { prefix: '한 ' });
    const w1 = insertWork(db, rootId, 'RJ64000001', 'A/RJ64000001', '작품 하나');
    const w2 = insertWork(db, rootId, 'RJ64000002', 'A/RJ64000002', '작품 둘');
    const addFile = (workId, name, kind, sort = 0) =>
      Number(
        db
          .prepare(
            `INSERT INTO media_files (work_id, storage_root_id, rel_path, file_name, ext, media_kind, size_bytes, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, 100, ?)`,
          )
          .run(workId, rootId, `A/${name}`, name, path.extname(name).slice(1).toLowerCase(), kind, sort).lastInsertRowid,
      );
    const f1 = addFile(w1, 'z09_00_タイトルコール.mp3', 'audio', 0);
    const f2 = addFile(w1, '01_オープニング.mp3', 'audio', 1);
    const f3 = addFile(w1, '01_track.mp3', 'audio', 2); // 영문·숫자만 → 후보 아님
    const f4 = addFile(w1, 'イラスト.jpg', 'image', 0);
    const f5 = addFile(w1, 'テキスト.txt', 'document', 0);
    const f6 = addFile(w2, 'エピローグ.mp3', 'audio', 0);
    const f7 = addFile(w2, '字幕.vtt', 'subtitle', 0);
    addFile(w2, 'ゲーム.exe', 'executable', 0); // 지원 종류 아님
    addFile(w2, '0528.mp3', 'audio', 1); // 일본어 없음

    srv = await startServer(env, { opencodeBin: cliPath, opencodeBatchSize: 3, adminToken: 'ai-secret' });
    const H = { 'X-Admin-Token': 'ai-secret' };

    // 현황: 일본어 파일명 + 지원 5종만 후보(6건) + 종류별
    const st0 = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats');
    assert.equal(st0.status, 200, st0.text);
    assert.deepEqual(
      {
        total: st0.json.files.total,
        translated: st0.json.files.translated,
        untranslated: st0.json.files.untranslated,
        changed: st0.json.files.changed,
      },
      { total: 6, translated: 0, untranslated: 6, changed: 0 },
    );
    assert.deepEqual(st0.json.files.by_kind.audio, { total: 3, translated: 0, untranslated: 3, changed: 0 });
    assert.deepEqual(st0.json.files.by_kind.subtitle, { total: 1, translated: 0, untranslated: 1, changed: 0 });
    assert.equal(st0.json.files.by_kind.document.total, 1);
    assert.equal(st0.json.files.by_kind.image.total, 1);

    // 본문 검증 + 토큰 보호(AI 작업 시작·작품별 파일명 번역 모두)
    for (const body of [
      { types: ['files'], file_kinds: [] },
      { types: ['files'], file_kinds: ['audio', 'video2'] },
      { types: ['files'], file_kinds: 'audio' },
    ]) {
      const r = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body, headers: H });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['files'] } })).status, 401);
    assert.equal((await api(srv.baseUrl, 'POST', `/api/v1/works/${w2}/translate-files`, { body: {} })).status, 401);

    // AI 작업: files + file_kinds ['audio'] + limit 2 → 오디오 후보 id 순서 2건 적용
    patchFake(env, { koMap: { [f1]: 'z09_00_타이틀콜.mp3', [f2]: '01_오프닝.mp3' } });
    const s1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['files'], file_kinds: ['audio'], limit: 2 },
      headers: H,
    });
    assert.equal(s1.status, 202, s1.text);
    const job1 = await waitJob(srv.baseUrl, s1.json.job_id);
    assert.equal(job1.status, 'completed', JSON.stringify(job1));
    assert.equal(job1.total_items, 2);
    assert.equal(job1.applied, 2);
    assert.deepEqual(job1.types, ['files']);
    assert.deepEqual(job1.file_kinds, ['audio']);
    assert.deepEqual(job1.applied_items.map((a) => [a.type, a.id, a.key, a.value]), [
      ['files', f1, 'z09_00_タイトルコール.mp3', 'z09_00_타이틀콜.mp3'],
      ['files', f2, '01_オープニング.mp3', '01_오프닝.mp3'],
    ]);
    const rows1 = db
      .prepare('SELECT media_file_id, file_name_ko, source_file_name FROM media_file_translations ORDER BY media_file_id')
      .all()
      .map((r) => ({ ...r }));
    assert.deepEqual(rows1, [
      { media_file_id: f1, file_name_ko: 'z09_00_타이틀콜.mp3', source_file_name: 'z09_00_タイトルコール.mp3' },
      { media_file_id: f2, file_name_ko: '01_오프닝.mp3', source_file_name: '01_オープニング.mp3' },
    ]);
    // 원본 파일명은 그대로
    assert.equal(db.prepare('SELECT file_name FROM media_files WHERE id = ?').get(f1).file_name, 'z09_00_タイトルコール.mp3');
    // 파일명 백업 파일 생성(existing.files) — backup/pre-title-import-.../translations-before-...json
    assert.ok(job1.backup_dir, 'backup_dir missing');
    assert.ok(job1.backup_files.length >= 1, 'backup file list empty');
    const bkPath = path.join(env.dir, 'backup', job1.backup_dir, job1.backup_files[0]);
    assert.ok(fs.existsSync(bkPath), `backup file missing: ${bkPath}`);
    const bkJson = JSON.parse(fs.readFileSync(bkPath, 'utf8'));
    assert.ok(Array.isArray(bkJson.existing.files));

    // 작품 상세 API: file_name_ko 노출(번역 없으면 null), 원본 file_name 유지
    const det = await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}`);
    assert.equal(det.status, 200, det.text);
    assert.deepEqual(
      det.json.media_files.audio.map((f) => [f.id, f.file_name, f.file_name_ko]).sort((a, b) => a[0] - b[0]),
      [
        [f1, 'z09_00_タイトルコール.mp3', 'z09_00_타이틀콜.mp3'],
        [f2, '01_オープニング.mp3', '01_오프닝.mp3'],
        [f3, '01_track.mp3', null],
      ],
    );
    assert.equal(det.json.media_files.image[0].file_name_ko, null);
    // 이어보기 API 에도 file_name_ko 포함
    const prog = await api(srv.baseUrl, 'PUT', `/api/v1/files/${f1}/progress`, { body: { position_sec: 12, is_completed: false } });
    assert.equal(prog.status, 200, prog.text);
    const cont = await api(srv.baseUrl, 'GET', '/api/v1/continue?limit=10');
    const contItem = cont.json.items.find((it) => it.file.id === f1);
    assert.ok(contItem, 'continue item missing');
    assert.equal(contItem.file.file_name_ko, 'z09_00_타이틀콜.mp3');

    // 현황 갱신
    const st1 = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats');
    assert.equal(st1.json.files.by_kind.audio.translated, 2);
    assert.equal(st1.json.files.by_kind.audio.untranslated, 1);
    assert.equal(st1.json.files.translated, 2);
    assert.equal(st1.json.files.untranslated, 4);

    // 남은 후보 4건(f4,f5,f6,f7) — 응답 누락/원문 동일/성공 혼합.
    // 파일명은 표시 전용 데이터라 `/`, `?`, `!` 같은 문자도 허용된다(과거에는 사용 불가 문자로 건너뛰었음).
    patchFake(env, { koMap: { [f5]: '나쁜/이름?!.txt', [f6]: 'エピローグ.mp3', [f7]: '자막.vtt' }, omitFirst: true });
    const s2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['files'], file_kinds: ['audio', 'subtitle', 'image', 'document'], limit: 20 },
      headers: H,
    });
    assert.equal(s2.status, 202, s2.text);
    const job2 = await waitJob(srv.baseUrl, s2.json.job_id);
    assert.equal(job2.status, 'completed', JSON.stringify(job2));
    assert.equal(job2.total_items, 4);
    assert.equal(job2.applied, 2);
    assert.deepEqual(job2.skipped_by_reason, { 'same-as-source': 1 });
    assert.deepEqual(job2.failed_by_reason, { 'missing-response': 1 });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM media_file_translations').get().c, 4);
    assert.equal(db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f7).file_name_ko, '자막.vtt');
    assert.equal(db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f5).file_name_ko, '나쁜/이름?!.txt');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM media_file_translations WHERE media_file_id = ?').get(f4).c, 0);

    // 확장자 변경은 건너뜀(원문 .jpg → 번역 .png)
    patchFake(env, { omitFirst: false, koMap: { [f4]: '일러스트.png' } });
    const s3 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['files'], file_kinds: ['image'], limit: 5 },
      headers: H,
    });
    const job3 = await waitJob(srv.baseUrl, s3.json.job_id);
    assert.equal(job3.applied, 0);
    assert.deepEqual(job3.skipped_by_reason, { 'extension-changed': 1 });

    // 원문 파일명이 바뀌면 changed 로 집계 + '원문 변경 포함' 이면 기존 번역 갱신 후보
    db.prepare('UPDATE media_files SET file_name = ? WHERE id = ?').run('z09_00_タイトルコール改.mp3', f1);
    const st2 = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats');
    assert.equal(st2.json.files.changed, 1);
    assert.equal(st2.json.files.by_kind.audio.changed, 1);
    patchFake(env, { koMap: { [f1]: 'z09_00_타이틀콜 개정.mp3' } });
    // (limit 1: id 순 첫 후보 f1 만 갱신, f6 은 나중에 작품별 번역에서 처리)
    const s4 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['files'], file_kinds: ['audio'], scope: 'changed', limit: 1 },
      headers: H,
    });
    const job4 = await waitJob(srv.baseUrl, s4.json.job_id);
    assert.equal(job4.status, 'completed', JSON.stringify(job4));
    assert.equal(job4.total_items, 1);
    assert.equal(job4.applied, 1);
    assert.equal(job4.applied_items[0].action, 'update');

    // 작품별 파일명 번역(상세 버튼): w2 의 남은 후보 f6(audio, 미번역) 1건
    patchFake(env, { omitFirst: false, koMap: { [f6]: '에필로그.mp3' } });
    const wt = await api(srv.baseUrl, 'POST', `/api/v1/works/${w2}/translate-files`, { body: {}, headers: H });
    assert.equal(wt.status, 200, wt.text);
    assert.deepEqual(
      {
        work_id: wt.json.work_id,
        total: wt.json.total,
        translated: wt.json.translated,
        skipped: wt.json.skipped,
        failed: wt.json.failed,
        remaining: wt.json.remaining,
      },
      { work_id: w2, total: 1, translated: 1, skipped: 0, failed: 0, remaining: 0 },
    );
    assert.equal(db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f6).file_name_ko, '에필로그.mp3');
    assert.equal(db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f1).file_name_ko, 'z09_00_타이틀콜 개정.mp3');
    // 이미 다 번역된 작품 → 번역할 파일명 없음
    const wt2 = await api(srv.baseUrl, 'POST', `/api/v1/works/${w2}/translate-files`, { body: {}, headers: H });
    assert.equal(wt2.status, 200, wt2.text);
    assert.equal(wt2.json.total, 0);
    assert.equal(wt2.json.translated, 0);
    assert.match(wt2.json.message, /번역할 파일명이 없습니다/);
    // 없는 작품 404, 잘못된 필드 400, 목록에 없는 모델 400
    assert.equal((await api(srv.baseUrl, 'POST', '/api/v1/works/99999/translate-files', { body: {}, headers: H })).status, 404);
    assert.equal((await api(srv.baseUrl, 'POST', `/api/v1/works/${w2}/translate-files`, { body: { extra: 1 }, headers: H })).status, 400);
    assert.equal(
      (await api(srv.baseUrl, 'POST', `/api/v1/works/${w2}/translate-files`, { body: { model: 'nope/nope' }, headers: H })).status,
      400,
    );
    // w1 후보: f4(image, 미번역) 1건(f1 은 s4 에서 갱신, f5 는 job2 에서 문장부호 포함 이름으로 이미 번역됨)
    const wt3 = await api(srv.baseUrl, 'POST', `/api/v1/works/${w1}/translate-files`, { body: { model: 'opencode-go/model-b' }, headers: H });
    assert.equal(wt3.status, 200, wt3.text);
    assert.equal(wt3.json.total, 1);
    assert.equal(wt3.json.translated, 1);
    assert.equal(wt3.json.remaining, 0);
    const f5row = db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f5);
    assert.equal(f5row.file_name_ko, '나쁜/이름?!.txt');
    assert.equal(db.prepare('SELECT file_name_ko FROM media_file_translations WHERE media_file_id = ?').get(f4).file_name_ko, '한 イラスト.jpg');
    // 모델 전달 확인(마지막 호출은 선택 모델)
    const calls = readCalls(env);
    assert.deepEqual(calls[calls.length - 1].model, { providerID: 'opencode-go', id: 'model-b' });
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('AI 번역: 언어 선택(lang) — 언어별 저장·통계·조회, 언어별 프롬프트, 잘못된 lang 400', async () => {
  const env = createEnv();
  const { db, rootId } = env;
  let srv;
  try {
    const cliPath = setupFake(env, { prefix: 'EN ' });
    // 파일 id(1) 가 번역 대상 작품 id 와 겹치지 않도록 더미 작품(id 1)을 먼저 넣어 w1 id 를 2 로 만든다(가짜 CLI koMap 은 id 로 매핑).
    // 더미 작품은 모든 언어 번역이 이미 있다고 두어 번역 대상에서 제외한다.
    const dummy = insertWork(db, rootId, 'RJ65000009', 'A/RJ65000009', '더미');
    db.prepare(
      `INSERT INTO work_title_translations (work_id, lang, title_ko, source_title)
       VALUES (?, 'ko', '더미 ko', '더미'), (?, 'zh', '더미 zh', '더미'), (?, 'ja', '더미 ja', '더미'), (?, 'en', '더미 en', '더미')`,
    ).run(dummy, dummy, dummy, dummy);
    const w1 = insertWork(db, rootId, 'RJ65000001', 'A/RJ65000001', '원제 하나');
    const f1 = Number(
      db
        .prepare(
          `INSERT INTO media_files (work_id, storage_root_id, rel_path, file_name, ext, media_kind, size_bytes)
           VALUES (?, ?, 'A/トラック.mp3', 'トラック.mp3', 'mp3', 'audio', 100)`,
        )
        .run(w1, rootId).lastInsertRowid,
    );
    patchFake(env, { koMap: { [f1]: 'English Track.mp3' } });
    srv = await startServer(env, { opencodeBin: cliPath, opencodeBatchSize: 5, adminToken: 'ai-secret' });
    const H = { 'X-Admin-Token': 'ai-secret' };

    // 잘못된 lang: 본문·쿼리 모두 400
    assert.equal(
      (await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['titles'], lang: 'fr' }, headers: H })).status,
      400,
    );
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/works?lang=fr')).status, 400);
    assert.equal((await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}?lang=xx`)).status, 400);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/v1/translations/stats?lang=fr')).status, 400);

    // 영어로 제목 + 파일명 번역
    const s1 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles', 'files'], lang: 'en', file_kinds: ['audio'], limit: 5 },
      headers: H,
    });
    assert.equal(s1.status, 202, s1.text);
    const job1 = await waitJob(srv.baseUrl, s1.json.job_id);
    assert.equal(job1.status, 'completed', JSON.stringify(job1));
    assert.equal(job1.lang, 'en');
    assert.equal(job1.applied, 2);
    assert.deepEqual(
      db.prepare('SELECT work_id, lang, title_ko FROM work_title_translations WHERE work_id = ?').all(w1).map((r) => ({ ...r })),
      [{ work_id: w1, lang: 'en', title_ko: 'EN 원제 하나' }],
    );
    assert.deepEqual(
      db.prepare('SELECT media_file_id, lang, file_name_ko FROM media_file_translations').all().map((r) => ({ ...r })),
      [{ media_file_id: f1, lang: 'en', file_name_ko: 'English Track.mp3' }],
    );
    // lang=en 조회에는 영어 번역, lang=ko(기본)에는 아직 없음
    const en = await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}?lang=en`);
    assert.equal(en.json.title_ko, 'EN 원제 하나');
    assert.equal(en.json.media_files.audio[0].file_name_ko, 'English Track.mp3');
    assert.equal(en.json.media_files.audio[0].file_name, 'トラック.mp3');
    const ko0 = await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}`);
    assert.equal(ko0.json.title_ko, null);
    assert.equal(ko0.json.media_files.audio[0].file_name_ko, null);
    // 언어별 통계
    const stEn = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats?lang=en');
    assert.equal(stEn.json.lang, 'en');
    assert.equal(stEn.json.titles.translated, 2); // 더미(기존 en) + w1
    assert.equal(stEn.json.files.translated, 1);
    const stKo = await api(srv.baseUrl, 'GET', '/api/v1/translations/stats?lang=ko');
    assert.equal(stKo.json.titles.translated, 1); // 더미(기존 ko)만
    assert.equal(stKo.json.files.translated, 0);

    // 같은 작품을 한국어로 다시 번역 → 언어별 행이 따로 유지된다
    patchFake(env, { prefix: 'KO ' });
    const s2 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], lang: 'ko', limit: 5 },
      headers: H,
    });
    const job2 = await waitJob(srv.baseUrl, s2.json.job_id);
    assert.equal(job2.status, 'completed', JSON.stringify(job2));
    assert.equal(job2.lang, 'ko');
    assert.deepEqual(
      db.prepare('SELECT lang, title_ko FROM work_title_translations WHERE work_id = ? ORDER BY lang').all(w1).map((r) => ({ ...r })),
      [
        { lang: 'en', title_ko: 'EN 원제 하나' },
        { lang: 'ko', title_ko: 'KO 원제 하나' },
      ],
    );
    assert.equal((await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}?lang=en`)).json.title_ko, 'EN 원제 하나');
    assert.equal((await api(srv.baseUrl, 'GET', `/api/v1/works/${w1}?lang=ko`)).json.title_ko, 'KO 원제 하나');
    // 원문이 일본어인 작품을 일본어(ja)로: 원문 그대로면 same-as-source 로 건너뜀
    // 가짜 CLI 는 prefix 가 빈 문자열이면 기본값('번역 ')을 쓰므로, 원문 그대로 반환하도록 koMap 으로 지정
    patchFake(env, { koMap: { [w1]: '원제 하나' } });
    const s3 = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', {
      body: { types: ['titles'], lang: 'ja', limit: 5 },
      headers: H,
    });
    const job3 = await waitJob(srv.baseUrl, s3.json.job_id);
    assert.equal(job3.status, 'completed', JSON.stringify(job3));
    assert.equal(job3.applied, 0);
    assert.deepEqual(job3.skipped_by_reason, { 'same-as-source': 1 });

    // 프롬프트에 대상 언어가 반영된다
    assert.match(buildTranslationPrompt('titles', [{ id: 1, text: 'x' }], 'en'), /영어/);
    assert.match(buildTranslationPrompt('files', [{ id: 1, text: 'x.mp3' }], 'zh'), /중국어\(간체\)/);
    assert.match(buildTranslationPrompt('titles', [{ id: 1, text: 'x' }], 'ja'), /일본어/);
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});

test('서버 포트 변경: 실행 중인 AI 번역 작업이 있으면 409 로 거부하고, 작업이 끝나면 변경·재시작 예약', async () => {
  const env = createEnv();
  const { db } = env;
  let srv;
  try {
    db.prepare("INSERT INTO tags (source, name) VALUES ('dlsite', '耳かき')").run();
    const cliPath = setupFake(env, { mode: 'slow', slowMs: 2500 });
    const configPath = path.join(env.dir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ host: '127.0.0.1', port: 18030, admin_token: 'keep' }, null, 2), 'utf8');
    const restarts = [];
    srv = await startServer(env, {
      opencodeBin: cliPath,
      opencodeBatchSize: 1,
      config: { port: 18030, host: '127.0.0.1', configPath },
      restartServer: (info) => {
        restarts.push(info);
        return true;
      },
    });
    const started = await api(srv.baseUrl, 'POST', '/api/v1/translations/ai/jobs', { body: { types: ['tags'], limit: 1 } });
    assert.equal(started.status, 202, started.text);

    // 실행 중인 AI 작업이 있으면 포트 변경 거부(설정 파일·재시작 모두 손대지 않음)
    const blocked = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: 18031 } });
    assert.equal(blocked.status, 409, blocked.text);
    assert.equal(blocked.json.error.code, 'JOBS_RUNNING');
    assert.equal(blocked.json.error.details.running_ai_jobs, 1);
    assert.deepEqual(restarts, []);
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).port, 18030);

    // 작업을 중단해 끝나면 변경·재시작 예약 허용
    const cancel = await api(srv.baseUrl, 'POST', `/api/v1/translations/ai/jobs/${started.json.job_id}/cancel`, { body: {} });
    assert.equal(cancel.status, 200, cancel.text);
    const done = await waitJob(srv.baseUrl, started.json.job_id);
    assert.equal(done.status, 'cancelled');

    const freePort = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
    const ok = await api(srv.baseUrl, 'POST', '/api/v1/admin/server-settings/port', { body: { port: freePort } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.changed, true);
    assert.equal(ok.json.restart_scheduled, true);
    assert.equal(restarts.length, 1);
    assert.deepEqual(restarts[0], { oldPort: 18030, newPort: freePort, configPath });
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(saved, { host: '127.0.0.1', port: freePort, admin_token: 'keep' });
  } finally {
    if (srv) await srv.close();
    env.cleanup();
  }
});