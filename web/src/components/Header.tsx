import { Link, NavLink } from 'react-router-dom';
import { useSettings, type TitleMode } from '../settings';

export function Header() {
  const s = useSettings();
  const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');
  return (
    <header className="app-header">
      <div className="header-left">
        <Link to="/" className="brand">
          DLsite Library
        </Link>
        <nav className="main-nav" aria-label="주요 메뉴">
          <NavLink to="/" end className={navClass}>
            목록
          </NavLink>
          <NavLink to="/folders" className={navClass}>
            폴더 탐색
          </NavLink>
          <NavLink to="/translations" className={navClass} title="한국어 번역 (AI 번역 · 내보내기 · 가져오기)">
            번역
          </NavLink>
          <NavLink to="/admin" className={navClass} title="관리 (스캔 · DLsite 메타 수집 · 실패 로그)">
            관리
          </NavLink>
        </nav>
      </div>
      <div className="header-controls">
        <label className="title-toggle" title="표시할 제목을 선택합니다 (폴더명 / DLsite 원제 / 한국어 제목)">
          <span>제목</span>
          <select
            value={s.titleMode}
            aria-label="제목 표시 방식"
            onChange={(e) => s.setTitleMode(e.target.value as TitleMode)}
          >
            <option value="folder">폴더명</option>
            <option value="dlsite">DLsite 원제</option>
            <option value="ko">한국어 제목</option>
          </select>
        </label>
        <label className="blur-toggle" title="R18 썸네일·샘플을 블러 처리합니다">
          <input type="checkbox" checked={s.blur} onChange={(e) => s.setBlur(e.target.checked)} />
          <span>R18 블러</span>
        </label>
      </div>
    </header>
  );
}
