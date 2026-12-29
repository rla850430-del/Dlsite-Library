# 혼합 미디어 라이브러리 — 2단계 웹 뷰어 명세서

- **문서 상태:** 초안 (`v2.0-draft`, 섹션 0 확정 전 구현 착수 보류)
- **역할 분담:** 설계·명세·리뷰(문서) / 구현·검증(OpenCode)
- **선행 조건:** 스토리지 서버(`http://192.168.0.30:8787`) T9 마무리(상시 기동, DHCP 고정 IP 확인, `decisions.md`/`review-request.md` 기록) 및 실제 API 계약 확인
- **비밀값 정책:** 계정 정보, 토큰, 쿠키 등 비밀값은 소스 코드·브라우저 저장소·문서·로그에 기록하지 않음

---

## 0. 구현 전 확정 필요 항목 (가정 금지)

아래 항목이 확정되기 전에는 구현 도구가 스택·접속 방식·응답 스키마를 임의로 가정하지 않는다.

| 번호 | 항목 | 확인 필요한 내용 | 영향 범위 |
|---|---|---|---|
| TBC-P2-1 | 접속·서빙 방식 | **B (권장 제안: 운영 단일 포트 `web/dist` 서빙 + 개발 Vite 프록시)** vs **A (운영도 별도 정적 서버 + 프록시)** vs **C (별도 오리진 + `DLIB_CORS_ORIGINS`)** | 배포 구조, 프록시/서버 수정 여부, 검증 URL |
| TBC-P2-2 | 프론트엔드 스택·버전 | 프레임워크(React/Vue/Svelte 등), 번들러(Vite 등), 패키지 매니저, 뷰어 PC/빌드 PC의 Node.js 설치 버전 | 프로젝트 구성, 빌드/검증 명령 |
| TBC-P2-3 | 실제 1단계 API 계약 | 현재 가동 중인 `http://192.168.0.30:8787`의 실제 엔드포인트·파라미터·응답 JSON (`tags_not`, `person_id`, `series_id`, `status`, `min_rating`, `/api/v1/continue`, `PATCH /state`, `POST/DELETE /tags`, `work_assets` 종류명 등) | API 클라이언트 타입, 필터 UI 활성화 범위 |
| TBC-P2-4 | R18 블러 기본값 | 첫 접속 시 블러 기본 ON 여부, `age_rating = 'unknown'`을 블러 대상에 포함할지 여부 | 카드/상세 썸네일 마스킹 로직 |
| TBC-P2-5 | 배포·정적 서빙 경로 | 방식 B 채택 시 스토리지 서버가 정적 파일을 읽을 경로(예: `web/dist`)와 빌드 파일 전달 절차 | 배포 절차, T9 재기동 범위 |
| TBC-P2-6 | 브라우저·기기 기준 | 주로 사용할 PC/모바일 브라우저 종류(Safari/Chrome 등) — 영상 코덱 호환·오디오 백그라운드 재생 확인 기준 | 미디어 재생 테스트 범위 |

---

## 1. 목표 및 범위

### 1.1 2단계 포함 범위 (MVP)
1. **목록·검색 화면:** 키워드, 태그(`ALL`/`ANY`, 서버 지원 시 `NOT`), 서클, 대표 유형(`primary_type`), 연령 등급(`age_rating`), 정렬, 페이지네이션, 커버 썸네일 카드 그리드(`cover_url` 우선, 없으면 폴백)
2. **작품 상세 화면:** 커버/샘플 갤러리(라이트박스), 제목·코드·서클·시리즈·발매일·태그·인물·소개, 파일 목록
3. **미디어 재생·열람:**
   - 오디오 플레이어 (트랙 목록, HTTP `Range` 탐색, 자막 `<track>`, `media_progress` 이어듣기)
   - 영상 플레이어 (HTTP `Range` 스트리밍, 자막 `<track>`, 비호환 포맷 다운로드 폴백, 이어보기)
   - 이미지 뷰어 (썸네일 그리드 + 라이트박스/페이지 넘김, 키보드·터치 탐색, `page_index` 저장)
