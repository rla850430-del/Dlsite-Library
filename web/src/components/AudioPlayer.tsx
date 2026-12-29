import { useEffect, useMemo, useRef, useState } from 'react';
import { apiText, formatTime, type MediaFile } from '../api';
import { activeCueIndex, parseVtt, type VttCue } from '../lib/vtt';
import { useT } from '../i18n';
import { usePlayback } from '../playback';
import { displayFileName } from '../settings';

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

// 오디오 전체 플레이어 UI. 실제 <audio> 요소와 재생 상태는 전역 PlaybackProvider 가 소유하므로
// 다른 페이지로 이동해도 재생이 유지되고, 돌아오면 이 화면이 같은 재생 상태를 그대로 보여준다.
export function AudioPlayer({
  workId,
  workTitle,
  files,
  subtitles,
}: {
  workId: number;
  workTitle: string;
  files: MediaFile[];
  subtitles: MediaFile[];
}) {
  const t = useT();
  const pb = usePlayback();
  const { setAudioFullVisible, syncFiles, startPlayback, selectTrack: pbSelectTrack, togglePlay, seek, setRate, setVolume, setSubId } = pb;
  const active = pb.kind === 'audio' && pb.workId === workId;
  const [preSubId, setPreSubId] = useState<number | ''>(subtitles[0]?.id ?? '');
  const [cues, setCues] = useState<VttCue[]>([]);
  const [subError, setSubError] = useState<string | null>(null);
  const activeCueRef = useRef<HTMLDivElement | null>(null);

  // 상세 페이지에 오디오 전체 플레이어가 보이는 동안에는 미니 바를 숨긴다(탭 전환·페이지 이탈 시 미니 바 표시)
  useEffect(() => {
    setAudioFullVisible(true);
    return () => setAudioFullVisible(false);
  }, [setAudioFullVisible]);

  // 상세 데이터가 갱신되면(파일명 번역 등) 재생 중인 목록의 메타도 갱신
  useEffect(() => {
    if (active) syncFiles(workId, 'audio', files, subtitles);
  }, [active, workId, files, subtitles, syncFiles]);

  const idx = active ? pb.idx : 0;
  const file = files[idx] ?? files[0];
  const subId = active ? pb.subId : preSubId;
  const playing = active && pb.playing;
  const currentTime = active ? pb.currentTime : (file?.progress?.position_sec ?? 0);
  const duration = active && pb.duration > 0 ? pb.duration : (file?.duration_sec ?? 0);
  const rate = pb.rate;
  const volume = pb.volume;
  const completedIds = useMemo(
    () => (active ? pb.completedIds : new Set(files.filter((f) => f.progress?.is_completed).map((f) => f.id))),
    [active, pb.completedIds, files],
  );

  // 자막 로드
  useEffect(() => {
    if (subId === '') {
      setCues([]);
      setSubError(null);
      return undefined;
    }
    const ac = new AbortController();
    setSubError(null);
    apiText(`/api/v1/files/${subId}/subtitle?format=vtt`, ac.signal)
      .then((text) => {
        if (ac.signal.aborted) return;
        setCues(parseVtt(text));
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        setCues([]);
        setSubError(e instanceof Error ? e.message : String(e));
      });
    return () => ac.abort();
  }, [subId]);

  const cueIdx = useMemo(() => (cues.length ? activeCueIndex(cues, currentTime) : -1), [cues, currentTime]);

  useEffect(() => {
    activeCueRef.current?.scrollIntoView({ block: 'nearest' });
  }, [cueIdx]);

  if (!file) return <p className="muted">{t('재생할 오디오 파일이 없습니다.')}</p>;

  const start = (index: number) => {
    startPlayback('audio', workId, workTitle, files, subtitles, index, { subId, autoPlay: true });
  };

  const onTogglePlay = () => {
    if (active) togglePlay();
    else start(idx);
  };

  const onSelectTrack = (nextIdx: number, autoPlay: boolean) => {
    if (active) pbSelectTrack(nextIdx, autoPlay, true);
    else if (nextIdx >= 0 && nextIdx < files.length) start(nextIdx);
  };

  return (
    <div className="player">
      <div className="player-now">
        <div className="player-title">
          <span className="muted">
            {idx + 1} / {files.length}
          </span>{' '}
          <span title={file.file_name_ko ? file.file_name : undefined}>{displayFileName(file)}</span>
          {active && pb.error && <span className="error-text"> · {t(pb.error)}</span>}
        </div>
        <div className="player-controls">
          <button
            type="button"
            className="btn"
            onClick={() => onSelectTrack(idx - 1, playing)}
            disabled={idx <= 0}
            aria-label={t('이전 트랙')}
          >
            ⏮ {t('이전')}
          </button>
          <button type="button" className="btn btn-primary" onClick={onTogglePlay} aria-label={playing ? t('일시정지') : t('재생')}>
            {playing ? `⏸ ${t('일시정지')}` : `▶ ${t('재생')}`}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onSelectTrack(idx + 1, playing)}
            disabled={idx >= files.length - 1}
            aria-label={t('다음 트랙')}
          >
            {t('다음')} ⏭
          </button>
        </div>
        <div className="seek-row">
          <span className="time">{formatTime(currentTime)}</span>
          <input
            type="range"
            className="seek"
            min={0}
            max={duration > 0 ? duration : 0}
            step={0.1}
            value={Math.min(currentTime, duration || 0)}
            disabled={!active || duration <= 0}
            aria-label={t('재생 위치')}
            onChange={(e) => seek(Number(e.target.value))}
          />
          <span className="time">{formatTime(duration)}</span>
        </div>
        <div className="player-options">
          <label>
            {t('볼륨')}{' '}
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              aria-label={t('볼륨')}
              onChange={(e) => setVolume(Number(e.target.value))}
            />
          </label>
          <label>
            {t('배속')}{' '}
            <select value={rate} aria-label={t('재생 속도')} onChange={(e) => setRate(Number(e.target.value))}>
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r}x
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('자막')}{' '}
            <select
              value={subId}
              aria-label={t('자막 선택')}
              onChange={(e) => {
                const next = e.target.value === '' ? '' : Number(e.target.value);
                if (active) setSubId(next);
                else setPreSubId(next);
              }}
            >
              <option value="">{t('자막 없음')}</option>
              {subtitles.map((s) => (
                <option key={s.id} value={s.id}>
                  {displayFileName(s)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {subtitles.length > 0 && subId !== '' && (
        <div className="subtitle-panel" aria-live="off">
          <div className="subtitle-head">{t('자막')}</div>
          {subError ? (
            <p className="error-text">{subError}</p>
          ) : cues.length === 0 ? (
            <p className="muted">{t('자막 내용이 비어 있습니다.')}</p>
          ) : (
            <div className="subtitle-list">
              {cues.map((c, i) => (
                <div
                  key={`${c.start}-${i}`}
                  ref={i === cueIdx ? activeCueRef : null}
                  className={i === cueIdx ? 'subtitle-cue active' : 'subtitle-cue'}
                  onClick={() => {
                    if (active) seek(c.start);
                    else start(idx);
                  }}
                  title={t('클릭하면 해당 시점으로 이동')}
                >
                  <span className="cue-time">{formatTime(c.start)}</span>
                  <span className="cue-text">{c.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ol className="track-list">
        {files.map((f, i) => (
          <li key={f.id} className={i === idx ? 'track-item current' : 'track-item'}>
            <button
              type="button"
              className="track-btn"
              onClick={() => {
                if (active && i === pb.idx) togglePlay();
                else onSelectTrack(i, true);
              }}
            >
              <span className="track-no">{String(i + 1).padStart(2, '0')}</span>
              <span className="track-name" title={f.file_name_ko ? f.file_name : undefined}>
                {displayFileName(f)}
              </span>
              {completedIds.has(f.id) && (
                <span className="track-done" title={t('완료')}>
                  ✓
                </span>
              )}
              {f.is_missing && <span className="track-missing">{t('파일 없음')}</span>}
              {f.duration_sec ? <span className="track-dur">{formatTime(f.duration_sec)}</span> : null}
            </button>
            <a
              className="btn track-download"
              href={f.download_url}
              download
              aria-label={t('{name} 원본 다운로드', { name: displayFileName(f) })}
              title={t('원본 다운로드')}
            >
              ⭳
            </a>
          </li>
        ))}
      </ol>
    </div>
  );
}
