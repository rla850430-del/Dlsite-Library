// UI 문구 다국어(한국어 원문 키 → zh/ja/en 번역). 번역 언어(trLang)와 별개로 UI 언어(uiLang)만 바꾼다.
import { useContext } from 'react';
import { SettingsContext, type UiLang } from './settings';
import ZH from './i18n.zh';
import JA from './i18n.ja';
import EN from './i18n.en';

export type Vars = Record<string, string | number>;
export type Dict = Record<string, string>;

const DICTS: Record<UiLang, Dict> = { ko: {}, zh: ZH, ja: JA, en: EN };

export function translate(lang: UiLang, ko: string, vars?: Vars): string {
  let s = lang === 'ko' ? ko : (DICTS[lang] && DICTS[lang][ko]) || ko;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}

export function useT(): (ko: string, vars?: Vars) => string {
  const { uiLang } = useContext(SettingsContext);
  return (ko, vars) => translate(uiLang, ko, vars);
}
