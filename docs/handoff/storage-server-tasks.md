# 스토리지 서버 이전 작업 명세 (OpenCode용)

- 작성일: 2026-12-28 (개정: 2026-12-28)
- 대상: 라이브러리 원본 파일이 있는 **스토리지 서버 (Windows)**
- 작성자: 현재 PC의 OpenCode → 스토리지 서버의 OpenCode가 이 문서를 읽고 수행
- 관련 문서(프로젝트 `docs/handoff/`): `spec.md`(원본 명세), `decisions.md`(결정 로그), `review-request.md`(현재 PC 구현·검증 기록)
- 원본 프로젝트 위치(현재 PC): `C:\Users\rla12\projects\DLSite library`

---

## 1. 목표

스토리지 서버에 Node.js 26 + 프로젝트를 설치해 **라이브러리 API 서버 전체(DB·스캔·DLsite 메타/자산 수집·자산 캐시·스트리밍)를 이전**하고, 다른 PC(현재 PC 포함)의 웹 뷰어/클라이언트가 LAN HTTP로 접속하게 한다.

### 최종 구조
- **스토리지 서버 (단일 서버, 단일 writer)**:
  - Node.js 26 API 서버 (`http://0.0.0.0:8787`)
  - `data/library.db` (SQLite, WAL)
  - `data/assets/` (커버·샘플·썸네일 캐시)
  - 원본 미디어: 스토리지 서버 로컬 디스크의 동인음성 폴더 전체(`0-9,특수문자`, `A-Z`, `일본어…`, `한글…` 하위 폴더 포함 — 현재 PC의 `Z:\동인음성`에 해당)
  - 폴더 스캔 + DLsite 메타데이터 수집 + 자산 다운로드/썸네일 생성 + 스트리밍
- **뷰어/현재 PC (클라이언트)**:
  - 브라우저 또는 별도 웹 뷰어(2단계, 별도 명세)에서 `http://<스토리지서버IP>:8787/api/v1/...` 접속만 한다. Node 설치·미디어 마운트·RaiDrive 불필요.
  - **현재 PC의 기존 서버는 종료**한다. 같은 DB를 두 PC에서 동시에 쓰지 않는다(단일 writer 원칙).
- **Plex**: 이번 작업 범위가 **아니다**. Plex 연동(미러·사이드카)은 채택하지 않았으므로 Plex 설정·라이브러리·DB를 건드리지 않는다. Plex는 기존 상태 그대로 둔다.

---

## 2. 배경 (스토리지 서버 작업자가 알아야 할 사실)

- 현재 PC는 RaiDrive로 스토리지 서버의 동인음성 폴더를 `Z:\동인음성`으로 마운트해 두었다. 실제 파일은 스토리지 서버 로컬에 있다.
- 지금까지의 샘플은 `Z:\동인음성\A-Z\W\Whisp`의 작품 349건뿐이며(=전체의 일부), 전체 라이브러리는 `Z:\동인음성` 전체다.
- 샘플 349건은 현재 PC의 DB에 DLsite 메타 수집이 완료(`meta_status=ok` 349, 실패 0)되어 있고, `Z:\동인음성` 전체 루트로의 이전과 자산(커버·샘플·썸네일) 파이프라인은 현재 PC에서 구현·검증 후 이 DB와 함께 복사된다.
- 현재 PC의 `dlsite.com` 직접 접속은 ISP(LG U+) 차단이다. Cloudflare WARP 연결 후 Node `fetch`가 정상 동작(HTTP 200)했다. 스토리지 서버도 같은 회선이면 직접 접속이 막혀 있을 가능성이 크다(T3에서 확인).
- 작품 폴더명은 `Whisp] 작품명 RJ01236277`처럼 DLsite 코드(RJ/VJ/BJ + 6~10자리)가 끝에 오고, 작품 안에 `台詞あり/…` 같은 중첩 폴더가 있다. 스캐너는 코드가 있는 폴더를 작품으로 보고 하위 파일을 모두 수집한다.
- API 서버는 인증 계층이 없다(1단계 제외 범위). LAN 전용으로만 운영한다.

---

## 3. 포함 / 제외 범위

