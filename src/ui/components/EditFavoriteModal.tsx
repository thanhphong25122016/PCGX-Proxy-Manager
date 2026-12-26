import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { CheckHistoryRecord, ProxyRecord } from '../../shared/types';
import { countryCodeToFlag } from '../../shared/regions';
import { api } from '../lib/api';
import { formatRelativeTime } from '../lib/format';

interface EditFavoriteModalProps {
  proxy: ProxyRecord;
  onClose: () => void;
  onSaved: (updated: ProxyRecord) => void;
}

export const EditFavoriteModal: React.FC<EditFavoriteModalProps> = ({
  proxy,
  onClose,
  onSaved,
}) => {
  const [alias, setAlias] = useState(proxy.alias);
  const [tagsRaw, setTagsRaw] = useState(proxy.tags.join(', '));
  const [notes, setNotes] = useState(proxy.notes);
  const [isFavorite, setIsFavorite] = useState(proxy.isFavorite);
  const [history, setHistory] = useState<CheckHistoryRecord[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getProxyDetail(proxy.id)
      .then((res) => {
        if (active) setHistory(res.history);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [proxy.id]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const tags = tagsRaw
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.updateProxyMeta(proxy.id, {
        isFavorite,
        alias: alias.trim(),
        tags,
        notes: notes.trim(),
      });
      onSaved(res.proxy);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">Chi tiết & Ghi chú Proxy</h2>
            <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {countryCodeToFlag(proxy.countryCode)} {proxy.protocol.toUpperCase()}://{proxy.host}:{proxy.port}
            </div>
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Đóng">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={isFavorite}
              onChange={(e) => setIsFavorite(e.target.checked)}
            />
            <span>Lưu vào nhóm ★ Proxy Yêu thích (được bảo vệ khi dọn proxy chết)</span>
          </label>

          <div className="grid-2">
            <div className="field-group">
              <label className="field-label" htmlFor="edit-alias">
                Tên gợi nhớ (Alias)
              </label>
              <input
                id="edit-alias"
                className="input"
                type="text"
                placeholder="VD: US Tây tốc độ cao"
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="edit-tags">
                Nhãn (phân cách dấu phẩy)
              </label>
              <input
                id="edit-tags"
                className="input"
                type="text"
                placeholder="VD: Nhanh, Sạch, Dự phòng"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="edit-notes">
              Ghi chú sử dụng
            </label>
            <textarea
              id="edit-notes"
              className="textarea"
              rows={3}
              placeholder="Ghi chú website chạy mượt, thời điểm ổn định..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          <div className="field-group">
            <div className="field-label">Lịch sử kiểm thử gần nhất ({history.length})</div>
            <div className="log-box">
              <div className="log-lines" style={{ maxHeight: 130 }}>
                {history.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)' }}>Chưa có lịch sử kiểm tra.</div>
                ) : (
                  history.map((h) => (
                    <div
                      key={h.id}
                      className="mono"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        color: h.status === 'alive' ? 'var(--success)' : 'var(--danger)',
                      }}
                    >
                      <span>
                        {h.status === 'alive' ? `OK (${h.latencyMs ?? '-'}ms)` : `FAIL (${h.errorMessage || 'Timeout'})`} •{' '}
                        <span style={{ color: 'var(--text-muted)' }}>{h.targetUrl}</span>
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>{formatRelativeTime(h.checkedAt)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              Đóng
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
