# 스토리지 서버 이전 결과 보고 (T0~T10)

- 작성일: 2026-12-29
- 대상: KJH-SERVER · LAN IP `192.168.0.30` · Windows 11 Pro 22621 · N100 4 threads · RAM 32GB
- 프로젝트 경로: `C:\dlsite-library` (원본 라이브러리 `E:\Voice` — **읽기 전용**, 수정·이동·삭제 없음)
- 관련 문서: `docs/handoff/storage-server-tasks.md` (작업 명세), `decisions.md` (결정 로그), `feedback.md` (블로커와 해결), `spec.md`
- 비밀값(쿠키/토큰/비밀번호) 없음 — DLsite 는 비로그인 `product.json`/이미지 URL 만 사용.

## 1. 결과 요약

| 항목 | 결과 |
|---|---|
| Node / SQLite | `v26.15.1` / `3.54.1` (`node:sqlite`, WAL, FTS5 trigram) |
| 테스트 | `node --test test/` **35 pass / 0 fail** (기존 32 + 자산 파이프라인 회귀 3) |
| 파일 스캔(T7) | 작업 #3 `completed` 9,521/9,521 · **작품 9,521 / 파일 153,378 / 누락 0** |
| DLsite 메타(T8) | 작업 #4 `completed` 9,521/9,521 · `ok` **9,426** / `not_found` 95 / `error` 0 / `pending` 0 / `rate_limited` 0 |
| 자산(T8) | `work_assets` **48,885행** (cover 9,402 / thumb 9,402 / sample 30,081, 자산 보유 9,405작품) · `data\assets` **22.09 GB / 48,885파일** |
| DB 무결성 | `PRAGMA integrity_check` → `ok`, `PRAGMA foreign_key_check` → `[]` |
| API | `http://192.168.0.30:8787/api/v1/...` (Listen `0.0.0.0:8787`) |
| 기동 방식 | **수동 실행기** `Start-DLsiteLibrary.cmd` / `Stop-DLsiteLibrary.cmd` / `Status-DLsiteLibrary.cmd` (작업 스케줄러 `DLsiteLibraryAPI` 는 2026-12-29 사용자 요청으로 삭제 — WARP 를 끄고 외부 접속을 허용하기 위함. 자동 시작 없음) |
| 컷오버 | 현재 PC 구 서버 **종료 완료** (사용자 확인, 2026-12-29) |

## 2. 확정된 TBC (스토리지 서버)

| 번호 | 확정 내용 |
|---|---|
| TBC-S1 | 동인음성 원본은 스토리지 서버 로컬 `E:\Voice` (약 5.85TB, 하위 `0-9,특수문자`, `A-Z`, `일본어 서클`, `한문 이름`). 자산 저장은 `C:\dlsite-library\data\assets` (C: 여유 약 131GB). |
| TBC-S2 | 서버에 Cloudflare WARP `2026.9.4083.0` 이 이미 Connected(healthy) 상태여서 DLsite `product.json`·`img.dlsite.jp` 모두 HTTP 200. |
| TBC-S3 | 자산은 서버에서 새로 수집(현재 PC 사본에 `data\assets` 없음). Whisp 349건은 `scripts/backfill-assets.js` 로 선(先)수집, 나머지는 T8 `scan {fetch_meta:true}` 로 수집. |
| TBC-S4 | 최초: Windows 작업 스케줄러 `DLsiteLibraryAPI`(AtStartup, SYSTEM). **2026-12-29 변경: 사용자 요청("정기 스케줄러 취소, 외부 접속을 위해 WARP 를 꺼야 함, 직접 실행기")으로 작업 스케줄러 삭제 → 수동 실행기 `Start-DLsiteLibrary.cmd` / `Stop-DLsiteLibrary.cmd` / `Status-DLsiteLibrary.cmd`(내부 `scripts\launcher.ps1`)로 직접 기동.** 자동 시작 없음. |
| TBC-S5 | **미확정** — 컷오버 후 현재 PC 프로젝트/DB 백업 보관 위치·기간. 서버 쪽 변경 전 DB 백업은 `C:\dlsite-library-backup\pre-migration-db\` 에 보관 중. |
| TBC-S6 | 전체 작품 수 9,521 (스캔 후 확정). 수집 소요: T7 스캔 24분 49초, T8 메타+자산 4시간 9분 17초. |
| 기타 | 고정 IP: 현재 DHCP 유지(사용자 결정). 원격 검증: 실제 다른 PC 대신 서버에서 LAN IP 경유 호출로 갈음(사용자 결정). |

## 3. 실행 명령과 실제 출력

### T0~T4 사전 확인·설치

```
# T0
OS: Microsoft Windows 11 Pro 22621 (N100, 4 threads, RAM 32GB)
이더넷 IPv4: 192.168.0.30 (DHCP) / Cloudflare WARP 2026.9.4083.0 Connected, healthy
E:\Voice: 약 5.85TB, 155,674 files

