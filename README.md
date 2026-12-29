# 혼합 미디어 라이브러리 (DLsite 메타데이터 + 검색·스트리밍 API + 웹 뷰어)

- 1단계 명세: [`docs/handoff/spec.md`](docs/handoff/spec.md)
- 2단계 명세(초안)와 검토: [`docs/handoff/phase2-spec.md`](docs/handoff/phase2-spec.md), [`docs/handoff/phase2-spec-review.md`](docs/handoff/phase2-spec-review.md)
- 결정 로그: [`docs/handoff/decisions.md`](docs/handoff/decisions.md)

## 구성

| 구분 | 내용 |
|---|---|
| 백엔드 | Node.js 22.5+ (검증: Windows, Node.js v26.15.1, 내장 `node:sqlite` → SQLite 3.54.1, FTS5 `trigram`), 의존성 `sharp` 1개 |
| 웹 뷰어 | `web/` 별도 패키지, React 18 + TypeScript + Vite 5 |
| 서빙 방식 | **단일 포트(기본 8787)**: `/api/*` 는 API, 그 외 경로는 `web/dist` 정적 파일 + SPA `index.html` 폴백. CORS 미사용 |
| 비밀값 | 계정·토큰·쿠키를 사용하지 않으며 소스·문서·브라우저 저장소에 두지 않음 |

## 실행 (백엔드, 스토리지 서버)

```powershell
node scripts/init-db.js                          # data/library.db 생성/스키마 적용 (멱등)
node scripts/add-root.js whisp "E:\Voice"        # 저장소 루트 등록 (스토리지 서버에서는 이미 등록됨; 현재 PC 기준은 Z:\동인음성)
node src/server.js                               # http://127.0.0.1:8787 (또는 DLIB_HOST)
```

스토리지 서버(`C:\dlsite-library`, 원본 `E:\Voice` 읽기 전용, 자산 `data\assets`)에서의 기동은 프로젝트 루트의 실행기를 더블클릭한다(자동 시작 없음, 관리자 권한 불필요):

- `Start-DLsiteLibrary.cmd` — 시작 후 기본 브라우저로 웹 뷰어 열기 (숨김 프로세스로 실행, 이미 실행 중이면 PID 안내 후 뷰어 열기)
- `Stop-DLsiteLibrary.cmd` — 중지
- `Status-DLsiteLibrary.cmd` — 상태 확인

내부적으로 `scripts\launcher.ps1 start|stop|status` → `scripts\start-server.ps1`(환경변수 `DLIB_HOST=0.0.0.0` 등 설정, 로그 `data\server.out.log`/`server.err.log` append) → `node src\server.js` 순서로 동작한다. `launcher.ps1 start` 는 서버 기동 확인 후 기본 브라우저로 `http://192.168.0.30:8787` 을 연다(자동으로 열지 않으려면 `-NoBrowser`). 1단계 이전·검증 기록은 `docs/handoff/storage-server-report.md` 참조.

환경변수:

| 변수 | 기본값 | 설명 |
|---|---|---|
| `DLIB_HOST` | `127.0.0.1` | LAN 공개 시 `0.0.0.0` |
| `DLIB_PORT` | `8787` | HTTP 포트 |
| `DLIB_DB` | `data/library.db` | SQLite DB 경로 |
| `DLIB_ASSETS_DIR` | `data/assets` | 썸네일·샘플 생성 캐시 경로 |
| `DLIB_DLSITE_INTERVAL_MS` | `1200` | DLsite 요청 최소 간격 |
| `DLIB_ASSET_INTERVAL_MS` | `300` | 자산 다운로드 간격 |
| `DLIB_ASSET_MAX_SAMPLES` | `5` | 작품당 최대 샘플 이미지 수 |
| `DLIB_WEB_DIST` | `<프로젝트>/web/dist` | 정적 SPA 루트. `index.html` 이 없으면 정적 서빙을 하지 않고 API만 동작 |
| `DLIB_TRANSLATIONS_DIR` | `data/translations` | 번역 내보내기 배치(`export-*`)·이력(`history/`) 저장 폴더 |
| `DLIB_BACKUP_DIR` | `backup` | 번역 가져오기 적용 전 백업(`pre-title-import-*`) 위치 |
| `DLIB_ADMIN_TOKEN` | (없음) | 설정하면 내보내기 생성·삭제, 가져오기 적용, AI 번역 시작/중단, 스캔 폴더 추가·활성 토글·삭제(`POST/PATCH/DELETE /api/v1/admin/roots`), 서버 PC 폴더 선택 창(`POST /api/v1/admin/fs/pick`), 스캔 시작(`POST /api/v1/admin/scan`)·스캔 작업 중단(`POST /api/v1/admin/jobs/:id/cancel`)·작품별 메타 재수집(`POST /api/v1/works/:id/refetch`)·작품별 파일명 번역(`POST /api/v1/works/:id/translate-files`)에 `X-Admin-Token`(또는 `Authorization: Bearer`) 요구. 미설정 시 기존처럼 사설/LAN 허용 |
| `DLIB_OPENCODE_BIN` | (자동 탐색) | AI 번역에 쓸 OpenCode CLI 경로. 비우면 Windows OpenCode 데스크톱 CLI(`%APPDATA%\rune-opencode.stable\cli\*\opencode-cli.exe`) → PATH 의 `opencode` 순. `.js/.mjs/.cjs` 파일이면 `node` 로 실행 |
| `DLIB_OPENCODE_BATCH_SIZE` | `20` | AI 번역 OpenCode CLI 호출 1회당 항목 수(1~25 로 제한) |

`DLIB_ADMIN_TOKEN` 은 서버를 실행하는 환경에만 설정한다(예: Windows 사용자 환경변수로 지정 후 실행기 재시작). `scripts/start-server.ps1` 은 `DLIB_HOST` 등 필수 값만 덮어쓰고 나머지 환경변수는 상속한다. 토큰 값은 README·로그·공유 기록에 남기지 않는다.

스캔 시작 예시:

```powershell
curl.exe -s -X POST http://127.0.0.1:8787/api/v1/admin/scan -H "Content-Type: application/json" -d "{\"fetch_meta\":false}"
curl.exe -s http://127.0.0.1:8787/api/v1/admin/jobs/1
```

## 설치형 프로그램 (Windows 설치 프로그램)

Windows PC 에서 바로 설치해 쓰는 **Inno Setup 기반 설치 프로그램(EXE)** 을 만들 수 있다. Node 런타임(`runtime\node.exe`)과 `node_modules`(sharp)를 포함하므로 대상 PC 에 Node.js 가 없어도 된다.

### 빌드

```powershell
# 필요: Node.js 22.5+, 프로젝트에서 npm install, web 빌드(npm run build), Inno Setup 6 (ISCC.exe)
powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1
# → dist\DLsiteLibrary-Setup-<version>.exe  (스테이징 dist\setup-stage\app 은 빌드 후 삭제, -KeepStage 로 유지)
```

- `installer\build-installer.ps1` 이 `src`, `web\dist`, `scripts`, `db`, `package.json`, `README.md`, 실행기 `.cmd`(시작/중지/상태/열기/트레이), `runtime\node.exe`, `node_modules` 를 `dist\setup-stage\app` 으로 모은 뒤 `installer\DLsiteLibrary.iss` 를 ISCC 로 컴파일한다. `data`·`backup`·`test`·`docs`·`dist` 는 포함하지 않으며, 스테이징에 섞이면 오류로 중단한다.
- ISCC 경로: `ISCC_PATH` 환경변수 또는 `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`·`C:\Program Files (x86)\Inno Setup 6\ISCC.exe` 등 자동 탐색. `NODE_EXE` 로 node.exe 경로 지정 가능. 버전은 `package.json` 의 `version` 을 사용한다.
- 결과물은 코드 서명하지 않으므로 다른 PC 에서 SmartScreen 경고가 나올 수 있다(서명 인증서가 있으면 ISCC 설정에 추가).

### 설치 결과 (모든 사용자 설치)

- **앱**: `C:\Program Files\DLsiteLibrary` — `runtime\node.exe`, `node_modules`, `src`, `web\dist`, `scripts`, `db`, 실행기 `.cmd`(`Start/Stop/Status/Open/Tray-DLsiteLibrary.cmd`), `README.md`
- **데이터**: `C:\ProgramData\DLsiteLibrary`
  - `config.json` — 설정 파일(설치 시 기본값으로 생성, 이미 있으면 유지). 시작메뉴 `설정 파일 편집 (config.json)` 으로 열 수 있다.
  - `data\library.db`, `data\assets`, `data\translations`, `data\ai-jobs`, `data\server.out.log`, `data\server.err.log` (첫 시작 시 DB·폴더 자동 생성)
  - `backup\` — 가져오기 적용 전 백업
  - `ProgramData\DLsiteLibrary`·`data` 는 설치 시 `Users` 수정 권한을 부여해 일반 사용자 세션에서 실행되는 서버가 쓸 수 있게 한다.
- **시작메뉴 `DLsite Library`**: `DLsite Library 트레이` / `DLsite Library 시작` / `중지` / `상태` / `웹 뷰어 열기` / `설정 파일 편집 (config.json)` / `사용 안내 (README)` / 제거
- **바탕화면(항상 배치)**: `DLsite Library`(트레이 아이콘 실행) / `DLsite Library 시작`(서버 시작 + 웹 뷰어 열기) 바로가기 2개. 설치 선택 항목이 아니며 항상 만든다(모든 사용자 공용 바탕화면).
- **트레이 아이콘**: `DLsite Library 트레이`(또는 바탕화면 `DLsite Library` / `Tray-DLsiteLibrary.cmd`)를 실행하면 알림 영역에 아이콘이 생기고 3초마다 서버 상태를 확인한다. **초록 = 실행 중**(`/api/v1/stats` 응답), **노랑 = 포트는 열려 있지만 API 응답 없음**, **회색 = 중지됨**. 메뉴: `웹 뷰어 열기`(서버가 꺼져 있으면 시작 후 브라우저 열기, 더블클릭과 같음) / `서버 시작` / `서버 중지` / `트레이 아이콘 종료 (서버는 유지)` / `서버 중지 후 트레이 종료`. 트레이 아이콘은 사용자가 직접 실행하며(자동 시작 없음) 중복 실행하면 하나만 유지된다. 트레이·폴더 선택 창은 서버 PC 의 사용자 데스크톱 세션에서 실행 중일 때만 보인다.
- **자동 시작 없음**: 서비스·시작프로그램에 등록하지 않는다. 필요할 때 `시작` 실행기로 켜고 `중지`·트레이로 끈다(설치 완료 화면에서 바로 시작 체크 가능 — 설치 관리자 권한이 아닌 원래 사용자 권한으로 실행, 콘솔 창 없이 서버 시작 후 브라우저 열기).
- **방화벽**: 설치 시 `DLsite Library (TCP 8787, Private)` 인바운드 규칙을 **사설(Private) 프로필에만** 추가하고 제거 시 삭제한다(인터넷 노출 규칙 아님). `config.json` 에서 포트를 바꾸면 규칙도 직접 바꿔야 한다.
- **제거**: 앱 폴더만 삭제하고 `C:\ProgramData\DLsiteLibrary` 의 데이터(DB·자산·번역·백업)는 남긴다. 완전 삭제는 직접 폴더를 지운다.

### 설정 파일 `config.json`

- 위치: 설치형 `C:\ProgramData\DLsiteLibrary\config.json`, 개발/스토리지 서버 `<프로젝트>\config.json`(없으면 기본값). `DLIB_CONFIG` 로 파일 경로, `DLIB_DATA_DIR` 로 데이터 폴더를 바꿀 수 있다.
- 키(모두 선택, 비우거나 없으면 기본값):

| 키 | 기본값 | 설명 |
|---|---|---|
| `host` | `0.0.0.0` | 수신 주소(로컬만 쓰려면 `127.0.0.1`) |
| `port` | `8787` | HTTP 포트 |
| `admin_token` | (없음) | `DLIB_ADMIN_TOKEN` 과 동일. 비우면 환경변수 값 사용 |
| `translations_dir` | `<데이터>\translations` | 번역 내보내기·AI 작업 결과 폴더 |
| `backup_dir` | `<데이터 상위>\backup` | 번역 가져오기 백업 폴더 |
| `public_url` | 설치형 `http://localhost:<port>` / 개발 `http://192.168.0.30:<port>` | 시작 시 여는 웹 주소 |

