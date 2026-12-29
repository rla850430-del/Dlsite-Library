import { useEffect, useState } from 'react';
import { formatTime, type MediaFile } from '../api';
import { useT } from '../i18n';
import { usePlayback } from '../playback';
import { displayFileName } from '../settings';

// 영상 플레이어 UI. 실제 <video> 요소는 전역 PlaybackProvider(영상 도크)가 소유하고,
// 이 컴포넌트의 .video-slot 자리에 겹쳐 표시된다(페이지를 벗어나면 오른쪽 아래 미니 창으로 계속 재생).
export function VideoPlayer({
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
  const { setVideoSlot, startPlayback, selectTrack, setSubId, syncFiles } = pb;
  const active = pb.kind === 'video' && pb.workId === workId;
  const [preSubId, setPreSubId] = useState<number | ''>(subtitles[0]?.id ?? '');

  useEffect(() => {
    if (active) syncFiles(workId, 'video', files, subtitles);
  }, [active, workId, files, subtitles, syncFiles]);

  const idx = active ? pb.idx : 0;
  const file = files[idx] ?? files[0];
  const subId = active ? pb.subId : preSubId;
  if (!file) return <p className="muted">{t('재생할 영상 파일이 없습니다.')}</p>;

  const start = (index: number) => {
    startPlayback('video', workId, workTitle, files, subtitles, index, { subId, autoPlay: true });
  };
  const curTime = active ? pb.currentTime : 0;
  const curDuration = active && pb.duration > 0 ? pb.duration : 0;

  return (
    <div className="player">
      <div className={active ? 'video-slot is-active' : 'video-slot'} ref={setVideoSlot}>
        {!active && (
          <button
            type="button"
            className="video-play-overlay"
            onClick={() => start(0)}
            aria-label={t('{name} 재생', { name: displayFileName(file) })}
          >
            <span className="video-play-icon" aria-hidden="true">
              ▶
            </span>
            <span>{t('영상 재생')}</span>
            <span className="muted video-play-name" title={file.file_name_ko ? file.file_name : undefined}>
              {displayFileName(file)}
            </span>
          </button>
        )}
      </div>

      <div className="player-options">
        {active && curDuration > 0 && (
          <span className="muted">
            {formatTime(curTime)} / {formatTime(curDuration)}
          </span>
        )}
        {subtitles.length > 0 && (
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
        )}
        <a className="btn" href={file.download_url} download>
          {t('원본 다운로드')}
        </a>
      </div>

      {files.length > 1 && (
        <ol className="track-list">
          {files.map((f, i) => (
            <li key={f.id} className={i === idx ? 'track-item current' : 'track-item'}>
              <button
                type="button"
                className="track-btn"
                onClick={() => {
                  if (active) {
                    if (i !== pb.idx) selectTrack(i, true, true);
                  } else {
                    start(i);
                  }
                }}
              >
                <span className="track-no">{String(i + 1).padStart(2, '0')}</span>
                <span className="track-name" title={f.file_name_ko ? f.file_name : undefined}>
                  {displayFileName(f)}
                </span>
                {f.progress?.is_completed && (
                  <span className="track-done" title={t('완료')}>
                    ✓
                  </span>
                )}
                {f.duration_sec ? <span className="track-dur">{formatTime(f.duration_sec)}</span> : null}
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
