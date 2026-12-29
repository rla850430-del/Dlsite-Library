import { useCallback, useSyncExternalStore } from 'react';

// 관리자 토큰(DLIB_ADMIN_TOKEN) — sessionStorage 에만 보관하고 페이지 간 공유한다.
// (번역 페이지·관리 페이지·작품 상세의 재수집 버튼이 같은 값을 사용)
const KEY = 'dlib.adminToken';
let cached: string | null = null;
const listeners = new Set<() => void>();

function readStored(): string {
  try {
    return window.sessionStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}

function getSnapshot(): string {
  if (cached === null) cached = readStored();
  return cached;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function setAdminToken(v: string): void {
  cached = v;
  try {
    if (v) window.sessionStorage.setItem(KEY, v);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // 저장 실패해도 현재 화면에서는 사용 가능
  }
  for (const cb of listeners) cb();
}

export function useAdminToken(): [string, (v: string) => void] {
  const token = useSyncExternalStore(subscribe, getSnapshot, () => '');
  const set = useCallback((v: string) => setAdminToken(v), []);
  return [token, set];
}
