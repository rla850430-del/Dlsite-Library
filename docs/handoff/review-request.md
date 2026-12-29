# 리뷰 요청 (OpenCode → Gemini) — 2단계 웹 뷰어

- 날짜: 2026-12-29
- 대상: `C:\Users\rla12\projects\DLSite library` — 2단계 웹 뷰어(React+TS+Vite) + 동반 백엔드 변경
- 기준 문서: `docs/handoff/phase2-spec.md`(v2.0-draft), `docs/handoff/phase2-spec-review.md`(OpenCode 검토), `docs/handoff/decisions.md`(TBC 확정)
- 합의: 사용자 지시("합의된 내용으로 바로 진행")에 따라 명세 재수정 루프 없이 `phase2-spec-review.md` 1절 계약 + 확정 TBC 로 구현했다.
- VCS: 프로젝트 폴더가 git 저장소가 아니어서 diff 없음. 아래 변경 파일 목록과 "주장 목록"으로 대체한다.

## 0. 합의·확정 요약 (decisions.md 기록 완료)

| 항목 | 확정 내용 |
|---|---|
| TBC-P2-1 | 방식 B: 단일 포트 8787 이 `/api/*` API + 그 외 `web/dist` SPA(`index.html` 폴백) 서빙. CORS 미도입. 개발은 Vite 프록시 `VITE_API_PROXY_TARGET` |
| TBC-P2-2 | React 18 + TypeScript + Vite 5, `web/` 별도 package.json. Node 26.15.1, PowerShell 정책상 `npm.cmd` |
| TBC-P2-3 | `phase2-spec-review.md` 1절 실제 계약. 백엔드 변경: 목록·continue `thumb_url`, 정적 SPA 서빙. 자막 자동 페어링 없이 UI 수동 선택. DLsite 태그 삭제 버튼은 UI에서 `source='user'` 만 노출 |
| TBC-P2-4 | R18 블러 기본 ON(`localStorage`), 대상은 `age_rating='r18'` 만(`unknown` 제외), 카드·샘플·커버 개별 해제 |
| TBC-P2-5 | 스토리지 서버 `<프로젝트>/web/dist`. 이 PC 빌드·검증 → `web/dist` + 변경 `src/` 복사 → 스토리지 서버 재기동·LAN 검증. 이 PC는 운영 서버 미기동 |
| TBC-P2-6 | 데스크톱 Chrome/Edge + Android Chrome 우선 |

## 1. 변경 파일

### 백엔드 (기존 파일 수정 + 신규 1)

| 파일 | 줄 수 | 변경 내용 |
|---|---|---|
| `src/static.js` | 121 | **신규**. `web/dist` 정적 서빙: GET/HEAD, MIME, ETag/304, `index.html` no-cache, `assets/*` immutable, SPA 폴백, 확장자 있는 누락 파일 JSON 404, 경로 탈출 차단, `index.html` 없으면 `false` 반환 |
| `src/app.js` | 509 | `serveStatic` import, `DEFAULT_WEB_DIST`, `createApp` 의 `handler` 가 비-API GET/HEAD 를 `serveStatic` 에 먼저 위임 후 기존 `handleRequest` |
| `src/server.js` | 49 | `config.webDistDir = env.DLIB_WEB_DIST \|\| <project>/web/dist` |
| `src/services/works.js` | 535 | `hydrateWorkItems`: cover/thumb 자산을 따로 조회, `thumb_url` 추가(thumb 우선→cover 폴백), `cover_url` 유지(cover 우선→thumb 폴백) |
| `src/services/facets.js` | 239 | `listContinue`: `thumb_asset_id` 조회, `work.thumb_url` 추가(thumb→cover 폴백). **합의 외 소폭 추가**: 이어보기 카드 R18 블러 판정용 `work.age_rating` |
| `test/static.test.js` | 147 | **신규**. 정적 SPA 서빙/캐시/경로 탈출/API 우선, dist 부재 시 404, `thumb_url` 우선·폴백 및 continue `age_rating` 검증 |
| `test/helpers.js` | 109 | `startServer` 기본 `webDistDir` 를 존재하지 않는 임시 경로로 지정(기존 테스트에 실제 dist 영향 없게) |

### 프론트엔드 `web/` (모두 신규)