### 포함
1. Node.js 26 설치 및 검증
2. OpenCode 설치(사용자가 인증)
3. 스토리지 서버의 DLsite·이미지 CDN 접근 확인(필요 시 WARP)
4. 프로젝트 복사, 의존성 설치(`npm ci`, `sharp` 포함), 테스트 실행
5. 스토리지 서버 로컬 경로 기준으로 `storage_roots` 경로 갱신
6. 파일 스캔(`fetch_meta:false`) → 전체 라이브러리 작품·파일 적재
7. DLsite 메타데이터 + 자산(커버 원본·샘플 최대 5장·로컬 썸네일) 수집
8. 방화벽(LAN 전용)·고정 IP·상시 기동 설정(사용자 승인)
9. 현재 PC 구 서버 종료(컷오버), 다른 LAN PC에서 검증
10. 이전 결과 문서화(`decisions.md` 갱신, 실행 명령·출력 기록)

### 제외
- 웹 뷰어 프론트엔드 구현(2단계, 별도 명세) — API만 준비
- Plex 설정·라이브러리·메타데이터 변경
- `.zip/.cbz` 내부 스트리밍, FFmpeg 트랜스코딩, 외부망 인증(1단계 제외 범위)
- 원본 미디어 폴더의 이름 변경·이동·수정·삭제
- CORS 설정 변경(뷰어 구현 시 별도 결정 — 리버스 프록시 또는 `DLIB_CORS_ORIGINS`)

---

## 4. 제약 / 금지
- **승인 대기 작업**(파일 삭제, DB DROP, `git reset --hard`, 대량 덮어쓰기, 외부로 나가는 쓰기, 의존성/도구 추가 설치)은 실행 전 사용자 승인을 받는다.
- 원본 라이브러리 폴더(동인음성)는 **읽기만** 한다. 생성·수정·이동·삭제 금지.
- `data/library.db`는 한 시점에 한 프로세스만 쓴다. 이전 중 현재 PC 서버와 스토리지 서버 서버를 동시에 DB에 붙이지 않는다.
- SQLite DB 파일을 SMB/RaiDrive 같은 네트워크 공유에서 직접 열지 않는다(스토리지 서버 로컬 디스크에 둔다).
- 8787 포트를 인터넷에 노출하지 않는다(포트포워딩·터널 금지). 방화벽은 사설 네트워크 프로필만 허용.
- DLsite API 요청 최소 간격 1.2초, 이미지 자산 요청 최소 간격 300ms, 모두 직렬(병렬 금지). 429/403 이 나오면 코드의 백오프·서킷브레이커를 우회하지 말 것.
- 비밀값(API 키, 비밀번호, 토큰)을 문서·프롬프트·코드·로그에 쓰지 않는다. 환경변수 이름만 언급한다.
- 막히면 추측으로 우회하지 말고 `docs/handoff/feedback.md`에 오류 원문·재현 방법을 남기고 사용자에게 보고한다.

---

## 5. 작업 절차

각 단계는 **실제 실행 명령과 출력을 기록**한다(축약 가능). 단계별 완료 조건을 만족해야 다음으로 진행한다.

### T0. 사전 환경 확인 (읽기 전용)
```powershell
[Environment]::OSVersion
Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
Get-CimInstance Win32_Processor | Select-Object Name, NumberOfLogicalProcessors
(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
Get-PSDrive -PSProvider FileSystem | Select-Object Name, Root, @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}
node -v; npm -v; git --version; opencode --version
Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch 'Loopback' } | Select-Object InterfaceAlias, IPAddress
Get-NetFirewallProfile | Select-Object Name, Enabled
```
- **동인음성 원본의 로컬 경로**(드라이브 문자 포함)와 여유 공간(수십 GB 필요 가능)을 확인한다.
- 관리자 권한 여부 확인.
- **완료 조건**: 위 실제 출력 요약과 동인음성 로컬 경로가 보고됨.

