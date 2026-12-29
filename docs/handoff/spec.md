# 혼합 미디어 라이브러리 (DLsite 메타데이터 + 검색·스트리밍 API) 명세서

- **문서 상태:** 초안 (`v1.0-draft`, 구현 전 확정 항목 존재)
- **역할 분담:** 설계·명세·리뷰(문서) / 구현·검증(OpenCode)
- **대상 범위:** 1단계 MVP — SQLite DB 스키마(`db/schema.sql`) 및 검색·스트리밍 REST API(`/api/v1`)
- **비밀값 정책:** 계정 정보, 쿠키, 토큰, API 키 등 비밀값은 본 문서·소스 코드·DB에 기록하거나 요구하지 않음

---

## 0. 구현 전 확정 필요 항목 (가정 금지)

아래 항목은 아직 확정되지 않았으므로, 구현 도구는 임의로 단정하지 말고 사용자 확인 후 구현·실행 환경을 고정한다.

| 번호 | 항목 | 확인 필요한 내용 | 영향 범위 |
|---|---|---|---|
| TBC-1 | 실행 OS / 백엔드 스택·버전 | Windows 로컬 PC 또는 Linux/NAS 여부, 런타임·프레임워크(예: Python FastAPI, Node.js 등) 및 설치 버전 | 서버 구조, 파일 경로 처리, 실행/검증 명령 |
| TBC-2 | 압축 파일 직접 열람 비중 | 이미지/만화/CG가 풀린 폴더 위주인지, `.zip`/`.cbz` 압축 상태 그대로 읽어야 하는 비중이 큰지 | 1단계 범위 조정 (`archive-entries` 포함 여부) |
| TBC-3 | 작품 폴더 명명 규칙 | `루트/RJ01234567/...` 형태인지, `루트/[서클명] 작품명 (RJ01234567)/...` 등 텍스트 혼합 형태인지 | 스캐너 `work_code` 추출·매핑 규칙 |
| TBC-4 | SQLite 버전 및 API 응답 샘플 | 실행 환경의 SQLite 버전(`3.34.0` 이상 확인), 실제 DLsite `product.json` 응답 샘플(음성/이미지/게임/삭제작 등) | FTS5 `trigram` 지원 여부, 수집기 파서 매핑 |

---

## 1. 목적 및 범위

### 1.1 1단계 MVP 포함 범위
1. 음성·이미지·동영상·게임이 섞여 있는 혼합 라이브러리를 표현하는 SQLite DB 스키마(`db/schema.sql`)
2. 작품·태그·서클·인물·시리즈 복합 검색 및 패싯 조회 REST API
3. 캐싱 자산(커버·샘플·썸네일) 서빙, 미디어 파일 HTTP `Range` 스트리밍, 자막 WebVTT 변환 서빙, 원본 다운로드
4. 사용자 상태(상태·별점·메모) 및 파일 단위 진행률(재생 위치·페이지) 저장
5. 비동기 스캔·메타데이터 수집 작업 제어 및 실패 로그 조회 API
6. Path Traversal 차단 및 `open-local` 로컬 전용 제한

### 1.2 1단계 제외 범위 (후속 단계)
- 웹 뷰어 프론트엔드 UI 구현 상세 (별도 명세)
- `.zip` / `.cbz` 압축 파일 내부 직접 스트리밍 (스키마 컬럼만 예약)
- 동영상 실시간 트랜스코딩(FFmpeg)
- 외부망 공개 배포용 계정 인증·권한 체계
- 호스트 PC에서의 게임 `.exe` 직접 실행 기능

---

## 2. 핵심 설계 원칙

