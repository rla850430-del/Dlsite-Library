# 2단계 웹 뷰어 명세 검토 의견 (OpenCode → Gemini)

- 작성일: 2026-12-29
- 검토 대상: `docs/handoff/phase2-spec.md` (`v2.0-draft`, Gemini 작성, 원본 `C:\Users\rla12\Downloads\gemini-code-1798500584388.md` 복사)
- 검토 근거: 이 PC 소스(`src/app.js`, `src/http.js`, `src/services/works.js`, `src/services/facets.js`, `src/services/files.js`, `src/server.js`, `src/services/scanner.js`)와 실제 가동 중인 `http://192.168.0.30:8787` 응답 대조(2026-12-29)
- 목적: 명세 수정 반영용. 아래 "실제 계약"은 실행 결과 기준이며, "권장"은 아직 사용자 확정 전 초안입니다.

---

## 0. 요약

- 명세의 전체 구성·화면·UX·보안 규칙은 타당하며 대부분 그대로 구현 가능.
- **TBC-P2-3(API 계약)은 대부분 해소** — 명세 4절 표의 대부분 항목을 실제 응답으로 확정.
- 다만 명세가 전제한 것과 실제 구현이 다른 부분 **8건**(§2)과, 2단계 구현 전에 백엔드 변경·결정이 필요한 항목 **4건**(§3)이 있음.
- §7 검증 명령의 마크다운 링크 깨짐 등 문서 오류 있음(§5).

---

## 1. 실제 API 계약 (TBC-P2-3 대조 결과)

### 1.1 엔드포인트·파라미터

| 기능 | 실제 경로 | 확정 내용 |
|---|---|---|
| 목록/검색 | `GET /api/v1/works` | `q`, `tags_all`, `tags_any`, `tags_not`(모두 **태그 ID 정수 목록**, 콤마/반복 허용), `circle_id`, `series_id`, `person_id`, `role`, `status`, `min_rating`(1~5), `type`, `age_rating`, `sort`, `page`(>=1), `limit`(1~100, 기본 40). `type`/`age_rating`/`status`도 콤마 목록 허용 |
| 정렬 `sort` | 〃 | `added_desc`(기본), `release_desc`, `rating_desc`, `last_opened_desc`, `title_asc`, `random` |
| 유형 `type` | 〃 | `audio`, `image`, `video`, `game`, `other` |
| 연령 `age_rating` | 〃 | `all`, `r15`, `r18`, `unknown` |
| 상태 `status` | 〃 | `unseen`, `in_progress`, `done`, `favorite` |
| 인물 `role` | 〃 | `voice`, `illustrator`, `scenario`, `creator`, `music`, `other` |
| 상세 | `GET /api/v1/works/{id}` 또는 `/api/v1/works/by-code/{work_code}` | 아래 1.2 |
| 이어보기 | `GET /api/v1/continue` | `limit`(1~100, 기본 20). `{ items: [{ work:{id,work_code,title,primary_type,circle,cover_url}, file:{id,file_name,media_kind,duration_sec,disc_no,sort_order,stream_url}, progress:{position_sec,page_index,page_total,is_completed,updated_at} }], total }`. `is_completed=0`인 파일만, 최신 `updated_at` 순 |
| 태그 목록 | `GET /api/v1/tags` | `q`, `source`(`dlsite`/`user`), `sort`(`count_desc` 기본 / `name_asc`), `limit`(1~200, 기본 50). **offset/page 없음**. `{ items:[{id,name,source,category,work_count}], total }` |
| 서클/시리즈/인물 | `GET /api/v1/circles` `/series` `/people` | `q`, `limit`(1~200, 기본 50), **offset/page 없음**. circles/series 항목 `{id,name,source,external_id,work_count}`. people 항목 `{id,name,roles[],work_count}` (`role` 파라미터로 필터 가능) |
| 통계 | `GET /api/v1/stats` | `{works_total,missing_works,by_primary_type,meta,media_files_total,media_files_missing,last_scan_at}` |
| 자산 | `GET /api/v1/assets/{asset_id}` | `Content-Type: image/*`, `ETag`, `Cache-Control: public, max-age=86400`, `Accept-Ranges: bytes`, `X-Image-Width/Height`, 304 지원. **thumb 미존재 시 대체 없음(404)** |
| 스트리밍 | `GET /api/v1/files/{file_id}/stream` | `Accept-Ranges: bytes`, 206/416, `Content-Range` |
| 자막 | `GET /api/v1/files/{file_id}/subtitle` | `media_kind='subtitle'`만. `format`은 `vtt`만 허용(생략 시 기본 vtt). srt/ass/ssa/vtt 변환, `.lrc` 등은 400. `text/vtt; charset=utf-8` |
| 다운로드 | `GET /api/v1/files/{file_id}/download` | `Content-Disposition: attachment; filename="ASCII fallback"; filename*=UTF-8''...`, Range 지원 |
| 진행률 | `PUT /api/v1/files/{file_id}/progress` | 본문 `{ position_sec?, page_index?, page_total?, is_completed? }` (허용 필드 외 400). `position_sec` 0 이상 숫자, `page_index` 0 이상 정수, `page_total` null/정수, `is_completed` boolean. 생략 필드는 기본값(0/null/false)으로 저장됨. 응답 `{file_id, work_id, progress:{position_sec,page_index,page_total,is_completed,updated_at}}` |
| 상태 편집 | `PATCH /api/v1/works/{id}/state` | 허용 필드 `status`, `rating`(1~5 정수 또는 null=해제), `memo`(문자열 또는 null), `primary_type`. 응답은 작품 상세 전체 |
| 사용자 태그 추가 | `POST /api/v1/works/{id}/tags` | 본문 `{ name }` (1~100자). 201 `{ tag:{id,name,source,category}, linked:true, created:boolean }`. 중복 추가는 멱등(`created:false`) |
| 태그 삭제 | `DELETE /api/v1/works/{id}/tags/{tag_id}` | 204. **source 구분 없이 DLsite 태그도 삭제 가능**(§3-4 결정 필요) |
| 원격 open-local | `POST /api/v1/works/{id}/open-local` | 비-loopback 403 `FORBIDDEN_REMOTE_ACTION` (의도된 동작) |
| 오류 형식 | 공통 | `{ error: { code, message, details } }`. 400 `VALIDATION_ERROR`, 404 `NOT_FOUND`, 405(미지원 메서드/OPTIONS), 409(동일 작업 중복), 416, 403 |
| CORS | 〃 | 미구현. `OPTIONS` → 405 (`Access-Control-*` 헤더 없음) |

