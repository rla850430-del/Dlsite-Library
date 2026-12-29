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
    status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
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

-- 12. 한국어 번역 표시명 (원문은 기존 테이블에 그대로 두고 번역만 별도 저장)
--     source_* 는 번역 시점의 원문으로, 원문 변경 감지(--include-changed)에 사용한다.
-- 번역 테이블은 lang(ko/zh/ja/en)별로 행을 따로 저장한다. 컬럼명 *_ko 는 이전 호환용 이름이며
-- 실제로는 해당 행의 lang 언어로 된 번역 값을 담는다. lang 기본값은 'ko'.
CREATE TABLE IF NOT EXISTS work_title_translations (
    work_id      INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    lang         TEXT NOT NULL DEFAULT 'ko',
    title_ko     TEXT NOT NULL,
    source_title TEXT NOT NULL DEFAULT '',
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (work_id, lang)
);

CREATE TABLE IF NOT EXISTS tag_translations (
    tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    lang        TEXT NOT NULL DEFAULT 'ko',
    name_ko     TEXT NOT NULL,
    source_name TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (tag_id, lang)
);

CREATE TABLE IF NOT EXISTS series_translations (
    series_id   INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
    lang        TEXT NOT NULL DEFAULT 'ko',
    name_ko     TEXT NOT NULL,
    source_name TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (series_id, lang)
);

-- 13. 파일명 표시 번역 (원본 media_files.file_name 은 그대로 두고 lang 별 표시용 이름만 저장)
--     source_file_name 은 번역 시점의 원본 파일명으로, 파일명 변경 감지에 사용한다.
CREATE TABLE IF NOT EXISTS media_file_translations (
    media_file_id    INTEGER NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    lang             TEXT NOT NULL DEFAULT 'ko',
    file_name_ko     TEXT NOT NULL,
    source_file_name TEXT NOT NULL DEFAULT '',
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (media_file_id, lang)
);
