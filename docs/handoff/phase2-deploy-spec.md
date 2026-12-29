# 2단계 웹 뷰어 배포·재기동 명세 (스토리지 서버 OpenCode용)

- 작성일: 2026-12-29
- 작성자: 현재 PC의 OpenCode → 스토리지 서버의 OpenCode가 이 문서를 읽고 수행
- 대상: 스토리지 서버의 프로젝트 폴더(예: `C:\dlsite-library` — 실제 경로는 해당 서버에서 확인)
- 전달물: `dlib-phase2-transfer-2026-12-29.zip` 하나 (이 문서·적용 스크립트·페이로드·매니페스트 포함)
- 배경: 2단계 웹 뷰어(React+TS+Vite)와 이에 필요한 백엔드 변경은 현재 PC에서 구현·검증 완료. 스토리지 서버에는 아직 반영되지 않음.
- 관련 문서(프로젝트 `docs/handoff/`): `storage-server-tasks.md`(1단계 이전 명세·T9), `phase2-spec.md`, `phase2-spec-review.md`, `review-request.md`(구현·검증 기록), `decisions.md`

---

## 1. 목표

스토리지 서버에서 가동 중인 라이브러리 서버(8787)에 2단계 웹 뷰어를 반영하고 재기동한 뒤, LAN에서 웹 뷰어와 API가 정상 동작하는지 검증한다.

### 최종 상태
- 단일 포트 8787이 기존 `/api/*` API와 함께, 그 외 GET/HEAD 요청에 `web/dist` 정적 파일 + SPA `index.html` 폴백을 서빙한다. CORS·별도 정적 서버 없음.
- 브라우저에서 `http://192.168.0.30:8787/` 접속 시 웹 뷰어가 표시된다.
- `GET /api/v1/works`, `GET /api/v1/continue` 응답에 `thumb_url`이 포함된다(썸네일 우선, 없으면 cover 폴백; 기존 `cover_url` 유지). `/continue`의 `work`에 `age_rating`이 추가된다.
- 기존 API·DB 스키마·`data/`(DB·자산)·`storage_roots`·원본 파일은 변경하지 않는다.

### 완료 조건 (Acceptance Criteria)

- [ ] **AC-D1**: 반영 전 백업이 존재한다(아래 2절).
- [ ] **AC-D2**: 압축을 풀어 프로젝트에 덮어쓴 파일이 3절 목록과 일치하고, `web/dist/index.html`, `web/dist/assets/*.js`, `web/dist/assets/*.css`, `web/dist/favicon.svg`가 존재한다.
- [ ] **AC-D3**: 스토리지 서버 프로젝트 루트에서 `node --test test/` → **35개 전부 pass, fail 0**.
- [ ] **AC-D4**: 서버 재기동 후 아래 HTTP 검증(4절)이 모두 기대값과 일치한다.
- [ ] **AC-D5**: LAN의 다른 PC(현재 PC) 브라우저에서 웹 뷰어가 열리고, 목록·상세·검색·정적 자산이 로드된다(5절, 사용자 확인 항목 포함).
- [ ] **AC-D6**: 서버 로그/브라우저 콘솔에 치명적 오류가 없고, 기존 API(예: `/api/v1/stats`, `/api/v1/works`)와 스트리밍·다운로드가 이전과 동일하게 동작한다.
- [ ] **AC-D7**: 스토리지 서버 프로젝트의 `docs/handoff/decisions.md`에 반영·재기동 결과를 기록했다.

---

## 2. 사전 확인·백업 (되돌릴 수 있도록 먼저)