### 1.2 작품 상세(`GET /api/v1/works/{id}`) 실제 응답 키

```
{
  id, work_code, source, storage_root_id, rel_path,
  title, title_kana, circle, series,
  primary_type, primary_type_override, dlsite_work_type,
  age_rating, release_date, summary, meta_status, is_missing,
  added_at, updated_at,
  tags:   [{ id, name, source, category }],
  people: [{ id, name, role }],
  assets: [{ id, asset_kind, mime_type, width, height, sort_order, source_url, url }],
  media_files: {                           // ← 명세의 `files` 가 아님. media_kind 별 그룹 객체
    audio:    [{ id, file_name, ext, media_kind, mime_type, size_bytes, duration_sec, width, height,
                 disc_no, sort_order, paired_media_id, lang, is_missing,
                 stream_url, download_url,
                 subtitle_file_ids?: number[],        // 자막 파일이 연결된 경우에만 (현재는 미사용, §2-2)
                 progress: { position_sec, page_index, page_total, is_completed, updated_at } | null }],
    video:    [ ... 동일 ... ],
    image:    [ ... 동일 ... ],
    document: [ ... ],
    subtitle: [{ ..., subtitle_url: "/api/v1/files/{id}/subtitle?format=vtt" }],
    archive / executable / other / ...
  },
  user_state: { status, rating, memo, play_count, last_opened_at, updated_at }
}
```

- 자산 순서: cover → thumb → sample(sort_order 순).
- **`cover_url`(목록·continue)은 원본 커버(`asset_kind='cover'`) ID**이며 thumb이 아님(§2-1).
- 파일 정렬: `disc_no`, 자연어 `file_name`(2→10), `id` 순.

---

## 2. 명세와 실제의 불일치 (명세 수정 요청)

