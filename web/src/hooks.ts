import { useCallback, useEffect, useRef, useState } from 'react';
import type { TitleMode, UiLang } from './settings';

export interface AsyncState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
  setData: (v: T | null) => void;
}

// deps 가 바뀌면 재조회. 이전 요청은 AbortController 로 취소하고 늦게 온 응답은 버린다.
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    fnRef
      .current(ac.signal)
      .then((d) => {
        if (ac.signal.aborted) return;
        setData(d);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        if ((e as Error)?.name === 'AbortError') return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return v;
}

export function useLocalStorage<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) return JSON.parse(raw) as T;
    } catch {
      // ignore
    }
    return initial;
  });
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        window.localStorage.setItem(key, JSON.stringify(v));
      } catch {
        // ignore
      }
    },
    [key],
  );
  return [value, set];
}

// R18 블러 토글 설정 (기본 ON) — 헤더에서 전역으로 바꾸고 카드·상세가 구독한다.
export interface R18Settings {
  blur: boolean;
  setBlur: (v: boolean) => void;
}

export function useR18Blur(): [boolean, (v: boolean) => void] {
  const [val, setVal] = useLocalStorage<boolean>('dlib.r18Blur', true);
  return [val !== false, setVal];
}

// 제목 표시 방식 (기본: 실제 폴더명) — 헤더 토글로 DLsite 원제 / 한국어 제목과 전환한다.
export function useTitleMode(): [TitleMode, (v: TitleMode) => void] {
  const [val, setVal] = useLocalStorage<string>('dlib.titleMode', 'folder');
  return [val === 'dlsite' || val === 'ko' ? val : 'folder', setVal];
}

function isLang(v: unknown): v is UiLang {
  return v === 'ko' || v === 'zh' || v === 'ja' || v === 'en';
}

// UI 언어(헤더 문구 등) — 기본 한국어
export function useUiLang(): [UiLang, (v: UiLang) => void] {
  const [val, setVal] = useLocalStorage<string>('dlib.uiLang', 'ko');
  return [isLang(val) ? val : 'ko', setVal];
}

// 번역 언어(화면에 표시할 번역 + AI 번역·내보내기/가져오기의 대상 언어) — 기본 한국어
export function useTrLang(): [UiLang, (v: UiLang) => void] {
  const [val, setVal] = useLocalStorage<string>('dlib.trLang', 'ko');
  return [isLang(val) ? val : 'ko', setVal];
}

// 고유 키(작품/파일 id)별로 '한 번 표시' 상태를 세션 동안 유지
export function useRevealedSet(): [Set<string>, (key: string) => void] {
  const [set, setSet] = useState<Set<string>>(new Set());
  const reveal = useCallback((key: string) => {
    setSet((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);
  return [set, reveal];
}