### T1. Node.js 26 설치/확인
- 요구: **Node.js 26.x** (검증 환경 v26.15.1, 내장 `node:sqlite` → SQLite 3.54.1, FTS5 `trigram` 지원). Node 24 이하의 `node:sqlite`는 실험적/플래그 필요라 사용하지 않는다.
- 방법: nodejs.org Windows x64 MSI(v26.x) 설치(또는 `winget`). 새 터미널에서 PATH 확인.
- 검증:
```powershell
node -v   # v26.x
npm -v
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');console.log(db.prepare('select sqlite_version() v').get().v);db.exec(\"CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')\");db.exec(\"INSERT INTO t VALUES('バイノーラル')\");console.log(db.prepare(\"SELECT count(*) c FROM t WHERE t MATCH 'バイノ'\").get().c);console.log(new TextDecoder('shift_jis').decode(new Uint8Array([130,177,130,241])), new TextDecoder('euc-kr').decode(new Uint8Array([190,200])))"
```
- 기대: `v26.x`, sqlite `3.54.x`(>=3.34.0), count `1`, Shift_JIS `こん`, EUC-KR `안`.
- **완료 조건**: 명령 3개의 실제 출력 기록.

### T2. OpenCode 설치
- Windows x64 공식 standalone 바이너리 zip 또는 `npm install -g @opencode/cli` (공식 문서 기준, Windows 패키지 관리자는 미지원). CPU 요구: x64 + SSE4.2/POPCNT(구형이면 baseline 빌드).
- 프로바이더 로그인/인증은 **사용자가 직접** 한다.
- **완료 조건**: `opencode --version` 출력. 프로젝트 폴더에서 OpenCode로 이 문서를 열 수 있음.