| 파일 | 줄 수 | 내용 |
|---|---|---|
| `web/package.json`, `web/package-lock.json` | 24 | React 18, react-router-dom 6, Vite 5, TS 5, @vitejs/plugin-react. scripts: dev/build/typecheck/preview |
| `web/vite.config.ts` | 18 | `/api` 프록시 대상 `VITE_API_PROXY_TARGET`(기본 `http://localhost:8787`), outDir `dist` |
| `web/tsconfig.json`, `web/index.html`, `web/.env.example`, `web/public/favicon.svg` | 20/14/3/6 | strict TS, 진입 HTML(favicon), 개발 프록시 예시(비밀값 없음), SVG 파비콘 |
| `web/src/api.ts` | 293 | API 클라이언트(`apiRequest`/`apiText`/`saveProgress`), 타입, 라벨, `qs`, 시간·용량 포맷 |
| `web/src/hooks.ts`, `web/src/settings.ts` | 92/35 | `useAsync`(AbortController), `useDebouncedValue`, `useLocalStorage`, R18 설정/reveal 컨텍스트, 태그 이름 캐시 |
| `web/src/lib/vtt.ts` | 68 | WebVTT 파서 + 현재 큐 이진 탐색 |
| `web/src/App.tsx`, `main.tsx`, `styles.css` | 50/11/1234 | 라우터(`/`, `/works/:workId`, 404), 설정 Provider, 다크 테마·반응형 CSS(가로 overflow 방지) |
| `web/src/pages/ListPage.tsx` | 320 | 이어보기 행, 검색(300ms 디바운스/Enter), 유형·연령·정렬, 태그 AND/OR/NOT·서클 자동완성, URL 동기화(history push), 페이지네이션, 로딩/빈/에러 |
| `web/src/pages/DetailPage.tsx` | 285 | 커버/샘플/라이트박스, 메타·태그·인물(검색 링크), 상태 편집, kind 탭, 오디오/영상/이미지 뷰어, 기타 파일 목록·다운로드 |
| `web/src/components/WorkCard.tsx` | 78 | `thumb_url \|\| cover_url`, 실패/부재 placeholder, 뱃지, 서클, 태그, 별점·상태, `media_counts`, R18 블러 오버레이 |
| `web/src/components/FacetPickers.tsx` | 170 | 태그 다중 선택(자동완성 `/tags?q=`), 서클 자동완성(`/circles?q=`) |
| `web/src/components/AudioPlayer.tsx` | 323 | 트랙 목록·이전/다음·연속 재생, 시크·볼륨·배속, 진행률 저장/복원(10초, pause, 트랙 전환, pagehide/visibilitychange), 자막 선택+동기화 패널, 트랙별 다운로드 |
| `web/src/components/VideoPlayer.tsx` | 146 | `<video controls>` 스트리밍, 자막 `<track>`, 진행률 저장/복원, 오류 시 다운로드 폴백, 다중 파일 목록 |
| `web/src/components/ImageGallery.tsx` | 135 | 썸네일 그리드, 라이트박스(방향키/ESC/스와이프/프리로드), 파일별 `page_index`/`page_total` 저장, 이어보기 표시, 다운로드 |
| `web/src/components/Lightbox.tsx` | 111 | 커버·샘플 라이트박스(방향키/ESC/스와이프/프리로드/R18 블러 해제) |
| `web/src/components/StateEditor.tsx` | 171 | 상태 select, 별점(1~5/해제), 메모 저장/되돌리기, 사용자 태그 추가·삭제(`source='user'` 만), 성공/실패 토스트 |
| `web/src/components/Header.tsx`, `ui.tsx` | 16/76 | R18 블러 전역 토글, Loading/ErrorBox/EmptyBox/Placeholder/Stars |

### 문서·기타

| 파일 | 변경 |
|---|---|
| `docs/handoff/decisions.md` | TBC 확정 6줄 + 구현·UX 결정·검증 중 수정·검증 결과 기록 |
| `docs/handoff/review-request.md` | 이 문서로 갱신(1단계 리뷰 요청 대체) |
| `README.md` | 2단계 기준으로 갱신(실행·개발·빌드·배포·기능·환경변수·제약) |
| `.gitignore` | `.env`, `.env.local`, `web/.env*`, `web/dist/` 추가 |

`db/schema.sql`, `docs/handoff/phase2-spec.md`, `docs/handoff/spec.md` 는 수정하지 않았다.

