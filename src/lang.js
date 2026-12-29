// 번역 언어 코드(ko/zh/ja/en) 공용 규칙
import { validationError } from './errors.js';

export const LANGS = ['ko', 'zh', 'ja', 'en'];
export const DEFAULT_LANG = 'ko';
export const LANG_LABELS = {
  ko: '한국어',
  zh: '중국어(간체)',
  ja: '일본어',
  en: '영어',
};

export function normalizeLang(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toLowerCase();
  return LANGS.includes(s) ? s : null;
}

// query(URLSearchParams) 또는 객체에서 lang 을 읽는다. 없으면 기본 'ko', 허용 외 값은 400.
export function parseLangParam(source, { key = 'lang', fallback = DEFAULT_LANG } = {}) {
  let raw;
  if (source && typeof source.get === 'function') raw = source.get(key);
  else if (source && typeof source === 'object') raw = source[key];
  if (raw === null || raw === undefined || String(raw).trim() === '') return fallback;
  const lang = normalizeLang(raw);
  if (!lang) {
    throw validationError(`허용되지 않은 언어입니다: ${raw}`, { field: key, param: key, allowed: LANGS });
  }
  return lang;
}