- 환경변수 `DLIB_HOST`·`DLIB_PORT` 는 설정 파일보다 우선한다. 실행기(`scripts\launcher.ps1`)와 서버 기동(`scripts\start-server.ps1`)이 `scripts\common.ps1` 의 같은 규칙으로 경로·설정을 읽는다.
- 설치형에서는 `%ProgramData%\DLsiteLibrary\data` 가 데이터 폴더이므로, CLI(`import-translations.js` 등)는 `"C:\Program Files\DLsiteLibrary\runtime\node.exe" "C:\Program Files\DLsiteLibrary\scripts\import-translations.js" ... --db "%ProgramData%\DLsiteLibrary\data\library.db" --backup-root "%ProgramData%\DLsiteLibrary\backup"` 처럼 `--db`·`--backup-root` 를 지정한다.
- OpenCode CLI·Cloudflare WARP 등 외부 도구는 설치된 서버를 실행하는 Windows 사용자 계정 환경을 따른다(설치 시 자동 구성하지 않음).

## 웹 뷰어 개발·빌드 (`web/`)

```powershell
cd web
Copy-Item .env.example .env.local      # 개발 프록시 대상(VITE_API_PROXY_TARGET)을 실제 서버 주소로 수정
npm.cmd install
npm.cmd run dev                        # http://localhost:5173, /api → VITE_API_PROXY_TARGET 로 프록시
npm.cmd run typecheck                  # tsc --noEmit
npm.cmd run build                      # web/dist 생성 (index.html + assets/*)
```

- PowerShell 실행 정책으로 `npm` 대신 `npm.cmd` 를 사용한다.
- 프론트 소스(`web/src`)에는 서버 주소/IP 를 하드코딩하지 않는다. 모든 API 요청은 상대 경로 `/api/v1/...` 이다.
- `.env.local` 과 `.env` 는 커밋/배포 대상이 아니며, `.env.example` 에는 개발 예시 주소만 둔다.

### 배포 (이 PC에서 빌드 → 스토리지 서버)

이 PC는 운영 서버를 띄우지 않는다. 스토리지 서버 프로젝트로 아래를 복사한 뒤 스토리지 서버에서 서버를 재기동한다.

1. `web/dist/` 전체 (`index.html`, `assets/*`, `favicon.svg`)
2. 백엔드 변경 파일: `src/static.js`(신규), `src/app.js`, `src/server.js`, `src/services/works.js`, `src/services/facets.js`
3. 테스트·소스(선택, 재검증·리뷰용): `test/static.test.js`(신규), `test/helpers.js`, `web/` 의 `src/`·`public/`·`package.json`·`package-lock.json`·`tsconfig.json`·`vite.config.ts`·`index.html`·`.env.example` (`node_modules`, `dist` 제외 가능)
4. 스토리지 서버에서 `node --test test/` 통과 확인 후 서버 재기동, LAN에서 `GET /`, `GET /works/<id>`, `GET /api/v1/stats` 확인

정적 서빙 동작:

- `GET/HEAD /` → `web/dist/index.html` (`Cache-Control: no-cache`, `ETag`, 304 지원)
- `GET/HEAD /assets/*` → 해시 자산, `Cache-Control: public, max-age=31536000, immutable`
- 확장자가 없는 경로(`/works/123` 등) → `index.html` SPA 폴백
- 확장자가 있는 누락 파일·경로 탈출 시도 → JSON 404 (`NOT_FOUND`), `dist` 밖 파일 접근 불가
- `/api` 및 `/api/*` 는 정적 서빙보다 API 라우터가 우선하며, 미존재 API 는 JSON 404 유지

## 웹 뷰어 기능 (2단계)

