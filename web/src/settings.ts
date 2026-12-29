import { createContext, useContext } from 'react';

export type TitleMode = 'folder' | 'dlsite' | 'ko';
// UI 언어와 번역 언어(표시 + 번역 대상)는 서로 따로 고른다.
export type UiLang = 'ko' | 'zh' | 'ja' | 'en';
export type TranslationLang = UiLang;

export interface AppSettings {
  blur: boolean;
  setBlur: (v: boolean) => void;
  titleMode: TitleMode;
  setTitleMode: (v: TitleMode) => void;
  revealed: Set<string>;
  reveal: (key: string) => void;
  uiLang: UiLang;
  setUiLang: (v: UiLang) => void;
  trLang: TranslationLang;
  setTrLang: (v: TranslationLang) => void;
}

export const SettingsContext = createContext<AppSettings>({
  blur: true,
  setBlur: () => {},
  titleMode: 'folder',
  setTitleMode: () => {},
  revealed: new Set<string>(),
  reveal: () => {},
  uiLang: 'ko',
  setUiLang: () => {},
  trLang: 'ko',
  setTrLang: () => {},
});

export function useSettings(): AppSettings {
  return useContext(SettingsContext);
}

// 표시 제목: 기본은 실제 폴더명, DLsite 원제 / 한국어 제목으로 전환한다.
// 폴더명은 별도로 번역하지 않고, 한국어 제목 모드에서는 `{한국어 제목} {work_code}` 로 표시한다.
// 한국어 제목이 없는 작품은 DLsite 원제로 폴백한다.
export function displayTitle(
  work: { title: string; title_ko?: string | null; folder_name?: string | null; work_code?: string | null },
  mode: TitleMode,
): string {
  if (mode === 'dlsite') return work.title;
  if (mode === 'ko') return work.title_ko ? `${work.title_ko} ${work.work_code ?? ''}`.trim() : work.title;
  return work.folder_name || work.title;
}

// 파일명 표시: 한국어 파일명 번역이 있으면 그것을, 없으면 원본 파일명을 표시한다.
// (원본 파일명·다운로드 이름은 바뀌지 않는다)
export function displayFileName(file: { file_name: string; file_name_ko?: string | null } | null | undefined): string {
  if (!file) return '';
  return file.file_name_ko || file.file_name;
}

// R18 블러 대상 판정: age_rating === 'r18' 만 (unknown 미포함)
export function isBlurred(ageRating: string, key: string, s: AppSettings): boolean {
  return s.blur && ageRating === 'r18' && !s.revealed.has(key);
}

export function tagNameCacheLoad(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem('dlib.tagNames');
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function tagNameCacheSave(map: Record<string, string>): void {
  try {
    window.localStorage.setItem('dlib.tagNames', JSON.stringify(map));
  } catch {
    // ignore
  }
}