4. **자막 연동:** `/api/v1/files/{file_id}/subtitle?format=vtt` 결과를 `<track>`으로 연결 (서버 SRT/ASS → WebVTT 변환 결과 사용)
5. **사용자 상태 & 태그 관리:** 상태(`unseen`/`in_progress`/`done`/`favorite`), 별점(1~5), 메모, 사용자 커스텀 태그 추가/삭제, 파일별 재생·열람 진행률 저장
6. **원본 다운로드:** 원격 접속 환경에서는 `open-local` 대신 원본 파일 다운로드 링크(`/download`) 제공
7. **공통 UX:** PC/모바일 반응형 레이아웃, R18 블러/표시 토글, 로딩·빈 상태·에러 처리 및 재시도, 상대 경로 기반 API base URL 설정

### 1.2 2단계 제외 범위 (후속 단계)
- 스캔 실행·작업 진행률·실패 로그(`fetch_logs`) 관리 화면 (CLI/API로 선운영)
- `.zip` / `.cbz` 압축 내부 직접 열람 UI
- 동영상 실시간 트랜스코딩(FFmpeg)
- 외부망 공개 배포용 로그인/인증 UI 및 PWA 오프라인 캐시
- 원격 브라우저에서의 호스트 PC `.exe` 실행 및 `open-local` 호출

---

## 2. 접속·프록시·API Base URL 아키텍처

| 항목 | 방식 B (제안: 단일 포트) | 방식 A (별도 정적 서버 + 프록시) |
|---|---|---|
| **개발 환경** | 프론트 개발 서버 프록시 `/api` → `http://192.168.0.30:8787` | 좌동 |
| **운영 환경** | 스토리지 서버(`192.168.0.30:8787`)가 `/api/*`는 API로, 나머지 경로는 `web/dist` 정적 파일(SPA `index.html` 폴백)로 서빙 | 별도 정적 서버/리버스 프록시가 `web/dist` 서빙 + `/api` 프록시 전달 |
| **CORS 변경** | 불필요 (동일 오리진) | 불필요 (동일 오리진 프록시) |
| **상시 기동 프로세스** | **1개** (T9 작업 스케줄러 단순화) | 2개 (API 서버 + 정적/프록시 서버) |
| **모바일/추후 Tailscale** | 단일 포트 주소로 바로 접속 | 별도 프록시 포트로 접속 |

- **API Base URL 규칙:**
  - 프론트엔드 소스 코드에는 `http://192.168.0.30:8787`을 하드코딩하지 않는다.
  - 기본 요청 접두사는 상대 경로 `/api/v1`로 둔다.
  - 개발 서버 프록시 타깃은 환경변수(예: `VITE_API_PROXY_TARGET=http://192.168.0.30:8787`)로 주입하며, 설정 예시 파일(`.env.example`)에 비밀값을 두지 않는다.
  - 방식 C(교차 오리진)는 `TBC-P2-1`에서 명시적으로 선택할 때만 별도 CORS 명세를 추가한다.

---

## 3. 화면 및 기능 명세

### 3.1 공통 레이아웃 & 글로벌 UX
- **반응형 기준:** 모바일(폭 360px~), 태블릿(768px~), 데스크톱(1280px~)에서 가로 스크롤 없이 동작한다.
- **R18 블러 토글:** 헤더에 전역 토글을 두고 상태는 `localStorage`에 저장한다. 블러 ON 상태에서는 썸네일·샘플 이미지에 CSS 블러 및 클릭/확인 오버레이를 적용한다. (기본 ON 여부 및 `unknown` 포함 여부는 `TBC-P2-4` 확정 후 고정)
- **상태 표시:** 모든 비동기 조회는 로딩(스켈레톤 또는 스피너), 빈 결과(필터 초기화 버튼 포함), 에러(서버 에러 JSON의 `error.message` 표시 + 재시도 버튼) 상태를 구분한다.
- **라우팅:** 새로고침 시 현재 검색 조건(URL 쿼리스트링)과 작품 상세 경로(`/works/:workId`)가 유지된다. (방식 B 선택 시 서버가 `/api/*` 이외 경로를 `index.html`로 폴백)