# T1 (Node.js v26.15.1 MSI, sha256 23756b66... 일치)
node --version → v26.15.1
npm --version  → 11.21.3
sqlite_version() → 3.54.1
FTS5 trigram MATCH count → 1   (Shift_JIS 'こん' / EUC-KR '안' TextDecoder 동작)

# T2
opencode v2.6.7

# T3 (Cloudflare WARP 경유)
DLsite product.json → api=200
img.dlsite.jp       → img=200

# T4 (관리자 권한, 사용자 승인 후)
방화벽 규칙: DLsite Library API (TCP 8787, Private)
  Enabled=True Direction=Inbound Action=Allow Profile=Private
네트워크 프로필: 이더넷 → Private (CloudflareWARP 는 Public 유지)
```

### T5 프로젝트 복사·설치·테스트

```powershell
cd C:\dlsite-library
npm.cmd ci
# sharp 0.35.6 / vips 8.18.8
node --test test/
# tests 35 / pass 35 / fail 0  (기존 32 + test/assets.test.js 3개 추가)
node scripts/init-db.js
# sqlite_version: 3.54.1 / journal_mode: wal / user tables (16)
```

- T5 중 발견한 버그(자산 파이프라인 `fetch_logs.stage='asset_fetch'` CHECK 위반)를 `src/services/assets.js` 4곳, `src/services/dlsite.js` 1곳에서 `'asset_download'` 로 수정하고 회귀 테스트를 추가함 — 상세는 `feedback.md`.
- 변경 전 DB 백업: `C:\dlsite-library-backup\pre-migration-db\` (library.db, -wal, -shm).

### T6 라이브러리 루트 갱신

사용자 승인 하에 서버에서 직접 이전(`scripts/migrate-root.mjs`, 임시 스크립트):

```
storage_roots (최종)
[{"id":1,"name":"whisp","base_path":"E:\\Voice","is_active":1},
 {"id":2,"name":"assets","base_path":"C:\\dlsite-library\\data\\assets","is_active":0}]
