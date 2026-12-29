import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  AGE_LABELS,
  AGE_RATINGS,
  apiRequest,
  PRIMARY_TYPES,
  qs,
  SORT_KEYS,
  SORT_LABELS,
  TYPE_LABELS,
  type CircleFacet,
  type ContinueItem,
  type SortKey,
  type TagFacet,
  type WorkListResponse,
} from '../api';
import { useAsync } from '../hooks';
import { displayFileName, displayTitle, isBlurred, tagNameCacheLoad, tagNameCacheSave, useSettings } from '../settings';
import { CirclePicker, TagMultiPicker, type SelectedTag } from '../components/FacetPickers';
import { WorkCard } from '../components/WorkCard';
import { EmptyBox, ErrorBox, Loading, Placeholder } from '../components/ui';

const LIMIT = 40;

function parseIdList(raw: string | null): SelectedTag[] {
  if (!raw) return [];
  const cache = tagNameCacheLoad();
  const out: SelectedTag[] = [];
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n > 0 && !out.some((t) => t.id === n)) {
      out.push({ id: n, name: cache[String(n)] || `태그 #${n}` });
    }
  }
  return out;
}

function idsToParam(tags: SelectedTag[]): string {
  return tags.map((t) => t.id).join(',');
}

export function ListPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  // URL 쿼리스트링이 필터의 단일 진실 원천
  const qParam = searchParams.get('q') || '';
  const tagsAll = useMemo(() => parseIdList(searchParams.get('tags_all')), [searchParams]);
  const tagsAny = useMemo(() => parseIdList(searchParams.get('tags_any')), [searchParams]);
  const tagsNot = useMemo(() => parseIdList(searchParams.get('tags_not')), [searchParams]);
  const circleId = Number(searchParams.get('circle_id')) || null;
  const personId = Number(searchParams.get('person_id')) || null;
  const roleParam = searchParams.get('role') || '';
  const type = searchParams.get('type') || '';
  const ageRating = searchParams.get('age_rating') || '';
  const sort = (searchParams.get('sort') || 'added_desc') as SortKey;
  const page = Math.max(1, Number(searchParams.get('page')) || 1);

  const location = useLocation();
  const settings = useSettings();
  const [qInput, setQInput] = useState(qParam);
  // 태그·서클 필터 편집 영역 펼침 상태(적용된 규칙은 검색칸 아래 요약 칩으로 항상 표시)
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 마지막으로 입력값에서 URL 로 반영한 q. 입력 중에 URL 동기화가 입력값을 덮어쓰지 않게 한다.
  const lastPushedQRef = useRef(qParam);
  // URL 에 ID 만 있는 경우(상세에서 태그 클릭, 새로고침, 다른 브라우저) 서버에서 이름을 조회해 `태그 #20` 대신 실제 명칭을 표시한다.
  const [tagNames, setTagNames] = useState<Record<string, string>>({});
  const [circleNames, setCircleNames] = useState<Record<string, string>>({});
  const [personNames, setPersonNames] = useState<Record<string, string>>({});
  const attemptedTagIdsRef = useRef<Set<number>>(new Set());
  const locationCircleName = (location.state as { circleName?: string } | null)?.circleName ?? null;

  const updateParams = useCallback(
    (patch: Record<string, string | null>, resetPage = true) => {
      // replace 대신 push: 필터 변경 이력을 남겨 브라우저 뒤로가기/앞으로가기로 이전 조건을 복원한다.
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === '') next.delete(k);
          else next.set(k, v);
        }
        if (resetPage && !('page' in patch)) next.delete('page');
        return next;
      });
    },
    [setSearchParams],
  );

  const tagIdsKey = useMemo(() => {
    const ids = [...new Set([...tagsAll, ...tagsAny, ...tagsNot].map((t) => t.id))];
    ids.sort((a, b) => a - b);
    return ids.join(',');
  }, [tagsAll, tagsAny, tagsNot]);

  // 태그 이름 조회: 선택된 ID 는 로컬 캐시 값 대신 서버 명칭(/api/v1/tags?ids=...)을 한 번만 요청해 우선 사용(캐시가 오래됐을 수 있음)
  useEffect(() => {
    const ids = tagIdsKey ? tagIdsKey.split(',').map(Number) : [];
    if (ids.length === 0) return undefined;
    const need = ids.filter((id) => !attemptedTagIdsRef.current.has(id));
    if (need.length === 0) return undefined;
    for (const id of need) attemptedTagIdsRef.current.add(id);
    let cancelled = false;
    (async () => {
      const found: Record<string, string> = {};
      for (let i = 0; i < need.length; i += 100) {
        const chunk = need.slice(i, i + 100);
        try {
          const res = await apiRequest<{ items: TagFacet[] }>(`/api/v1/tags${qs({ ids: chunk.join(','), limit: chunk.length })}`);
          for (const t of res.items) found[String(t.id)] = t.name_ko || t.name;
        } catch {
          // 이름 조회 실패 시 ID 표시 유지
        }
      }
      if (cancelled || Object.keys(found).length === 0) return;
      tagNameCacheSave({ ...tagNameCacheLoad(), ...found });
      setTagNames((prev) => ({ ...prev, ...found }));
    })();
    return () => {
      cancelled = true;
    };
  }, [tagIdsKey]);

  // 상세 페이지에서 넘어온 서클 이름을 캐시에 저장
  useEffect(() => {
    if (circleId && locationCircleName) {
      setCircleNames((prev) =>
        prev[String(circleId)] === locationCircleName ? prev : { ...prev, [String(circleId)]: locationCircleName },
      );
    }
  }, [circleId, locationCircleName]);

  // 서클·인물 이름 조회(URL 에 ID 만 있을 때)
  useEffect(() => {
    if (!circleId || circleNames[String(circleId)] || locationCircleName) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest<{ items: CircleFacet[] }>(`/api/v1/circles${qs({ ids: String(circleId), limit: 1 })}`);
        const found = res.items.find((c) => c.id === circleId);
        if (!cancelled && found) {
          setCircleNames((prev) => ({ ...prev, [String(circleId)]: found.name }));
        }
      } catch {
        // 이름 조회 실패 시 ID 표시 유지
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [circleId, circleNames, locationCircleName]);

  useEffect(() => {
    if (!personId || personNames[String(personId)]) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest<{ items: { id: number; name: string }[] }>(
          `/api/v1/people${qs({ ids: String(personId), limit: 1 })}`,
        );
        const found = res.items.find((p) => p.id === personId);
        if (!cancelled && found) {
          setPersonNames((prev) => ({ ...prev, [String(personId)]: found.name }));
        }
      } catch {
        // 이름 조회 실패 시 ID 표시 유지
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [personId, personNames]);

  // 뒤로가기·링크 이동 등 외부 요인으로 URL 의 q 가 바뀐 경우에만 입력값을 맞춘다.
  // (입력 → URL 반영 직후에는 입력 중인 값을 유지해 타이핑이 유실되지 않게 한다)
  useEffect(() => {
    if (qParam === lastPushedQRef.current) return;
    lastPushedQRef.current = qParam;
    setQInput(qParam);
  }, [qParam]);

  // 입력값을 300ms 디바운스 후 URL 로 반영
  useEffect(() => {
    const next = qInput.trim();
    const timer = window.setTimeout(() => {
      if (next === lastPushedQRef.current) return;
      lastPushedQRef.current = next;
      updateParams({ q: next === '' ? null : next });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [qInput, updateParams]);

  const list = useAsync<WorkListResponse>(
    (signal) =>
      apiRequest<WorkListResponse>(
        `/api/v1/works${qs({
          q: qParam,
          tags_all: idsToParam(tagsAll),
          tags_any: idsToParam(tagsAny),
          tags_not: idsToParam(tagsNot),
          circle_id: circleId,
          person_id: personId,
          role: personId ? roleParam : '',
          type,
          age_rating: ageRating,
          sort,
          page,
          limit: LIMIT,
        })}`,
        { signal },
      ),
    [qParam, searchParams],
  );

  const cont = useAsync<{ items: ContinueItem[]; total: number }>(
    (signal) => apiRequest<{ items: ContinueItem[]; total: number }>(`/api/v1/continue${qs({ limit: 20 })}`, { signal }),
    [],
  );

  const setTags = (param: 'tags_all' | 'tags_any' | 'tags_not', next: SelectedTag[]) => {
    const cache = { ...tagNameCacheLoad() };
    for (const t of next) cache[String(t.id)] = t.name;
    tagNameCacheSave(cache);
    updateParams({ [param]: idsToParam(next) || null });
  };

  const hasFilters = Boolean(
    qParam ||
      tagsAll.length ||
      tagsAny.length ||
      tagsNot.length ||
      circleId ||
      personId ||
      type ||
      ageRating ||
      sort !== 'added_desc' ||
      page > 1,
  );

  const resetFilters = () => {
    lastPushedQRef.current = '';
    setQInput('');
    setFiltersOpen(false);
    setSearchParams(new URLSearchParams());
  };

  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.limit)) : 1;
  const circleName = circleId ? circleNames[String(circleId)] || locationCircleName || `서클 #${circleId}` : null;
  // 칩 표시용: 방금 조회한 이름 → localStorage 캐시 → 기존 값(placeholder) 순
  const tagNameCache = tagNameCacheLoad();
  const resolveTagNames = (items: SelectedTag[]): SelectedTag[] =>
    items.map((t) => ({ id: t.id, name: tagNames[String(t.id)] || tagNameCache[String(t.id)] || t.name }));
  const tagsAllView = resolveTagNames(tagsAll);
  const tagsAnyView = resolveTagNames(tagsAny);
  const tagsNotView = resolveTagNames(tagsNot);

  // 적용된 필터 규칙 요약(검색칸 바로 아래 표시). 각 칩을 누르면 해당 규칙만 해제한다.
  const tagFilterCount = tagsAll.length + tagsAny.length + tagsNot.length + (circleId ? 1 : 0);
  const filterRules: { key: string; label: string; onRemove: () => void }[] = [];
  if (qParam) {
    const shown = qParam.length > 40 ? `${qParam.slice(0, 40)}…` : qParam;
    filterRules.push({
      key: 'q',
      label: `검색어: ${shown}`,
      onRemove: () => {
        lastPushedQRef.current = '';
        setQInput('');
        updateParams({ q: null });
      },
    });
  }
  if (type) {
    filterRules.push({ key: 'type', label: `유형: ${TYPE_LABELS[type] || type}`, onRemove: () => updateParams({ type: null }) });
  }
  if (ageRating) {
    filterRules.push({
      key: 'age',
      label: `연령: ${AGE_LABELS[ageRating] || ageRating}`,
      onRemove: () => updateParams({ age_rating: null }),
    });
  }
  for (const t of tagsAllView) {
    filterRules.push({
      key: `tags_all:${t.id}`,
      label: `태그 AND: ${t.name}`,
      onRemove: () => setTags('tags_all', tagsAllView.filter((x) => x.id !== t.id)),
    });
  }
  for (const t of tagsAnyView) {
    filterRules.push({
      key: `tags_any:${t.id}`,
      label: `태그 OR: ${t.name}`,
      onRemove: () => setTags('tags_any', tagsAnyView.filter((x) => x.id !== t.id)),
    });
  }
  for (const t of tagsNotView) {
    filterRules.push({
      key: `tags_not:${t.id}`,
      label: `태그 NOT: ${t.name}`,
      onRemove: () => setTags('tags_not', tagsNotView.filter((x) => x.id !== t.id)),
    });
  }
  if (circleId) {
    filterRules.push({
      key: 'circle',
      label: `서클: ${circleName || `#${circleId}`}`,
      onRemove: () => updateParams({ circle_id: null }),
    });
  }
  if (personId) {
    filterRules.push({
      key: 'person',
      label: `인물: ${personNames[String(personId)] || `#${personId}`}${roleParam ? ` (${roleParam})` : ''}`,
      onRemove: () => updateParams({ person_id: null, role: null }),
    });
  }

  return (
    <div className="page">
      {cont.data && cont.data.items.length > 0 && (
        <section className="continue-row" aria-label="이어보기">
          <h2 className="section-title">이어보기</h2>
          <div className="continue-scroll">
            {cont.data.items.map((it) => {
              const src = it.work.thumb_url || it.work.cover_url;
              const blurKey = `work:${it.work.id}`;
              const blurred = Boolean(src) && isBlurred(it.work.age_rating || 'unknown', blurKey, settings);
              return (
                <Link key={`${it.work.id}-${it.file.id}`} to={`/works/${it.work.id}`} className="continue-card">
                  <div className="continue-thumb">
                    {src ? (
                      <img src={src} alt="" loading="lazy" className={blurred ? 'blurred-img' : ''} />
                    ) : (
                      <Placeholder />
                    )}
                    {blurred && (
                      <span
                        className="blur-overlay"
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          settings.reveal(blurKey);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            settings.reveal(blurKey);
                          }
                        }}
                      >
                        R18 · 표시
                      </span>
                    )}
                  </div>
                  <div className="continue-body">
                    <strong className="continue-title">{displayTitle(it.work, settings.titleMode)}</strong>
                    <span className="muted">
                      {TYPE_LABELS[it.file.media_kind] || it.file.media_kind} ·{' '}
                      <span title={it.file.file_name_ko ? it.file.file_name : undefined}>{displayFileName(it.file)}</span>
                    </span>
                    {it.file.media_kind === 'image' ? (
                      <span className="muted">페이지 {(it.progress.page_index ?? 0) + 1}</span>
                    ) : (
                      <span className="muted">위치 {Math.floor(it.progress.position_sec)}초</span>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section className="filter-panel" aria-label="검색과 필터">
        <div className="filter-row">
          <input
            type="search"
            className="input search-input"
            placeholder="제목·폴더명·한국어 제목·코드·서클·태그·성우 검색"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const next = qInput.trim();
                lastPushedQRef.current = next;
                updateParams({ q: next === '' ? null : next });
              }
            }}
            aria-label="키워드 검색"
          />
          <select className="input" value={type} aria-label="대표 유형" onChange={(e) => updateParams({ type: e.target.value || null })}>
            <option value="">전체 유형</option>
            {PRIMARY_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <select className="input" value={ageRating} aria-label="연령 등급" onChange={(e) => updateParams({ age_rating: e.target.value || null })}>
            <option value="">전체 연령</option>
            {AGE_RATINGS.map((a) => (
              <option key={a} value={a}>
                {AGE_LABELS[a]}
              </option>
            ))}
          </select>
          <select className="input" value={sort} aria-label="정렬" onChange={(e) => updateParams({ sort: e.target.value === 'added_desc' ? null : e.target.value })}>
            {SORT_KEYS.map((s) => (
              <option key={s} value={s}>
                {SORT_LABELS[s]}
              </option>
            ))}
          </select>
        </div>

        {filterRules.length > 0 && (
          <div className="filter-rules" aria-label="적용된 필터 규칙">
            <span className="filter-rules-label">적용된 필터</span>
            {filterRules.map((rule) => (
              <button
                key={rule.key}
                type="button"
                className="chip chip-active"
                title="클릭하여 이 필터 해제"
                onClick={rule.onRemove}
              >
                {rule.label} <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}

        <details
          className="filter-more"
          open={filtersOpen}
          onToggle={(e) => setFiltersOpen(e.currentTarget.open)}
        >
          <summary>
            태그 · 서클 필터 편집{tagFilterCount > 0 ? ` (${tagFilterCount})` : ''}
          </summary>
          <div className="filter-grid">
            <TagMultiPicker label="태그 AND" hint="모두 포함" selected={tagsAllView} onChange={(next) => setTags('tags_all', next)} />
            <TagMultiPicker label="태그 OR" hint="하나라도 포함" selected={tagsAnyView} onChange={(next) => setTags('tags_any', next)} />
            <TagMultiPicker label="태그 NOT" hint="제외" selected={tagsNotView} onChange={(next) => setTags('tags_not', next)} />
            <CirclePicker
              selected={circleId ? { id: circleId, name: circleName || `서클 #${circleId}` } : null}
              onChange={(next) => {
                if (next) setCircleNames((prev) => ({ ...prev, [String(next.id)]: next.name }));
                updateParams({ circle_id: next ? String(next.id) : null });
              }}
            />
          </div>
        </details>

        <div className="filter-foot">
          <span className="muted">
            {list.data ? `총 ${list.data.total.toLocaleString()}개` : list.loading ? '검색 중…' : ''}
          </span>
          {hasFilters && (
            <button type="button" className="btn btn-ghost" onClick={resetFilters}>
              필터 초기화
            </button>
          )}
        </div>
      </section>

      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.data && !list.error && list.data.items.length === 0 && (
        <EmptyBox
          action={
            hasFilters ? (
              <button type="button" className="btn" onClick={resetFilters}>
                필터 초기화
              </button>
            ) : undefined
          }
        >
          조건에 맞는 작품이 없습니다.
        </EmptyBox>
      )}
      {list.data && !list.error && list.data.items.length > 0 && (
        <>
          <div className={list.loading ? 'card-grid is-loading' : 'card-grid'}>
            {list.data.items.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </div>
          <nav className="pagination" aria-label="페이지">
            <button type="button" className="btn" disabled={page <= 1} onClick={() => updateParams({ page: page - 1 > 1 ? String(page - 1) : null }, false)}>
              ‹ 이전
            </button>
            <span className="page-info">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              className="btn"
              disabled={page >= totalPages}
              onClick={() => updateParams({ page: String(page + 1) }, false)}
            >
              다음 ›
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
