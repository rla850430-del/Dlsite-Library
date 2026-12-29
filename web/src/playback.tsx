// 전역 재생 엔진: 오디오/영상 재생을 페이지 이동과 무관하게 유지하고, 미니 플레이어(유튜브 PiP 스타일)를 제공한다.
// - <audio>/<video> 요소는 앱 셸(PlaybackLayer)에 한 번만 마운트되어 라우트가 바뀌어도 재생이 끊기지 않는다.
// - 작품 상세의 전체 플레이어(AudioPlayer/VideoPlayer)는 이 컨텍스트의 상태·제어만 사용한다.
// - 영상은 고정 레이어의 <video> 를 상세 페이지의 자리(.video-slot)에 겹쳐 표시하다가, 페이지를 벗어나면 오른쪽 아래 미니 창으로 전환한다.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { Link } from 'react-router-dom';
import { formatTime, saveProgress, type MediaFile } from './api';
import { useT } from './i18n';
import { displayFileName } from './settings';

export type PlaybackKind = 'audio' | 'video';

interface PlaybackState {
  kind: PlaybackKind | null;
  workId: number | null;
  workTitle: string;
  files: MediaFile[];
  subtitles: MediaFile[];
  idx: number;
  playing: boolean;
  currentTime: number;
  duration: number;
  rate: number;
  volume: number;
  subId: number | '';
  completedIds: Set<number>;
  videoFailed: boolean;
  error: string | null;
}

const INITIAL_STATE: PlaybackState = {
  kind: null,
  workId: null,
  workTitle: '',
  files: [],
  subtitles: [],
  idx: 0,
  playing: false,
  currentTime: 0,
  duration: 0,
  rate: 1,
  volume: 1,
  subId: '',
  completedIds: new Set<number>(),
  videoFailed: false,
  error: null,
};

type MediaHandlers = {
  onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onDurationChange: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onPlay: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onPause: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onEnded: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onError: (e: SyntheticEvent<HTMLMediaElement>) => void;
};

function elementKind(e: SyntheticEvent<HTMLMediaElement>): PlaybackKind {
  return e.currentTarget.tagName === 'AUDIO' ? 'audio' : 'video';
}

interface PlaybackApi extends PlaybackState {
  file: MediaFile | null;
  audioFullVisible: boolean;
  audioRef: MutableRefObject<HTMLAudioElement | null>;
  videoRef: MutableRefObject<HTMLVideoElement | null>;
  mediaHandlers: MediaHandlers;
  startPlayback: (
    kind: PlaybackKind,
    workId: number,
    workTitle: string,
    files: MediaFile[],
    subtitles: MediaFile[],
    index?: number,
    opts?: { subId?: number | ''; autoPlay?: boolean },
  ) => void;
  selectTrack: (index: number, autoPlay?: boolean, saveCurrent?: boolean) => void;
  togglePlay: () => void;
  seek: (t: number) => void;
  setRate: (r: number) => void;
  setVolume: (v: number) => void;
  setSubId: (id: number | '') => void;
  close: () => void;
  syncFiles: (workId: number, kind: PlaybackKind, files: MediaFile[], subtitles: MediaFile[]) => void;
  setAudioFullVisible: (visible: boolean) => void;
  videoSlot: HTMLDivElement | null;
  setVideoSlot: (el: HTMLDivElement | null) => void;
}

const PlaybackContext = createContext<PlaybackApi | null>(null);

export function usePlayback(): PlaybackApi {
  const ctx = useContext(PlaybackContext);
  if (!ctx) throw new Error('usePlayback must be used within PlaybackProvider');
  return ctx;
}

function sameIds(a: MediaFile[], b: MediaFile[]): boolean {
  return a.length === b.length && a.every((f, i) => f.id === b[i].id);
}