### 3.2 목록·검색 화면 (`/`)
- **검색·필터 바:**
  - 키워드 입력(`q`, 디바운스 ~300ms 또는 Enter 제출)
  - 태그 다중 선택: `tags_all`(AND), `tags_any`(OR), 서버 지원 시 `tags_not`(제외)
  - 서클 선택/자동완성(`circle_id`), 유형(`type`: 전체/`audio`/`image`/`video`/`game`/`other`), 연령(`age_rating`), 정렬(`sort`), 페이지네이션(`page`, `limit`)
  - 필터 조건을 URL 쿼리스트링과 양방향 동기화해 공유·새로고침·뒤로가기를 지원한다.
- **카드 그리드:**
  - 표시 항목: 썸네일(`cover_url`, 응답이 없으면 기본 placeholder 이미지, 로드 실패 시 `onError` 폴백), 대표 유형 뱃지, 연령 뱃지, 제목, 서클명, 별점/상태 뱃지, 보유 파일 수 요약(`media_counts`)
  - 반응형 열 수: 모바일 2열, 태블릿 3~4열, 데스크톱 5~6열 기준
  - 이미지 지연 로딩(`loading="lazy"`) 적용
- **이어보기/이어듣기 섹션 (조건부):** `TBC-P2-3`에서 `/api/v1/continue` 지원이 확인되면 상단에 가로 스크롤 행으로 노출한다.

### 3.3 작품 상세 화면 (`/works/:workId`)
- **메타 헤더:** 커버 이미지, 제목, `work_code`, 서클(클릭 시 해당 서클 필터로 목록 이동), 시리즈, 발매일, 연령 등급, 대표 유형, 소개글(`summary`)
- **태그 & 인물:**
  - DLsite 태그(`source='dlsite'`)와 사용자 커스텀 태그(`source='user'`)를 시각적으로 구분하고, 태그 클릭 시 해당 태그 필터 목록으로 이동
  - 인물 목록(`role`별 묶음: 성우/일러스트/시나리오/음악/제작자 등)
- **샘플 갤러리:** 캐시된 샘플 이미지를 가로/그리드 썸네일로 표시하고 클릭 시 라이트박스로 확대(이전/다음 이동, ESC 닫기)
- **사용자 상태·태그 편집 영역:**
  - 상태 선택(`unseen`/`in_progress`/`done`/`favorite`)
  - 별점(1~5점 및 해제)
  - 메모 저장(편집 + 저장 버튼, 성공/실패 토스트)
  - 사용자 태그 추가(`POST /api/v1/works/{work_id}/tags`) 및 해제(`DELETE /api/v1/works/{work_id}/tags/{tag_id}`)
- **파일 섹션:** `media_kind`별 탭 또는 섹션(오디오 / 영상 / 이미지 / 문서 / 압축·실행 / 기타)으로 묶고, 서버 정렬 순서(`disc_no`, `sort_order`, `file_name`)를 유지한다. 각 항목마다 원본 다운로드 링크를 제공한다.

