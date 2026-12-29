# 스토리지 서버 이전 작업 — 피드백 / 블로커 기록

- 작성일: 2026-12-28
- 작성자: 스토리지 서버(KJH-SERVER, 192.168.0.30) OpenCode
- 관련 문서: `docs/handoff/storage-server-tasks.md` (T5/T6), `docs/handoff/decisions.md`

---

## 요약 (T5/T6 시점에서 중단·보고)

프로젝트 사본(`C:\dlsite-library`, 원본: 현재 PC → OneDrive `문서\기본 프로젝트\DLSite library`)으로 T0~T5는 진행했으나,
T6 기대 상태와 달리 **복사된 DB가 루트 이전·자산 백필이 되지 않은 상태**이며, **자산 파이프라인 코드에 스키마 CHECK 제약 위반 버그**가 확인되어
문서 지침("미디어 루트 base_path가 아직 `...\Whisp`를 가리키면 진행하지 말고 사용자에게 보고")에 따라 사용자 결정을 대기한다.

수행 완료(서버):
- T0 사전 확인 — OS Windows 11 Pro 22621, N100 4 threads, RAM 32GB, 원본 `E:\Voice` (총 5.85TB / 155,674 files), LAN IP `192.168.0.30`
- T1 Node.js v26.15.1 + npm 11.21.3 설치, `node:sqlite` SQLite 3.54.1 / FTS5 trigram `MATCH` count 1 / Shift_JIS `こん` / EUC-KR `안` 확인
- T2 OpenCode v2.6.7 (데스크톱 앱, `opencode-cli.exe --version` → `opencode v2.6.7`)
- T3 DLsite product.json `api=200`, img.dlsite.jp `img=200` (Cloudflare WARP 2026.9.4083.0 Connected/healthy)
- T4 방화벽 규칙 생성: `DLsite Library API (TCP 8787, Private)` Inbound Allow TCP 8787 Profile=Private (* 네트워크 프로필이 Public이라 별도 승인 필요 — 아래 참조)
- T5 `C:\dlsite-library` 복사, `npm.cmd ci` 성공(5 packages), sharp 0.35.6 / vips 8.18.8, `node --test test/` 32 pass / 0 fail, DB `integrity_check: ok`, `foreign_key_check: []`
- 변경 전 DB 백업: `C:\dlsite-library-backup\pre-migration-db\` (library.db, -wal, -shm)
- `data\library.db` WAL 체크포인트 완료(원본 사본의 `-wal` 4,321,912 bytes 에 커밋된 내용을 보존하기 위해 WAL 포함 복사 후 `PRAGMA wal_checkpoint(TRUNCATE)` 수행)

---

## 블로커 1 — 복사된 DB가 T6 기대 상태가 아님 (현재 PC 이전 작업 미완료)

복사된 DB `C:\dlsite-library\data\library.db` 실제 상태:

```
integrity_check: [{"integrity_check":"ok"}]
journal_mode: [{"journal_mode":"wal"}]
storage_roots: [
 { "id": 1, "name": "whisp", "base_path": "Z:\\동인음성\\A-Z\\W\\Whisp", "is_active": 1 }
]
works count: 349  (meta_status ok=349, primary_type audio=349)
media_files: total 7365, missing 0 (audio 4892 / image 2185 / document 256 / video 32)
work_assets: 0
fetch_logs: dlsite_fetch ok=350, error=2
scan_jobs: #1 completed 349/349, #2 completed 349/349
works.rel_path 예: "[Whisp] 『GALS! ～ギャル三人とエレベーターに閉じ込められた話～』 RJ257748"
media_files.rel_path 예: "[Whisp] 『GALS! ...』 RJ257748/omake/z09_c1_くまこ.jpg"
raw_meta_json 에 image_main/image_samples 포함: 349/349
```

- T6 기대: 미디어 루트 `base_path` = `Z:\동인음성`(동인음성 루트), `rel_path` 는 `A-Z/W/Whisp/...` prefix 포함, 자산 루트(name `assets`, `is_active=0`) 존재.
- 실제: 루트가 `Z:\동인음성\A-Z\W\Whisp` 그대로이고 `rel_path` 에 prefix 없음. `assets` 루트 없음, `work_assets` 0건.
- `scripts/migrate-root.js` 가 프로젝트에 추가(2026-12-28 18:01)돼 있으나 복사된 DB에는 실행 흔적이 없음. `data\assets` 디렉터리도 현재 PC 사본에 없음(원본 사본에도 없음).
- 원인 추정: 현재 PC에서 자산 파이프라인/스크립트 구현(18:00~18:01) 후 루트 이전·자산 백필 실행 전에 DB(17:57 기록)와 프로젝트를 복사. `docs/handoff/review-request.md` 도 17:50 기준으로 자산 파이프라인 내용이 반영되지 않음.

### 서버에서 동등 이전 시 필요 작업 (승인 시)
- 기존 root #1: `base_path` 를 `E:\Voice` 로 변경하고 `works.rel_path`·`media_files.rel_path` 앞에 `A-Z/W/Whisp/` prefix 추가 (현재 PC의 `Z:\동인음성` = 서버 `E:\Voice` 이므로 `migrate-root.js` 의 prefix 계산 `A-Z\W\Whisp` 와 동일). `E:\Voice` 폴더 계층 확인됨(`0-9,특수문자`, `A-Z`, `일본어 서클`, `한문 이름`, Whisp 하위 349개 폴더, 샘플 `E:\Voice\A-Z\W\Whisp\Whisp] 美容室『Aphrodite Extreme』 RJ01218656` 존재).
- `assets` 루트는 서버 기동/자산 수집 시 `DLIB_ASSETS_DIR` 로 자동 생성됨.
- 349건은 이미 `meta_status=ok` 이므로 `scan {fetch_meta:true}` 가 건너뜀 → `scripts/backfill-assets.js` 로 자산만 별도 수집 필요.

---

## 블로커 2 — 자산 파이프라인 `fetch_logs.stage` CHECK 제약 위반 버그

- `db/schema.sql` / 실제 DB의 `fetch_logs` 테이블:
  `stage TEXT NOT NULL CHECK (stage IN ('scan', 'dlsite_fetch', 'asset_download', 'probe'))`
- 그런데 자산 코드가 `stage: 'asset_fetch'` 로 INSERT 함:
  - `src/services/assets.js` 4곳 (221, 246, 314, 339행)
  - `src/services/dlsite.js` 1곳 (402행)
- 재현 (프로젝트 루트 `C:\dlsite-library` 에서, 임시 in-memory DB):

```js
import { openDb, applySchema } from "file:///C:/dlsite-library/src/db.js";
import { logFetch } from "file:///C:/dlsite-library/src/services/fetchlog.js";
const db = openDb(":memory:"); applySchema(db);
logFetch(db, { workCode: "RJ01218656", stage: "asset_fetch", status: "ok", message: "repro" });
```

실제 오류:
```
asset_fetch insert ERROR: CHECK constraint failed: stage IN ('scan', 'dlsite_fetch', 'asset_download', 'probe')
asset_download insert: OK
```

- 영향: 실제 DLsite 자산(커버/샘플/썸네일)이 있는 작품을 수집하면 `downloadAssetsForWork()` 의 모든 `logFetch(..., stage:'asset_fetch')` 가 예외를 던져 자산 파이프라인이 정상 동작하지 않음. `dlsite.js` 의 catch 블록(402행)도 같은 stage 로 다시 logFetch 하므로 예외가 전파됨.
- 테스트 공백: `node --test test/` 는 32 pass / 0 fail 이지만 `test/` 어디에도 `asset_fetch`/`asset_download`/`downloadAssetsForWork`/`backfill` 검증이 없음. 모의 DLsite 응답에 `image_main`/`image_samples` 가 없어 자산 단계가 조기 반환되기 때문. 문서 T5 완료 조건의 "자산 파이프라인·429 백오프" 테스트 커버리지가 실제로는 없음.
- 최소 수정안(승인 시): 위 5곳의 `'asset_fetch'` → `'asset_download'` 로 변경. 이후 임시 DB + 실제 단건(`RJ01218656`)으로 자산 다운로드·썸네일·`work_assets` 등록을 검증한 뒤 대량 수집 진행.

---

## 블로커 3 — 이더넷 네트워크 프로필이 Public (T4)

```
Get-NetConnectionProfile:
  CloudflareWARP   Public   Internet
  이더넷           Public   Internet