function isAbortLike(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'NotAllowedError';
}

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PlaybackState>(INITIAL_STATE);
  const [audioFullVisible, setAudioFullVisible] = useState(false);
  const [videoSlot, setVideoSlot] = useState<HTMLDivElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const autoPlayRef = useRef(false);
  const endedRef = useRef(false);
  const lastSaveRef = useRef(0);
  const liveRef = useRef({ file: null as MediaFile | null, currentTime: 0, duration: 0, completed: false });

  const patch = useCallback((p: Partial<PlaybackState>) => {
    setState((prev) => ({ ...prev, ...p }));
  }, []);

  const elementFor = useCallback((kind: PlaybackKind | null): HTMLMediaElement | null => {
    if (kind === 'audio') return audioRef.current;
    if (kind === 'video') return videoRef.current;
    return null;
  }, []);

  const save = useCallback(
    (f: MediaFile | null | undefined, positionSec: number, completed: boolean, throttle = false, keepalive = false) => {
      if (!f || f.is_missing) return;
      if (throttle && Date.now() - lastSaveRef.current < 10000) return;
      lastSaveRef.current = Date.now();
      void saveProgress(
        f.id,
        { position_sec: Math.round(Math.max(0, positionSec) * 100) / 100, is_completed: completed },
        keepalive,
      );
      if (liveRef.current.file?.id === f.id) liveRef.current.completed = completed;
      if (completed) {
        setState((prev) => {
          if (prev.completedIds.has(f.id)) return prev;
          const next = new Set(prev.completedIds);
          next.add(f.id);
          return { ...prev, completedIds: next };
        });
      }
    },
    [],
  );

  // 페이지 이탈/숨김 시 진행률 저장(keepalive)
  useEffect(() => {
    const flush = () => {
      const l = liveRef.current;
      if (l.file) save(l.file, l.currentTime, l.completed, false, true);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
      flush();
    };
  }, [save]);

  const selectTrack = useCallback(
    (index: number, autoPlay = true, saveCurrent = true) => {
      const st = stateRef.current;
      if (!st.kind || index < 0 || index >= st.files.length) return;
      const el = elementFor(st.kind);
      if (index === st.idx) {
        if (autoPlay && el) {
          const p = el.play();
          if (p && typeof p.catch === 'function') p.catch(() => patch({ playing: false }));
        }
        return;
      }
      if (!el) return;
      if (saveCurrent) save(st.files[st.idx], el.currentTime, false, false, false);
      endedRef.current = false;
      autoPlayRef.current = autoPlay;
      const nf = st.files[index];
      liveRef.current = {
        file: nf,
        currentTime: nf.progress?.position_sec ?? 0,
        duration: nf.duration_sec ?? 0,
        completed: Boolean(nf.progress?.is_completed),
      };
      patch({
        idx: index,
        currentTime: nf.progress?.position_sec ?? 0,
        duration: nf.duration_sec ?? 0,
        playing: false,
        videoFailed: false,
        error: null,
      });
    },
    [elementFor, patch, save],
  );

  const startPlayback = useCallback<PlaybackApi['startPlayback']>(
    (kind, workId, workTitle, files, subtitles, index = 0, opts = {}) => {
      if (files.length === 0) return;
      const st = stateRef.current;
      const safeIdx = index >= 0 && index < files.length ? index : 0;
      const autoPlay = opts.autoPlay !== false;
      const subId = opts.subId !== undefined ? opts.subId : (subtitles[0]?.id ?? '');
      const isSame = st.kind === kind && st.workId === workId && sameIds(st.files, files);
      if (isSame) {
        // 같은 작품·같은 목록: 현재 재생을 유지하면서 트랙/자막만 바꾼다.
        if (opts.subId !== undefined) patch({ subId });
        if (st.idx !== safeIdx) selectTrack(safeIdx, autoPlay, true);
        else if (autoPlay) selectTrack(safeIdx, true, false);
        // 파일 메타(번역 파일명 등)가 갱신됐을 수 있으므로 반영
        if (st.files.some((f, i) => f !== files[i])) patch({ files, subtitles });
        return;
      }
      const prevEl = elementFor(st.kind);
      if (st.kind && prevEl) {
        if (st.files[st.idx]) save(st.files[st.idx], prevEl.currentTime, false, false, false);
        if (!prevEl.paused) prevEl.pause();
      }
      endedRef.current = false;
      autoPlayRef.current = autoPlay;
      lastSaveRef.current = 0;
      const first = files[safeIdx];
      liveRef.current = {
        file: first,
        currentTime: first.progress?.position_sec ?? 0,
        duration: first.duration_sec ?? 0,
        completed: Boolean(first.progress?.is_completed),
      };
      setState({
        kind,
        workId,
        workTitle,
        files,
        subtitles,
        idx: safeIdx,
        playing: false,
        currentTime: first.progress?.position_sec ?? 0,
        duration: first.duration_sec ?? 0,
        rate: st.rate,
        volume: st.volume,
        subId,
        completedIds: new Set(files.filter((f) => f.progress?.is_completed).map((f) => f.id)),
        videoFailed: false,
        error: null,
      });
    },
    [elementFor, patch, save, selectTrack],
  );

  const mediaHandlers = useMemo<MediaHandlers>(
    () => ({
      onLoadedMetadata: (e) => {
        const el = e.currentTarget;
        const st = stateRef.current;
        // 다른 요소(전환 직후의 이전 미디어)에서 발생한 이벤트는 무시
        if (elementKind(e) !== st.kind) return;
        const file = st.files[st.idx];
        if (!file) return;
        const d = Number.isFinite(el.duration) ? el.duration : 0;
        if (d > 0) patch({ duration: d });
        if (st.kind === 'video') patch({ videoFailed: false });
        const p = file.progress;
        const margin = st.kind === 'video' ? 2 : 1.5;
        if (p && p.position_sec > 0 && !p.is_completed && d > 0 && p.position_sec < d - margin) {
          try {
            el.currentTime = p.position_sec;
            patch({ currentTime: p.position_sec });
          } catch {
            // ignore
          }
        }
        el.playbackRate = st.rate;
        el.volume = st.volume;
        if (autoPlayRef.current) {
          autoPlayRef.current = false;
          const pr = el.play();
          if (pr && typeof pr.catch === 'function') {
            pr.catch((err) => {
              if (!isAbortLike(err)) patch({ playing: false, error: '재생을 시작하지 못했습니다.' });
              else patch({ playing: false });
            });
          }
        }
      },
      onDurationChange: (e) => {
        if (elementKind(e) !== stateRef.current.kind) return;
        const d = e.currentTarget.duration;
        if (Number.isFinite(d) && d > 0) patch({ duration: d });
      },
      onTimeUpdate: (e) => {
        const el = e.currentTarget;
        const st = stateRef.current;
        if (elementKind(e) !== st.kind) return;
        const file = st.files[st.idx];
        patch({ currentTime: el.currentTime });
        liveRef.current.currentTime = el.currentTime;
        if (!el.paused && file) save(file, el.currentTime, false, true, false);
      },
      onPlay: (e) => {
        if (elementKind(e) !== stateRef.current.kind) return;
        endedRef.current = false;
        if (liveRef.current.completed) liveRef.current.completed = false;
        patch({ playing: true, error: null });
      },
      onPause: (e) => {
        const st = stateRef.current;
        if (elementKind(e) !== st.kind) return;
        const file = st.files[st.idx];
        patch({ playing: false });
        if (!endedRef.current && file) save(file, e.currentTarget.currentTime, false, false, false);
      },
      onEnded: (e) => {
        const st = stateRef.current;
        if (elementKind(e) !== st.kind) return;
        const file = st.files[st.idx];
        endedRef.current = true;
        if (file) save(file, st.duration || e.currentTarget.currentTime, true, false, false);
        if (st.idx + 1 < st.files.length) {
          selectTrack(st.idx + 1, true, false);
        } else {
          patch({ playing: false });
        }
      },
      onError: (e) => {
        const st = stateRef.current;
        if (elementKind(e) !== st.kind) return;
        if (st.kind === 'video') patch({ playing: false, videoFailed: true });
        else patch({ playing: false, error: '오디오를 재생할 수 없습니다.' });
      },
    }),
    [patch, save, selectTrack],
  );

  const togglePlay = useCallback(() => {
    const st = stateRef.current;
    const el = elementFor(st.kind);
    if (!el) return;
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => patch({ playing: false }));
    } else {
      el.pause();
    }
  }, [elementFor, patch]);

  const seek = useCallback(
    (t: number) => {
      const st = stateRef.current;
      const el = elementFor(st.kind);
      patch({ currentTime: t });
      if (el) {
        try {
          el.currentTime = t;
        } catch {
          // ignore
        }
      }
    },
    [elementFor, patch],
  );

  const setRate = useCallback(
    (r: number) => {
      patch({ rate: r });
      const el = elementFor(stateRef.current.kind);
      if (el) el.playbackRate = r;
    },
    [elementFor, patch],
  );

  const setVolume = useCallback(
    (v: number) => {
      patch({ volume: v });
      const el = elementFor(stateRef.current.kind);
      if (el) el.volume = v;
    },
    [elementFor, patch],
  );

  const setSubId = useCallback(
    (id: number | '') => {
      patch({ subId: id });
    },
    [patch],
  );

  const close = useCallback(() => {
    const st = stateRef.current;
    const el = elementFor(st.kind);
    if (el) {
      if (st.files[st.idx]) save(st.files[st.idx], el.currentTime, false, false, false);
      el.pause();
    }
    autoPlayRef.current = false;
    endedRef.current = false;
    liveRef.current = { file: null, currentTime: 0, duration: 0, completed: false };
    setState((prev) => ({ ...INITIAL_STATE, rate: prev.rate, volume: prev.volume }));
  }, [elementFor, save]);

  const syncFiles = useCallback((workId: number, kind: PlaybackKind, files: MediaFile[], subtitles: MediaFile[]) => {
    const st = stateRef.current;
    if (st.kind !== kind || st.workId !== workId) return;
    if (!sameIds(st.files, files)) return;
    if (st.files.every((f, i) => f === files[i]) && st.subtitles === subtitles) return;
    patch({ files, subtitles });
  }, [patch]);

  const value = useMemo<PlaybackApi>(
    () => ({
      ...state,
      file: state.files[state.idx] ?? null,
      audioFullVisible,
      audioRef,
      videoRef,
      mediaHandlers,
      startPlayback,
      selectTrack,
      togglePlay,
      seek,
      setRate,
      setVolume,
      setSubId,
      close,
      syncFiles,
      setAudioFullVisible,
      videoSlot,
      setVideoSlot,
    }),
    [
      state,
      audioFullVisible,
      mediaHandlers,
      startPlayback,
      selectTrack,
      togglePlay,
      seek,
      setRate,
      setVolume,
      setSubId,
      close,
      syncFiles,
      videoSlot,
    ],
  );

  const audioFile = state.kind === 'audio' ? (state.files[state.idx] ?? null) : null;
  const videoFile = state.kind === 'video' ? (state.files[state.idx] ?? null) : null;

  return (
    <PlaybackContext.Provider value={value}>
      {children}
      {/* 항상 마운트되는 오디오 요소(숨김) — 페이지 이동에도 재생 유지 */}
      <audio
        ref={audioRef}
        src={audioFile?.stream_url}
        preload="metadata"
        {...mediaHandlers}
        style={{ display: 'none' }}
      />
      <VideoDock file={videoFile} />
    </PlaybackContext.Provider>
  );
}