## 2. 실행한 명령과 실제 결과 (최종)

| 명령 | 작업 디렉터리 | 결과 |
|---|---|---|
| `npm.cmd install --no-audit --no-fund` | `web/` | exit 0, `added 71 packages in 10s`. `npm warn install-scripts esbuild@0.21.5` 경고 있었으나 빌드 정상 |
| `npm.cmd run typecheck` | `web/` | exit 0 (`tsc --noEmit --pretty false` 출력 없음) |
| `npm.cmd run build` | `web/` | exit 0. `dist/index.html 0.53 kB`, `dist/assets/index-sGq-wI6Q.css 17.31 kB`, `dist/assets/index-DfXb4Dw8.js 206.93 kB`, `dist/favicon.svg`. `built in 807ms` |
| `node --test test/` | 루트 | exit 0. `tests 35 / pass 35 / fail 0` (기존 32 + `test/static.test.js` 3) |
| 하드코딩 검사 (`web/src`, `web/dist` 에서 `192.168.0.30:8787` 검색) | 루트 | `web/src IP hits=0`, `web/dist IP hits=0`. `web/.env.example` 에는 개발 예시로 해당 주소 1줄 있음(명세 §2 허용) |
| 빌드 산출물 스모크(임시 env + 실제 `web/dist` 로 서버 기동, Node fetch) | 루트 | `/` 200 `text/html; charset=utf-8` `Cache-Control: no-cache`, `/works/123` 200 SPA index, `/assets/index-*.js` 200 `text/javascript` `public, max-age=31536000, immutable`, `/api/v1/nope` 404 JSON, `/api/v1/stats` 200 |

### 브라우저 스모크 (임시 로컬 서버, 실제 `web/dist`)

- 이 PC `data/library.db`(349작품, 구 상태, work_assets 0)를 임시 폴더로 **복사**하고 `127.0.0.1:8899` 에 임시 기동(운영 8787 아님, 종료 후 임시 폴더 삭제). 앱 내 브라우저(Chromium)로 확인.
- 확인 결과:
  - 목록: 카드 40개, `총 349개`, R18 블러 오버레이 39개(작품 수 기준), 가로 overflow 0, 콘솔 에러 0.
  - 검색: `A`→`AS`→`ASM` 연속 입력 후 1.2초 뒤 `?q=ASM`, 입력값 `ASM`, `총 289개` (입력 유실 없음).
  - 유형 `audio` 선택 → `?type=audio`, 검색 추가 → `?type=audio&q=ASM`. 뒤로가기 → `?type=audio`, 입력값 빈 문자열, `총 349개`; 다시 뒤로가기 → `/`, 전체 유형. (필터 이력 push 동작)
  - 태그 AND 자동완성 `耳` → 옵션 `耳舐め 141` 클릭 → `?tags_all=8`, 칩 `耳舐め`, `총 141개`. 새로고침 후 URL·칩·결과 유지.
  - 카드 첫 클릭은 블러 해제, 두 번째 클릭으로 `/works/349` 이동. 상세: 제목·요약·탭(음성 45/이미지 3/문서 1)·트랙 45개·트랙별 다운로드 링크·태그 8개·상태 `unseen`·overflow 0·콘솔 에러 0.
  - 상태 select 를 `favorite` 로 변경 → 토스트 "상태를 저장했습니다." → 새로고침 후 `favorite` 유지 (임시 DB 복사본에만 기록).
  - 이미지 탭: 썸네일 3개 → 라이트박스 `1 / 3 · poster.jpg`(560×420 로드) → `ArrowRight` → `2 / 3 · y24_asmr_TOP.jpg`(1000×750 로드) → `Escape` 닫힘.
- 위 스모크는 임시 프로세스 종료·임시 폴더 삭제 완료. `127.0.0.1:8899` 닫힘 확인. 운영 8787 서버는 이 PC에서 기동하지 않음.

### 실행하지 않음 (확인 안 함)