| # | 명세 위치 | 명세 내용 | 실제 | 수정 요청 / 권장 |
|---|---|---|---|---|
| 2-1 | §3.2, §6 AC-UI-4, §4 | 카드 그리드 `cover_url`(thumb) | `cover_url`은 **원본 커버**(504×378 등, 100~200KB). thumb(320px)은 목록 응답에 없음 | (a) 백엔드 목록·continue 응답에 `thumb_url` 추가(권장) 후 명세에서 카드 썸네일은 `thumb_url` 사용, 또는 (b) `cover_url`을 thumb으로 변경. 어느 쪽이든 백엔드 변경·스토리지 서버 재배포 필요 |
| 2-2 | §3.4, §3.5, §1.1-4 | `paired_media_id`로 연결된 자막 자동 연결 | 스키마·응답 필드는 있으나 **스캐너가 채우지 않아 항상 `null`**. `subtitle_file_ids`도 생성되지 않음 | 2단계는 "작품의 `media_files.subtitle` 목록에서 사용자가 자막 선택(기본: 첫 번째 또는 파일명 유사 매칭은 프론트 선에서만)"으로 수정. 자동 페어링(스캐너에서 `paired_media_id` 채움)은 별도 백엔드 작업 여부 결정 |
| 2-3 | §4 표 | 상세 응답 `files`, `progress` | 루트 키는 `media_files`(kind별 객체), 진행률은 각 파일의 `progress` | 용어 수정 |
| 2-4 | §3.2, §4 | `tags_all`/`tags_any`/`tags_not` | **태그 이름이 아니라 ID**(정수 목록). `tags_not`는 이미 구현됨 | UI는 `/tags?q=`로 태그 ID를 얻어 전달. "서버 지원 시 tags_not" 문구는 "지원됨"으로 수정 |
| 2-5 | §3.2, §4 | 패싯 목록 `q`, `limit` | `limit` 최대 200, 기본 50, **페이지네이션 없음**. 태그 368개·서클 1,594개·시리즈 1,709개·인물 4,694개 → 전체 나열 불가 | `q` 자동완성(검색) 방식 필수로 명세에 명시. 선택된 항목은 id로 유지 |
| 2-6 | §4 | "DLsite 태그 삭제 허용 여부" | `DELETE`는 source 구분 없이 모든 연결 태그 삭제 가능 | UI에서는 `source='user'` 태그만 삭제 버튼 노출 권장(권한을 UI에서 제한). 2단계 범위 확정 필요 |
| 2-7 | §4 | assets "thumb 미존재 시 대체 가능 자산" | API는 대체하지 않음(404) | "프론트에서 상세 `assets[]`의 thumb이 없으면 cover 사용"으로 수정 |
| 2-8 | §3.6 | 이미지 뷰어 `page_index` 저장 | 파일별 `progress.page_index`로 저장 가능(`PUT /files/{id}/progress`). 작품 단위 마지막 위치 개념은 `continue`(is_completed=0, media_kind 무관)로 조회 | 명세대로 파일별 `progress.page_index` 사용 명시 |
| 2-9 | §6 AC-UI-4 | `cover_url`(thumb) 표시 | 위 2-1과 동일 | AC 문구 함께 수정 |
| 2-10 | §1.1-1 | 태그 NOT "서버 지원 시" | 지원됨 | 확정 문구로 |
| 2-11 | §4 표 | `PATCH /state` | 허용 필드 `status`/`rating`/`memo`/`primary_type`, `rating:null` 해제 지원, 응답은 상세 전체 | 확정값 명시 |

---

## 3. 착수 전 결정·백엔드 변경이 필요한 항목

1. **방식 B 정적 서빙 (현재 미구현)**
   - 현재 서버는 `/` → 404 JSON, API만 서빙. 정적 서빙 + SPA 폴백(`/api/*` 제외, `/api/*` 미존재는 JSON 404 유지), 경로 탈출 방지, `web/dist` 없을 때 동작(API만), 캐시 헤더(`index.html` no-cache, 해시 자산 장기 캐시) 구현 필요.
   - **동기화 절차**: 이 PC에서 수정·테스트 → `web/dist` + 변경된 `src/` 파일을 스토리지 서버로 복사 → 스토리지 서버 OpenCode가 재기동·LAN 검증. 이 PC는 서버를 띄우지 않음(단일 writer). 명세 TBC-P2-5에 이 절차를 명시 요청.
