import React, { useEffect, useState } from 'react';
import { Cookie, Download, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { BrowserCookieItem } from '../../shared/types';
import { isDesktopMode } from '../lib/api';

export interface CookieManagerModalProps {
  open: boolean;
  tabId: string | null;
  tabTitle: string;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'danger') => void;
}

export const CookieManagerModal: React.FC<CookieManagerModalProps> = ({
  open,
  tabId,
  tabTitle,
  onClose,
  onNotify,
}) => {
  const desktop = isDesktopMode();
  const [cookies, setCookies] = useState<BrowserCookieItem[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [showImport, setShowImport] = useState(false);

  const loadCookies = async () => {
    if (!desktop || !tabId || !window.pcgxDesktop) return;
    setLoading(true);
    try {
      const list = await window.pcgxDesktop.tabs.getCookies(tabId);
      setCookies(list);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi đọc cookie của tab', 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setFilter('');
      setShowImport(false);
      void loadCookies();
    }
  }, [open, tabId]);

  if (!open) return null;

  const filtered = cookies.filter((c) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      c.domain.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.value.toLowerCase().includes(q)
    );
  });

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(cookies, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pcgx-cookies-${tabId || 'tab'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`Đã xuất ${cookies.length} cookie ra JSON.`, 'success');
  };

  const handleImport = async () => {
    if (!importJson.trim()) return;
    try {
      const parsed = JSON.parse(importJson) as BrowserCookieItem[];
      if (!Array.isArray(parsed)) throw new Error('JSON phải là mảng cookie []');
      if (desktop && tabId && window.pcgxDesktop) {
        const res = await window.pcgxDesktop.tabs.setCookies(tabId, parsed);
        onNotify(`Đã nạp ${res.imported} cookie (lỗi ${res.failed}).`, 'success');
        setShowImport(false);
        setImportJson('');
        await loadCookies();
      } else {
        setCookies(parsed);
        setShowImport(false);
        setImportJson('');
        onNotify(`Đã nạp thử ${parsed.length} cookie trong chế độ xem trước Web Mode.`, 'info');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'JSON cookie không hợp lệ.', 'danger');
    }
  };

  const handleRemove = async (c: BrowserCookieItem) => {
    if (!desktop || !tabId || !window.pcgxDesktop) return;
    const cleanDomain = c.domain.replace(/^\./, '');
    const url = `${c.secure ? 'https' : 'http'}://${cleanDomain}${c.path || '/'}`;
    await window.pcgxDesktop.tabs.removeCookie(tabId, url, c.name);
    setCookies((prev) =>
      prev.filter((item) => !(item.name === c.name && item.domain === c.domain && item.path === c.path)),
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cookie size={16} style={{ color: 'var(--warning)' }} />
            Cookie Manager — {tabTitle}
          </h3>
          <button className="btn btn-icon btn-secondary" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        {!desktop && (
          <div
            style={{
              padding: '9px 11px',
              borderRadius: 6,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              fontSize: 12,
            }}
          >
            Chế độ Web Mode không thể đọc trực tiếp cookie bên trong cửa sổ Chrome/Edge tách rời. Chạy bản{' '}
            <strong>Windows Desktop (.exe)</strong> để xem, xóa và nạp Cookie JSON trực tiếp cho từng Tab tách biệt.
          </div>
        )}

        <div className="toolbar-group" style={{ justifyContent: 'space-between' }}>
          <input
            type="text"
            className="input"
            style={{ flex: 1 }}
            placeholder="Lọc theo domain hoặc tên cookie..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button className="btn btn-secondary btn-sm" onClick={() => void loadCookies()} disabled={!desktop || loading}>
            <RefreshCw size={13} /> Làm mới
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setShowImport((v) => !v)}>
            <Upload size={13} /> Nhập JSON
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleExport} disabled={cookies.length === 0}>
            <Download size={13} /> Xuất JSON
          </button>
        </div>

        {showImport && (
          <div className="field-group">
            <label className="field-label">Dán mảng Cookie JSON (định dạng EditThisCookie / PCGX)</label>
            <textarea
              className="textarea mono"
              rows={4}
              placeholder='[{"name":"session","value":"abc","domain":".example.com","path":"/","secure":true,"httpOnly":true}]'
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowImport(false)}>
                Hủy
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => void handleImport()}>
                Nạp vào Tab này
              </button>
            </div>
          </div>
        )}

        <div className="cookie-table-wrap">
          <table className="data-table" style={{ minWidth: 520 }}>
            <thead>
              <tr>
                <th>Domain</th>
                <th>Tên</th>
                <th>Giá trị</th>
                <th>Cờ</th>
                <th style={{ textAlign: 'right' }}>Xóa</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c, idx) => (
                <tr key={`${c.domain}-${c.name}-${idx}`}>
                  <td className="mono" style={{ fontSize: 11.5 }}>{c.domain}</td>
                  <td className="mono" style={{ fontWeight: 600 }}>{c.name}</td>
                  <td
                    className="mono"
                    style={{
                      maxWidth: 190,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: 'var(--text-secondary)',
                    }}
                    title={c.value}
                  >
                    {c.value}
                  </td>
                  <td style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {c.secure ? 'SSL ' : ''}
                    {c.httpOnly ? 'HttpOnly' : ''}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      className="btn btn-icon btn-secondary"
                      disabled={!desktop}
                      onClick={() => void handleRemove(c)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                    {loading ? 'Đang đọc cookie...' : 'Chưa có cookie nào trong phiên làm việc của tab này.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="modal-footer">
          <span style={{ marginRight: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>
            Tổng: <strong className="mono">{cookies.length}</strong> cookie
          </span>
          <button className="btn btn-primary" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