- 스토리지 서버(`192.168.0.30:8787`)로의 파일 복사·재기동·LAN 브라우저 검증 — 사용자/스토리지 서버 OpenCode 몫.
- 실제 스토리지 DB 기준 목록 썸네일 이미지 표시(이 PC 구 DB는 `work_assets=0`), R18 블러 토글 OFF 후 새로고침 유지의 브라우저 확인, 사용자 태그 추가/삭제 UI 클릭(백엔드 API 테스트만 통과).
- 오디오 실제 재생·이어듣기·연속 재생의 브라우저 청취 확인(백엔드 progress/continue API 테스트만 통과), 영상 재생·자막 `<track>`·비호환 폴백의 브라우저 확인(로컬 DB에 video 작품 없음).
- 모바일 뷰포트(360~390px)·Android Chrome·실제 터치 스와이프.

## 3. 주장 목록 (명세 대조)

- **AC-UI-1**: TBC-P2-1~6 확정 내용을 `decisions.md` 에 기록.
- **AC-UI-2**: `npm.cmd run build` 성공, `web/src`·`web/dist` 에 LAN 주소 문자열 0건.
- **AC-UI-3**: URL 쿼리스트링을 필터의 단일 원천으로 사용. `q` 는 300ms 디바운스/Enter, 나머지는 즉시 URL 반영(history push). 새로고침·뒤로가기 복원은 브라우저 스모크로 확인. `tags_any`/`tags_not`/서클 선택은 같은 `updateParams` 경로를 타지만 브라우저에서 각각 클릭 검증하지는 않음.
- **AC-UI-4**: 카드는 `thumb_url || cover_url`, 이미지 로드 실패 시 `onError` 로 placeholder, 자산 없으면 placeholder. `thumb_url` 백엔드 생성·폴백은 `test/static.test.js` 로 검증.
- **AC-UI-5**: `SettingsContext` 의 `blur`(기본 true, `localStorage` 키 `dlib.r18Blur`)와 `revealed` Set. `isBlurred = blur && age_rating==='r18' && !revealed.has(key)`. 카드·이어보기·상세 커버·샘플·라이트박스에 적용. 토글 OFF/새로고침 유지의 브라우저 확인은 미실행.
- **AC-UI-6**: 상세 메타·태그·인물·샘플 라이트박스, 상태/별점/메모(`PATCH /state`), 사용자 태그(`POST /tags`, `DELETE /tags/{id}`) 구현. 브라우저 스모크로 상태 저장·새로고침 유지 확인. 사용자 태그 UI 와 별점·메모 저장은 백엔드 API 테스트 + 코드 경로로만 확인.
- **AC-UI-7**: 오디오는 `/files/{id}/stream` 을 `<audio>` 에 직접 연결(Range 는 서버·브라우저 처리), `loadedmetadata` 후 `position_sec` 복원, 10초/pause/트랙 전환/pagehide/visibilitychange 시 `PUT /progress`. 자막은 `media_files.subtitle` 수동 선택 + VTT 파싱 패널.
- **AC-UI-8**: `<video controls>` + `/stream`, 수동 선택 자막 `<track kind="subtitles" default>`, `onError` 시 안내 + `/download` 링크. 브라우저 영상 재생 검증은 미실행.
- **AC-UI-9**: 이미지 라이트박스에서 `ArrowLeft/Right`, `Escape`, 터치 스와이프(50px), 인접 이미지 프리로드. 방향키·ESC 는 브라우저 스모크 확인, 스와이프는 코드 경로만.
- **AC-UI-10**: `open-local` 호출 코드·버튼 없음. 오디오 트랙별·영상·이미지·기타 파일에 `/download` 링크. 실제 다운로드 클릭은 미실행(백엔드 다운로드 테스트는 기존 통과).
- **AC-UI-11**: CSS 미디어쿼리 900px/600px, 카드 그리드 모바일 2열, 라이트박스·필터·상세 1열 대응. 데스크톱 기본 뷰포트에서 목록·상세 overflow 0 확인. 390px 뷰포트 실측은 미실행.
- **AC-UI-12**: `Loading`, `EmptyBox`(필터 초기화 버튼), `ErrorBox`(서버 `error.message` + 재시도) 구현. 서버 오류 강제 발생 브라우저 검증은 미실행.

### 보안·안전