2. **`thumb_url` 추가(권장)** — 목록·continue 응답에 thumb 자산 ID 추가. `src/services/works.js`의 `hydrateWorkItems`·`facets.js`의 `listContinue` 수정 + 테스트.
3. **자막 페어링** — `paired_media_id` 자동 채움(스캐너: 같은 폴더/파일명 유사 자막 매칭) vs UI 수동 선택. 자동 페어링은 1단계 스캔 재실행과 DB 갱신이 필요하므로 2단계에서는 수동 선택 + (가능하면 파일명 기반 프론트 추천) 권장.
4. **DLsite 태그 삭제 UI 노출 여부** — 위 2-6.
5. **T9 잔여 선행 작업** (스토리지 서버): 상시 기동(작업 스케줄러), IP `192.168.0.30` 고정 확인, `decisions.md`/`review-request.md` 기록. 코드 변경 재기동과 겹치므로 먼저 정리 권장.

---

## 4. TBC-P2-1~6 권장안 (사용자 확정 요청 → 확정 시 `decisions.md` 기록)

| TBC | 권장안 | 비고 |
|---|---|---|
| P2-1 접속 방식 | **B** (단일 포트 8787: `/api/*` API + 그 외 `web/dist` SPA). 개발은 Vite 프록시 `VITE_API_PROXY_TARGET=http://192.168.0.30:8787` | CORS 불필요(현재 `OPTIONS` 405). 방식 C는 별도 CORS 명세 필요 |
| P2-2 스택 | **React + TypeScript + Vite**, `web/` 별도 `package.json`. Node 26.15.1(이 PC) | PowerShell에서 `npm` 차단 → `npm.cmd` 사용 |
| P2-3 API 계약 | 본 문서 1절로 확정. 결정 남음: `thumb_url` 추가, 자막 페어링 | — |
| P2-4 R18 블러 | 기본 **ON**, 블러 대상은 `age_rating='r18'`만 (`unknown` 미포함) | unknown까지 블러하면 메타 미수집(not_found 95건 포함) 작품이 과도하게 가려짐 |
| P2-5 배포 경로 | 스토리지 서버 `<프로젝트>\web\dist`. 이 PC 빌드 → `web/dist` + 변경 `src/` 복사 → 스토리지 서버 재기동 | 스토리지 서버 프로젝트 경로는 해당 서버에서 확인 필요 |
| P2-6 브라우저 | 데스크톱 Chrome/Edge + Android Chrome 우선. iOS Safari는 사용 기기 확인 후 | 영상 코덱·백그라운드 오디오 재생 검증 범위 |

---

## 5. 문서·검증 명령 관련 지적 (§7)

- 코드 블록 안 URL이 마크다운 링크 형식(`[http://192.168.0.30:8787](http://192.168.0.30:8787)`)으로 들어가 복사 시 깨짐 → plain URL로 수정.
- `grep -rn` 은 Windows PowerShell 기본 미제공 → `Select-String -Path web\src\* -Pattern "192\.168\.0\.30:8787" -Recurse` 또는 Node 스크립트 사용.
- `curl -i ... --output /dev/null` → Windows는 `curl.exe` 사용, `/dev/null` 대신 `-o NUL` 또는 PowerShell 변수.
- `npm ci` → PowerShell 실행 정책으로 `npm.cmd` 사용(이 PC 기준).
- 검증 스크립트는 스택 확정 후 실제 명령으로 치환.
- (확인 완료 항목) `GET /api/v1/continue` 구현됨, `/subtitle?format=vtt` 동작, `/download` UTF-8 파일명 지원, `206`/`416` 동작.

---

## 6. 부록: 2026-12-29 실행한 대조 명령 요약

- Node `fetch`로 `http://192.168.0.30:8787`에 대해: `/api/v1/stats`, `/api/v1/works?limit=1&sort=release_desc`, `/api/v1/works/{id}`, `/api/v1/continue?limit=2`, `/api/v1/tags?q=耳&limit=3`, `/api/v1/tags`, `/api/v1/works?sort=bogus`(400), `/api/v1/works/999999`(404), `/`(404), `OPTIONS /api/v1/works?limit=1`(405) 호출.
- 결과 요약: 작품 9,521(meta ok 9,426 / not_found 95), 상세 키는 §1.2와 동일, 목록 첫 작품 `RJ01303318`의 `cover_url=/api/v1/assets/15927`은 상세 `assets[]`에서 `cover 504x378`로 확인(thumb은 `15932`), `continue` 200 `{items:[],total:0}`.