### T3. DLsite / 이미지 CDN 접근 확인 (중요 분기)
```powershell
curl.exe -sS -m 20 -o NUL -w "api=%{http_code}`n" -A "Mozilla/5.0" "https://www.dlsite.com/maniax/api/=/product.json?workno=RJ01218656"
curl.exe -sS -m 20 -o NUL -w "img=%{http_code}`n" "https://img.dlsite.jp/modpub/images2/work/doujin/RJ01219000/RJ01218656_img_main.jpg"
```
- **둘 다 200 → T4 진행.**
- **차단(타임아웃/리셋/ISP 차단 페이지) → Cloudflare WARP 설치·연결 후 재확인.**
  - WARP 연결은 시스템 전체 트래픽에 적용되어야 한다(연결 상태 확인). WARP 연결 후 두 URL 모두 200인지 확인.
  - Windows Server 에디션 등으로 WARP 설치가 불가하거나 WARP로도 차단이면 **중단하고 사용자에게 보고**한다. (대안: 현재 PC에서 수집 + 프록시/분리 구성 — 별도 결정 필요. 임의로 다른 우회 도구를 설치하지 말 것.)
- **완료 조건**: 두 URL의 HTTP 상태 코드와 (필요 시) WARP 버전·상태 기록.

### T4. 네트워크 / 방화벽
- 스토리지 서버 LAN IP를 공유기 DHCP 예약으로 고정하거나 수동 고정 IP 설정(권장). 최종 IP를 문서에 기록.
- Windows Defender 방화벽 **인바운드 TCP 8787, 사설 네트워크 프로필만 허용** 규칙 추가(관리자 권한).
- 공유기 포트포워딩·터널로 인터넷에 노출하지 않는다.
- **완료 조건**: 규칙 생성 출력, LAN IP 확정(최종 통신 확인은 T9).

### T5. 프로젝트 복사 및 설치
현재 PC의 최신 프로젝트(`C:\Users\rla12\projects\DLSite library`)에서 스토리지 서버로 복사한다. 대상 예: `C:\dlsite-library` (경로는 스토리지 서버 여유 공간을 보고 결정).
- 복사 대상: `src\`, `db\`, `scripts\`, `test\`, `docs\`, `package.json`, `package-lock.json`, `README.md`, `.gitignore`
- 복사 제외: `node_modules\`, `data\*.db-wal`, `data\*.db-shm`, 로그 파일(`data\*.log`)
- `data\library.db`: **현재 PC 서버가 중지된 상태에서** 복사한다(복사 전 현재 PC에서 `GET /api/v1/stats`가 정상 응답하던 DB). `data\assets\`는 복사하거나(권장: 이미 받아둔 349건 자산 재사용) 스토리지 서버에서 다시 받는다.
- 스토리지 서버에서:
```powershell
cd C:\dlsite-library
npm.cmd ci          # sharp 네이티브 바이너리 포함. (PowerShell 실행 정책으로 npm.ps1 이 막히면 npm.cmd 사용)
node -e "import('sharp').then(m=>console.log('sharp', m.default.versions.sharp, 'vips', m.default.versions.vips)).catch(e=>{console.error(e);process.exit(1)})"
node --test test/
node scripts/init-db.js
```
- 테스트가 전부 통과해야 한다(자산 파이프라인·429 백오프·스캐너·API·DB 포함).
- **완료 조건**: `npm.cmd ci` 성공, `sharp` 버전 출력, `node --test test/` 전부 pass, `init-db.js`에서 `sqlite_version`(>=3.34.0), `journal_mode: wal`, `user tables (16)` 출력.

### T6. 라이브러리 루트 경로 갱신 (스토리지 서버 로컬 기준)
- 복사된 DB의 `storage_roots`를 확인한다:
```powershell
node -e "import('./src/db.js').then(({openDb})=>{const db=openDb('data/library.db');console.log(db.prepare('select id,name,base_path,is_active from storage_roots').all());})"
```
- 기대 상태:
  - 미디어 루트(예: name `dongin`/`whisp`, `is_active=1`): `base_path`가 **현재 PC의 `Z:\동인음성`을 가리키고** 있어야 한다(즉 `...\Whisp`가 아닌 동인음성 루트). 현재 PC에서 루트 이전(`scripts/migrate-root.js`)과 자산 백필이 끝난 DB가 복사되어야 한다.
  - 자산 루트(name `assets`, `is_active=0`): `base_path`가 현재 PC 경로 `...\data\assets`일 수 있음 → 아래에서 스토리지 서버 로컬 경로로 바꾼다.
- 미디어 루트의 `base_path`만 스토리지 서버의 실제 로컬 동인음성 경로(예: `D:\동인음성`)로 변경한다. 폴더 계층(`0-9,특수문자`, `A-Z`, …)이 같으면 `works.rel_path`/`media_files.rel_path`는 변경 불필요하다.
```powershell
node -e "import('./src/db.js').then(({openDb})=>{const db=openDb('data/library.db');db.prepare('update storage_roots set base_path=? where id=?').run('D:\\동인음성', 1);console.log(db.prepare('select * from storage_roots').all());})"
```
  (root id·경로는 실제 값으로 치환. 변경 전 DB 파일 백업 권장. `is_active`는 미디어 루트 1, assets 루트 0 유지.)
- 자산 루트 `base_path`는 서버 기동 시 `DLIB_ASSETS_DIR` 값으로 자동 갱신된다(또는 동일하게 UPDATE).
- **주의**: 미디어 루트 `base_path`가 아직 `...\Whisp`를 가리키면 진행하지 말고 사용자에게 보고한다(현재 PC에서 이전이 덜 된 DB).
- **완료 조건**: `storage_roots` 갱신 출력. `T7` 파일 스캔 후 기존 349건이 중복 코드로 튕기지 않고 같은 작품으로 갱신됨.

### T7. 서버 기동 및 파일 스캔 (메타 수집 전)
- 환경변수(서버 프로세스에만):
  - `DLIB_HOST=0.0.0.0`
  - `DLIB_PORT=8787`
  - `DLIB_DB=<프로젝트>\data\library.db`
  - `DLIB_ASSETS_DIR=<프로젝트>\data\assets`
  - `DLIB_DLSITE_INTERVAL_MS=1200`
  - `DLIB_ASSET_INTERVAL_MS=300`
  - `DLIB_ASSET_MAX_SAMPLES=5`
- 기동: `node src/server.js` → 로그 `[dlsite-library] listening on http://0.0.0.0:8787 (db: ...)`.
- 파일 스캔만 시작:
```powershell
curl.exe -s -X POST http://127.0.0.1:8787/api/v1/admin/scan -H "Content-Type: application/json" -d "{\"fetch_meta\": false}"
curl.exe -s http://127.0.0.1:8787/api/v1/admin/jobs/<job_id>
curl.exe -s http://127.0.0.1:8787/api/v1/stats
```
- 전체 라이브러리가 수천 작품이면 수십 분 이상 걸릴 수 있다. 진행률을 주기적으로 확인한다. 오류는 `GET /api/v1/admin/fetch-logs`로 확인.
- **완료 조건**: 작업 `completed`, `GET /api/v1/stats`에서 `works_total`·`media_files_total` 확인, `media_files_missing`이 0(또는 원인이 설명 가능), 기존 349건과 중복 코드 오류가 없음.