적용: works 349행 · media_files 7,365행 rel_path 앞에 'A-Z/W/Whisp/' prefix → 디스크 존재 검증 누락 0
```

Whisp 349건 자산 백필(서버 중지 상태):

```
node scripts/backfill-assets.js
[backfill-assets] 완료: processed=348 downloaded=1592 failed=0 skipped=0 (393.6s)
work_assets: cover 349 / sample 898 / thumb 349 (349 works) · data\assets 1,596 files / 574.9MB
```

### T7 서버 기동 및 파일 스캔

```powershell
POST /api/v1/admin/scan  {"fetch_meta": false}   → job 3
GET  /api/v1/admin/jobs/3
# {"id":3,"job_type":"scan","status":"completed","total_count":9521,"processed_count":9521,"error_count":0,
#  "started_at":"2026-12-28T09:44:46Z","finished_at":"2026-12-28T10:09:35Z"}   (24분 49초)
GET  /api/v1/stats
# works_total 9521 · media_files_total 153378 · media_files_missing 0 · missing_works 0
# meta: ok 349 / pending 9172
```

- `fetch_logs` 의 `scan` error(2회 스캔 × 88 = 176건)는 서로 다른 폴더에 같은 작품 코드가 있는 88개 폴더를 첫 항목만 채택하고 기록한 로그(정상 동작, 작업 `error_count` 0).
- 기존 Whisp 349건/자산 보존, DB `integrity_check: ok`.

### T8 DLsite 메타데이터 + 자산 수집

```powershell
POST /api/v1/admin/scan  {"fetch_meta": true}    → job 4
GET  /api/v1/admin/jobs/4
# {"id":4,"job_type":"scan","status":"completed","total_count":9521,"processed_count":9521,"error_count":0,
#  "started_at":"2026-12-28T10:10:13Z","finished_at":"2026-12-28T14:19:30Z"}   (4시간 9분 17초)
GET  /api/v1/stats
# {"works_total":9521,"missing_works":0,
#  "by_primary_type":{"audio":9516,"image":0,"video":5,"game":0,"other":0},
#  "meta":{"pending":0,"ok":9426,"not_found":95,"deleted":0,"error":0},
#  "media_files_total":153378,"media_files_missing":0,"last_scan_at":"2026-12-28T14:19:30Z"}
```

```
work_assets: cover 9402 / thumb 9402 / sample 30081 (total 48,885 · 자산 보유 작품 9,405)
작품당 샘플 수: 최소 1 ~ 최대 5 (샘플 5장 초과 0건)
data\assets: 22.09 GB / 48,885 files / 작품 폴더 9,426개
fetch_logs:
  dlsite_fetch    ok 9427 / not_found 95 / error 2(복사된 DB에 있던 기존 기록) / rate_limited 0
  asset_download  ok 9131(작품 요약) / not_found 464(sample 404 440, cover 404 24) / error 297(요약 295 + 개별 타임아웃 2)
  scan            error 176(중복 폴더 스킵 로그 ×2회 스캔)