// ---------- 전역 미니 플레이어 / 영상 도크 ----------

function VideoDock({ file }: { file: MediaFile | null }) {
  const t = useT();
  const pb = usePlayback();
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const slot = pb.videoSlot;

  useLayoutEffect(() => {
    if (!slot) {
      setRect(null);
      return undefined;
    }
    const update = () => {
      const r = slot.getBoundingClientRect();
      setRect((prev) => {
        const next = { top: r.top, left: r.left, width: r.width, height: r.height };
        if (prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.height === next.height) {
          return prev;
        }
        return next;
      });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (ro) ro.observe(slot);
    const timer = window.setInterval(update, 300);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      if (ro) ro.disconnect();
      window.clearInterval(timer);
    };
  }, [slot]);

  if (!file) return null;
  const inline = Boolean(slot && rect);
  const selectedSub = pb.subtitles.find((s) => s.id === pb.subId) || null;
  const label = displayFileName(file);
  const style: CSSProperties | undefined = inline && rect
    ? { position: 'fixed', top: rect.top, left: rect.left, width: rect.width, height: rect.height, zIndex: 45 }
    : undefined;

  return (
    <div
      className={inline ? 'video-dock is-inline' : 'video-dock is-mini'}
      style={style}
      role="region"
      aria-label={t('영상 플레이어')}
    >
      {!inline && (
        <div className="video-dock-head">
          <div className="video-dock-title">
            <Link to={pb.workId ? `/works/${pb.workId}` : '/'} title={t('작품 상세로 이동')}>
              {pb.workTitle || t('작품')}
            </Link>
            <span className="muted video-dock-file" title={file.file_name}>
              {label}
            </span>
          </div>
          <div className="video-dock-actions">
            <button
              type="button"
              className="btn btn-ghost video-dock-btn"
              onClick={pb.close}
              title={t('재생을 중지하고 닫습니다')}
              aria-label={t('미니 플레이어 닫기')}
            >
              ✕
            </button>
          </div>
        </div>
      )}
      {pb.videoFailed ? (
        <div className="video-fallback" role="alert">
          <p>{t('이 브라우저에서 이 영상 형식({ext})을 재생할 수 없습니다.', { ext: file.ext || t('알 수 없음') })}</p>
          <a className="btn btn-primary" href={file.download_url} download>
            {t('원본 다운로드')} ({displayFileName(file)})
          </a>
        </div>
      ) : (
        <video
          ref={pb.videoRef}
          className="video-el video-dock-el"
          controls
          playsInline
          preload="metadata"
          src={file.stream_url}
          {...pb.mediaHandlers}
        >
          {selectedSub && (
            <track
              key={selectedSub.id}
              kind="subtitles"
              src={selectedSub.subtitle_url || `/api/v1/files/${selectedSub.id}/subtitle?format=vtt`}
              srcLang={selectedSub.lang || 'ja'}
              label={selectedSub.file_name}
              default
            />
          )}
        </video>
      )}
    </div>
  );
}