### T8. DLsite 메타데이터 + 자산 수집
- 메타+자산 수집 시작(이미 `ok`인 작품은 건너뛰고 `pending`/`error`만 수집):
```powershell
curl.exe -s -X POST http://127.0.0.1:8787/api/v1/admin/scan -H "Content-Type: application/json" -d "{\"fetch_meta\": true}"
```
- 동작: 작품당 DLsite `product.json` 1회(최소 1.2초 간격) + 성공 시 커버 원본(`image_main`), 샘플 최대 5장(`image_samples`), 커버 기반 로컬 썸네일 1장을 `data/assets/<work_code>/`에 저장하고 `work_assets`에 등록.
- 429/403 시 지수 백오프 후 연속 5회면 서킷브레이커로 작업이 `failed` 처리되고 남은 작품은 `pending`으로 남는다. `GET /api/v1/admin/fetch-logs?status=rate_limited,error`로 원인 확인 후, 충분히 시간이 지난 뒤 같은 `scan {fetch_meta:true}`를 다시 실행하면 이어서 수집된다.
- 진행 중 `GET /api/v1/stats`의 `meta` 카운트와 `data/assets` 용량을 주기적으로 확인(디스크 여유 주의).
- **완료 조건**: `meta.ok`가 전체 작품 수에 근접, 실패(`error`/`rate_limited`)는 로그로 설명 가능(또는 재실행으로 해소), `work_assets` 행 생성.

### T9. 로컬/원격 검증 및 컷오버
1. 스토리지 서버 로컬 검증:
   - `GET /api/v1/works?limit=3`, `GET /api/v1/works/by-code/RJ01218656` → 제목·서클·태그·`assets` URL 존재
   - `GET /api/v1/assets/<id>` → 200, `Content-Type: image/*`, `ETag`/`Cache-Control` 헤더
   - `GET /api/v1/works/<id>`의 오디오 파일 id로 `GET /api/v1/files/<file_id>/stream` + `Range: bytes=0-99` → 206, `Content-Range: bytes 0-99/<size>`, `Accept-Ranges: bytes`
   - 자막 파일 id로 `GET /api/v1/files/<file_id>/subtitle` → `Content-Type: text/vtt; charset=utf-8`, 본문 `WEBVTT` 시작
   - `GET /api/v1/tags`, `/circles`, `/people`, `/series`, `/stats`
2. **컷오버**: 현재 PC의 기존 서버 프로세스를 종료한다(사용자에게 PID 확인·종료 승인 요청). 이후 현재 PC에서는 서버를 다시 띄우지 않는다.
3. 다른 LAN PC(현재 PC)에서 `http://<스토리지서버IP>:8787/api/v1/...`로 위 검증 항목(검색·자산 이미지·Range 스트리밍·자막)이 모두 동작하는지 확인한다.
   - `POST /api/v1/works/<id>/open-local`은 다른 PC에서 `403 FORBIDDEN_REMOTE_ACTION`이 정상이다(뷰어 PC에서는 다운로드 링크 사용).
4. 상시 기동 설정(사용자 승인 후 택1): Windows 작업 스케줄러(시작 시, `node src\server.js`, 시작 위치 프로젝트 폴더, 로그 리다이렉트) 또는 서비스 래퍼(NSSM 등 — 외부 도구 설치 승인 필요).
- **완료 조건**: 로컬·원격 검증 결과 기록, 현재 PC 구 서버 종료 확인, 상시 기동 설정.

### T10. 문서화 / 보고
- 스토리지 서버 프로젝트 `docs/handoff/decisions.md`에 이전 결정·실제 로컬 경로·LAN IP·작업 스케줄러 설정을 추가한다.
- `docs/handoff/review-request.md`(또는 별도 보고 파일)에 실행한 명령과 실제 출력, 남은 이슈를 기록한다.
- 비밀값 기록 금지.

---

