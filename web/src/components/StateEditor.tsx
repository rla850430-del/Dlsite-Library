import { useEffect, useState } from 'react';
import { apiRequest, STATUS_LABELS, USER_STATUSES, type UserState, type WorkDetail } from '../api';
import { useT } from '../i18n';
import { Stars } from './ui';

// 사용자 상태(상태/별점/메모) 편집 + 사용자 태그 추가/삭제
export function StateEditor({ work, onUpdated }: { work: WorkDetail; onUpdated: (detail: WorkDetail) => void }) {
  const t = useT();
  const [status, setStatus] = useState<UserState['status']>(work.user_state.status);
  const [memo, setMemo] = useState(work.user_state.memo ?? '');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [toastErr, setToastErr] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [tagBusy, setTagBusy] = useState(false);

  useEffect(() => {
    setStatus(work.user_state.status);
    setMemo(work.user_state.memo ?? '');
  }, [work.id, work.user_state.status, work.user_state.memo]);

  const showToast = (msg: string, err = false) => {
    setToast(msg);
    setToastErr(err);
    window.setTimeout(() => setToast(null), 2500);
  };

  const patchState = async (body: Record<string, unknown>, okMsg: string) => {
    setSaving(true);
    try {
      const detail = await apiRequest<WorkDetail>(`/api/v1/works/${work.id}/state`, { method: 'PATCH', body });
      onUpdated(detail);
      showToast(okMsg);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), true);
      // 실패 시 서버에 저장된 값으로 되돌린다
      setStatus(work.user_state.status);
      setMemo(work.user_state.memo ?? '');
    } finally {
      setSaving(false);
    }
  };

  const addTag = async () => {
    const name = newTag.trim();
    if (!name) return;
    setTagBusy(true);
    try {
      await apiRequest(`/api/v1/works/${work.id}/tags`, { method: 'POST', body: { name } });
      setNewTag('');
      const detail = await apiRequest<WorkDetail>(`/api/v1/works/${work.id}`);
      onUpdated(detail);
      showToast(t('태그를 추가했습니다.'));
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setTagBusy(false);
    }
  };

  const removeTag = async (tagId: number) => {
    setTagBusy(true);
    try {
      await apiRequest(`/api/v1/works/${work.id}/tags/${tagId}`, { method: 'DELETE' });
      const detail = await apiRequest<WorkDetail>(`/api/v1/works/${work.id}`);
      onUpdated(detail);
      showToast(t('태그를 삭제했습니다.'));
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setTagBusy(false);
    }
  };

  const rating = work.user_state.rating;

  return (
    <section className="panel state-editor" aria-label={t('내 상태와 태그')}>
      <h2>{t('내 상태')}</h2>
      <div className="state-row">
        <label className="field">
          <span>{t('상태')}</span>
          <select
            value={status}
            disabled={saving}
            onChange={(e) => {
              const v = e.target.value as UserState['status'];
              setStatus(v);
              void patchState({ status: v }, t('상태를 저장했습니다.'));
            }}
          >
            {USER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(STATUS_LABELS[s] || s)}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>{t('별점')}</span>
          <Stars
            value={rating}
            onChange={(v) =>
              void patchState(
                { rating: v },
                v === null ? t('별점을 해제했습니다.') : t('별점 {v}점을 저장했습니다.', { v }),
              )
            }
          />
        </div>
      </div>

      <div className="field memo-field">
        <label htmlFor="memo-input">{t('메모')}</label>
        <textarea
          id="memo-input"
          className="input memo-input"
          rows={3}
          value={memo}
          placeholder={t('이 작품에 대한 메모')}
          onChange={(e) => setMemo(e.target.value)}
        />
        <div className="field-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || memo === (work.user_state.memo ?? '')}
            onClick={() => void patchState({ memo: memo === '' ? null : memo }, t('메모를 저장했습니다.'))}
          >
            {t('메모 저장')}
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving || memo === (work.user_state.memo ?? '')}
            onClick={() => setMemo(work.user_state.memo ?? '')}
          >
            {t('되돌리기')}
          </button>
        </div>
      </div>

      <div className="field">
        <span>{t('사용자 태그')}</span>
        <div className="chips">
          {work.tags.filter((tag) => tag.source === 'user').length === 0 && (
            <span className="muted">{t('아직 사용자 태그가 없습니다.')}</span>
          )}
          {work.tags
            .filter((tag) => tag.source === 'user')
            .map((tag) => (
              <span key={tag.id} className="chip chip-user">
                {tag.name}
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={t('{name} 태그 삭제', { name: tag.name })}
                  disabled={tagBusy}
                  onClick={() => void removeTag(tag.id)}
                >
                  ×
                </button>
              </span>
            ))}
        </div>
        <form
          className="tag-add-row"
          onSubmit={(e) => {
            e.preventDefault();
            void addTag();
          }}
        >
          <input
            className="input"
            type="text"
            value={newTag}
            maxLength={100}
            placeholder={t('새 사용자 태그')}
            onChange={(e) => setNewTag(e.target.value)}
          />
          <button type="submit" className="btn" disabled={tagBusy || newTag.trim() === ''}>
            {t('추가')}
          </button>
        </form>
      </div>

      {toast && (
        <div className={toastErr ? 'toast toast-error' : 'toast'} role="status">
          {toast}
        </div>
      )}
    </section>
  );
}