```

- 문서 요구: 방화벽 인바운드 TCP 8787 **사설 네트워크 프로필만 허용**. 현재 생성된 규칙은 `Profile=Private` 만 허용하나 이더넷이 `Public` 이라 다른 LAN PC 접속이 차단됨.
- 선택지: (a) 이더넷 프로필을 Private 으로 변경(관리자 권한, 사용자 승인 필요), (b) Public 프로필에 허용 추가(문서 위반), (c) 서버/공유기에서 별도 조치.
- DHCP 활성 상태(`이더넷 Dhcp=Enabled`). 고정 IP `192.168.0.30` 유지를 위해 공유기 DHCP 예약 설정 권장(사용자 조치).

---

## 참고 — 원본 사본에서 온 파일 중 복사 제외/확인 사항
- 현재 PC 사본에 `node_modules/`(설치돼 있음)와 `data/*.log` 가 포함되어 있었으나 서버 복사 시 제외하고 `npm.cmd ci` 로 새로 설치함.
- 현재 PC 사본 `data\` 에 `data\assets\` 없음 → 자산은 서버에서 새로 수집해야 함(TBC-S3: 서버 재수집).
- 서버 `E:\Voice` 전체 용량: `0-9,특수문자` 79.9GB, `A-Z` 1,606.5GB, `일본어 서클` 2,973.7GB, `한문 이름` 1,192.5GB → 합계 약 5.85TB / 155,674 files (TBC-S6 추정용; 정확한 작품 수는 스캔 후 확정).

---

## 해결 결과 (2026-12-29, 스토리지 서버) — 세 블로커 모두 해소

### 블로커 1 해결 — DB 루트 이전 (서버에서 직접 수행)
- 사용자 승인 하에 서버에서 `C:\dlsite-library\data\library.db` 를 직접 이전(변경 전 백업 `C:\dlsite-library-backup\pre-migration-db\`, WAL 포함 복사 후 `PRAGMA wal_checkpoint(TRUNCATE)`).
- `storage_roots#1 whisp`: `base_path` `Z:\동인음성\A-Z\W\Whisp` → `E:\Voice`; `works` 349행·`media_files` 7,365행 `rel_path` 에 `A-Z/W/Whisp/` prefix 적용; `E:\Voice` 디스크 존재 검증 누락 0.
- `storage_roots#2 assets`: `C:\dlsite-library\data\assets`, `is_active=0` (서버 기동/자산 수집 시 자동 생성).
- 최종: `[{"id":1,"name":"whisp","base_path":"E:\\Voice","is_active":1},{"id":2,"name":"assets","base_path":"C:\\dlsite-library\\data\\assets","is_active":0}]`
- T6 백필: `[backfill-assets] 완료: processed=348 downloaded=1592 failed=0 skipped=0 (393.6s)` → Whisp 349건 cover/thumb/sample 확보.

### 블로커 2 해결 — `stage` CHECK 위반 수정 + 회귀 테스트
- `src/services/assets.js` 4곳, `src/services/dlsite.js` 1곳: `stage: 'asset_fetch'` → `'asset_download'`.
- `test/assets.test.js` 3개 추가(모의 DLsite 응답에 `image_main`/`image_samples` 포함 → 커버·샘플·썸네일 다운로드, `fetch_logs.stage='asset_download'`, 404/타임아웃 부분 실패 집계, `backfill` 선택 조건 등).
- `node --test test/` → **tests 35 / pass 35 / fail 0**.
- 단건 검증 `RJ01218656`: cover 1 / sample 2 / thumb 1 (`work_assets` 4행, `data\assets\RJ01218656`), 이후 전체 수집(T8)에서 `work_assets` 48,885행 생성.

### 블로커 3 해결 — 이더넷 Private 전환 + 방화벽
- 이더넷 프로필 Public→Private 전환(관리자 권한, 사용자 승인, `set-private.log`), CloudflareWARP 는 Public 유지.
- `Get-NetFirewallRule 'DLsite Library API (TCP 8787, Private)'` → Enabled=True, Direction=Inbound, Action=Allow, Profile=Private.
- DHCP 활성 상태 유지(사용자 결정, 2026-12-29). 공유기 DHCP 예약은 미설정 → IP 변경 시 접속 주소 갱신 필요.

### T7/T8 수행 중 확인한 사항 (블로커 아님)
- T7 스캔: job 3 `completed` 9,521/9,521 (24m49s), `media_files` 153,378 / 누락 0. `fetch_logs` scan error 176건 = 2회 스캔 × 중복 작품코드 폴더 88개 스킵 로그(정상).
- T8 수집: job 4 `completed` 9,521/9,521 (4h09m17s, 2026-12-28T10:10:13Z → 14:19:30Z).
  - `dlsite_fetch`: ok 9,427 / not_found 95 / error 2(복사된 DB의 기존 기록) / rate_limited 0. not_found 95건은 HTTP 200 + 빈 `product.json`(`"empty product.json response"`) — 판매 종료/삭제 추정.
  - `asset_download`: ok 9,131(작품 요약 로그) / not_found 464(sample 404 440, cover 404 24) / error 297(작품 요약 295건 + 개별 타임아웃 2건). 자산 부분 실패 295작품, 실패 자산 466건. 메타 ok 이나 자산 0건인 작품 21건(커버·샘플 URL 모두 404).
  - `work_assets` 48,885행(cover 9,402 / thumb 9,402 / sample 30,081, 자산 보유 9,405작품, 작품당 샘플 최대 5장 확인), `data\assets` 22.09GB / 48,885파일.
  - DB `integrity_check: ok`, `foreign_key_check: []`.
- 상세 명령·출력은 `docs/handoff/storage-server-report.md` 참조.