1. **이중 분류 구조:** 한 작품 폴더에 메인 콘텐츠와 부속 파일이 섞일 수 있으므로, 작품 대표 유형(`works.primary_type`: `audio`/`image`/`video`/`game`/`other`)과 개별 파일 유형(`media_files.media_kind`: `audio`/`video`/`image`/`subtitle`/`document`/`archive`/`executable`/`other`)을 분리한다.
2. **스토리지 루트 분리:** DB에 절대 경로를 직접 박지 않고 `storage_roots` 기준의 `storage_root_id + rel_path`로 관리한다. 미디어 저장소와 썸네일 캐시 저장소를 별도 루트로 분리할 수 있다.
3. **원본 메타데이터 보존:** `works.raw_meta_json`에 DLsite API 응답 원문을 저장하여, 추후 컬럼 확장 시 재수집 없이 로컬에서 재파싱할 수 있게 한다.
4. **작품 코드 일반화:** `RJ`뿐 아니라 `VJ`, `BJ` 코드도 수용할 수 있도록 `work_code` 컬럼을 사용한다.
5. **압축 엔트리 확장 대비:** `media_files.archive_entry_path`는 `NOT NULL DEFAULT ''`로 설계한다. (SQLite `UNIQUE` 제약에서 `NULL`이 서로 다른 값으로 취급되는 문제를 방지)
6. **FTS5 동기화 원칙:** 다중 테이블 트리거 대신, 작품 생성·수정·태그·인물·메모 변경 시 앱 트랜잭션 안에서 `work_id` 단위로 `DELETE` 후 재`INSERT`(`rebuild_fts_for_work(work_id)`)한다.
7. **한글·일본어 검색 분기:** `works_fts`는 `trigram` 토크나이저를 사용하므로 3글자 이상 부분 일치에서 동작한다. 검색어 `q`가 2글자 이하일 때는 `LIKE` 기반 조회로 자동 분기하고, `LIKE` 와일드카드(`%`, `_`, `\`)는 이스케이프 처리한다.

---

## 3. SQLite DB 스키마

- **파일 경로:** `db/schema.sql`
- **요구 SQLite 버전:** `3.34.0` 이상 (`fts5` `trigram` 토크나이저 지원 필요)
- **테이블 수:** 사용자 테이블 총 **16개** (일반 테이블 15개 + 가상 테이블 `works_fts` 1개; SQLite 내부 `sqlite_sequence`, `works_fts_*` 그림자 테이블 제외)
- **연결 시 필수 설정:** `PRAGMA journal_mode = WAL;`은 DB 파일에 영속되지만, `PRAGMA foreign_keys = ON;` 및 `PRAGMA busy_timeout = 5000;`은 애플리케이션이 **DB 연결을 열 때마다** 설정해야 한다.

```sql
-- db/schema.sql
-- 혼합 미디어 라이브러리(음성/이미지/동영상/게임) SQLite 스키마 v1
-- 연결할 때마다 애플리케이션에서 PRAGMA foreign_keys = ON, busy_timeout 설정 필요

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS schema_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', '1');

-- 1. 저장소 루트 (미디어 폴더와 썸네일 캐시 폴더를 분리 가능)
CREATE TABLE IF NOT EXISTS storage_roots (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,
    base_path  TEXT NOT NULL UNIQUE,
    is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- 2. 서클(제작사) 및 시리즈
CREATE TABLE IF NOT EXISTS circles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT NOT NULL DEFAULT 'dlsite' CHECK (source IN ('dlsite', 'user')),
    external_id TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL,
    UNIQUE (source, name)
);

CREATE INDEX IF NOT EXISTS idx_circles_external_id ON circles (source, external_id);

CREATE TABLE IF NOT EXISTS series (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT NOT NULL DEFAULT 'dlsite' CHECK (source IN ('dlsite', 'user')),
    external_id TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL,
    UNIQUE (source, name)
);

CREATE INDEX IF NOT EXISTS idx_series_external_id ON series (source, external_id);

-- 3. 작품(RJ/VJ/BJ) 마스터 테이블
CREATE TABLE IF NOT EXISTS works (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    work_code             TEXT NOT NULL UNIQUE,
    source                TEXT NOT NULL DEFAULT 'dlsite' CHECK (source IN ('dlsite', 'user')),
    storage_root_id       INTEGER NOT NULL REFERENCES storage_roots(id) ON DELETE RESTRICT,
    rel_path              TEXT NOT NULL,
    title                 TEXT NOT NULL,
    title_kana            TEXT,
    circle_id             INTEGER REFERENCES circles(id) ON DELETE SET NULL,
    series_id             INTEGER REFERENCES series(id) ON DELETE SET NULL,
    primary_type          TEXT NOT NULL DEFAULT 'other'
                          CHECK (primary_type IN ('audio', 'image', 'video', 'game', 'other')),
    primary_type_override INTEGER NOT NULL DEFAULT 0 CHECK (primary_type_override IN (0, 1)),
    dlsite_work_type      TEXT,
    age_rating            TEXT NOT NULL DEFAULT 'unknown'
                          CHECK (age_rating IN ('all', 'r15', 'r18', 'unknown')),
    release_date          TEXT,
    summary               TEXT,
    meta_status           TEXT NOT NULL DEFAULT 'pending'
                          CHECK (meta_status IN ('pending', 'ok', 'not_found', 'deleted', 'error')),
    raw_meta_json         TEXT,
    is_missing            INTEGER NOT NULL DEFAULT 0 CHECK (is_missing IN (0, 1)),
    added_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (storage_root_id, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_works_primary_type_release
    ON works (primary_type, release_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_works_circle_id ON works (circle_id);
CREATE INDEX IF NOT EXISTS idx_works_series_id ON works (series_id);
CREATE INDEX IF NOT EXISTS idx_works_meta_status ON works (meta_status);
CREATE INDEX IF NOT EXISTS idx_works_added_at ON works (added_at DESC);

-- 4. 태그 (DLsite 공식 태그 vs 사용자 커스텀 태그 구분)
CREATE TABLE IF NOT EXISTS tags (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT NOT NULL DEFAULT 'dlsite' CHECK (source IN ('dlsite', 'user')),
    external_id TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT 'genre',
    UNIQUE (source, name)
);

CREATE TABLE IF NOT EXISTS work_tags (
    work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (work_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_work_tags_tag_work ON work_tags (tag_id, work_id);

-- 5. 인물(성우/일러스트레이터/시나리오/음악/제작자)
CREATE TABLE IF NOT EXISTS people (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS work_people (
    work_id   INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    role      TEXT NOT NULL CHECK (role IN ('voice', 'illustrator', 'scenario', 'creator', 'music', 'other')),
    PRIMARY KEY (work_id, person_id, role)
);

CREATE INDEX IF NOT EXISTS idx_work_people_person_role
    ON work_people (person_id, role, work_id);

-- 6. 캐싱된 시각 자산 (커버, 샘플 이미지, 축소 썸네일)
CREATE TABLE IF NOT EXISTS work_assets (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    work_id         INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    asset_kind      TEXT NOT NULL CHECK (asset_kind IN ('cover', 'sample', 'thumb')),
    storage_root_id INTEGER NOT NULL REFERENCES storage_roots(id) ON DELETE RESTRICT,
    rel_path        TEXT NOT NULL,
    mime_type       TEXT,
    width           INTEGER,
    height          INTEGER,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    source_url      TEXT,
    UNIQUE (storage_root_id, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_work_assets_work_kind
    ON work_assets (work_id, asset_kind, sort_order);

-- 7. 실제 미디어 파일 목록 (혼합 포맷 + 압축 내부 엔트리 확장 대비)
-- SQLite UNIQUE 제약에서 NULL은 서로 다른 값으로 취급되므로 archive_entry_path는 '' 기본값 사용
CREATE TABLE IF NOT EXISTS media_files (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    work_id            INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    storage_root_id    INTEGER NOT NULL REFERENCES storage_roots(id) ON DELETE RESTRICT,
    rel_path           TEXT NOT NULL,
    archive_entry_path TEXT NOT NULL DEFAULT '',
    file_name          TEXT NOT NULL,
    ext                TEXT NOT NULL,
    media_kind         TEXT NOT NULL
                       CHECK (media_kind IN ('audio', 'video', 'image', 'subtitle', 'document', 'archive', 'executable', 'other')),
    mime_type          TEXT,
    size_bytes         INTEGER NOT NULL CHECK (size_bytes >= 0),
    mtime_epoch        INTEGER,
    duration_sec       REAL,
    width              INTEGER,
    height             INTEGER,
    disc_no            INTEGER NOT NULL DEFAULT 0,
    sort_order         INTEGER NOT NULL DEFAULT 0,
    paired_media_id    INTEGER REFERENCES media_files(id) ON DELETE SET NULL,
    lang               TEXT,
    is_hidden          INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
    is_missing         INTEGER NOT NULL DEFAULT 0 CHECK (is_missing IN (0, 1)),
    UNIQUE (storage_root_id, rel_path, archive_entry_path)
);

CREATE INDEX IF NOT EXISTS idx_media_files_work_kind_sort
    ON media_files (work_id, media_kind, disc_no, sort_order, file_name);
CREATE INDEX IF NOT EXISTS idx_media_files_paired ON media_files (paired_media_id);

-- 8. 사용자 상태 (별점, 상태, 메모, 재생 수)
CREATE TABLE IF NOT EXISTS work_user_state (
    work_id        INTEGER PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
    status         TEXT NOT NULL DEFAULT 'unseen'
                   CHECK (status IN ('unseen', 'in_progress', 'done', 'favorite')),
    rating         INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
    memo           TEXT,
    play_count     INTEGER NOT NULL DEFAULT 0 CHECK (play_count >= 0),
    last_opened_at TEXT,
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_work_user_state_status
    ON work_user_state (status, last_opened_at DESC);

-- 9. 파일 단위 진행률 (오디오/영상 재생 초, 이미지/만화/PDF 페이지 위치)
CREATE TABLE IF NOT EXISTS media_progress (
    media_file_id INTEGER PRIMARY KEY REFERENCES media_files(id) ON DELETE CASCADE,
    position_sec  REAL NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
    page_index    INTEGER NOT NULL DEFAULT 0 CHECK (page_index >= 0),
    page_total    INTEGER,
    is_completed  INTEGER NOT NULL DEFAULT 0 CHECK (is_completed IN (0, 1)),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_media_progress_recent
    ON media_progress (is_completed, updated_at DESC);

-- 10. 스캔/수집 작업 이력 및 실패 로그
CREATE TABLE IF NOT EXISTS scan_jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type        TEXT NOT NULL CHECK (job_type IN ('scan', 'fetch_meta', 'build_thumbs', 'rebuild_fts')),
    status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    total_count     INTEGER NOT NULL DEFAULT 0,
    processed_count INTEGER NOT NULL DEFAULT 0,
    error_count     INTEGER NOT NULL DEFAULT 0,
    started_at      TEXT,
    finished_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS fetch_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER REFERENCES scan_jobs(id) ON DELETE SET NULL,
    work_id     INTEGER REFERENCES works(id) ON DELETE SET NULL,
    work_code   TEXT NOT NULL,
    stage       TEXT NOT NULL CHECK (stage IN ('scan', 'dlsite_fetch', 'asset_download', 'probe')),
    status      TEXT NOT NULL CHECK (status IN ('ok', 'not_found', 'deleted', 'rate_limited', 'error')),
    http_status INTEGER,
    message     TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_fetch_logs_code_created
    ON fetch_logs (work_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fetch_logs_status
    ON fetch_logs (status, created_at DESC);

-- 11. 전체 검색용 FTS5 테이블 (한글·일본어 부분 일치를 위해 trigram 토크나이저 사용)
-- 동기화는 다중 테이블 트리거 대신 앱 트랜잭션에서 work_id 기준으로 DELETE 후 INSERT 권장
CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5(
    work_id UNINDEXED,
    work_code,
    title,
    circle_name,
    series_name,
    tags_text,
    people_text,
    memo,
    tokenize = 'trigram'
);
```

---

## 4. 검색·스트리밍 REST API 명세 (`/api/v1`)

### 4.1 공통 응답 및 에러 포맷

에러 응답은 아래 JSON 구조를 따른다.

```json
{
  "error": {
    "code": "RANGE_NOT_SATISFIABLE",
    "message": "요청한 Range 범위가 파일 크기를 벗어났습니다.",
    "details": {}
  }
}
```

| HTTP 상태 | 에러 코드 | 발생 조건 |
|---|---|---|
| `400` | `VALIDATION_ERROR` | 허용되지 않은 `sort`, 범위 밖 `limit`, 잘못된 파라미터 형식 등 |
| `403` | `PATH_OUTSIDE_ROOT` | 조합·정규화한 실제 파일 경로가 `storage_roots.base_path` 하위를 벗어남 |
| `403` | `FORBIDDEN_REMOTE_ACTION` | loopback 외 IP에서 `/open-local` 호출 |
| `404` | `NOT_FOUND` | 대상 `work_id`, `work_code`, `file_id`, `asset_id`, `job_id` 없음 또는 디스크 실파일 누락 |
| `409` | `CONFLICT` | 동일 유형의 스캔/수집 작업이 이미 실행 중인 경우 등 |
| `416` | `RANGE_NOT_SATISFIABLE` | 요청 `Range` 헤더가 파일 크기를 벗어남 (`Content-Range: bytes */{size}` 포함) |
| `500` | `INTERNAL_ERROR` | 처리되지 않은 서버 내부 오류 (내부 스택 트레이스·절대 경로 외부 노출 금지) |

### 4.2 작품 검색·조회·편집

| 메서드 | 경로 | 역할 및 주요 파라미터 |
|---|---|---|
| `GET` | `/api/v1/works` | 그리드 목록 및 복합 검색 (`q`, `type`, `tags_all`, `tags_any`, `tags_not`, `circle_id`, `person_id`, `role`, `series_id`, `status`, `min_rating`, `age_rating`, `sort`, `page`, `limit`) |
| `GET` | `/api/v1/works/{work_id}` | 작품 상세 (태그, 인물, 캐시 자산, `media_kind`별 파일 목록, 사용자 상태·진행률) |
| `GET` | `/api/v1/works/by-code/{work_code}` | `RJ01234567` 등 코드로 직접 상세 조회 |
| `PATCH` | `/api/v1/works/{work_id}/state` | `status`, `rating`, `memo`, `primary_type` 수동 오버라이드 수정 (`primary_type_override = 1` 반영) |
| `POST` | `/api/v1/works/{work_id}/tags` | 사용자 커스텀 태그 연결 (`{ "name": "잠자기전" }`, 없으면 `source='user'`로 생성) |
| `DELETE` | `/api/v1/works/{work_id}/tags/{tag_id}` | 태그 연결 해제 |

- `sort` 허용 값: `added_desc`, `release_desc`, `rating_desc`, `last_opened_desc`, `title_asc`, `random`
- `limit`: 기본값 `40`, 최솟값 `1`, 최댓값 `100`
- `page`: 기본값 `1`
- `q` 검색 처리:
  - 길이 3글자 이상: `works_fts MATCH` 사용 (FTS5 예약어·따옴표·특수문자는 안전한 리터럴 쿼리로 이스케이프)
  - 길이 1~2글자: `title`, `work_code`, 서클/시리즈/태그/인물/메모 대상 `LIKE '%키워드%'` 자동 분기
- 다중 태그 필터 SQL 기준 (조인 중복 행 방지):

```sql
-- 예시: tags_all = (1, 5), tags_any = (10, 12), tags_not = (99)
SELECT w.id, w.work_code, w.title, w.primary_type, w.release_date
FROM works w
WHERE w.is_missing = 0
  AND (
    SELECT COUNT(DISTINCT wt.tag_id)
    FROM work_tags wt
    WHERE wt.work_id = w.id AND wt.tag_id IN (1, 5)
  ) = 2
  AND EXISTS (
    SELECT 1 FROM work_tags wt
    WHERE wt.work_id = w.id AND wt.tag_id IN (10, 12)
  )
  AND NOT EXISTS (
    SELECT 1 FROM work_tags wt
    WHERE wt.work_id = w.id AND wt.tag_id IN (99)
  )
ORDER BY w.release_date DESC, w.id DESC
LIMIT 40 OFFSET 0;
```

- `GET /api/v1/works` 응답 예시:

```json
{
  "items": [
    {
      "id": 101,
      "work_code": "RJ01000001",
      "title": "예시 작품명",
      "primary_type": "audio",
      "circle": { "id": 3, "name": "예시 서클" },
      "release_date": "2026-10-01",
      "cover_url": "/api/v1/assets/401",
      "media_counts": { "audio": 8, "image": 4, "subtitle": 8 },
      "tags": [{ "id": 1, "name": "바이노럴", "source": "dlsite" }],
      "user_state": { "status": "in_progress", "rating": 5 }
    }
  ],
  "page": 1,
  "limit": 40,
  "total": 312
}
```

### 4.3 패싯(필터 목록) · 통계 · 이어보기

| 메서드 | 경로 | 역할 |
|---|---|---|
| `GET` | `/api/v1/tags` | 태그 목록 및 작품 수 (`q`, `source`, `sort=count_desc`, `limit`) |
| `GET` | `/api/v1/circles` | 서클 목록 및 자동완성 (`q`, `limit`) |
| `GET` | `/api/v1/people` | 성우/일러스트/제작자 목록 (`q`, `role`, `limit`) |
| `GET` | `/api/v1/series` | 시리즈 목록 (`q`, `limit`) |
| `GET` | `/api/v1/stats` | 타입별 작품 수, 메타 미수집·실패 건수, 마지막 스캔 시각 |
| `GET` | `/api/v1/continue` | 이어보기/이어듣기 목록 (`is_completed = 0` 최근 기록 순) |

### 4.4 자산 · 스트리밍 · 진행률

| 메서드 | 경로 | 핵심 동작 및 헤더 |
|---|---|---|
| `GET` | `/api/v1/assets/{asset_id}` | 커버·샘플·썸네일 서빙 (`ETag`, `Cache-Control: public, max-age=86400`) |
| `GET` | `/api/v1/files/{file_id}/stream` | HTTP `Range` 지원 (`Accept-Ranges: bytes`, 정상 부분 요청 시 `206 Partial Content`, `Content-Range`, `Content-Length`, 범위 초과 시 `416`) |
| `GET` | `/api/v1/files/{file_id}/subtitle?format=vtt` | `.srt`/`.ass` 등을 인코딩 자동 감지 후 UTF-8 WebVTT(`text/vtt; charset=utf-8`)로 변환 서빙 |
| `GET` | `/api/v1/files/{file_id}/download` | 원본 파일 다운로드 (`Content-Disposition: attachment; filename*=UTF-8''...`) |
| `GET` | `/api/v1/works/{work_id}/archive-entries?file_id=` | (2단계 확장 — TBC-2 확인 후 포함 여부 결정) `.zip`/`.cbz` 내부 엔트리 목록 조회 |
| `PUT` | `/api/v1/files/{file_id}/progress` | `{ position_sec, page_index, page_total, is_completed }` 업서트 저장 |

### 4.5 스캔 · 메타 수집 · 로컬 연동(관리)

| 메서드 | 경로 | 역할 |
|---|---|---|
| `POST` | `/api/v1/admin/scan` | 폴더 스캔 + DLsite 메타 수집 비동기 작업 시작 (`202 Accepted`, `{ "job_id": 12 }`) |
| `GET` | `/api/v1/admin/jobs/{job_id}` | 진행률(`processed_count`/`total_count`), 상태, 오류 건수 조회 |
| `GET` | `/api/v1/admin/fetch-logs` | 실패·삭제·차단 이력 조회 (`status=error,not_found,deleted,rate_limited`) |
| `POST` | `/api/v1/works/{work_id}/refetch` | 특정 작품만 DLsite 메타데이터 단건 재수집 |
| `POST` | `/api/v1/works/{work_id}/open-local` | 호스트 PC 탐색기로 작품 폴더 열기 (실제 소켓 피어 IP가 loopback인 경우만 허용) |

### 4.6 혼합 콘텐츠 타입별 처리 기준

| 유형 | 웹 뷰어/API 처리 방식 | 구현 시 주의 포인트 |
|---|---|---|
| `audio` | `Range` 스트리밍 + 커버 자산 + 자막 `<track>` | `disc_no`·`sort_order` 기준 정렬(자연어 숫자 정렬 `2` -> `10`), `paired_media_id`로 자막 매핑 |
| `video` | `Range` 스트리밍 + 자막 `<track>` | 브라우저 비호환 코덱/컨테이너(MKV/AVI/HEVC 등)는 다운로드 링크 제공으로 폴백 |
| `image` | 썸네일 그리드 + 페이지 넘김 뷰어 | 자연어 숫자 정렬 필수, `media_progress.page_index` 저장 |
| `game` | 메타·스크린샷·문서 열람 + 다운로드/로컬 폴더 열기 | 웹에서 `.exe` 직접 실행 불가. 원격에서는 다운로드·문서 열람만 노출 |

---

## 5. 보안 및 운영 규칙

1. **Path Traversal 차단 (필수):** 클라이언트가 전달하는 파일 경로 문자열을 API 인자로 받지 않는다. 반드시 `file_id` / `asset_id`만 수신하고, 서버가 DB의 `storage_roots.base_path`와 `rel_path`를 조합해 실제 경로(`realpath`)를 해석한 뒤 `base_path` 하위인지 검증한다. 벗어나면 `403 PATH_OUTSIDE_ROOT`를 반환한다.
2. **`open-local` 접근 제한 (필수):** 소켓 피어 주소가 loopback(`127.0.0.1`, `::1`)인 요청만 허용하고(프록시 전달 헤더 신뢰 금지), 그 외에는 `403 FORBIDDEN_REMOTE_ACTION`을 반환한다. 기본 동작은 파일 탐색기로 **폴더만 열기**로 제한한다.
3. **DLsite 요청 매너 및 장애 기록:** 비공식 내부 엔드포인트 호출 시 요청 간 1~2초 내외 딜레이를 두고, 실패·삭제·차단(`not_found`, `deleted`, `rate_limited`, `error`) 결과는 `fetch_logs`에 기록한다.
4. **자막 인코딩 처리:** `.srt`/`.ass` 등 자막 파일은 UTF-8 외에도 Shift_JIS, CP949 등이 섞일 수 있으므로, `/subtitle` 변환 시 인코딩을 감지하여 UTF-8 WebVTT로 내려준다.
5. **비밀값 미기록:** DB, 로그(`fetch_logs`), 설정 파일 예시에 비밀번호·인증 쿠키·토큰을 하드코딩하거나 출력하지 않는다.

---

## 6. 완료 조건 (Acceptance Criteria)

### 6.1 DB 계층
- [ ] `AC-DB-1`: 빈 DB에 `db/schema.sql` 적용 시 에러 없이 완료되며, 2회 연속 실행해도 멱등하게 성공한다.
- [ ] `AC-DB-2`: `sqlite_version()`이 `3.34.0` 이상이고 `PRAGMA journal_mode;` 결과가 `wal`이다.
- [ ] `AC-DB-3`: 내부·그림자 테이블을 제외한 사용자 테이블 수가 정확히 `16`개다.
- [ ] `AC-DB-4`: `PRAGMA foreign_keys = ON;` 상태에서 존재하지 않는 `storage_root_id` INSERT가 외래키 제약 오류로 거부된다.
- [ ] `AC-DB-5`: `works_fts`에 한글 3글자 이상 키워드(`'바이노'`)로 `MATCH` 조회 시 해당 `work_id`가 반환된다.

### 6.2 API · 스트리밍 · 보안 계층
- [ ] `AC-API-1`: `GET /api/v1/works`에서 `tags_all` + `tags_any` + `tags_not` 조합 검색 시 중복 행 없이 조건에 맞는 작품과 정확한 `total`이 반환된다.
- [ ] `AC-API-2`: `q`가 3글자 이상일 때 FTS5 검색, 1~2글자일 때 `LIKE` 폴백 검색이 모두 정상 동작한다.
- [ ] `AC-API-3`: `PATCH /api/v1/works/{work_id}/state`, `POST /api/v1/works/{work_id}/tags`, `DELETE /api/v1/works/{work_id}/tags/{tag_id}` 반영 후 `works_fts`가 즉시 동기화된다.
- [ ] `AC-API-4`: `GET /api/v1/files/{file_id}/stream`에 `Range: bytes=0-1023` 요청 시 `206`, `Accept-Ranges: bytes`, `Content-Range`, `Content-Length: 1024`가 반환된다.
- [ ] `AC-API-5`: 파일 크기를 초과하는 `Range` 요청 시 `416`과 `RANGE_NOT_SATISFIABLE` 에러 JSON이 반환된다.
- [ ] `AC-API-6`: `GET /api/v1/files/{file_id}/subtitle?format=vtt`가 `Content-Type: text/vtt; charset=utf-8` 및 `WEBVTT` 헤더로 시작하는 응답을 반환한다.
- [ ] `AC-API-7`: `PUT /api/v1/files/{file_id}/progress` 저장 후 재조회 시 값이 유지되고 `GET /api/v1/continue`에 반영된다.
- [ ] `AC-API-8`: `base_path` 외부를 가리키는 `rel_path` 레코드(테스트용 심볼릭 링크 또는 `../` 경로)를 조회하면 `403 PATH_OUTSIDE_ROOT`로 차단되고, 비-loopback 요청의 `open-local`은 `403 FORBIDDEN_REMOTE_ACTION`으로 차단된다.

---

## 7. 검증 명령 (`실행 필요`)

> 아래 모든 명령은 작성 시점에 **실행하지 않았으므로 `실행 필요` 상태**다. 명령은 Bash / Git Bash / WSL 기준이며, Windows PowerShell 환경 확정 시 문법(`curl.exe` 등)을 조정한다.

### 7.1 DB 스키마 및 FTS5 검증 (`실행 필요`)

(`sqlite3` CLI 미설치 환경이라면 동일한 SQL을 Python 표준 `sqlite3` 모듈 등으로 실행)

```bash
# [실행 필요] 1) 테스트 DB 생성 및 스키마 적용 (2회 반복으로 멱등성 확인)
rm -f test_library.db test_library.db-wal test_library.db-shm
sqlite3 test_library.db < db/schema.sql
sqlite3 test_library.db < db/schema.sql

# [실행 필요] 2) SQLite 버전(>=3.34.0), WAL 모드, 사용자 테이블 수(=16) 및 목록 확인
sqlite3 test_library.db "SELECT sqlite_version();"
sqlite3 test_library.db "PRAGMA journal_mode;"
sqlite3 test_library.db "
SELECT COUNT(*) FROM sqlite_master
WHERE type = 'table'
  AND name NOT LIKE 'sqlite_%'
  AND name NOT LIKE 'works_fts_%';
"
sqlite3 test_library.db "
SELECT name FROM sqlite_master
WHERE type = 'table'
  AND name NOT LIKE 'sqlite_%'
  AND name NOT LIKE 'works_fts_%'
ORDER BY name;
"

# [실행 필요] 3) 외래키 차단(음성 테스트) — 'FOREIGN KEY constraint failed' 출력 기대
sqlite3 test_library.db "
PRAGMA foreign_keys = ON;
INSERT INTO works(work_code, storage_root_id, rel_path, title)
  VALUES ('RJ99999999', 999, 'RJ99999999', 'FK 실패 검증');
" || echo "예상대로 FK 제약으로 거부됨"

# [실행 필요] 4) 샘플 데이터 적재 및 FTS5 trigram 검색 확인 — '1|테스트 음성 작품' 출력 기대
sqlite3 test_library.db "
PRAGMA foreign_keys = ON;
INSERT INTO storage_roots(name, base_path) VALUES ('main', 'D:/DLsite');
INSERT INTO works(work_code, storage_root_id, rel_path, title, primary_type)
  VALUES ('RJ01000001', 1, 'RJ01000001', '테스트 음성 작품', 'audio');
INSERT INTO tags(source, name) VALUES ('dlsite', '바이노럴'), ('user', '즐겨찾기');
INSERT INTO work_tags(work_id, tag_id) VALUES (1, 1), (1, 2);
INSERT INTO works_fts(work_id, work_code, title, circle_name, series_name, tags_text, people_text, memo)
  VALUES (1, 'RJ01000001', '테스트 음성 작품', '', '', '바이노럴 즐겨찾기', '', '');
SELECT work_id, title FROM works_fts WHERE works_fts MATCH '바이노';
"

# [실행 필요] 5) 테스트 DB 정리
rm -f test_library.db test_library.db-wal test_library.db-shm
```

### 7.2 API · 스트리밍 · 보안 검증 (`실행 필요` — TBC-1 확정 및 서버 기동 후 수행)

```bash
# [실행 필요] 실제 서버 주소와 시드 데이터 ID로 치환 후 실행
BASE_URL="[http://127.0.0.1](http://127.0.0.1):<PORT>"
WORK_ID="<TEST_WORK_ID>"
MEDIA_FILE_ID="<TEST_AUDIO_OR_VIDEO_FILE_ID>"
SUBTITLE_FILE_ID="<TEST_SUBTITLE_FILE_ID>"
OVERSIZE_BYTE="999999999999"

# 1) 통계 및 기본 목록 조회 (200 기대)
curl -i "$BASE_URL/api/v1/stats"
curl -i "$BASE_URL/api/v1/works?page=1&limit=10"

# 2) 다중 태그 필터 및 2글자/3글자 검색 (200 기대)
curl -sS "$BASE_URL/api/v1/works?tags_all=1,2&tags_not=99"
curl -sS --get "$BASE_URL/api/v1/works" --data-urlencode "q=바이노"
curl -sS --get "$BASE_URL/api/v1/works" --data-urlencode "q=음성"

# 3) HTTP Range 정상(206) 및 범위 초과(416) 확인
curl -i -H "Range: bytes=0-1023" "$BASE_URL/api/v1/files/$MEDIA_FILE_ID/stream" --output /dev/null
curl -i -H "Range: bytes=$OVERSIZE_BYTE-" "$BASE_URL/api/v1/files/$MEDIA_FILE_ID/stream"

# 4) WebVTT 자막 변환 응답 헤더 및 첫 줄 확인 (200, text/vtt; charset=utf-8, WEBVTT 기대)
curl -i "$BASE_URL/api/v1/files/$SUBTITLE_FILE_ID/subtitle?format=vtt" | head -n 15

# 5) 진행률 저장 및 이어보기 확인 (200 기대)
curl -i -X PUT -H "Content-Type: application/json" \
  -d '{"position_sec":12.5,"page_index":0,"page_total":null,"is_completed":false}' \
  "$BASE_URL/api/v1/files/$MEDIA_FILE_ID/progress"
curl -sS "$BASE_URL/api/v1/continue"

# 6) Path Traversal 차단(403 PATH_OUTSIDE_ROOT 기대 — 테스트 DB에 '../' rel_path 레코드 준비 후 실행)
curl -i "$BASE_URL/api/v1/files/<TRAVERSAL_TEST_FILE_ID>/stream"
```

---

## 8. 제안 (범위 외 참고)

- **제안 1 (1단계 경량화):** `.zip`/`.cbz` 내부 직접 읽기 및 FFmpeg 실시간 트랜스코딩은 난이도가 높으므로 1단계는 실파일 스트리밍 + 비호환 포맷 다운로드로 끊고, 2단계에서 확장하는 구성을 권장한다.
- **제안 2 (외부 접속):** 모바일 등 외부 접속이 필요해질 경우 서버를 인터넷에 직접 열기보다 Tailscale 같은 사설망으로 묶는 편이 보안·구현 부담 면에서 유리하다.
- **제안 3 (수집기 착수 전 확인):** DLsite 비공식 `product.json` 응답은 작품 유형·시점에 따라 필드가 달라질 수 있으므로, 실제 수집기 구현 전에 대표 유형 2~3건(및 삭제작)의 응답 샘플을 먼저 확인해 파서 매핑 규칙을 확정한다.
- **제안 4 (마이그레이션):** 스키마 v2 변경 시 `schema_meta.schema_version` 값을 올리고 별도 마이그레이션 스크립트로 관리한다.