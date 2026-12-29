import { useRef, useState } from 'react';
import { apiRequest, qs, type CircleFacet, type TagFacet } from '../api';
import { useAsync, useDebouncedValue } from '../hooks';
import { useT } from '../i18n';
import { tagNameCacheSave } from '../settings';

export interface SelectedTag {
  id: number;
  name: string;
}

// 태그 다중 선택 (tags_all / tags_any / tags_not) — API 는 태그 ID 목록을 받는다.
export function TagMultiPicker({
  label,
  selected,
  onChange,
  hint,
}: {
  label: string;
  selected: SelectedTag[];
  onChange: (next: SelectedTag[]) => void;
  hint?: string;
}) {
  const t = useT();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebouncedValue(q.trim(), 250);
  // 입력이 비어 있으면(포커스 직후) 많이 쓰는 태그를 미리보기로 보여줘 클릭만으로 고를 수 있게 한다.
  const { data, loading, error } = useAsync<TagFacet[]>(
    async (signal) => {
      if (!open) return [];
      const res = await apiRequest<{ items: TagFacet[]; total: number }>(
        `/api/v1/tags${qs(dq === '' ? { limit: 30 } : { q: dq, limit: 20 })}`,
        { signal },
      );
      const cache = Object.fromEntries(res.items.map((tag) => [String(tag.id), tag.name_ko || tag.name]));
      try {
        tagNameCacheSave({ ...JSON.parse(window.localStorage.getItem('dlib.tagNames') || '{}'), ...cache });
      } catch {
        // localStorage 사용 불가 시 캐시 저장 생략
      }
      return res.items;
    },
    [dq, open],
  );
  const isPreview = dq === '';

  const add = (tag: { id: number; name: string; name_ko?: string | null }) => {
    if (!selected.some((s) => s.id === tag.id)) onChange([...selected, { id: tag.id, name: tag.name_ko || tag.name }]);
    setQ('');
  };

  return (
    <div className="facet-picker">
      <div className="facet-label">
        {label}
        {hint && <span className="facet-hint">{hint}</span>}
      </div>
      {selected.length > 0 && (
        <div className="chips">
          {selected.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="chip chip-active"
              title={t('클릭하여 제거')}
              onClick={() => onChange(selected.filter((s) => s.id !== tag.id))}
            >
              {tag.name} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
      <div className="facet-input-wrap">
        <input
          type="search"
          className="input"
          value={q}
          placeholder={t('{label} 검색 또는 미리보기에서 선택', { label })}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && data && data.length > 0) {
              e.preventDefault();
              add(data[0]);
            }
          }}
        />
        {open && (
          <div className="facet-dropdown" role="listbox" aria-label={t('{label} 태그 목록', { label })}>
            {isPreview && <div className="facet-note facet-note-head">{t('태그 미리보기 (많이 쓰는 순) · 클릭하여 선택')}</div>}
            {loading && <div className="facet-note">{isPreview ? t('불러오는 중…') : t('검색 중…')}</div>}
            {error && <div className="facet-note">{error.message}</div>}
            {!loading && !error && data && data.length === 0 && (
              <div className="facet-note">{isPreview ? t('표시할 태그가 없습니다.') : t('일치하는 태그가 없습니다.')}</div>
            )}
            {data?.map((tag) => (
              <button
                key={tag.id}
                type="button"
                role="option"
                aria-selected={selected.some((s) => s.id === tag.id)}
                className="facet-option"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(tag)}
              >
                <span title={tag.name_ko ? tag.name : undefined}>{tag.name_ko || tag.name}</span>
                <span className="facet-count">{tag.work_count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// 서클 단일 선택/자동완성 (circle_id)
export function CirclePicker({ selected, onChange }: { selected: SelectedTag | null; onChange: (next: SelectedTag | null) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebouncedValue(q.trim(), 250);
  const blurTimer = useRef<number | null>(null);
  // 입력이 비어 있으면(포커스 직후) 작품이 많은 서클을 미리보기로 보여줘 클릭만으로 고를 수 있게 한다.
  const { data, loading, error } = useAsync<CircleFacet[]>(
    async (signal) => {
      if (!open) return [];
      const res = await apiRequest<{ items: CircleFacet[]; total: number }>(
        `/api/v1/circles${qs(dq === '' ? { limit: 20 } : { q: dq, limit: 20 })}`,
        { signal },
      );
      return res.items;
    },
    [dq, open],
  );
  const isPreview = dq === '';

  return (
    <div className="facet-picker">
      <div className="facet-label">{t('서클')}</div>
      {selected && (
        <div className="chips">
          <button
            type="button"
            className="chip chip-active"
            title={t('클릭하여 제거')}
            onClick={() => onChange(null)}
          >
            {selected.name} <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
      <div className="facet-input-wrap">
        <input
          type="search"
          className="input"
          value={q}
          placeholder={selected ? t('다른 서클 검색 또는 미리보기에서 선택') : t('서클 검색 또는 미리보기에서 선택')}
          onFocus={() => {
            if (blurTimer.current) window.clearTimeout(blurTimer.current);
            setOpen(true);
          }}
          onBlur={() => {
            blurTimer.current = window.setTimeout(() => setOpen(false), 150);
          }}
          onChange={(e) => setQ(e.target.value)}
        />
        {open && (
          <div className="facet-dropdown" role="listbox" aria-label={t('서클 목록')}>
            {isPreview && <div className="facet-note facet-note-head">{t('서클 미리보기 (작품 많은 순) · 클릭하여 선택')}</div>}
            {loading && <div className="facet-note">{isPreview ? t('불러오는 중…') : t('검색 중…')}</div>}
            {error && <div className="facet-note">{error.message}</div>}
            {!loading && !error && data && data.length === 0 && (
              <div className="facet-note">{isPreview ? t('표시할 서클이 없습니다.') : t('일치하는 서클이 없습니다.')}</div>
            )}
            {data?.map((c) => (
              <button
                key={c.id}
                type="button"
                className="facet-option"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange({ id: c.id, name: c.name });
                  setQ('');
                  setOpen(false);
                }}
              >
                <span>{c.name}</span>
                <span className="facet-count">{c.work_count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