### 3.4 오디오 플레이어
- **대상:** `media_kind = 'audio'`
- **기능:**
  - HTML5 `<audio>` 기반 `/api/v1/files/{file_id}/stream` 재생(HTTP `Range` 구간 탐색 지원)
  - 트랙 목록 표시, 이전/다음 트랙, 재생/일시정지, 시크바, 볼륨, 배속(0.75x~2.0x)
  - 연속 재생(트랙 종료 시 다음 트랙 자동 재생, 이때 완료된 트랙은 `is_completed = true` 저장)
  - **자막 연동:** `paired_media_id`로 연결된 자막 파일(또는 사용자가 수동 선택한 자막 파일)을 `/api/v1/files/{subtitle_id}/subtitle?format=vtt`로 불러와 `<track>` 또는 동기화된 자막 텍스트 패널로 표시 (오디오 태그는 브라우저별 `<track>` 렌더링 편차가 있으므로, WebVTT 큐 파싱 기반 텍스트 표시를 병행하면 모바일/데스크톱 일관성이 높아짐)
  - **이어듣기(`media_progress`):**
    - 저장된 `position_sec > 0`이고 `is_completed = false`일 때 `loadedmetadata` 이벤트 이후 시크 위치 복원
    - 재생 중 약 10초 주기, `pause`, 트랙 전환, 페이지 이탈(`pagehide`/`visibilitychange`) 시 `PUT /api/v1/files/{file_id}/progress` 호출

### 3.5 영상 플레이어
- **대상:** `media_kind = 'video'`
- **기능:**
  - HTML5 `<video controls>` + `/api/v1/files/{file_id}/stream`
  - 연결된 자막 파일이 있으면 `<track kind="subtitles" srclang="..." default>` 연결 (`/subtitle?format=vtt`)
  - `media_progress` 저장·복원 규칙은 오디오와 동일
  - 브라우저 비호환 코덱/컨테이너(예: MKV/AVI/HEVC)로 `<video>` `error` 이벤트 발생 시, 에러 안내 문구와 **원본 다운로드 버튼**을 명확히 표시

### 3.6 이미지 뷰어
- **대상:** `media_kind = 'image'`
- **기능:**
  - 작품 상세 내 썸네일 그리드 표시
  - 이미지 클릭 시 풀스크린 뷰어/라이트박스 진입 (이전/다음 버튼, 좌우 방향키, 모바일 좌우 영역 탭 또는 스와이프)
  - 인접 1~2장 이미지 프리로드로 페이지 전환 지연 최소화
  - 페이지 전환 시 `PUT /api/v1/files/{file_id}/progress` 또는 마지막 열람 위치 기록(실제 서버 스키마상 파일별/작품별 저장 방식은 `TBC-P2-3`에서 확정)
  - `ESC` 또는 닫기 버튼으로 상세 화면 복귀

### 3.7 게임 · 문서 · 압축 · 기타 파일 처리
- 원격 웹 뷰어에서는 `.exe` 직접 실행 및 `open-local` 호출을 노출하지 않는다.
- 게임 작품은 메타·스크린샷·설명서(텍스트/이미지/PDF) 열람과 원본 파일 다운로드(`/download`) 링크 중심으로 구성한다.
- PDF 등 브라우저 열람 가능 문서는 새 탭 열기 + 다운로드 링크를 병행한다.

---

## 4. 백엔드 API 연동 계약 체크리스트 (`TBC-P2-3` 대조 대상)

> 아래 경로는 1단계 `spec.md` 기준이며, 구현 착수 전 가동 중인 `http://192.168.0.30:8787`의 실제 응답/OpenAPI와 1:1 대조한다.