- **목록·검색(`/`)**: 키워드(300ms 디바운스/Enter), 태그 AND/OR/NOT(이름 검색 + 포커스 시 인기 태그 미리보기 목록에서 클릭 선택), 서클 자동완성(포커스 시 작품 많은 서클 미리보기), 대표 유형, 연령 등급, 정렬, 페이지네이션, URL 쿼리스트링 양방향 동기화(뒤로/앞으로가기·새로고침 유지), 이어보기 행. 선택된 태그·서클·인물은 URL 의 ID 만 있어도 `/api/v1/tags|circles|people?ids=...` 로 서버에서 명칭을 조회해 표시한다(`태그 #20` 같은 ID 표시 없음). **적용된 필터 규칙**(검색어·유형·연령·태그 AND/OR/NOT·서클·인물)은 **검색칸 바로 아래** `적용된 필터` 칩으로 항상 표시하며, 칩을 클릭하면 그 규칙만 해제된다. 태그·서클 입력은 `태그 · 서클 필터 편집`을 펼쳐서 편집하며(기본 접힘) 편집 중에는 펼친 상태를 유지한다.
- **관리(`/admin`)**: 헤더 `관리` 메뉴. 수집 현황(작품·DLsite 메타 ok/대기/없음/오류/삭제·파일·누락·**에셋(커버·샘플·썸네일) 수**·마지막 스캔), **스캔 폴더**(등록된 작품 폴더 목록·작품 수·`기본 스캔 포함/제외` 토글·**폴더 찾아보기**(서버 PC 화면에 Windows 기본 폴더 선택 창)로 새 폴더 선택 추가·`삭제`(작품이 있으면 확인 후 작품째 삭제), 자산 캐시 폴더는 목록에서 제외), 스캔 대상 선택(`활성 폴더 모두` 또는 특정 폴더), `아직 스캔 안 된 새 작품만` 체크(이미 등록된 작품 코드는 건너뜀), `파일 스캔만`(`fetch_meta:false`)·`스캔 + 메타·자산 수집`(`fetch_meta:true`)·`메타 미수집만 수집`(`meta_only:true`, 파일 재스캔 없이 pending/error 메타만) 실행, 최근 작업 목록(진행률·오류 수, 진행 중이면 1.5초마다 자동 갱신, 진행 중인 스캔 작업의 `중단` 버튼 → `중단됨` 상태), 수집 로그(`fetch_logs` 상태 필터: 실패만/전체/개별, 작품 링크). 작품 상세 페이지에 `DLsite 메타 재수집` 버튼. `DLIB_ADMIN_TOKEN` 설정 시 토큰 입력 전에는 폴더 추가·토글·스캔 시작·작업 중단·재수집 버튼 비활성
- **폴더 스캔 규칙**: 작품 폴더는 **폴더명에 포함된 RJ/VJ/BJ 코드**(6~10자리)로 식별한다. 코드가 한글·일본어·영문·기호에 붙어 있어도(`作品名RJ01234567`, `TitleRJ01234567`, `작품명rj72000002`) 그 코드만 파싱하며, 코드가 없는 중간 폴더는 깊이 32까지 재귀 탐색해 비표준 폴더 구조에서도 작품을 찾는다. 작품 폴더 하위 파일은 모두 그 작품의 파일로 수집한다.
- **폴더 탐색(`/folders`)**: 헤더의 `목록 / 폴더 탐색` 모드 전환. 실제 디스크 폴더 구조(`rel_path`) 그대로 루트 → 하위 폴더 → 서클 폴더 → 작품 카드로 탐색(브레드크럼·폴더별 작품 수·하위 폴더 수), URL `?path=...` 로 새로고침/뒤로가기 유지, 폴더 탐색에서도 제목 표시 토글·R18 블러·작품 카드 공통 적용. 기존 목록·검색·필터는 그대로 유지
- **번역(`/translations`)**: 헤더 `번역` 메뉴. 위에서부터 번역 현황(작품 제목·태그명·시리즈명 + **파일명(일본어 파일명)** 현황) → **AI 번역**(OpenCode, 모델 선택·유형(작품 제목/태그명/시리즈명/**파일명**)·파일명 대상 종류(오디오/영상/자막/이미지/문서)·범위·유형당 건수·전체 번역 → 검증 후 바로 DB 적용, 진행률·중단·반영/건너뜀/실패 내역과 사유 집계·백업 표시, 완료 작업은 `data/translations/ai-jobs/`에 보관되어 재시작 후에도 조회) → 새 내보내기(대상 선택, 범위 `미번역만(기본)`/`원문 변경 포함`/`전체 다시 내보내기`, `이미 내보낸 항목 제외`, 제목 파일당 건수 1~2000) → 내보낸 목록(배치별 건수·크기·파일 목록, 개별 MD·`manifest.json`·전체 ZIP 다운로드, `삭제` 버튼으로 배치 폴더·이력 삭제) → 번역 가져오기(편집한 MD 여러 개/ZIP 업로드 또는 서버 배치 선택 → `미리보기`로 신규·갱신·건너뜀 확인 → `적용`, `기존 번역과 다르면 덮어쓰기`, `DB 스냅샷도 백업`). 가져오기는 기존 CLI(`scripts/import-translations.js`)로도 가능. 파일명 번역은 내보내기/가져오기 대상이 아닌 **AI 번역 전용**이다
- **상세(`/works/:workId`)**: 커버·샘플 갤러리와 라이트박스(방향키/ESC/스와이프/프리로드), 메타·태그·인물, 상태·별점·메모, 사용자 태그 추가/삭제(`source='user'` 만 삭제 버튼 노출), DLsite 태그/서클/인물 클릭 검색 이동. **`파일명 번역` 버튼**: 이 작품 파일명 중 일본어가 포함된 파일명만 OpenCode 로 번역해 바로 표시(이미 번역된 파일명·원본이 바뀐 파일명만 대상, 한 번에 최대 100개까지 번역하고 남으면 `남은 파일명 N개` 안내 후 다시 클릭; 관리자 토큰 설정 시 필요). 번역된 파일명은 플레이어·트랙 목록·이미지 캡션·이어보기·문서 목록에 **한국어로 표시**되며 원본 파일명은 툴팁(`title`)으로 보이고 다운로드 이름·디스크 파일명은 원본 그대로다
- **오디오**: 트랙 목록, 이전/다음/연속 재생, 시크, 볼륨, 배속(0.75x~2x), 진행률 저장·복원(10초 주기·일시정지·트랙 전환·페이지 이탈), 트랙별 원본 다운로드, WebVTT 자막 수동 선택 + 동기화 자막 패널(클릭 시 점프). **재생 중 페이지 이동(목록·폴더·번역·관리 등)을 해도 재생이 유지**되며, 전체 플레이어가 화면에 없을 때는 오른쪽 아래 **미니 플레이어**(작품·트랙명, 이전/재생·일시정지/다음, 시크, 닫기, 제목 클릭 시 작품 상세로 복귀)가 표시된다(유튜브 PiP 스타일)
- **영상**: HTML5 `<video controls>`(Range 스트리밍), 자막 수동 선택 `<track>`, 이어보기, 재생 불가 시 원본 다운로드 폴백. 영상도 **재생 중 다른 화면으로 이동하면 오른쪽 아래 미니 창으로 계속 재생**되고, 작품 상세로 돌아오면 같은 재생 위치에서 전체 영역(`.video-slot`)으로 이어서 표시된다(페이지 새로고침 시에는 재생이 끊김)
- **이미지**: 썸네일 그리드 + 라이트박스(방향키/ESC/스와이프/프리로드), 파일별 `page_index` 진행률 저장. 파일명 번역이 있으면 캡션·대체 텍스트에 한국어 파일명 표시
- **공통**: 모바일 대응 반응형, R18 블러 기본 ON(`localStorage`, `age_rating='r18'` 만, 카드·이어보기·커버·샘플 개별 해제), **제목 표시 토글**(헤더에서 `폴더명` / `DLsite 원제` / `한국어 제목` 3단계, 기본 `폴더명`, `localStorage dlib.titleMode` 로 유지; `한국어 제목` 은 번역이 있으면 `{한국어 제목} {work_code}`, 없으면 DLsite 원제로 폴백; 상세에는 나머지 제목을 보조 표시), 태그·시리즈명·파일명은 한국어 번역이 있으면 한국어로 표시(원문은 툴팁), 로딩/빈/에러(재시도) 상태, 원본 다운로드(`/download`)만 노출하고 `open-local` 버튼 없음

### 2단계에서 제외한 것

- 관리 UI(스캔 실행, 작업 진행률, `fetch_logs`)는 2단계에서는 제외했고 이후 `/admin` 페이지로 추가(2026-12-29, 아래 「관리 (스캔 · 메타 수집)」 참조). `.zip/.cbz` 내부 열람 UI, FFmpeg 트랜스코딩, 로그인/PWA, `open-local` 노출은 여전히 범위 외
- 자막 자동 페어링(`paired_media_id` 는 여전히 null) — 작품의 `media_files.subtitle` 에서 수동 선택
- R18 블러는 클라이언트 UI 가림일 뿐 접근 제어가 아니다. 신뢰할 수 없는 네트워크에 공개하지 않는다.

### 2단계 백엔드 변경 요약

- `GET /api/v1/works`, `GET /api/v1/continue` 응답에 `thumb_url` 추가(썸네일 우선, 없으면 cover 폴백; `cover_url` 유지)
- `GET /api/v1/continue` 의 `work` 에 `age_rating` 추가(이어보기 카드의 R18 블러 판정용)
- `GET /api/v1/works`, `GET /api/v1/works/:id`, `GET /api/v1/continue` 응답에 `folder_name`(작품 폴더의 `rel_path` 마지막 구간) 추가 — 웹 뷰어 제목 표시 토글용. 검색(`q`)은 `rel_path` 도 함께 매칭한다(FTS 경로 포함).
- `GET /api/v1/tags`, `GET /api/v1/circles`, `GET /api/v1/people` — `ids=1,2,3`(양의 정수, 최대 200개, 잘못된 값 400) 로 ID 지정 조회 지원. 선택된 필터 칩·상세에서 넘어온 URL 의 이름 표시용(기존 `q`·`limit`·`role` 등과 함께 AND)
- `GET /api/v1/admin/jobs?limit=1~50(기본 10)` — 최근 스캔 작업 목록 `{ items: [{ id, job_type, status, total_count, processed_count, error_count, started_at, finished_at, created_at }] }`(최신순, 토큰 없이 조회 가능). `status` 는 `queued | running | completed | failed | cancelled`(사용자 중단 = `cancelled`, `finished_at` 기록)
- `GET /api/v1/admin/roots` — 저장소(스캔) 폴더 목록 `{ items: [{ id, name, base_path, is_active, created_at, exists, work_count }] }`(토큰 없이 조회 가능)
- `POST /api/v1/admin/roots` — 스캔 폴더 추가. 본문 `{ base_path: '절대 경로', name?: '이름' }`. 서버 PC 에 존재하는 폴더의 절대 경로만 허용(상대 경로·없는 경로·파일·드라이브 루트 400), 같은 경로(`CONFLICT`, 대소문자 무시)·같은 이름 409. `name` 생략 시 폴더명(중복이면 `-2`…). 추가한 폴더는 `is_active=1`(기본 스캔 포함). 성공 시 `201 { root }`
- `PATCH /api/v1/admin/roots/:id` — 본문 `{ is_active: boolean }` 로 기본 스캔 대상 포함/제외 토글. `200 { root }`, 없는 ID 404
- `DELETE /api/v1/admin/roots/:id[?force=true]` — 스캔 폴더 삭제(등록만 지우며 **원본 폴더·파일은 유지**). 연결된 작품이 없으면 바로 `200 { deleted:true, id, name, base_path, deleted_works:0 }`. 작품이 있으면 force 없이는 `409 CONFLICT`(`details: { work_count, root_id, confirm_required:true }`)로 확인을 요구하고, `force=true`(또는 `1`)이면 연결된 작품 행과 그에 딸린 파일 목록·진행률·별점·메모·사용자 태그·한국어 제목 번역·검색 색인(`works_fts`)을 한 트랜잭션에서 함께 삭제한 뒤 등록을 지워 `deleted_works` 를 반환한다. 다른 폴더의 작품은 유지. 스캔 작업(`queued`/`running`) 중에는 409, `force` 값이 `true/false/1/0` 이 아니면 400, 자산 캐시 폴더·없는 ID 404. `DLIB_ADMIN_TOKEN` 설정 시 토큰 필요
- `POST /api/v1/admin/fs/pick` — 관리 페이지 **폴더 찾아보기**용. 서버 PC 화면에 **Windows 기본 폴더 선택 창**(`Shell.Application.BrowseForFolder`, `scripts/pick-folder.ps1`)을 띄우고 사용자가 고른 폴더의 절대 경로를 반환한다. 본문 `{ title?: string }`(100자 이하, 빈 객체 허용, 다른 필드 400). 선택 시 `200 { selected:true, path }`, 취소 시 `{ selected:false, path:null }`. 고른 경로가 없거나 폴더가 아니면 400, 동시에 하나만 열림(두 번째 요청 409), Windows 가 아니면 400 `PICKER_UNSUPPORTED`, 창 실행 실패 500 `PICKER_FAILED`, 응답 시간 초과(10분) 504 `PICKER_TIMEOUT`. 서버 프로세스가 사용자 데스크톱 세션에서 실행 중이어야 창이 보인다(세션 없는 서비스로 실행하면 창이 뜨지 않는다). 서버 파일시스템 경로를 다루므로 `DLIB_ADMIN_TOKEN` 설정 시 토큰 필요
- 자산 캐시 폴더(`DLIB_ASSETS_DIR`, 예: `data/assets`)는 `storage_roots` 에 등록되어 있어도 `GET/POST/PATCH/DELETE /api/v1/admin/roots` 와 스캔 대상에서 제외·거부되고, 대신 `GET /api/v1/stats` 의 `assets_total` 로 수집 현황에 표시한다
- `POST /api/v1/admin/scan` — 본문 `{ fetch_meta?: boolean(기본 true), root_id?: number, only_new?: boolean, meta_only?: boolean }`.
  - `root_id` 생략 시 `is_active=1` 인 폴더만, 지정 시 그 폴더만 대상(비활성 폴더도 지정 가능).
  - `only_new: true` — **아직 스캔 안 된 새 작품만**: 발견한 폴더 중 `works.work_code` 가 이미 DB 에 있는 작품은 건너뛰고 새 작품만 파일 스캔(+`fetch_meta` 면 메타·자산 수집)한다. 작업의 `total_count` 는 새 작품 수.
  - `meta_only: true` — **메타 미수집만**: 파일 재스캔 없이 `source='dlsite'` 이고 `meta_status IN ('pending','error')` 인 작품만 DLsite 메타·자산을 수집한다(`ok`·`not_found`·`deleted` 는 건너뜀). `fetch_meta:false` 또는 `only_new:true` 와 함께 쓰면 400, `fetch_meta` 생략 시 true 로 처리.
  - 모두 `boolean` 이 아니면 400, 허용 외 필드 400, 같은 유형(`scan`) 작업이 실행 중이면 409.
- `POST /api/v1/admin/jobs/:job_id/cancel` — 진행 중인 스캔 작업 중단. 실행 중이면 현재 작품(파일 동기화·메타/자산 수집)을 마친 뒤 `cancelled` 로 끝나고, 남은 작품은 처리하지 않으며 다음 실행에서 이어서 처리된다(이미 반영된 작품·진행률·번역은 유지). 아직 시작 전(`queued`)이면 즉시 `cancelled`. 응답 `202 { job_id, cancel_requested:true, job }`(실제 상태는 `GET /api/v1/admin/jobs/:id` 로 확인). 이미 끝난(`completed`/`failed`/`cancelled`) 작업·스캔이 아닌 작업은 409 `CONFLICT`, 잘못된 ID 400, 없는 ID 404. `DLIB_ADMIN_TOKEN` 설정 시 토큰 필요.
- `POST /api/v1/admin/scan`·`POST /api/v1/admin/jobs/:job_id/cancel`·`POST /api/v1/works/:id/refetch`·`POST/PATCH/DELETE /api/v1/admin/roots`·`POST /api/v1/admin/fs/pick` 는 `DLIB_ADMIN_TOKEN` 설정 시 `X-Admin-Token`/`Authorization: Bearer` 필요(미설정 시 기존처럼 허용). `GET /api/v1/admin/jobs`·`GET /api/v1/admin/jobs/:id`·`GET /api/v1/admin/fetch-logs`·`GET /api/v1/admin/roots` 는 조회로 토큰 불필요
- `GET /api/v1/folders?path=...` — `rel_path` 기반 폴더 탐색 API. `{ path, parent, breadcrumbs, folders:[{name,path,work_count}], works:[WorkListItem], total_works }` 반환. 경로는 DB 문자열만 사용(파일시스템 접근 없음), `..`·빈 구간·백슬래시 등은 400, 없는 폴더/작품 폴더 리프는 404.
- 정적 SPA 서빙(`src/static.js`, `createApp` 통합, `DLIB_WEB_DIST`)
- 한국어 번역: `GET /api/v1/works`, `GET /api/v1/works/:id`, `GET /api/v1/continue`, `GET /api/v1/folders` 응답에 `title_ko`(없으면 `null`), 작품 태그·시리즈 객체에 `name_ko` 추가. `GET /api/v1/tags`·`GET /api/v1/series` 는 `name_ko` 반환 + `q` 가 한국어명도 매칭(정렬은 `COALESCE(name_ko, name)`). 검색(`q`)은 FTS 색인에 한국어 제목·태그·시리즈명을 원문과 함께 색인하고, 3자 미만(LIKE 경로)도 번역 테이블을 함께 조회한다. 원문 컬럼(`works.title`, `tags.name`, `series.name`)은 변경하지 않는다.
- 번역 내보내기 API(앱 내 UI 용, `DLIB_TRANSLATIONS_DIR` 기본 `data/translations`):
  - `GET /api/v1/translations/stats` — 유형별 `{ total, translated, untranslated, changed }` (`titles`·`tags`·`series`) + `files`: 일본어가 포함된 지원 5종 파일명 기준 `{ total, translated, untranslated, changed, by_kind: { audio, video, subtitle, image, document } }` (파일명은 내보내기/가져오기 대상이 아닌 AI 번역 전용)
  - `GET /api/v1/translations/exports` — `data/translations/export-*` 의 `manifest.json` 을 읽어 배치 목록(`batch`, `dir_name`, `created_at`, `options`, `counts`, `files[{type,file,count,size}]`, `manifest`, `total_bytes`) 반환(디스크 기준이라 DB 재생성과 무관)
  - `POST /api/v1/translations/exports` — 본문 `{ types?: ['titles'|'tags'|'series'], all?, include_changed?, since_last_export?, chunk_size? }` (모두 선택, 기본은 미번역만·전체 유형·청크 300). 생성 시 `201 { created:true, batch, folder, counts, manifest }`, 내보낼 항목이 없으면 폴더를 만들지 않고 `200 { created:false, batch:null, counts, manifest:null }`. 허용 외 필드·타입 오류는 400
  - `DELETE /api/v1/translations/exports/:batch` — 내보내기 배치 삭제. `translationsDir` 바로 아래 `export-<batch>/` 폴더와 `history/<batch>.json` 이력 파일을 함께 지운다(이력을 남기면 `--since-last-export` 가 삭제한 배치의 항목을 계속 제외하므로). 응답 `{ deleted:true, batch, folder, history_removed }`, 없는 배치 404, 잘못된 배치 ID 400, 삭제 실패 500 `DELETE_FAILED`. `DLIB_ADMIN_TOKEN` 설정 시 토큰 필요. 다른 폴더·파일은 건드리지 않는다
  - `GET /api/v1/translations/exports/:batch/files/:file` — `manifest.json` 또는 manifest 에 나열된 `titles|tags|series-NNN.md` 만 다운로드(`Content-Disposition: attachment`, `nosniff`, `no-store`, HEAD 지원)
  - `GET /api/v1/translations/exports/:batch/archive` — 배치 전체를 무압축(STORE) ZIP `dlib-translation-<batch>.zip` 으로 다운로드(직접 구현한 `src/services/zip.js`, 외부 의존성 없음)
  - `GET /api/v1/translations/settings` — `{ token_required }` (`DLIB_ADMIN_TOKEN` 설정 여부. 토큰 값 자체는 반환하지 않음)
  - `POST /api/v1/translations/import/preview` — 가져오기 미리보기(DB 변경 없음). 두 가지 입력:
    - `application/json` `{ batch, overwrite? }` — 서버 배치(`export-<batch>`)의 MD 를 그대로 읽어 검증
    - `multipart/form-data` — `files` 필드로 `.md` 여러 개 또는 `.zip`(DEFLATE 가능, `readZipEntries` 가 메모리에서 해제), `overwrite` 필드(`true`/`false`). 본문 최대 32MB, 파일 500개, 파일당 8MB, 압축 해제 합계 64MB, ZIP 은 STORE/DEFLATE 만(암호화·ZIP64·분할 ZIP 불가). `__MACOSX`·숨김 파일·`..`/절대 경로 항목·`readme.md` 는 건너뜀
    - 응답: `{ preview_id, expires_in_sec(900), source, batch, overwrite, ignored, files_count, files[], totals, byType, applicable, actions(최대 200), actions_total, skipped(최대 200), skipped_total, skipped_by_reason }`. 파싱한 plan 은 서버 메모리에 `preview_id`(32자 hex)와 함께 15분·최대 10건 보관(재시작 시 소멸)
  - `POST /api/v1/translations/import/apply` — 본문 `{ preview_id, backup_db? }`. 서버에 보관된 미리보기 plan 만 실행(클라이언트가 번역 값·대상 목록을 보내지 않음). 성공 시 `{ applied, ftsRebuilt, backup_file, db_backup_file, stats }` (`backup_file` 은 `backup` 기준 상대 경로, 적용 전 기존 번역 행 JSON 자동 백업, `backup_db` 시 `VACUUM INTO` 스냅샷). 미리보기는 1회용, 실패(토큰 오류 등) 시에는 유지되어 재시도 가능. 만료·없는 ID 는 404
  - `GET /api/v1/translations/ai/status` — OpenCode 상태 `{ available, reason, default_model, default_name, models:[{id,name}] }` (60초 캐시, `?refresh=1` 강제 갱신). AI 번역은 OpenCode CLI 만 사용한다(OpenAI Codex CLI 제공자는 제거됨)
  - `GET /api/v1/translations/ai/jobs` — AI 번역 작업 목록(실행 중·최근 메모리 작업 + `translationsDir/ai-jobs/<id>.json` 저장 파일, 최신순)
  - `POST /api/v1/translations/ai/jobs` — AI 번역 시작. 본문 `{ types?: [...], scope?: 'untranslated'|'changed', limit?: 1~1000(기본 20, 유형당), all?: boolean, model?: string|null, file_kinds?: ['audio'|'video'|'subtitle'|'image'|'document', ...] }` (`types` 허용값 `titles|tags|series|files`, 생략 시 기존과 같이 `titles/tags/series` 만. `files` 는 파일명 번역으로 파일명에 일본어가 포함된 지원 5종 파일만 후보이며, `file_kinds` 로 대상 종류를 고른다(생략 시 5종 전체, 빈 배열·허용 외 값 400). `model` 생략/null 이면 OpenCode 기본 모델. `all: true` 이면 `limit` 을 무시하고 선택한 유형의 남은 항목을 전부 처리 — 파일명은 수만 건이 될 수 있어 주의. `provider` 등 다른 필드는 400). 성공 시 `202 { job_id, job }`. OpenCode 미사용 503 `OPENCODE_UNAVAILABLE`, 다른 작업·파일명 번역 실행 중 409 `CONFLICT`, 번역할 항목 없음·잘못된 모델 400
  - `POST /api/v1/works/:id/translate-files` — 작품 상세의 **파일명 번역** 버튼용. 본문 `{ model?: string|null }`(빈 객체 허용, 다른 필드 400). 그 작품의 미번역 파일명 + 원본 파일명이 바뀐 파일명(지원 5종, 일본어 포함)만 최대 100개까지 OpenCode 로 번역(`파일명(files)` 프롬프트)해 검증 후 `media_file_translations` 에 바로 적용하고 기존 번역은 `backup/pre-title-import-.../` 에 백업한다. 응답 `200 { work_id, work_code, total, candidates_total, translated, skipped, failed, remaining, applied_items, skipped_items, failed_items, skipped_by_reason, failed_by_reason, backup_dir, backup_files, message }` (`remaining` 은 다음 클릭에 처리할 남은 파일명 수). 번역할 파일명이 없으면 `total:0` + 안내 `message`. 없는 작품 404, 잘못된 모델 400, OpenCode 미사용 503 `OPENCODE_UNAVAILABLE`, 전역 AI 번역 작업 중 409, 관리자 토큰 설정 시 토큰 필요
  - `GET /api/v1/translations/ai/jobs/:id` — 작업 상태(`status: running|completed|cancelled|failed`, `model`, `done_items/total_items`, `applied/skipped/failed`, `fts_rebuilt`, `batches_done/batches_total`, `applied_items`·`skipped_items`·`failed_items` 각 최대 100건, **`skipped_by_reason`·`failed_by_reason` 사유별 전체 건수**, `errors`, `backup_dir`·`backup_files`). 작업은 배치마다 `translationsDir/ai-jobs/<id>.json`(최신 20개 보관)에 저장되며, 서버 재시작 후에는 저장된 `running` 작업이 `failed`(재시작으로 중단)로 표시되고 완료 작업의 건너뜀·실패 사유도 계속 조회된다
  - `POST /api/v1/translations/ai/jobs/:id/cancel` — 진행 중인 작업 중단(진행 중인 CLI/HTTP 호출 종료, 이미 반영된 배치·백업은 유지). 완료된 작업(저장 파일 포함)에 호출하면 상태를 그대로 반환
  - 보안·권한: 클라이언트가 파일 경로를 보내지 않으며 배치 ID(`YYYYMMDD-HHMMSS[-N]`)·파일명(`titles|tags|series-NNN.md`, `manifest.json`)은 고정 형식만 허용, `translationsDir` 밖 접근 불가. `DLIB_ADMIN_TOKEN` 설정 시 쓰기 API(`POST /api/v1/translations/exports`, `DELETE /api/v1/translations/exports/:batch`, `POST /api/v1/translations/import/apply`, `POST /api/v1/translations/ai/jobs`, `POST /api/v1/translations/ai/jobs/:id/cancel`, `POST/PATCH/DELETE /api/v1/admin/roots`, `POST /api/v1/admin/fs/pick`, `POST /api/v1/admin/scan`, `POST /api/v1/admin/jobs/:job_id/cancel`, `POST /api/v1/works/:id/refetch`, `POST /api/v1/works/:id/translate-files`)는 `X-Admin-Token` 또는 `Authorization: Bearer` 토큰을 요구(불일치 401 `UNAUTHORIZED`, 타이밍 안전 비교, 토큰은 로그·응답에 기록하지 않음). 미리보기·목록·다운로드·조회·AI 상태는 토큰 없이 허용. 미설정 시에는 기존 API 와 동일한 사설/LAN 신뢰 모델이므로 차후 외부 배포 시 인증·HTTPS·권한 분리를 먼저 갖춘다. AI 번역 본문(번역 대상 원문)은 OpenCode 서버가 설정된 모델 제공자로 전송한다.

## 한국어 번역 목록 (내보내기 · 가져오기)

번역 대상은 **작품 원제(`works.title`)**, **태그명(DLsite 태그)**, **시리즈명** 3종이며 각각 별도 테이블에 저장한다(원문은 그대로 유지). 서클·인물 명칭은 번역하지 않는다. 폴더명은 별도 번역 대상이 아니고, 웹 뷰어의 `한국어 제목` 모드에서 `{한국어 제목} {work_code}` 조합으로 표시된다(상위 폴더명은 번역하지 않음). 한국어 제목이 없는 작품은 DLsite 원제로 폴백한다.

이와 별도로 **파일명(내부 파일 이름)** 은 AI 번역 전용 `media_file_translations` 테이블에 표시용 한국어 파일명을 저장한다(원본 `media_files.file_name`·다운로드 이름은 그대로, 내보내기/가져오기 MD 대상 아님). 후보는 파일명에 일본어(가나/한자)가 포함된 지원 5종(`audio`·`video`·`subtitle`·`image`·`document`) 파일만이며, 숫자·영문·한글만 있는 이름은 제외한다.

저장 테이블(`db/schema.sql`, 총 20개 테이블):

| 테이블 | 키 | 내용 |
|---|---|---|
| `work_title_translations` | `work_id` | `title_ko`, `source_title`(번역 시점 원제), `updated_at` |
| `tag_translations` | `tag_id` | `name_ko`, `source_name`, `updated_at` |
| `series_translations` | `series_id` | `name_ko`, `source_name`, `updated_at` |
| `media_file_translations` | `media_file_id` | `file_name_ko`, `source_file_name`(번역 시점 원본 파일명), `updated_at` — AI 파일명 번역 전용 |

### 흐름

1. **내보내기**: 미번역 항목만 유형별로 파일 분리(`titles-001.md`… 청크 300건, `tags-001.md`, `series-001.md`) + `manifest.json` 을 `data\translations\export-YYYYMMDD-HHMMSS\` 에 생성하고 `data\translations\history\<batch>.json` 에 내보낸 ID 를 기록한다. 웹 UI `번역`(`/translations`) 화면에서도 같은 내보내기를 실행하고 파일·ZIP 을 내려받을 수 있으며, CLI `scripts/export-translations.js` 도 그대로 사용할 수 있다(아래 「앱 내 내보내기」 참조).
2. **번역**: 각 MD 파일에서 `<!-- dlib:ko:start -->` 와 `<!-- dlib:ko:end -->` 사이에만 한국어 번역을 넣는다. 항목 키(`<!-- dlib:titles:<id>:<RJ코드> -->`, `<!-- dlib:tags:<id> -->`, `<!-- dlib:series:<id> -->`)와 마커는 바꾸지 않는다. 번역하지 않은 항목은 비워 둔다. 태그 6개(`ASMR`, `BSS`, `OL`, `SF`, `SM`, `VTuber`)처럼 번역이 필요 없는 라틴 문자 태그는 같은 값을 그대로 넣어 완료 처리할 수 있다.
3. **가져오기**: 먼저 미리보기(DB 변경 없음)로 확인한 뒤 적용한다. 적용 전 기존 번역 행을 `backup\pre-title-import-YYYYMMDD-HHMMSS\translations-before-*.json` 에 백업하고, 단일 트랜잭션으로 저장한 뒤 영향받는 작품의 FTS 색인을 재빌드한다. 신규 항목만 반영하며 기존 번역과 다른 값은 덮어쓰기(`--overwrite`/웹 `기존 번역과 다르면 덮어쓰기`) 없이는 건너뛰고 보고한다. 멱등(같은 파일을 다시 적용해도 변화 없음). 웹 UI `/translations` 의 「번역 가져오기」에서 업로드/서버 배치로 미리보기 → 적용할 수 있고, CLI `scripts/import-translations.js` 도 그대로 사용할 수 있다(아래 「앱 내 가져오기」 참조).
4. **증분 재추출**: 새 자료가 추가되면 기본 내보내기는 아직 번역이 없는 항목만 다시 뽑는다. 번역 의뢰 후 가져오기 전에 재추출해도 중복이 생기지 않게 하려면 `--since-last-export` 를 쓴다(내보내기 이력에 있는 ID 제외). DLsite 원문이 바뀐 기존 번역은 `--include-changed` 로 다시 추출할 수 있다(`source_title`/`source_name` 과 현재 원문 비교).

### 명령

```powershell
# 현황
node scripts/export-translations.js --status

# 미번역만 내보내기 (기본: titles+tags+series → data\translations\export-<시각>\)
node scripts/export-translations.js

# 옵션
node scripts/export-translations.js --since-last-export          # 아직 내보내지 않은 미번역만
node scripts/export-translations.js --include-changed            # 미번역 + 원문이 바뀐 기존 번역
node scripts/export-translations.js --all --type titles          # 전체 제목 재추출
node scripts/export-translations.js --type tags --chunk-size 300 --out <폴더> --db <경로> --history <폴더>

# 가져오기: 폴더(또는 파일들) 지정 — 기본은 미리보기
node scripts/import-translations.js data\translations\export-<시각>
node scripts/import-translations.js data\translations\export-<시각> --apply
node scripts/import-translations.js data\translations\export-<시각>\titles-001.md --apply --overwrite   # 기존 번역 재번역(덮어쓰기)
node scripts/import-translations.js <경로> --apply --backup-db --backup-root backup   # 전체 DB 스냅샷(VACUUM INTO)도 함께
```

- 내보내기 옵션: `--all`, `--include-changed`, `--since-last-export`, `--type titles|tags|series`(쉼표 구분), `--chunk-size <N>`(제목에만 적용, 기본 300), `--out <폴더>`, `--history <폴더>`, `--db <경로>`, `--status`.
- 가져오기 옵션: `--apply`, `--overwrite`, `--backup-db`, `--no-backup`, `--db <경로>`, `--backup-root <폴더>`.
- 가져오기 검증(건너뛰고 리포트, 해당 항목은 미번역으로 남아 다음 내보내기에 재등장): `work_code` 불일치, 알 수 없는 ID, 중복 항목, 빈 값·플레이스홀더(`TODO`, `번역 필요`, `...` 등), 마커 누락, 제목이 원문과 같은 경우(`same-as-source`), 기존 번역과 다른데 `--overwrite` 미지정(`existing-different`). 태그·시리즈는 같은 값 등록 허용.
- 파일 형식: 헤더 주석 `<!-- dlib-translation-export v1 | type=... | batch=... | chunk=i/n | count=N -->`, 항목별 `## <id> · <코드/원문>` + `- 원제:`/`- 폴더명:`(titles) 또는 `- 원문:` + 마커. `manifest.json` 에 형식·버전·배치·옵션·건수·파일별 ID 목록을 기록한다.
- 첫 실제 내보내기(2026-12-29, batch `20261229-112611`, `data\translations\export-20261229-112611\`): titles 9,521건 → `titles-001.md`~`titles-032.md`(300건×31 + 221건), tags 368건 → `tags-001.md`, series 1,709건 → `series-001.md`, `manifest.json` (총 35개 파일, 4.27MB). 수신 후 미리보기 결과 전 항목 미입력(건너뜀 11,598) 확인.

### 앱 내 내보내기 (웹 UI)

- 주소: `http://<서버>:8787/translations` (헤더 `번역` 메뉴). 기존 CLI 와 같은 `data/translations`(환경변수 `DLIB_TRANSLATIONS_DIR` 로 변경 가능)을 사용하므로 CLI 로 만든 배치도 목록에 함께 표시되고 다운로드할 수 있다.
- **번역 현황**: 작품 제목·태그명·시리즈명별 번역/전체 건수, 진행률, 미번역·원문 변경 건수.
- **새 내보내기**: 대상(작품 제목/태그명/시리즈명 체크박스), 범위(`미번역만(기본)` = CLI 기본, `원문 변경 포함` = `--include-changed`, `전체 다시 내보내기` = `--all`), `이미 내보낸 항목 제외`(`--since-last-export`), 제목 파일당 건수(1~2000, 기본 300). 버튼을 누르면 서버가 `export-<batch>` 폴더와 `history/<batch>.json` 을 만들고 결과(배치 ID·건수·ZIP 링크)를 표시한다. 내보낼 항목이 없으면 폴더를 만들지 않고 안내만 한다.
- **내보낸 목록**: 최신 배치부터 표시(건수·생성 시각·크기), 펼치면 `전체 ZIP 다운로드`, `manifest.json`, 유형별 MD 파일별 다운로드 링크, `삭제` 버튼. 파일은 서버의 `data/translations/export-<batch>/` 에 남는다. `삭제` → `배치 폴더와 이력을 삭제할까요?` 확인에서 `삭제`를 누르면 `export-<batch>/` 폴더와 `history/<batch>.json` 이 함께 지워지고 목록·가져오기 배치 선택에서 사라지며, 그 배치로 내보냈던 항목은 `이미 내보낸 항목 제외` 대상에서 빠져 다시 내보낼 수 있다(삭제 결과는 목록 위에 표시, `DLIB_ADMIN_TOKEN` 설정 시 토큰 없으면 버튼 비활성).
- 앱 내에서 내보내기를 실행하면 `data/translations/export-<시각>/` 와 `history/<batch>.json` 이 새로 생긴다(원본 `E:\Voice`·DB 행은 변경 없음).
- `DLIB_ADMIN_TOKEN` 이 설정된 서버에서는 페이지 상단에 `관리자 토큰` 입력란이 나타나며, 입력 전에는 내보내기·가져오기 적용 버튼이 비활성화된다. 토큰은 `sessionStorage`(`dlib.adminToken`)에만 보관되고 브라우저 탭을 닫으면 지워진다(서버는 토큰 값을 응답·로그에 남기지 않음).

### 앱 내 가져오기 (웹 UI)

- 같은 `/translations` 페이지 아래쪽 **번역 가져오기** 패널. 번역 입력 자체는 기존처럼 MD 를 외부 편집기에서 수정한다(웹에 번역 편집기는 없음).
- **가져올 대상**: `파일 업로드 (MD/ZIP)` — 편집한 MD 여러 개 또는 그 파일들이 든 ZIP(윈도우 탐색기 `압축`/`Compress-Archive` 로 만든 DEFLATE ZIP 가능), `서버 배치 선택` — `data/translations/export-*` 배치를 목록에서 골라 그대로 검증(원본 파일이 미입력이면 전부 건너뜀으로 표시).
- **옵션**: `기존 번역과 다르면 덮어쓰기`(CLI `--overwrite`), `DB 스냅샷도 백업`(CLI `--backup-db`, `VACUUM INTO` 로 `library.db` 스냅샷).
- **미리보기**: 파일별 항목 수, `항목/신규/갱신/변경없음/건너뜀` 합계와 유형별 내역, `적용 가능 N건`, 처리 항목(최대 200건)·건너뛴 항목과 사유(최대 200건, 사유별 집계) 표시. DB 는 변경하지 않는다. 미리보기는 서버 메모리에 15분간 보관되며 1회만 적용할 수 있다.
- **적용**: 미리보기와 정확히 같은 내용으로만 실행된다(클라이언트가 적용 값을 다시 보내지 않음). 성공 시 `적용 완료 · N건 반영 (검색 색인 갱신 M작품) · 기존 번역 백업: backup/pre-title-import-...` 를 표시하고 번역 현황을 새로고침한다. 실패(토큰 오류 등) 시 미리보기는 유지되어 토큰을 고쳐 다시 적용할 수 있다.
- 업로드 제한: 요청 본문 32MB, 파일 500개, 파일당 8MB, ZIP 압축 해제 합계 64MB. ZIP 은 STORE/DEFLATE 만 지원(암호화·ZIP64·분할 ZIP 불가). `__MACOSX`·숨김 파일·`..`/절대 경로 항목·`readme.md` 는 건너뛰고 `건너뛴 업로드 항목`으로 안내한다.
- CLI 와 같은 검증·건너뛰기 규칙·백업 형식을 사용한다. 가져오기 적용은 DB 를 변경하므로 `DLIB_ADMIN_TOKEN` 설정을 권장한다.

### AI 번역 (OpenCode)

- 같은 `/translations` 페이지 **맨 위(번역 현황 바로 아래)** 의 **AI 번역** 패널. OpenCode CLI(`opencode api post /api/experimental/generate/text`)로 미번역 항목의 한국어 초안을 만들고, 검증을 통과한 번역을 **바로 DB에 적용**한다(사용자 선택). 기존 번역 행은 적용 전 `backup/pre-title-import-YYYYMMDD-HHMMSS[-N]/translations-before-*.json` 에 자동 백업하고, 적용 후 영향 작품의 FTS 색인을 재빌드한다(가져오기와 같은 `applyTranslationImport` 경로).
- **제공자**: OpenCode CLI(`opencode api`, 설치된 모델·인증 사용)만 사용한다. 서버에 API 키를 두지 않으며 OpenCode 가 관리하는 로그인을 그대로 쓴다. 이전에 있던 OpenAI(Codex CLI) 제공자와 관련 설정(`DLIB_CODEX_*`)은 제거했다. OpenCode 를 사용할 수 없으면 패널에 `(사용 불가)` 와 사유를 표시하고 시작 버튼을 숨긴다.
- **모델 선택**: 화면의 `모델` 목록은 OpenCode(`/api/model` + `/api/model/default`, 비활성·비채팅 제외)에서 가져온다(`모델 새로고침` 버튼). 기본값은 `OpenCode 기본 모델 (<기본 모델명>)` 이다.
- **건너뜀·실패 사유**: 작업 카드의 `건너뜀`·`실패` 상세에 **사유별 건수**(`skipped_by_reason`·`failed_by_reason`, 전체 기준)와 항목 목록(최대 100건)을 표시한다. 주요 사유: `원문과 동일(원문 그대로 반환)`(제목은 원문과 같으면 미번역으로 유지 — 이미 한국어/영문·기호 제목 등), `비어 있음/자리표시자`, `호출 한도 초과`, `API 오류`, `AI 응답에 없음`, `번역이 너무 김`, `형식 오류(마커 포함)`. 작업 결과는 `data/translations/ai-jobs/<jobId>.json`(최신 20개)에 저장되어 서버 재시작 후에도 사유와 내역을 다시 볼 수 있다(저장된 `running` 작업은 `중단됨/실패`로 표시).
- **파일명 번역(files)**: `대상`에서 `파일명`을 체크하면 `파일명 대상` 종류(오디오·영상·자막·이미지·문서, 기본 오디오·영상·자막 / 이미지·문서는 해제)를 고를 수 있고 종류별 미번역 건수가 표시된다. 후보는 파일명에 일본어가 포함된 지원 종류 파일만(숫자·영문·한글만 있는 이름은 제외). AI 응답은 **확장자 유지, 확장자 앞 이름 비어 있지 않음, 제어문자 금지, 200자 이하, 원문과 같으면 건너뜀** 규칙으로 검증해 통과한 것만 `media_file_translations` 에 즉시 적용하고 기존 번역은 백업한다. 파일명은 **화면 표시 전용 별도 데이터**(디스크·다운로드 이름은 원본 유지)이므로 `?`, `!`, `:`, `/` 같은 파일명 사용 불가 문자도 허용한다(과거 `invalid-filename` 규칙은 제거). 검증 탈락 사유: `확장자 변경`, `번역이 너무 김`, `원문과 동일`, `비어 있음/자리표시자` 등. 전체 규모(현재 라이브 기준 일본어 파일명 약 11.5만 개: 오디오 7.4만·이미지 3.4만·문서 4천·영상 1.6천·자막 0.7천)가 커서 `전체 번역` 은 매우 오래 걸리므로 종류를 줄이거나 작품 상세의 **`파일명 번역`** 버튼(작품당 최대 100개씩, 남으면 다시 클릭)을 권장한다. 원본 파일명·다운로드 이름은 바뀌지 않으며 번역된 파일명은 플레이어·트랙 목록·이미지 캡션·이어보기·문서 목록에서 한국어로 표시된다(원문은 툴팁). 파일명은 내보내기/가져오기 MD 대상이 아니다.
- **대상·범위·건수**: 유형(작품 제목/태그명/시리즈명/파일명)별 미번역 건수 표시, `미번역만 (기본)` 또는 `원문 변경 포함 (기존 번역 갱신)`, `유형당 건수` 1~1000(기본 20). 선택한 유형마다 최대 N건씩 오래된 ID 순으로 처리한다(파일명은 파일 ID 순, `원문 변경 포함` 이면 원본 파일명이 바뀐 기존 번역도 갱신 후보). **`전체 번역 (남은 항목 모두)`** 체크 시 건수 제한 없이 선택한 유형의 남은 항목 전부를 처리하며(건수 입력 비활성, 버튼에 `남은 항목 전체`, 예상 건수 표시), 한 번의 작업으로 끝까지 진행된다. 남은 항목이 많으면 호출 수·시간이 늘어나며 작업 중 `중단` 으로 멈출 수 있다(이미 반영된 배치·백업은 유지). 남은 건수가 유형당 1,000건을 넘을 때는 `전체 번역` 을 쓰거나 나눠서 실행한다.
- **처리 흐름**: 유형별로 항목을 `DLIB_OPENCODE_BATCH_SIZE`(기본 20, 최대 25)건씩 묶어 OpenCode에 요청 → 응답 JSON `{"translations":[{"id":..,"ko":".."}]}` 파싱(코드펜스·앞뒤 설명 허용, 파싱 실패·항목 누락 시 1회 재시도) → 검증: 빈값/플레이스홀더(`TODO`, `번역 필요` 등) 건너뜀, 300자 초과 건너뜀, `<!--`/`-->` 포함 건너뜀, 응답 누락·API 오류는 실패로 기록(파일명은 위 파일명 규칙으로 검증) → 통과 항목만 즉시 적용. `원문 변경 포함` 은 기존 번역과 달라도 덮어쓴다. 파일명 번역 프롬프트는 확장자·앞의 번호/접두사(`z09_00_`, `01_`, `[RJ...]`)를 유지하도록 지시한다.
- **진행률·결과**: 1.2초 간격으로 작업 상태를 갱신(진행 n/N, 반영·건너뜀·실패, 검색 색인 갱신 작품 수, 호출 n/N, 진행 막대), `중단` 버튼으로 진행 중인 CLI 호출을 종료. 종료 시 반영된 항목(키·번역)·건너뜀 사유·실패 사유·호출 오류·백업 폴더를 표시하고 번역 현황을 새로고침한다. 동시에 1개 작업만 실행(다른 작업 중 시작 시 409).
- **연결**: 서버가 OpenCode CLI를 자식 프로세스로 실행한다(별도 HTTP 서버 설정 불필요, OpenCode 백그라운드 서비스 인증은 CLI가 처리). CLI 경로는 `DLIB_OPENCODE_BIN` → Windows 데스크톱 CLI 자동 탐색 → PATH `opencode` 순. CLI가 없거나 호출 실패 시 패널에 사유를 표시하고 시작 버튼을 숨긴다(API 503 `OPENCODE_UNAVAILABLE`).
- **주의**: OpenCode는 실험적 API(`/api/experimental/generate/text`)를 사용하므로 OpenCode 업데이트로 형식이 바뀌면 동작하지 않을 수 있다. 번역 대상 원문이 OpenCode에 설정된 모델 제공자(외부 LLM)로 전송되며 해당 계정의 사용량·쿼터가 소모된다. AI 번역 품질은 보장되지 않으므로 반영 내역을 확인하고 필요하면 `기존 번역과 다르면 덮어쓰기` 가져오기로 수정한다. 실행 중 작업 상태는 메모리에, 완료/중단 결과 요약은 `translationsDir/ai-jobs/<jobId>.json`(최신 20개)에 보관되므로 서버 재시작 후에도 완료 작업의 반영·건너뜀·실패 사유를 조회할 수 있다(재시작 시 실행 중이던 작업은 `failed`로 표시). `DLIB_ADMIN_TOKEN` 설정 시 시작·중단에 토큰이 필요하다.

### 관리 — 스캔 · 메타데이터 수집 (웹 UI)

- 주소: `/admin` (헤더 `관리` 메뉴). 그동안 API/curl 로만 가능했던 스캔·DLsite 메타·자산 수집을 웹 화면에 추가했다. 실행 엔진은 기존 `src/services/scanner.js`·`dlsite.js` 그대로이며 요청 매너(DLsite 1.2초 간격, 429/403 백오프·서킷)도 동일하다.
- **수집 현황**: 작품 수·누락, DLsite 메타 `ok / 대기 / 없음 / 오류 / 삭제`, 파일 수·누락, 에셋(커버·샘플·썸네일) 수, 마지막 스캔 완료 시각(`GET /api/v1/stats`). 자산 캐시 폴더(`DLIB_ASSETS_DIR`)는 작품 라이브러리가 아니므로 스캔 폴더 목록·스캔 대상에서 숨기고 이 현황 카드로만 보여준다.
- **스캔 폴더**: 등록된 작품 폴더 목록(이름·절대 경로·기본 스캔 포함/제외·폴더 존재 여부·작품 수)과 새 폴더 추가(**이름 입력 + `폴더 찾아보기`/경로 칸 클릭 → 서버 PC 화면에 Windows 기본 폴더 선택 창(탐색기)이 열림**). 창에서 고른 폴더의 절대 경로가 읽기 전용 경로 칸에 채워지고 이름이 비어 있으면 폴더명으로 채워진다(취소하면 변화 없음). 창은 **서버 PC 화면**에 뜨므로 다른 기기 브라우저에서 눌러도 서버 PC 에서 선택해야 한다(서버가 사용자 데스크톱 세션에서 실행 중이어야 함). 서버 PC 에서 접근 가능한 기존 폴더만 추가되며(상대 경로·없는 경로·파일·드라이브 루트·자산 캐시 폴더 거부, 중복 경로/이름 409) 추가 즉시 기본 스캔 대상에 포함된다. 각 폴더의 `삭제` 버튼은 스캔 목록에서 등록을 지운다(원본 폴더·파일은 유지). 연결된 작품이 없으면 바로 지우고, 작품이 있으면 `작품 N개와 진행률·별점·메모·번역도 함께 삭제됩니다. 원본 폴더·파일은 유지됩니다.` 안내와 `작품 N개째 삭제` 버튼을 한 번 더 눌러야 지운다(스캔 작업이 진행 중이면 거부). 잠시 빼 두려면 `기본 스캔에서 제외/포함` 토글을 쓴다(제외해도 스캔 대상에서 직접 고르면 스캔 가능). CLI `scripts/add-root.js` 로 등록한 폴더도 같은 목록에 표시된다.
- **스캔 대상·방식**: `활성 폴더 모두 스캔`(기본) 또는 특정 폴더 하나를 고르고 세 가지 중 하나를 실행한다. ① `파일 스캔만`(폴더·파일 목록 동기화, DLsite 요청 없음) ② `스캔 + 메타·자산 수집`(파일 스캔 후 DLsite 메타·자산 수집, 메타가 이미 `ok` 인 작품은 건너뛰고 `pending`/`error` 만 수집) ③ `메타 미수집만 수집`(파일 재스캔 없이 `pending`/`error` 메타만 수집 — 실패·대기 작품만 빠르게 재시도). **`아직 스캔 안 된 새 작품만`** 체크 시 이미 DB 에 등록된 작품 코드를 건너뛰고 새 작품만 ①·②로 처리한다(체크하면 버튼 라벨도 `새 작품만 …` 으로 바뀜). 같은 유형 작업이 실행 중이면 409 로 거부되며 버튼이 비활성화된다. 예약·자동 실행은 없다. 새 폴더의 작품은 `파일 스캔만` 후 `스캔 + 메타·자산 수집`(또는 처음부터 메타 포함)으로 메타를 채운다.
- **작업 목록**: 최근 10건(`GET /api/v1/admin/jobs`), 종류·상태(`진행 중`/`완료`/`실패`/`중단됨` 등)·진행 `processed/total`·오류 수·시각·진행 막대. 스캔 작업이 `queued`/`running` 이면 `중단` 버튼이 나타나며, 누르면 `POST /api/v1/admin/jobs/:id/cancel` 로 중단을 요청한다(현재 작품을 마친 뒤 `중단됨`, 남은 작품은 다음 실행에서 이어서 처리). `queued`/`running` 작업이 있으면 1.5초마다 자동 갱신되고 끝나면 현황·로그·폴더별 작품 수를 새로고침한다.
- **수집 로그**: `GET /api/v1/admin/fetch-logs` 최근 50건, 상태 필터(`실패만(기본)` / `전체` / `성공` / `오류` / `없음` / `삭제됨` / `요청 제한(429/403)`), 작품 상세 링크.
- **작품별 재수집**: 작품 상세(`/works/:id`)의 `DLsite 메타 재수집` 버튼이 `POST /api/v1/works/:id/refetch` 를 호출해 해당 작품의 메타·자산을 동기 재수집하고 상세를 새로고침한다(성공/실패 결과 표시).
- **토큰**: `DLIB_ADMIN_TOKEN` 설정 시 `POST /api/v1/admin/scan`·`POST /api/v1/admin/jobs/:id/cancel`(작업 중단)·`POST /api/v1/works/:id/refetch`·`POST/PATCH/DELETE /api/v1/admin/roots`·`POST /api/v1/admin/fs/pick`(서버 PC 폴더 선택 창) 가 토큰을 요구한다. 토큰 입력란은 `/admin`·`/translations` 상단에 나타나며 `sessionStorage` 로 페이지 간 공유된다(작품 상세의 재수집 버튼도 같은 토큰 사용, 없으면 비활성 + 관리 페이지 안내). 작업 목록·로그·폴더 목록 조회는 토큰 없이 허용.
- **WARP**: DLsite 외부 수집은 Cloudflare WARP 가 `Connected` 일 때만 성공한다(`Disconnected` 이면 수집 로그에 실패가 쌓이고 작업이 오류·서킷 중단될 수 있음). WARP 연결은 자동으로 바꾸지 않는다.

## 테스트

```powershell
# 저장소 루트
node --test test/              # 백엔드: DB·API·스캐너·단위·정적 서빙/thumb_url/folder_name/폴더 탐색/번역·앱 내 내보내기·가져오기·AI 번역(파일명 포함)·관리/패싯 조회 (스토리지 서버 62개 = api 11 + db 7 + unit 10 + static 4 + scanner 5 + assets 3 + folders 1 + translations 5 + import 5 + ai-translate 7 + admin 4)

# web/
npm.cmd run typecheck
npm.cmd run build
```

정적 서빙 테스트(`test/static.test.js`)는 루트·SPA 폴백·자산 캐시/ETag/304·HEAD·경로 탈출 차단·API 우선·`web/dist` 부재 시 기존 404·`thumb_url`/continue `age_rating` 을 검증한다. 번역 테스트(`test/translations.test.js`)는 유형별 파일 분리·청크·미번역만 재추출·`--since-last-export`·`--all`·`--include-changed`, 검증/건너뛰기 규칙·`--overwrite`·이전 값 백업, FTS/LIKE 한국어 검색과 API `title_ko`/`name_ko` 연동, 앱 내 내보내기 API(현황·생성·중복 배치 접미사·목록·파일/HEAD/ZIP 다운로드·CRC 검증·요청 검증·경로 이탈 차단·손상된 manifest 무시·4자리 청크 파일명)를 임시 DB 로 검증한다. 가져오기 테스트(`test/import.test.js`)는 앱 내 가져오기 API(업로드 MD/ZIP 미리보기→적용→기존 번역 백업 JSON·DB 스냅샷·FTS 재색인·미리보기 1회용, 덮어쓰기 옵션, 서버 배치 미리보기, 잘못된 JSON/멀티파트/적용 요청), 내보내기 배치 삭제(폴더·이력 함께 삭제, 토큰 보호, 잘못된 ID·경로 이탈 400·없는 배치 404, 다른 파일 유지, 이력 없는 배치, 삭제 후 `since_last_export` 재내보내기), `DLIB_ADMIN_TOKEN` 보호(401·헤더/베어러 토큰·미리보기 허용·실패 후 재시도), ZIP 읽기(STORE/DEFLATE·CRC·용량/항목 제한·미지원 방식), 멀티파트 파서·업로드 추출·미리보기 요약·미리보기 세션 만료/상한·백업 폴더 명명을 검증한다. AI 번역 테스트(`test/ai-translate.test.js`)는 가짜 OpenCode CLI(`opencodeBin` 에 `.mjs` 지정)로 상태/모델 목록, 선택·기본 모델 지정, 유형별 건수·배치 분할, `all: true` 전체 번역·`limit: 1000` 허용·`all`/`limit` 검증, 검증 후 즉시 적용·백업·FTS, 미번역 증분·원문 변경 재번역, 요청 검증, 중복 실행 409·중단, JSON 파싱 재시도·실패/한도 초과/응답 누락/플레이스홀더/공백 정규화, `skipped_by_reason`·`failed_by_reason` 집계, `translationsDir/ai-jobs/<id>.json` 저장·재시작 후 조회(저장된 running→failed), 관리자 토큰 보호, OpenCode 미사용 503, 제거된 `provider` 필드 400, 프롬프트·응답 파서를 검증한다. 파일명 번역 테스트는 `files` 유형·`file_kinds` 검증(빈 배열·허용 외 값 400)·종류별 통계(`files` 후보는 일본어+지원 5종만)·파일명 검증(확장자 변경·원문 동일 건너뜀·응답 누락 실패·`/ ? !` 등 문장부호는 표시용이라 허용)·원문 파일명 변경 감지와 `원문 변경 포함` 갱신·작품 상세/이어보기 API 의 `file_name_ko` 노출·백업 파일(`existing.files`)·`POST /api/v1/works/:id/translate-files`(작품별 파일명 번역, 토큰 보호·모델 지정·이미 번역된 작품 `total:0`·없는 작품 404·잘못된 필드/모델 400)를 검증한다. 관리 테스트(`test/admin.test.js`)는 `/api/v1/tags`·`circles`·`people` 의 `ids` 조회(다른 조건과 AND, 없는 ID 무시, 잘못된 값 400), 저장소 폴더 관리(목록·추가 검증 400/토큰 401/중복 409·활성 토글·자산 캐시 폴더 제외 및 추가 거부·비활성 폴더는 기본 스캔 제외·특정 `root_id` 스캔·영문/소문자 인접 코드와 깊은 중첩 등 비표준 폴더명 파싱), 스캔 폴더 삭제(토큰 보호·빈 폴더 바로 삭제·작품 연결 폴더는 409 확인 후 `force=true` 로 작품·파일·사용자 상태·FTS 를 함께 삭제하고 다른 폴더 작품·원본 폴더는 유지·자산 캐시 루트 404), Windows 폴더 선택 창 API(`POST /api/v1/admin/fs/pick`: 가짜 선택 함수로 선택/취소·없는 경로/파일 400·잘못된 요청 400·동시 실행 409·토큰 보호), `GET /api/v1/admin/jobs`·`POST /api/v1/admin/scan`·`POST /api/v1/works/:id/refetch` 의 토큰 보호(401/헤더 토큰)·파일 스캔 작업 진행·모의 DLsite 응답으로 메타 재수집·`fetch_logs` 기록을 검증한다. 또한 스캔 작업 옵션·중단(`only_new`: 등록된 작품 코드 건너뛰고 새 작품만, `meta_only`: 파일 재스캔 없이 pending/error 메타만 수집·남은 작품은 재실행 시 이어서, `POST /api/v1/admin/jobs/:id/cancel`: 진행 중 작업을 현재 작품까지만 처리하고 `cancelled` 로 종료·남은 작품 pending 유지·끝난 작업 취소 409·토큰 보호·중단 후 새 작업 시작 가능)과 `test/db.test.js` 의 구 `scan_jobs` CHECK 제약(`cancelled` 없음) → `cancelled` 허용 마이그레이션(기존 작업·`fetch_logs` FK·AUTOINCREMENT 보존, 멱등)을 검증한다.

## 디렉터리

- `db/schema.sql` — 스키마 (20개 테이블: 1단계 16개 + 번역 테이블 `work_title_translations`·`tag_translations`·`series_translations` + 파일명 번역 `media_file_translations`). `node scripts/init-db.js` 로 멱등 적용. `scan_jobs.status` 는 `queued/running/completed/failed/cancelled` 를 허용하며, 기존 DB 의 구 CHECK 제약(`cancelled` 없음)은 서버 기동 시 `applySchema`(`src/db.js` `migrateScanJobsStatus`)가 새 테이블로 자동 변환한다(기존 작업·시퀀스·`fetch_logs` FK 보존)
- `src/server.js` — HTTP 서버 진입점, 환경변수 로드
- `src/app.js` — `/api/v1` 라우트 + 정적 SPA 핸들러 통합
- `src/static.js` — `web/dist` 정적 서빙·SPA 폴백
- `src/http.js` — 라우터·요청 파싱·에러 응답
- `src/multipart.js` — 의존성 없는 `multipart/form-data` 파서(번역 파일 업로드용)
- `src/services/` — works, facets, files(경로/Range), subtitles, scanner(폴더 스캔·작품 코드 파싱), roots(스캔 폴더 목록·추가·활성 토글·삭제·자산 캐시 제외), folder-picker(서버 PC Windows 기본 폴더 선택 창 실행), dlsite, jobs, fts, probe, translations(내보내기/가져오기 검증·적용·앱 내 배치 목록·업로드 추출·미리보기 요약), import-sessions(가져오기 미리보기 메모리 보관), ai-translate(OpenCode CLI 호출·모델 목록 캐시·프롬프트/응답 파싱·AI 번역 작업 관리·결과 파일 보관·작품별 파일명 번역), file-translations(파일명 번역 후보 선택·통계·파일명 검증·백업 후 적용), zip(의존성 없는 STORE ZIP 생성기 + STORE/DEFLATE ZIP 읽기)
- `scripts/` — init-db, add-root, migrate-root, backfill-assets, export-translations, import-translations, start-server.ps1, launcher.ps1, common.ps1(경로·config.json 해석), pick-folder.ps1(Windows 기본 폴더 선택 창), tray.ps1·stop-tray.ps1(트레이 아이콘 실행·종료). 루트의 `Start/Stop/Status/Open/Tray-DLsiteLibrary.cmd` 가 실행기·트레이를 호출
- `installer/` — Windows 설치 프로그램 빌드(`DLsiteLibrary.iss`, `build-installer.ps1`, `config.default.json`). 결과물은 `dist\DLsiteLibrary-Setup-<version>.exe`(빌드 산출물, 저장소 밖 배포용)
- `data/translations/` — 내보낸 번역 목록(`export-*`), 내보내기 이력(`history/`), AI 번역 작업 결과(`ai-jobs/<jobId>.json`, 최신 20개). `data/` 는 저장소 밖 작업 데이터(원본 `E:\Voice` 는 읽기 전용)
- `test/` — `node --test` 테스트
- `web/` — React+TS+Vite 웹 뷰어 (`src/` — `pages/ListPage.tsx`, `pages/FolderPage.tsx`, `pages/DetailPage.tsx`, `pages/TranslationsPage.tsx`, `pages/AdminPage.tsx`, `playback.tsx`(전역 오디오/영상 재생 엔진·미니 플레이어·영상 도크), `adminToken.ts`(관리자 토큰 공유 훅), `components/`, `dist/`)
- `test/admin.test.js` — 패싯 `ids` 명칭 조회·저장소(스캔) 폴더 관리와 비표준 폴더명 코드 파싱·관리 API(작업 목록·토큰 보호·스캔/재수집) 테스트
- `backup/pre-phase2-20261229/` — 2단계 웹 뷰어 반영 직전 덮어쓴 파일 백업(롤백용)
- `backup/pre-title-toggle-20261229/` — 제목 표시 토글·실행기 브라우저 열기 반영 직전 백업(롤백용)
- `backup/pre-folder-mode-20261229/` — 폴더 탐색 모드 반영 직전 백업(롤백용)
- `backup/pre-translation-20261229/` — 한국어 번역(내보내기/가져오기·3-way 제목 토글) 반영 직전 백업(롤백용). 가져오기 적용 시 기존 번역 행 백업은 `backup/pre-title-import-YYYYMMDD-HHMMSS/` 에 생성
- `backup/pre-inapp-export-20261229/` — 앱 내 번역 내보내기(웹 UI·API) 반영 직전 백업(롤백용)
- `backup/pre-inapp-import-20261229/` — 앱 내 번역 가져오기(웹 UI·API·관리자 토큰) 반영 직전 백업(롤백용)

## 알려진 제약

- `GET /api/v1/works/{id}/archive-entries` 는 1단계 TBC-2 결정에 따라 404 (2단계에서도 미구현)
- `media_progress` 파일별 `duration_sec`·오디오/영상 길이 메타는 스캐너가 추출하지 않는다(브라우저 메타데이터 로드 후 표시)
- 썸네일 생성(`build_thumbs`)과 DLsite 자산 자동 다운로드 파이프라인은 2단계 범위 외(기존 1단계 자산 파이프라인 사용)
- 패싯(`/tags`, `/circles`, `/people`, `/series`)은 `limit` 최대 200, 페이지네이션 없음 → UI는 `q` 자동완성 사용
- 한국어 번역의 입력·수정은 AI 번역 또는 MD 파일을 외부 편집기에서 수정해 수행한다(웹 UI 에 번역 편집 화면은 없다). 웹 UI `/translations` 에서는 현황 조회, AI 번역(OpenCode), 내보내기 생성·다운로드·삭제, 가져오기 미리보기·적용, 내보낸 목록 확인을 제공하며 가져오기 적용·AI 번역은 서버 디스크의 `DLIB_BACKUP_DIR`(기본 `backup/pre-title-import-*`)에 백업을 만들고 DB 를 변경한다. 가져오기 미리보기는 서버 프로세스 메모리에만 15분·최대 10건 보관되므로 서버 재시작 시 사라진다. 내보내기 배치 삭제는 폴더(`export-<batch>/`)와 이력(`history/<batch>.json`)을 함께 지우며 되돌릴 수 없다(원본 라이브러리 `E:\Voice`·DB 행과는 무관).
- AI 번역은 OpenCode(CLI `opencode api`, 실험적 API `POST /api/experimental/generate/text`)만 호출한다(CLI 가 관리하는 로그인·인증을 그대로 사용, 서버에 API 키 없음). OpenAI(Codex CLI) 제공자는 제거했다. OpenCode 업데이트로 API 형식이 바뀌면 AI 번역이 동작하지 않을 수 있고, 번역 대상 원문이 OpenCode 에 설정된 모델 제공자(외부 LLM)로 전송되며 호출 비용·사용량이 소모된다. 결과는 자동 검증(빈값·플레이스홀더·길이·마커, 제목은 원문과 같으면 `원문과 동일`로 건너뜀) 후 미리보기 없이 바로 DB에 적용되므로 품질은 보장되지 않으며, 반영·건너뜀·실패 내역과 사유를 확인해야 한다. 동시에 1개 작업만 실행되며, 실행 중 작업 상태는 메모리, 완료/중단 요약은 `data/translations/ai-jobs/`(최신 20개)에 보관된다(재시작 시 실행 중이던 작업은 중단·`failed`로 표시, 이미 반영된 번역·백업은 유지).
- 웹 앱은 기본적으로 인증이 없다(기존 API 와 동일). 사설망(Private 방화벽)에서만 사용하고, 인터넷에 노출하거나 외부 배포할 때는 인증·권한·HTTPS 를 먼저 갖춘다. `DLIB_ADMIN_TOKEN` 을 설정하면 내보내기 생성·삭제·가져오기 적용·AI 번역 시작/중단·스캔 폴더 추가/토글/삭제·서버 PC 폴더 선택 창(`POST /api/v1/admin/fs/pick`)·스캔 시작/중단(`POST /api/v1/admin/jobs/:id/cancel`)·작품별 메타 재수집·작품별 파일명 번역(`POST /api/v1/works/:id/translate-files`)·파일명 AI 번역(쓰기·비용·외부 요청·서버 파일시스템 경로 선택 동작)만 토큰으로 보호되며, 조회·다운로드·미리보기·AI 상태·작업 목록/로그와 기존 상태/태그/메모 저장 API 는 여전히 인증이 없다. 내보내기 ZIP 은 무압축 STORE 방식이라 항목 수 65,535개·4GB 미만 범위에서 동작한다(현재 규모 4.1MB). 가져오기 업로드는 본문 32MB·파일 500개·파일당 8MB·압축 해제 합계 64MB 제한이고 STORE/DEFLATE ZIP 만 지원한다.
- 스캔 폴더 삭제에서 작품까지 지우면 그 작품의 진행률·별점·메모·사용자 태그·한국어 제목 번역도 함께 사라진다(되돌릴 수 없으며 원본 미디어 폴더·파일과 자산 캐시 파일은 남는다). 스캔 폴더의 Windows 폴더 선택 창과 트레이 아이콘은 서버 PC 의 사용자 데스크톱 세션에서만 보인다(세션 없는 서비스 실행에서는 사용 불가).
- 번역은 제목·태그·시리즈명과 내부 파일명(표시용, AI 전용)만 대상이다. 요약(`summary`), 폴더명, 서클·인물명은 번역하지 않는다. 폴더 탐색의 상위 폴더명은 실제 디스크 이름 그대로 표시된다.
- 파일명 번역은 파일명에 일본어가 포함된 지원 5종(오디오/영상/자막/이미지/문서) 파일만 후보로 하며(숫자·영문·한글만 있는 이름 제외), 원본 파일명·다운로드 이름·디스크 파일명은 바뀌지 않는다. 내보내기/가져오기 MD 대상이 아니고 AI 번역 전용이며, 작품별 `파일명 번역` 은 한 번에 최대 100개까지 처리한다(남으면 다시 클릭). 전체 AI 번역의 `파일명` 은 현재 라이브 기준 약 11.5만 개 후보가 있어 `전체 번역` 시 매우 오래 걸린다.
- 재생 유지(미니 플레이어·영상 도크)는 같은 브라우저 탭의 SPA 페이지 이동에서만 유지되며 페이지 새로고침·탭 닫기·다른 작품 재생 시작 시에는 끊긴다. 미니 플레이어는 화면 오른쪽 아래에 고정되어 페이지 내용을 일부 가릴 수 있고, 영상의 전체 영역 도크는 상세 페이지의 `.video-slot` 위치를 따라가며 스크롤 중 미세한 지연이 있을 수 있다. 오디오/영상 진행률은 기존과 같이 서버(`media_progress`)에 저장된다.
- `--include-changed` 는 `source_title`/`source_name` 이 비어 있는 기존 행도 변경으로 볼 수 있다(가져오기로 생성한 행은 항상 원문을 기록).