1. 프로젝트 폴더와 서버 상태 확인
   - `Get-Location` 이 스토리지 서버 프로젝트 루트인지 확인(예: `C:\dlsite-library`). `src\server.js`, `data\library.db`, `node_modules\`가 있는 위치.
   - 8787 리스너 PID 확인: `Get-NetTCPConnection -LocalPort 8787 -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess`
   - 현재 기동 방식 확인: 작업 스케줄러 / 수동 / 서비스 래퍼 중 무엇인지. **재기동은 기존 방식 그대로** 한다(작업 스케줄러 작업이 있으면 그 작업을 재시작).
2. 백업(같은 폴더 `backup\pre-phase2-20261229\`에 복사, 원본 유지)
   - `src\app.js`, `src\server.js`, `src\services\works.js`, `src\services\facets.js`, `test\helpers.js`
   - 백업 대상 파일이 현재 존재하는지 확인. `src\static.js`, `test\static.test.js`, `web\`는 2단계 신규이므로 백업 대상 아님(있으면 확인 후 기록).
3. 8787이 LISTEN 중이면 **중지하지 말고 그대로 둔 채** 파일만 교체한다(Windows에서 실행 중 Node가 열지 않은 파일은 교체 가능. 파일 잠금 오류가 나면 그때 서버 중지 → 교체 → 재기동).

### 범위 제외 (건드리지 않는다)
- `data\library.db`, `data\assets\`, `storage_roots`, 원본 미디어 폴더
- `src\` 중 3절에 없는 파일, `db\schema.sql`, `scripts\`, 루트 `package.json`/`package-lock.json`(백엔드 의존성 추가 없음)
- 기존 `.env`/환경변수(필요한 새 환경변수는 없다. `DLIB_WEB_DIST`는 기본값 `<프로젝트>\web\dist`라 설정 불필요)
- `web\node_modules` 설치는 불필요(정적 서빙은 빌드 산출물만 사용)

---

## 3. 적용 (압축 해제 → 적용 스크립트 실행)

### 압축 구조

압축을 풀면 `dlib-phase2-transfer\` 폴더 하나가 생긴다. 구성:

| 경로 | 역할 |
|---|---|
| `START-HERE.txt` | 짧은 안내(이 문서와 같은 절차) |
| `apply-phase2.ps1` | 적용 스크립트. 페이로드 검증 → 변경 계획 출력 → 백업 → 복사 → 해시 검증 → `node --test test/` |
| `manifest.json` | 페이로드 42개 파일의 상대경로·크기·SHA-256 |
| `payload\` | **프로젝트 루트에 그대로 덮어쓸 파일 트리**(아래 표). `data\`, `node_modules\`, `decisions.md` 없음 |

### 권장 절차: 스크립트로 적용 (수동 복사 불필요)

스크립트는 실수 방지를 위해 **기본이 드라이런(아무것도 바꾸지 않음)** 이고, `-Apply` 를 줘야만 실제로 쓴다.

```powershell
# 1) 압축을 임시 폴더에 푼다 (프로젝트 폴더 안에 풀지 않는다)
$pkg = Join-Path $env:TEMP 'dlib-phase2-transfer'
Expand-Archive -LiteralPath '<zip 경로>' -DestinationPath $env:TEMP -Force   # → %TEMP%\dlib-phase2-transfer\

# 2) 프로젝트 경로 확인 (src\server.js, data\library.db 가 있는 곳)
$proj = 'C:\dlsite-library'   # 실제 경로로 바꿔 사용

# 3) 드라이런: 페이로드 무결성 검사 + NEW/OVERWRITE/SAME 목록만 출력 (변경 없음)
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\dlib-phase2-transfer\apply-phase2.ps1" -ProjectRoot $proj