## 6. 완료 조건 요약 (Acceptance Criteria)
- [ ] **AC-S1**: Node.js v26.x에서 `node:sqlite` SQLite >= 3.34.0, FTS5 trigram `MATCH` 1건, Shift_JIS/EUC-KR TextDecoder 동작 출력 확인.
- [ ] **AC-S2**: `opencode --version` 출력, 프로젝트 폴더에서 OpenCode 사용 가능.
- [ ] **AC-S3**: 스토리지 서버에서 DLsite `product.json`·`img.dlsite.jp` HTTP 200 (필요 시 WARP). 불가 시 중단·보고.
- [ ] **AC-S4**: `npm.cmd ci` 성공 + `sharp` 동작 + `node --test test/` 전부 pass + `init-db.js` 16 테이블/WAL 출력.
- [ ] **AC-S5**: `storage_roots`가 스토리지 서버 로컬 경로(동인음성 루트·assets 디렉터리)를 가리키고, 파일 스캔 작업이 `completed`. `media_files_missing` 0(또는 설명 가능).
- [ ] **AC-S6**: 메타+자산 수집 후 `work_assets`에 cover/thumb/sample 행이 있고 `GET /api/v1/assets/<id>` 200, `GET /api/v1/works/by-code/RJ01218656`에 제목·서클·태그·자산 URL 존재. 샘플 수는 작품당 최대 5장 + 커버 1 + 썸네일 1.
- [ ] **AC-S7**: 다른 LAN PC에서 검색/자산/스트리밍 206/자막 VTT 성공, `open-local`은 403. 방화벽은 사설 프로필 8787만 허용.
- [ ] **AC-S8**: 현재 PC 구 서버 종료(이중 writer 없음), 상시 기동 설정(사용자 승인), `decisions.md`/보고 기록.

---

## 7. 실패 시나리오와 대응
| 상황 | 대응 |
|---|---|
| 스토리지 서버에서 DLsite 직접 차단 | Cloudflare WARP 설치·연결 후 재시도. WARP 불가/실패 시 중단하고 사용자 보고(대안 별도 결정) |
| `npm.cmd ci`에서 sharp 설치 실패(네트워크/빌드) | 오류 원문 기록. 네트워크(DLsite 외 일반 HTTPS) 확인, npm 레지스트리 접근 확인 후 재시도. `node_modules` 복사로 대체 가능 여부는 사용자와 상의 |
| `node --test test/` 실패 | 실패 테스트 원문을 `docs/handoff/feedback.md`에 기록. 임의로 테스트를 수정·스킵하지 말고 원인 조사 |
| 8787 포트 충돌 | `Get-NetTCPConnection -LocalPort 8787`로 점유 프로세스 확인. 임의 종료 대신 사용자 보고 |
| 파일 스캔이 너무 느림/멈춤 | 작업 진행률(`processed_count/total_count`) 확인, `fetch-logs` 확인. 중단이 필요하면 사용자 승인 후 프로세스 재시작(남은 running 작업은 시작 시 failed 정리, 재스캔으로 복구) |
| DLsite 429/403 연속 발생 | 작업이 `failed`로 중단됨. `fetch-logs`에서 `rate_limited` 확인. 수 분~수십 분 대기 후 `scan {fetch_meta:true}` 재실행(성공 작품은 건너뜀). 서킷/백오프 코드 우회 금지 |
| 디스크 부족(자산) | `data/assets` 용량과 드라이브 여유 확인. 작업 중단 후 사용자 보고(샘플 상한 조정 등은 별도 결정) |
| DB 파일 손상/복사 문제 | 원본 DB 백업본으로 되돌리고 사용자 보고. 원본 `Z:`/동인음성 파일은 절대 수정 금지 |
| LAN IP 변경 | DHCP 예약/고정 IP 설정. 뷰어 PC 접속 주소 갱신 안내 |

---

## 8. TBC (스토리지 서버에서 확인 / 사용자 확인 필요)
- **TBC-S1**: 동인음성 원본의 스토리지 서버 로컬 경로(드라이브 문자)와 여유 공간.
- **TBC-S2**: 스토리지 서버에서 DLsite 직접 접근 가능 여부, 불가 시 WARP 설치 가능 여부(Windows Server 에디션 제약 가능).
- **TBC-S3**: `data/assets`를 현재 PC에서 복사할지, 스토리지 서버에서 재수집할지(권장: 복사 후 비어 있는 것만 수집).
- **TBC-S4**: 자동 시작 방식(작업 스케줄러 vs 서비스 래퍼)과 실행 계정.
- **TBC-S5**: 컷오버 후 현재 PC 프로젝트/DB 백업 보관 위치·기간(삭제는 사용자 승인).
- **TBC-S6**: 전체 작품 수 추정(수집 소요 시간 안내용).
