import { Link, NavLink } from 'react-router-dom';
import { LANGS, LANG_NAMES } from '../api';
import { useT } from '../i18n';
import { useSettings, type TitleMode, type UiLang } from '../settings';

export function Header() {
  const s = useSettings();
  const t = useT();
  const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');
  return (
    <header className="app-header">
      <div className="header-left">
        <Link to="/" className="brand">
          DLsite Library
        </Link>
        <nav className="main-nav" aria-label={t('주요 메뉴')}>
          <NavLink to="/" end className={navClass}>
            {t('목록')}
          </NavLink>
          <NavLink to="/folders" className={navClass}>
            {t('폴더 탐색')}
          </NavLink>
          <NavLink to="/translations" className={navClass} title={t('번역 (AI 번역 · 내보내기 · 가져오기)')}>
            {t('번역')}
          </NavLink>
          <NavLink to="/admin" className={navClass} title={t('관리 (스캔 · DLsite 메타 수집 · 로그)')}>
            {t('관리')}
          </NavLink>
        </nav>
      </div>
      <div className="header-controls">
        <label className="title-toggle lang-select" title={t('UI 표시 언어')}>
          <span>{t('UI 언어')}</span>
          <select value={s.uiLang} aria-label={t('UI 언어')} onChange={(e) => s.setUiLang(e.target.value as UiLang)}>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_NAMES[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="title-toggle lang-select" title={t('화면에 표시할 번역 언어이자 새로 번역할 대상 언어입니다')}>
          <span>{t('번역 언어')}</span>
          <select value={s.trLang} aria-label={t('번역 언어')} onChange={(e) => s.setTrLang(e.target.value as UiLang)}>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_NAMES[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="title-toggle" title={t('표시할 제목을 선택합니다 (폴더명 / DLsite 원제 / 번역 제목)')}>
          <span>{t('제목')}</span>
          <select
            value={s.titleMode}
            aria-label={t('제목 표시 방식')}
            onChange={(e) => s.setTitleMode(e.target.value as TitleMode)}
          >
            <option value="folder">{t('폴더명')}</option>
            <option value="dlsite">{t('DLsite 원제')}</option>
            <option value="ko">{t('번역 제목')}</option>
          </select>
        </label>
        <label className="blur-toggle" title={t('R18 썸네일·샘플을 블러 처리합니다')}>
          <input type="checkbox" checked={s.blur} onChange={(e) => s.setBlur(e.target.checked)} />
          <span>{t('R18 블러')}</span>
        </label>
      </div>
    </header>
  );
}