# 4) 출력 확인 후 실제 적용 (백업 + 복사 + 검증 + node --test test/)
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\dlib-phase2-transfer\apply-phase2.ps1" -ProjectRoot $proj -Apply
```

스크립트 동작:
1. `ProjectRoot` 에 `src\server.js`, `src\app.js`, `src\services\works.js`, `package.json`, `data\library.db` 가 있는지 확인. 없으면 아무것도 하지 않고 종료.
2. `payload\` 42개 파일의 SHA-256 을 `manifest.json` 과 대조. 불일치면 중단.
3. `OVERWRITE`/`NEW`/`SAME` 목록 출력. `SAME` 은 내용이 이미 같은 파일이라 건너뛴다(재실행해도 안전).
4. `-Apply` 시: 덮어쓸 기존 파일만 `backup\pre-phase2-20261229\` 에 백업(이미 있으면 `-2`), 페이로드 복사, 복사 후 42개 해시 재검증, `web\dist\index.html`·`assets\` 존재 확인.
5. `node --test test/` 실행(약 20~30초), 결과 마지막 12줄 출력. 실패 시 비정상 종료(exit 1)와 되돌리기 안내 출력.
- `-SkipTests` 를 주면 5)를 생략한다.
- 스크립트는 `data\`, `db\`, `node_modules\`, `.env*`, `docs\handoff\decisions.md` 를 건드리지 않는다.
- 스크립트가 실패하면 재기동하지 말고 출력 메시지를 그대로 보고한다.

드라이런 출력에서 확인할 것(정상적인 스토리지 서버 기준):
- `OVERWRITE`: `src/app.js`, `src/server.js`, `src/services/works.js`, `src/services/facets.js`, `test/helpers.js`, `README.md`, `.gitignore` (실제로 다른 파일만 표시됨)
- `NEW`: `src/static.js`, `test/static.test.js`, `web\**`, `docs\handoff\phase2-*.md`, `docs\handoff\review-request.md`
- `[ok] payload integrity verified against manifest.json`

### 스크립트를 쓸 수 없을 때의 수동 절차 (대체)

압축 루트의 `payload\` 폴더를 프로젝트 루트에 그대로 덮어쓴다(`decisions.md` 는 없으므로 기존 것이 유지된다). 이때는 2절의 백업을 먼저 수동으로 해 둔다.

| `payload\` 내 경로 | 성격 | 비고 |
|---|---|---|
| `src\static.js` | 신규 | 정적 SPA 서빙 |
| `src\app.js` | 덮어쓰기 | `createApp` 정적 핸들러 통합 |
| `src\server.js` | 덮어쓰기 | `DLIB_WEB_DIST` 환경변수 지원(기본 `web\dist`) |
| `src\services\works.js` | 덮어쓰기 | `thumb_url` 추가 |
| `src\services\facets.js` | 덮어쓰기 | `/continue`에 `thumb_url`·`age_rating` 추가 |
| `test\static.test.js` | 신규 | 정적 서빙·`thumb_url` 테스트 |
| `test\helpers.js` | 덮어쓰기 | 테스트 서버 기본 `webDistDir` 분리 |
| `web\dist\**` | 신규 | **빌드 산출물**(`index.html`, `assets\*.js`, `assets\*.css`, `favicon.svg`) |
| `web\src\**`, `web\public\**`, `web\package.json`, `web\package-lock.json`, `web\tsconfig.json`, `web\vite.config.ts`, `web\index.html`, `web\.env.example` | 신규 | 소스(재빌드·리뷰용). `node_modules` 없음 |
| `docs\handoff\phase2-deploy-spec.md`, `phase2-spec.md`, `phase2-spec-review.md`, `review-request.md` | 참고 | 이 문서와 2단계 배경 문서. 현재 PC의 `decisions.md`는 스토리지 서버 것을 덮어쓰지 않도록 **압축에서 제외**했다(기록은 6절 참고) |
| `README.md` | 덮어쓰기 | 프로젝트 문서(스토리지 서버에서 달라진 경로 등이 있으면 반영) |
| `.gitignore` | 덮어쓰기 | env/dist 제외 추가(기존 내용 유지 확인) |

주의:
- 압축에는 `decisions.md`가 없다. **스토리지 서버의 기존 `docs\handoff\decisions.md`는 그대로 두고** 이 문서 6절만 append한다. 다른 handoff 문서는 덮어쓰거나 `docs\handoff\phase2\`에 두어도 된다. `README.md`에도 스토리지 서버 고유 경로 등이 적혀 있다면 기존 내용을 우선한다.
- 압축은 임시 폴더(예: `%TEMP%`)에 풀고, 스크립트로만 적용하거나 `payload\` 안의 파일만 프로젝트 루트에 복사한다. 압축을 프로젝트 루트에 바로 풀지 않는다.
- `web\.env.example`의 `http://192.168.0.30:8787`은 개발 프록시 예시일 뿐 소스 하드코딩이 아니다(그대로 둔다).
- `data\`가 압축에 없다. DB·자산은 기존 스토리지 서버 것을 그대로 쓴다.

---

## 4. 검증 (명령과 기대값)

PowerShell 콘솔 한글이 깨질 수 있으므로 출력을 파일로 리다이렉트 후 UTF-8로 읽는다. `curl.exe` 사용.

### 4-1. 단위·통합 테스트

```powershell
$proj = (Get-Location).Path   # 프로젝트 루트
$out = Join-Path $env:TEMP 'dlib-phase2-test.txt'
node --test test/ *> $out
"exit=$LASTEXITCODE"
Get-Content $out -Encoding UTF8 | Select-Object -Last 10
```

기대: `exit=0`, `tests 35`, `pass 35`, `fail 0`. (`static.test.js` 3개 포함. `test/helpers.js`가 테스트 서버의 `webDistDir`를 존재하지 않는 임시 경로로 두므로 실제 `web/dist`와 무관하게 통과해야 한다.)

### 4-2. 서버 재기동

기존 기동 방식대로 재시작한 뒤 리스너 확인:

```powershell
Get-NetTCPConnection -LocalPort 8787 -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess
```

- `LocalAddress`는 `0.0.0.0`(LAN 공개) 유지.
- `node src\server.js`를 직접 새로 띄우기 전에 기존 프로세스/작업 스케줄러 상태를 확인해 **이중 기동(port 충돌)을 만들지 않는다**.

### 4-3. HTTP 검증 (`http://127.0.0.1:8787` 로컬에서)