| 기능 | 예상 경로 | 구현 전 확인 항목 |
|---|---|---|
| 목록/검색 | `GET /api/v1/works` | `tags_all`, `tags_any`, `tags_not`, `circle_id`, `type`, `age_rating`, `sort`, `page`, `limit` 실제 파라미터명 및 `cover_url` 값(thumb/cover/null) |
| 상세 조회 | `GET /api/v1/works/{work_id}` | `assets`, `files`, `paired_media_id`, `people`, `tags`, `user_state`, `progress` 응답 필드 구조 |
| 패싯 목록 | `GET /api/v1/tags`, `/circles`, `/people`, `/series` | `q`, `limit`, 응답 배열/페이지 래퍼 형식 |
| 이어보기 | `GET /api/v1/continue` | 구현 여부 및 반환 필드 |
| 자산 서빙 | `GET /api/v1/assets/{asset_id}` | `thumb` 미존재 시 대체 가능 자산 |
| 스트리밍 | `GET /api/v1/files/{file_id}/stream` | `Accept-Ranges: bytes`, `206`, `416` 동작 |
| 자막 변환 | `GET /api/v1/files/{file_id}/subtitle?format=vtt` | `text/vtt; charset=utf-8`, Shift_JIS/CP949/UTF-8 변환 및 ASS 지원 여부 |
| 원본 다운로드 | `GET /api/v1/files/{file_id}/download` | `Content-Disposition` 한글·일본어 파일명 인코딩 |
| 진행률 저장 | `PUT /api/v1/files/{file_id}/progress` | 요청 JSON 필드명(`position_sec`, `page_index`, `page_total`, `is_completed`) 및 응답 코드 |
| 상태 편집 | `PATCH /api/v1/works/{work_id}/state` | 허용 필드(`status`, `rating`, `memo`, `primary_type`) 및 `rating: null` 해제 지원 여부 |
| 태그 추가/삭제 | `POST /api/v1/works/{work_id}/tags`, `DELETE .../{tag_id}` | 중복 태그 추가 시 응답 코드, DLsite 태그 삭제 허용 여부 |

---

## 5. 보안 및 안전 규칙

1. **XSS 방지:** DLsite 메타데이터(`title`, `summary`, `tags`), 사용자 메모(`memo`), 자막 텍스트를 raw HTML 주입(`dangerouslySetInnerHTML`, `v-html`, `innerHTML`)으로 렌더링하지 않는다.
2. **URL 안전성:** API 요청 시 `work_id`, `file_id`, `asset_id`만 사용하고, 검색어·다운로드 쿼리는 표준 URL 인코딩을 적용한다.
3. **원격 제한 준수:** `open-local` 버튼은 기본적으로 숨기며(다운로드 링크로 대체), 서버가 반환하는 에러에 내부 파일 경로가 포함되어 있더라도 사용자에게 원시 스택/경로를 노출하지 않는다.
4. **비밀값 미저장:** `.env.example`, `localStorage`, 소스 코드, 콘솔 로그에 비밀번호·토큰·쿠키를 두지 않는다.

---

## 6. 완료 조건 (Acceptance Criteria)

- [ ] `AC-UI-1`: `TBC-P2-1 ~ TBC-P2-6` 확정 결과가 본 문서 또는 `decisions.md`에 기록되어 있다.
- [ ] `AC-UI-2`: 프론트엔드 프로덕션 빌드가 에러 없이 완료되고, 소스 내 `http://192.168.0.30:8787` 하드코딩이 없다.
- [ ] `AC-UI-3`: 목록 화면에서 키워드·태그(`ALL`/`ANY`, 지원 시 `NOT`)·서클·유형·연령·정렬·페이지네이션 조작 시 요청 파라미터와 URL 쿼리가 동기화되며, 새로고침 후 동일 조건이 유지된다.
- [ ] `AC-UI-4`: 카드 그리드가 `cover_url`(thumb)을 표시하고, 이미지가 없거나 로드 실패한 작품은 깨진 아이콘 대신 폴백 이미지로 표시된다.
- [ ] `AC-UI-5`: R18 블러 토글 ON/OFF 전환 시 썸네일·샘플 블러가 즉시 반영되고, 새로고침 후 `localStorage` 값이 유지된다.
- [ ] `AC-UI-6`: 작품 상세에서 메타 정보·태그·인물·샘플 라이트박스가 정상 열람되고, 상태·별점·메모 수정 및 사용자 태그 추가/삭제 후 새로고침해도 DB 값이 유지된다.
- [ ] `AC-UI-7`: 오디오 플레이어에서 Range 탐색(중간 구간 점프)이 동작하고, 재생 후 새로고침 시 `media_progress.position_sec`에서 이어듣기 위치가 복원된다.
- [ ] `AC-UI-8`: 영상 플레이어에서 Range 스트리밍 및 `/subtitle?format=vtt` `<track>` 자막이 표시되며, 비호환 포맷 실패 시 다운로드 폴백 UI가 노출된다.
- [ ] `AC-UI-9`: 이미지 뷰어에서 방향키 및 모바일 터치로 이전/다음 이동이 가능하고 `ESC`로 닫힌다.
- [ ] `AC-UI-10`: 원격 LAN 접속에서 `open-local` 버튼이 노출되지 않고, 원본 파일 다운로드 링크(`/download`)가 정상 동작한다.
- [ ] `AC-UI-11`: 데스크톱(`1280px` 이상)과 모바일(`390px` 내외) 뷰포트에서 가로 오버플로우 없이 주요 조작(검색·상세·재생·다운로드)이 가능하다.
- [ ] `AC-UI-12`: API 오류 또는 빈 결과 시 깨진 빈 화면 대신 로딩/빈 상태/에러 안내 및 재시도 버튼이 표시된다.