- DLsite 메타·메모·자막은 React 텍스트 노드로만 렌더링하며 `dangerouslySetInnerHTML`/`innerHTML` 을 사용하지 않는다. VTT 파서는 cue 태그를 제거하고 텍스트로 표시.
- API·스트림·다운로드 경로는 숫자 ID 또는 `encodeURIComponent`/`URLSearchParams` 로만 구성. `open-local` 미노출.
- 서버 에러 메시지(`error.message`)만 표시하고 스택·내부 경로를 표시하는 코드 없음. Vite 개발 프록시 외 서버 주소 하드코딩 없음.
- `localStorage` 에는 `dlib.r18Blur`, `dlib.tagNames`(태그 id→이름)만 저장. 비밀값 없음.
- 정적 서빙은 `path.resolve` 후 `path.relative` 로 dist 밖을 차단하고 `%2f`/`%5c` 디코딩 후에도 검사. 테스트로 탈출 시도 4종 확인.

## 4. 검증 중 발견·수정한 버그

1. **오디오 자동 다음 트랙 시 완료 덮어쓰기**: `onEnded` 가 `is_completed=true` 저장 후 `selectTrack` 이 직전 트랙을 `false` 로 다시 저장 → 다음 트랙 전환 시 직전 완료 저장 생략(`saveCurrent=false`)으로 수정.
2. **완료 트랙의 마운트/언마운트 덮어쓰기**: 플레이어가 완료된 트랙으로 마운트되면 `liveRef.completed=false` 로 시작해 탭 전환만으로 `is_completed=false` 가 저장됨 → 저장된 진행률로 초기화, `save` 가 동일 파일의 `liveRef.completed` 를 갱신, 트랙 전환 시 다음 파일의 완료 여부로 설정. 오디오·영상 모두 수정.
3. **검색 입력 유실**: 디바운스된 값이 URL 로 반영된 직후 URL→입력 동기화가 그 사이 입력된 글자를 덮어씀 → 마지막으로 URL 에 반영한 q 를 ref 로 추적해 외부 변경(뒤로/링크)에만 입력값을 맞추도록 수정.
4. **필터 뒤로가기 미지원**: `setSearchParams(..., {replace:true})` 로 이력이 남지 않음 → 필터 변경은 push, 뒤로가기로 이전 조건 복원 확인.
5. **콘솔 404**: `/favicon.ico` 요청 404 → `web/public/favicon.svg` 추가·`index.html` 연결, 빌드 산출물에 포함.
6. **초기 빌드 오류**: `DetailPage.tsx` 미사용 변수 `img`(TS6133) → 제거 후 빌드 성공.

## 5. 판단이 필요했던 지점 / 남은 이슈

1. **`/api/v1/continue` 에 `age_rating` 추가**: 합의된 백엔드 변경은 `thumb_url` 뿐이었으나, 이어보기 카드 썸네일도 R18 블러 대상이어야 해서 `work.age_rating` 을 호환 추가했다. 계약 문서(리뷰 1.1)에는 없는 필드이므로 명세 반영 또는 제거 판단 요청. 제거 시 이어보기 카드는 `unknown` 취급되어 블러되지 않는다.
2. **필터 URL 갱신을 replace 대신 push**: 명세 "뒤로가기를 지원"을 이력 탐색으로 해석했다. 키워드 타이핑도 300ms 멈출 때마다 이력이 쌓이므로, 검색어만 replace 로 하고 필터를 push 하는 절충이 필요할 수 있다.
3. **오디오 자막 기본값**: `paired_media_id` 자동 페어링이 없어 `media_files.subtitle` 의 첫 항목을 기본 선택한다. 파일명 유사 매칭 추천은 구현하지 않았다.
4. **오디오 다운로드 UI**: 명세 §3.3 "각 항목마다 원본 다운로드"를 맞추기 위해 트랙 행 오른쪽에 다운로드 버튼을 추가했다(가사/자막 패널과 별개).
5. **스토리지 서버 반영 필요**: `web/dist` 만 복사하면 프론트는 동작하지만(cover_url 폴백) `thumb_url`·`continue age_rating`·정적 서빙은 백엔드 변경 파일을 함께 복사·재기동해야 반영된다. 이 PC `data/library.db` 는 구 상태이며 배포 대상 아님.
6. **의존성**: `web/package-lock.json` 생성됨. `npm install` 시 esbuild postinstall 스크립트 허용 경고가 있었으나 번들러는 정상 동작했다.
7. **접근 제어 없음**: R18 블러는 클라이언트 UI 가림이며 인증/권한이 아니다. LAN 신뢰 환경 전제.
