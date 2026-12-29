import { useEffect, useMemo } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Header } from './components/Header';
import { ListPage } from './pages/ListPage';
import { DetailPage } from './pages/DetailPage';
import { FolderPage } from './pages/FolderPage';
import { TranslationsPage } from './pages/TranslationsPage';
import { AdminPage } from './pages/AdminPage';
import { useR18Blur, useRevealedSet, useTitleMode } from './hooks';
import { SettingsContext } from './settings';
import { MiniAudioBar, PlaybackProvider } from './playback';

function NotFound() {
  return (
    <div className="page">
      <div className="state-box state-empty">
        <div>
          <strong>페이지를 찾을 수 없습니다.</strong>
          <p className="state-msg">주소를 확인하거나 목록으로 돌아가세요.</p>
        </div>
        <Link to="/" className="btn">
          목록으로
        </Link>
      </div>
    </div>
  );
}

function Shell() {
  const [blur, setBlur] = useR18Blur();
  const [titleMode, setTitleMode] = useTitleMode();
  const [revealed, reveal] = useRevealedSet();
  const settings = useMemo(
    () => ({ blur, setBlur, titleMode, setTitleMode, revealed, reveal }),
    [blur, setBlur, titleMode, setTitleMode, revealed, reveal],
  );

  // 세션 동안만 유지되는 '일시 표시'이므로 새로고침 시 블러 상태로 되돌아간다
  useEffect(() => {
    document.documentElement.lang = 'ko';
  }, []);

  return (
    <SettingsContext.Provider value={settings}>
      <PlaybackProvider>
        <Header />
        <main>
          <Routes>
            <Route path="/" element={<ListPage />} />
            <Route path="/folders" element={<FolderPage />} />
            <Route path="/translations" element={<TranslationsPage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/works/:workId" element={<DetailPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </main>
        <MiniAudioBar />
      </PlaybackProvider>
    </SettingsContext.Provider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}