// 오디오 미니 바: 오디오가 재생 중인데 전체 오디오 플레이어가 화면에 없을 때(다른 페이지·다른 탭) 오른쪽 아래에 표시
export function MiniAudioBar() {
  const t = useT();
  const pb = usePlayback();
  const file = pb.kind === 'audio' ? (pb.files[pb.idx] ?? null) : null;
  if (!file || pb.audioFullVisible) return null;
  const cur = pb.currentTime;
  const dur = pb.duration > 0 ? pb.duration : (file.duration_sec ?? 0);
  return (
    <div className="mini-audio" role="region" aria-label={t('미니 오디오 플레이어')}>
      <div className="mini-audio-head">
        <Link to={pb.workId ? `/works/${pb.workId}` : '/'} className="mini-audio-title" title={t('작품 상세로 이동')}>
          {pb.workTitle || t('재생 중')}
        </Link>
        <button
          type="button"
          className="btn btn-ghost mini-audio-btn"
          onClick={pb.close}
          title={t('재생을 중지하고 닫습니다')}
          aria-label={t('미니 플레이어 닫기')}
        >
          ✕
        </button>
      </div>
      <div className="mini-audio-file" title={file.file_name}>
        <span className="muted">
          {pb.idx + 1} / {pb.files.length}
        </span>{' '}
        {displayFileName(file)}
      </div>
      <div className="mini-audio-controls">
        <button
          type="button"
          className="btn mini-audio-btn"
          onClick={() => pb.selectTrack(pb.idx - 1, pb.playing)}
          disabled={pb.idx <= 0}
          aria-label={t('이전 트랙')}
        >
          ⏮
        </button>
        <button
          type="button"
          className="btn btn-primary mini-audio-btn"
          onClick={pb.togglePlay}
          aria-label={pb.playing ? t('일시정지') : t('재생')}
        >
          {pb.playing ? '⏸' : '▶'}
        </button>
        <button
          type="button"
          className="btn mini-audio-btn"
          onClick={() => pb.selectTrack(pb.idx + 1, pb.playing)}
          disabled={pb.idx >= pb.files.length - 1}
          aria-label={t('다음 트랙')}
        >
          ⏭
        </button>
        <span className="mini-audio-time">{formatTime(cur)}</span>
      </div>
      <input
        type="range"
        className="seek mini-audio-seek"
        min={0}
        max={dur > 0 ? dur : 0}
        step={0.1}
        value={Math.min(cur, dur || 0)}
        disabled={dur <= 0}
        aria-label={t('재생 위치')}
        onChange={(e) => pb.seek(Number(e.target.value))}
      />
    </div>
  );
}