---

## 7. 검증 명령 (`실행 필요`)

> 아래 명령은 작성 시점에 **실행하지 않았으므로 모두 `실행 필요` 상태**다. `TBC-P2-1`, `TBC-P2-2` 확정 후 실제 패키지 매니저·스크립트·포트에 맞춰 치환한다.

```bash
# [실행 필요] 1) T9 스토리지 서버 가동 및 API/자막/Range 기본 확인 (LAN 주소 기준)
API_BASE="[http://192.168.0.30:8787](http://192.168.0.30:8787)"
curl -i "$API_BASE/api/v1/works?page=1&limit=5"
curl -i -H "Range: bytes=0-1023" "$API_BASE/api/v1/files/<TEST_AUDIO_FILE_ID>/stream" --output /dev/null
curl -i "$API_BASE/api/v1/files/<TEST_SUBTITLE_FILE_ID>/subtitle?format=vtt" | head -n 10

# [실행 필요] 2) 프론트엔드 소스 내 IP 하드코딩 미존재 확인
grep -rn "192\.168\.0\.30:8787" web/src/ || echo "하드코딩 없음 확인"

# [실행 필요] 3) 프로덕션 빌드 및 정적 체크 (실제 스택/스크립트 확정 후 치환)
cd web
npm ci
npm run build
# (타입스크립트·린트 구성 시) npm run typecheck && npm run lint

# [실행 필요] 4) 방식 B 채택 시 단일 포트 SPA 서빙 확인
curl -I "[http://192.168.0.30:8787/](http://192.168.0.30:8787/)"
curl -I "[http://192.168.0.30:8787/works/](http://192.168.0.30:8787/works/)<TEST_WORK_ID>"
```

수동 브라우저 검증 체크(`실행 필요` — PC Chrome 및 모바일 기기 LAN 접속):
- [ ] 목록 필터 조합 → 새로고침 → URL 쿼리/결과 유지
- [ ] R18 블러 토글 ON/OFF → 새로고침 → 상태 유지
- [ ] 오디오 30초 이상 재생 → 일시정지 → 새로고침 → `position_sec` 복원
- [ ] 자막 있는 오디오/영상에서 한글·일본어 자막 깨짐 없이 출력
- [ ] 이미지 뷰어 이전/다음 이동 및 `ESC` 닫기
- [ ] 게임/비호환 영상 파일 원본 다운로드 확인

---

## 8. 제안 (범위 외 분리 — Phase 2.5 후보)

- **제안 1 (관리 UI):** 웹에서 스캔 실행 버튼과 `fetch_logs` 실패 목록을 보는 화면은 안정화 후 별도 명세로 추가.
- **제안 2 (PWA):** 모바일 홈 화면 추가 및 백그라운드 오디오 컨트롤(`MediaSession API` 앨범 아트·이전/다음 트랙) 강화.
- **제안 3 (오디오 자막 UX):** 브라우저 기본 `<track>` UI가 오디오에서 일관되지 않으므로, WebVTT를 파싱해 현재 재생 시각에 맞는 자막 줄을 하이라이트·클릭 시 해당 초로 점프하는 자막 패널을 함께 넣으면 ASMR 감상 품질이 크게 올라간다.