```

- `dlsite_fetch` not_found 95건: DLsite 가 HTTP 200 과 빈 `product.json` 을 반환(`"empty product.json response"`) — 판매 종료/삭제 추정, `meta_status='not_found'` 로 확정되어 재수집 대상에서 제외됨.
- 자산 부분 실패 295작품(실패 자산 466건 중 464건이 DLsite 404, 2건 타임아웃). 메타 ok 이지만 자산이 0건인 작품 21건은 커버·샘플 URL 이 모두 404.
- 429/403(`rate_limited`) 0건 — 백오프/서킷 우회 없음.
- 검색 확인: `GET /api/v1/works?q=美容室&limit=2` → `total 11` (FTS trigram), 태그 368 / 서클 1,594 / 인물 4,694 / 시리즈 1,709.

### T9 검증·컷오버·상시 기동

상세 로그: `data\t9-verification.log`, 작업 정보: `data\task-info.txt`, `data\task-DLsiteLibraryAPI.xml`

```
=== T9 verification via LAN IP 192.168.0.30:8787 (2026-12-29T08:14:58+09:00) ===
GET /stats                        → 200 (works_total 9521, meta ok 9426 / not_found 95 / pending 0)
GET /works?limit=3                → 200 total 9521
GET /works?q=美容室&limit=3        → 200 total 11
GET /works/by-code/RJ01218656     → 200 id 349, "【9時間差分なしASMR】美容室『Aphrodite Extreme』", circle Whisp,
                                    tags 8개, assets cover(#1)/thumb(#4)/sample(#2,#3) URL
GET /assets/1                     → 200 image/jpeg ETag "a1-203616-1798450653424" Cache-Control public, max-age=86400 (203,616 bytes)
GET /assets/4                     → 200 image/jpeg ETag "a4-23503-1798450654081" (23,503 bytes)
GET /works/349                    → 200 files 49 (audio/document/image)
GET /files/7318/stream Range: bytes=0-99
                                  → 206 Content-Range bytes 0-99/2390947, Accept-Ranges bytes, Content-Length 100
GET /files/32126/subtitle         → 200 Content-Type text/vtt; charset=utf-8, 본문 WEBVTT (3,921 bytes)
GET /tags /circles /people /series → 200 (368 / 1,594 / 4,694 / 1,709)
POST /works/349/open-local (LAN)  → 403 {"error":{"code":"FORBIDDEN_REMOTE_ACTION",...}}
방화벽 규칙: DLsite Library API (TCP 8787, Private) Enabled=True Inbound Allow Profile=Private
네트워크 프로필: 이더넷 Private / CloudflareWARP Public
리스너: 0.0.0.0:8787 Listen PID 11960 (NT AUTHORITY\SYSTEM)
```

컷오버: 사용자가 현재 PC 의 기존 서버 종료를 확인("종료 완료"). 스토리지 서버는 수동 프로세스(PID 33868)를 종료하고 작업 스케줄러로 기동(PID 11960) → 단일 writer.

작업 스케줄러 `DLsiteLibraryAPI`:

```
State: Running (LastTaskResult 267009 = 실행 중)
Trigger: MSFT_TaskBootTrigger Enabled=True (AtStartup)
Action: powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\dlsite-library\scripts\start-server.ps1"
WorkingDirectory: C:\dlsite-library
Principal: UserId=SYSTEM LogonType=ServiceAccount RunLevel=Highest
Settings: ExecutionTimeLimit=PT0S RestartCount=3 RestartInterval=PT1M MultipleInstances=IgnoreNew
          DisallowStartIfOnBatteries=False StopIfGoingOnBatteries=False StartWhenAvailable=True
```

`scripts/start-server.ps1` 는 환경변수(`DLIB_HOST=0.0.0.0`, `DLIB_PORT=8787`, `DLIB_DB`, `DLIB_ASSETS_DIR`,
`DLIB_DLSITE_INTERVAL_MS=1200`, `DLIB_ASSET_INTERVAL_MS=300`, `DLIB_ASSET_MAX_SAMPLES=5`)를 설정하고
`node src\server.js` 를 실행하며 로그를 `data\server.out.log`/`data\server.err.log` 에 append 한다.

#### 2026-12-29 변경 — 작업 스케줄러 삭제, 수동 실행기 전환

사용자 요청("정기 스케줄러는 취소. 외부 접속을 위해 WARP 를 꺼야 함. 대신 사용자가 직접 돌릴 수 있도록 실행기 생성")에 따라:

- 관리자 권한으로 `Stop-ScheduledTask` + `Unregister-ScheduledTask DLsiteLibraryAPI` 실행 → `task exists after: False`, `port 8787 listening after removal: False` (`remove-task.log`).
- 실행기 추가(프로젝트 루트 `C:\dlsite-library`):
  - `Start-DLsiteLibrary.cmd` — 시작. 이미 실행 중이면 PID 를 안내하고 종료. 아니면 숨김 PowerShell 로 `scripts\start-server.ps1` 을 기동하고 리스너 + `GET /api/v1/stats` 200 이 될 때까지 최대 21초 대기 후 주소·PID·로그 경로 출력.
  - `Stop-DLsiteLibrary.cmd` — 중지. 포트 8787 점유 프로세스가 `node.exe` + `src\server.js` 인지 확인한 뒤 종료.
  - `Status-DLsiteLibrary.cmd` — 상태. 리스너/PID/API 응답 확인.
  - 세 `.cmd` 모두 `scripts\launcher.ps1 start|stop|status` 를 호출하고 마지막에 `pause` (더블클릭 시 결과 확인용). 서버는 숨김 프로세스로 실행되어 콘솔 창을 닫아도 유지된다.
- 검증:
  - `Start-DLsiteLibrary.cmd` → `[시작] DLsite Library API 서버가 실행 중입니다. PID 30228`, 소유자 `KJH-SERVER\rla12` (부모: 숨김 `powershell.exe ... start-server.ps1`), `http://192.168.0.30:8787/api/v1/stats` → 200, `/api/v1/assets/1` → 200.
  - `Status-DLsiteLibrary.cmd` → `[상태] 실행 중 — PID 30228, 포트 8787, API 정상`.
  - `Stop-DLsiteLibrary.cmd` → `[중지] 서버를 중지했습니다.` → 리스너 0 / node 프로세스 0 → 다시 시작 성공.
  - 이미 실행 중일 때 `start` → `[시작] 이미 실행 중입니다. (PID …)` 로 중복 기동하지 않음.
- 삭제 전 작업 기록은 `data\task-DLsiteLibraryAPI.xml`, `data\task-info.txt` 에 참고용으로 남겨 둠.
- WARP 를 끈 상태에서도 로컬 API·스트리밍·자산 서빙은 정상. DLsite 메타/자산 재수집은 WARP 를 켠 상태에서만 가능(끄면 `error` 로 기록).

### T10 문서화

- `docs/handoff/decisions.md` — 이전 결정, 로컬 경로(`E:\Voice`, `C:\dlsite-library\data\assets`), LAN IP, 방화벽/프로필, 작업 스케줄러 설정(등록 → 2026-12-29 삭제·수동 실행기 전환), DHCP 유지 등 추가.
- `docs/handoff/feedback.md` — 블로커 1~3 해결 결과와 T8 에서 확인한 실패 유형 추가.
- `docs/handoff/review-request.md` — 스토리지 서버 이전 이후 갱신 요약 추가(이 보고서 링크).
- `docs/handoff/storage-server-report.md` — 본 문서.
- `README.md` — 실행/의존성/미구현 항목을 서버 현재 상태에 맞게 갱신.

## 4. 완료 조건 (AC-S1~S8)

- [x] **AC-S1**: Node.js `v26.15.1`, `node:sqlite` SQLite `3.54.1`(>=3.34.0), FTS5 trigram `MATCH` 1건, Shift_JIS/EUC-KR TextDecoder 동작 확인. (§3 T0~T4)
- [x] **AC-S2**: `opencode v2.6.7` 출력 확인, 프로젝트 폴더(`C:\dlsite-library`)에서 OpenCode 로 작업 수행.
- [x] **AC-S3**: 스토리지 서버에서 DLsite `product.json` HTTP 200, `img.dlsite.jp` HTTP 200 (Cloudflare WARP 경유).
- [x] **AC-S4**: `npm.cmd ci` 성공, `sharp 0.35.6 / vips 8.18.8`, `node --test test/` **35 pass / 0 fail**, `init-db.js` → `sqlite_version: 3.54.1`, `journal_mode: wal`, `user tables (16)`.
- [x] **AC-S5**: `storage_roots` = `E:\Voice`(whisp, active) / `C:\dlsite-library\data\assets`(assets), 파일 스캔 작업 #3 `completed` 9,521/9,521, `media_files_missing` 0.
- [x] **AC-S6**: `work_assets` 48,885행(cover 9,402 / thumb 9,402 / sample 30,081, 작품당 샘플 최대 5 + 커버 1 + 썸네일 1), `GET /api/v1/assets/1` 200 `image/jpeg` + ETag/Cache-Control, `GET /api/v1/works/by-code/RJ01218656` 에 제목·서클·태그·자산 URL 존재.
- [~] **AC-S7**: 검색·자산·Range 206·자막 VTT·`open-local` 403 모두 **LAN IP `192.168.0.30:8787` 경유로 성공**, 방화벽은 Private 프로필 8787만 허용. 단, 실제 "다른 LAN PC"에서의 호출은 사용자 결정으로 서버 자체 LAN IP 경유 확인으로 갈음(타 PC 브라우저/클라이언트 실측은 미실시).
- [x] **AC-S8**: 현재 PC 구 서버 종료(사용자 확인 "종료 완료", 단일 writer), 기동 방식: 작업 스케줄러 `DLsiteLibraryAPI`(사용자 승인) 등록 후 2026-12-29 사용자 요청으로 삭제 → 수동 실행기(`Start-DLsiteLibrary.cmd` / `Stop-DLsiteLibrary.cmd` / `Status-DLsiteLibrary.cmd`) 제공·검증, `decisions.md`·본 보고서 기록.

## 5. 운영 정보

- 접속 주소: `http://192.168.0.30:8787/api/v1/...` (DHCP 유지 중이므로 IP 가 바뀌면 공유기에서 `192.168.0.30` 예약 권장)
- 로그: `C:\dlsite-library\data\server.out.log`, `server.err.log` (append)
- 기동/중지/상태 — 실행기 더블클릭(권장, 관리자 권한 불필요):
  - `C:\dlsite-library\Start-DLsiteLibrary.cmd` — 시작
  - `C:\dlsite-library\Stop-DLsiteLibrary.cmd` — 중지
  - `C:\dlsite-library\Status-DLsiteLibrary.cmd` — 상태 확인
  - 명령줄: `powershell -NoProfile -ExecutionPolicy Bypass -File C:\dlsite-library\scripts\launcher.ps1 start|stop|status`
  - 서버는 로그인한 사용자 계정의 숨김 프로세스로 실행되며(콘솔 창 없음), 부팅 시 자동 시작하지 않으므로 재부팅 후 필요할 때 `Start-DLsiteLibrary.cmd` 를 실행한다.
  - 콘솔에서 직접 실행: `powershell -NoProfile -ExecutionPolicy Bypass -File C:\dlsite-library\scripts\start-server.ps1` (Ctrl+C 로 중지)
- 작업 이력: `GET /api/v1/admin/jobs/<id>` (서버 시작 시 이전 프로세스가 남긴 `queued/running` 작업은 `failed` 로 정리)
- 메타/자산 재수집(성공 작품은 건너뜀): `POST /api/v1/admin/scan {"fetch_meta": true}` — 서버 실행 중에만. DLsite 접근은 Cloudflare WARP Connected 상태 필요.
- 자산 개별 재수집(예: 타임아웃 2건 등)은 서버 중지 후 `node scripts/backfill-assets.js --work-code <CODE> --force` (해당 작품 자산을 다시 받아 교체).
- DB 백업(변경 전): `C:\dlsite-library-backup\pre-migration-db\`

## 6. 남은 이슈 / 사용자 확인 필요

1. **TBC-S5 미확정**: 컷오버 후 현재 PC 의 프로젝트/DB 백업 보관 위치·기간 결정 필요(삭제는 사용자 승인). 서버 쪽 `C:\dlsite-library-backup\pre-migration-db\` 는 보관 중.
2. **DLsite 미제공 95건**: `not_found`(빈 `product.json`) — 판매 종료/삭제 추정으로 조치 불가. 자산 0건 작품 21건(커버·샘플 모두 404) 포함.
3. **자산 부분 실패**: 295작품에서 466개 자산 실패(404 464, 타임아웃 2). 대부분 DLsite 측 404 로 재시도해도 해소되지 않을 가능성이 큼. 타임아웃 2건은 원할 때 개별 재수집 가능.
4. **실제 타 PC 원격 검증 미실시**: 서버 LAN IP 경유 호출로 갈음(사용자 결정). 뷰어 PC 에서 브라우저/클라이언트로 처음 접속할 때 `http://192.168.0.30:8787/api/v1/stats` 200 확인 권장. `open-local` 은 뷰어 PC 에서 403 이 정상(다운로드 링크 사용).
5. **자동 기동 없음**: 2026-12-29 작업 스케줄러 삭제로 부팅 시 자동 시작하지 않는다. 재부팅 후에는 `Start-DLsiteLibrary.cmd` 로 직접 시작해야 한다.
6. **DHCP 유지**: IP 변경 가능. 공유기 DHCP 예약 미설정.
7. **WARP 와 DLsite 수집**: 현재 외부 접속을 위해 WARP 를 끄고 운영. WARP 가 꺼져 있으면 로컬 API·스트리밍·자산 서빙은 정상이나 DLsite 메타/자산 재수집은 실패(`error` 로 기록)하므로, 재수집 시에만 WARP 를 켠 뒤 실행하고 다시 끄면 된다.
8. **알려진 제외 범위(기존 결정)**: `.zip/.cbz` 내부 열람(`archive-entries` 404), FFmpeg 트랜스코딩, 웹 뷰어 프론트엔드, Plex 연동은 범위 외.