```powershell
$b = 'http://127.0.0.1:8787'
curl.exe -s -i "$b/" | Select-Object -First 12
$idx = curl.exe -s "$b/"
$js = [regex]::Match($idx, 'src="([^"]+\.js)"').Groups[1].Value
$css = [regex]::Match($idx, 'href="([^"]+\.css)"').Groups[1].Value
"js=$js css=$css"
curl.exe -s -o NUL -w "`n/%{http_code} %{content_type}`n" "$b$js"
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "$b$css"
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "$b/favicon.svg"
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "$b/works/1"
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "$b/api/v1/stats"
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "$b/api/v1/nope"
curl.exe -s "$b/api/v1/works?limit=1"
curl.exe -s "$b/api/v1/continue?limit=1"
```

기대값:

| 요청 | 기대 |
|---|---|
| `GET /` | `200`, `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-cache`, 응답 본문에 `<div id="root">` 및 `<script ... src="/assets/index-....js">` 포함 |
| `GET /assets/index-....js` | `200`, `text/javascript; charset=utf-8`, `Cache-Control: public, max-age=31536000, immutable` |
| `GET /assets/index-....css` | `200`, `text/css; charset=utf-8`, `Cache-Control: public, max-age=31536000, immutable` |
| `GET /favicon.svg` | `200`, `image/svg+xml` |
| `GET /works/1` | `200`, `text/html; charset=utf-8` (**SPA 폴백**: `/`와 같은 index.html) |
| `GET /api/v1/stats` | `200`, `application/json` (기존과 동일) |
| `GET /api/v1/nope` | `404`, `application/json; charset=utf-8` (정적 폴백 아님) |
| `GET /api/v1/works?limit=1` | `200`, 각 항목에 `thumb_url` 키 존재(값은 문자열 또는 `null`), `cover_url` 유지 |
| `GET /api/v1/continue?limit=1` | `200`, 항목의 `work`에 `thumb_url`·`age_rating` 키 존재 |
| `HEAD /` (`curl.exe -s -I`) | `200`, `Content-Length` 존재, 본문 없음 |
| `GET /nonexistent.js` | `404`, `application/json` (확장자 있는 누락 파일) |
| `GET /..%2f..%2fpackage.json` 등 탈출 시도 | `404`, `application/json` (프로젝트 파일 노출 없음) |
| `POST /` | `404` (비-API POST는 SPA 폴백 없음) |
| `OPTIONS /api/v1/works?limit=1` | 기존과 동일(405) |

`/api/v1/continue`가 빈 목록(`items: []`)이면 DB에 진행 기록이 없는 것이므로 `PATCH /api/v1/works/{id}/state` 로 임의 작품 상태를 바꾼 뒤 재확인하거나, 4-3의 works 검증만으로 갈음하고 그 사실을 기록한다(DB를 임의로 바꾸지 않아도 됨).

### 4-4. LAN 검증 (현재 PC에서)

```powershell
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" "http://192.168.0.30:8787/"
curl.exe -s "http://192.168.0.30:8787/" | Select-String 'id="root"'
curl.exe -s -o NUL -w "%{http_code}`n" "http://192.168.0.30:8787/works/1"
```

기대: `200 text/html; charset=utf-8`, `id="root"` 포함, `/works/1` 200.

---

## 5. 브라우저 확인 (사용자 확인 항목 — 가능한 범위에서 보고)

현재 PC(또는 LAN의 다른 PC) Chrome/Edge에서 `http://192.168.0.30:8787/`:

- [ ] 첫 화면이 웹 뷰어로 표시되고, 목록 카드에 썸네일(또는 자산 없는 작품은 placeholder)이 보인다.
- [ ] `/works/<작품ID>` 새로고침(F5)도 같은 상세 페이지가 열린다.
- [ ] 검색·태그·유형 필터 후 새로고침/뒤로가기로 조건이 복원된다.
- [ ] R18 블러가 기본 ON이고, 우측 상단 토글 OFF 후 새로고침해도 유지된다.
- [ ] 상세에서 상태·별점·메모 저장 후 새로고침해도 유지된다.
- [ ] 오디오: 재생 → 30초쯤 후 일시정지 → 새로고침 → 이어듣기 위치가 복원된다. 자막 선택 시 자막 패널이 보인다.
- [ ] 영상: 재생·자막 표시, 재생 불가 시 다운로드 링크 표시.
- [ ] 이미지: 라이트박스(방향키·ESC·스와이프).
- [ ] 원본 다운로드 버튼으로 파일이 저장된다.
- [ ] Android Chrome/모바일 폭에서 가로 스크롤 없이 사용 가능.

브라우저 콘솔에 빨간 에러가 있으면 문구·URL을 기록해 현재 PC OpenCode에 전달한다.

---

## 6. 기록 (스토리지 서버 `docs/handoff/decisions.md`에 append)

아래 내용을 한 줄씩 추가한다(기존 줄은 유지):

- `YYYY-MM-DD · 2단계 웹 뷰어 반영: web/dist + src/static.js·app.js·server.js·services/works.js·facets.js + test/static.test.js·helpers.js 적용. 백업 backup\pre-phase2-20261229\.`
- `YYYY-MM-DD · node --test test/ 결과: tests/pass/fail = (실제 값)`
- `YYYY-MM-DD · 재기동 후 HTTP 검증 결과(§4-3): (요약)`
- `YYYY-MM-DD · 브라우저 확인(§5): (확인한 항목/미확인 항목)`

---

## 7. 실패 시나리오·되돌리기

| 상황 | 대처 |
|---|---|
| `node --test test/`에서 `static.test.js` 실패 | 실패 테스트 이름·메시지 기록 후 중단·보고. 서버는 재기동하지 않는다(구버전이 계속 동작). |
| 다른 테스트 실패(기존 `api`/`scanner`/`db`/`unit`) | 1단계 대비 환경 차이인지 확인(예: 이전 테스트 결과와 비교). 원인 불명이면 중단·보고. |
| 파일 잠금으로 덮어쓰기 실패 | 서버를 중지 → 복사 → 재기동. 기존 기동 방식(작업 스케줄러 등)을 그대로 사용. |
| 재기동 후 `GET /` 가 404/JSON | `web\dist\index.html` 존재 여부, `DLIB_WEB_DIST` 환경변수(설정돼 있다면 잘못된 경로), 프로젝트 루트에서 실행 중인지 확인. 4-3의 `GET /api/v1/stats`는 정상인지 확인해 원인 분리. |
| `thumb_url`이 응답에 없음 | `src\services\works.js`·`facets.js`가 실제로 덮어써졌는지, 서버가 프로젝트 루트의 코드를 실행 중인지(다른 복사본 실행 여부) 확인. |
| API 자체가 500/응답 없음 | 백업(`backup\pre-phase2-20261229\`)에서 `src\`·`test\` 원복 후 재기동, `web\`와 `src\static.js`·`test\static.test.js`는 제거(또는 `web\dist` 폴더 이름 변경)해 1단계 상태로 되돌린다. `data\`는 건드리지 않았으므로 DB 영향 없음. |
| 원인 불명 오류 | 중단하고 오류 원문·실행 명령·출력·재현 절차를 사용자에게 보고(현재 PC OpenCode로 전달되게). |

### 영향 범위
- 코드·정적 파일만 변경. DB 스키마·데이터·`storage_roots`·원본 미디어·의존성 변경 없음. 롤백은 파일 복원 + 재기동으로 끝난다.
