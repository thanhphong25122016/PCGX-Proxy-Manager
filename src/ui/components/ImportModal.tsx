import React, { useState } from 'react';
import { X } from 'lucide-react';
import { ProxyProtocol } from '../../shared/types';
import { api } from '../lib/api';

interface ImportModalProps {
  onClose: () => void;
  onImported: (count: number, alive: number) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({ onClose, onImported }) => {
  const [text, setText] = useState('');
  const [defaultProtocol, setDefaultProtocol] = useState<ProxyProtocol>('http');
  const [markFavorite, setMarkFavorite] = useState(false);
  const [testImmediately, setTestImmediately] = useState(true);
  const [tagsRaw, setTagsRaw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) {
      setError('Vui lòng dán ít nhất 1 dòng proxy.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tags = tagsRaw
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.importProxies({
        text,
        defaultProtocol,
        markFavorite,
        tags,
        testImmediately,
      });
      onImported(res.imported, res.alive);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi khi nhập proxy');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">Nhập danh sách Proxy thủ công (Miễn phí / Proxy riêng có User:Pass)</h2>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Đóng">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="import-textarea">
              Danh sách Proxy (mỗi dòng 1 proxy — hỗ trợ <code>ip:port</code>,{' '}
              <code>socks5://ip:port</code>, <code>http://user:pass@ip:port</code>,{' '}
              <code>ip:port:user:pass</code>)
            </label>
            <textarea
              id="import-textarea"
              className="textarea mono"
              rows={7}
              placeholder={'45.77.118.42:1080\nsocks5://user:pass@103.152.220.14:1080\n89.58.31.204:8080:myuser:mypass'}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>

          <div className="grid-2">
            <div className="field-group">
              <label className="field-label" htmlFor="import-protocol">
                Giao thức mặc định (khi dòng không ghi scheme)
              </label>
              <select
                id="import-protocol"
                className="select"
                value={defaultProtocol}
                onChange={(e) => setDefaultProtocol(e.target.value as ProxyProtocol)}
              >
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
                <option value="socks4">SOCKS4</option>
                <option value="socks5">SOCKS5</option>
              </select>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="import-tags">
                Nhãn phân loại (phân cách bằng dấu phẩy)
              </label>
              <input
                id="import-tags"
                className="input"
                type="text"
                placeholder="VD: Private, Sạch, US"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={testImmediately}
                onChange={(e) => setTestImmediately(e.target.checked)}
              />
              <span>Kiểm thử thực tế ngay khi nhập</span>
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={markFavorite}
                onChange={(e) => setMarkFavorite(e.target.checked)}
              />
              <span>Đánh dấu ★ Yêu thích ngay</span>
            </label>
          </div>

          {error && <div className="badge badge-danger">{error}</div>}

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>
              Hủy
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Đang nhập & kiểm thử...' : 'Nhập vào Kho'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
