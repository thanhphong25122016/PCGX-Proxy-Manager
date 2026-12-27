import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  HardDrive,
  Plus,
  Save,
  Shield,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { AppSettings, FullBackupSnapshot, MatrixTargetConfig } from '../../shared/types';
import { api } from '../lib/api';

export interface SettingsViewProps {
  settings: AppSettings | null;
  onSettingsUpdated: (settings: AppSettings) => void;
  onBackupRestored: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'danger') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onSettingsUpdated,
  onBackupRestored,
  onNotify,
}) => {
  const [autoHarvestIntervalMinutes, setAutoHarvestIntervalMinutes] = useState(
    settings?.autoHarvestIntervalMinutes ?? 0,
  );
  const [autoRecheckFavoritesMinutes, setAutoRecheckFavoritesMinutes] = useState(
    settings?.autoRecheckFavoritesMinutes ?? 60,
  );
  const [autoCleanDeadAfterFailures, setAutoCleanDeadAfterFailures] = useState(
    settings?.autoCleanDeadAfterFailures ?? 3,
  );
  const [defaultStaleThresholdMinutes, setDefaultStaleThresholdMinutes] = useState(
    settings?.defaultStaleThresholdMinutes ?? 120,
  );
  const [defaultConcurrency, setDefaultConcurrency] = useState(settings?.defaultConcurrency ?? 60);
  const [defaultTcpTimeoutMs, setDefaultTcpTimeoutMs] = useState(settings?.defaultTcpTimeoutMs ?? 2500);
  const [defaultRequestTimeoutMs, setDefaultRequestTimeoutMs] = useState(
    settings?.defaultRequestTimeoutMs ?? 6000,
  );
  const [minimizeToTray, setMinimizeToTray] = useState(settings?.minimizeToTray ?? true);
  const [autoDisableSystemProxyOnExit, setAutoDisableSystemProxyOnExit] = useState(
    settings?.autoDisableSystemProxyOnExit ?? true,
  );
  const [homeUrl, setHomeUrl] = useState(settings?.homeUrl ?? 'https://whoer.net');
  const [matrixTargets, setMatrixTargets] = useState<MatrixTargetConfig[]>(
    settings?.matrixTargets ?? [],
  );
  const [newTargetLabel, setNewTargetLabel] = useState('');
  const [newTargetUrl, setNewTargetUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!settings) return;
    setAutoHarvestIntervalMinutes(settings.autoHarvestIntervalMinutes);
    setAutoRecheckFavoritesMinutes(settings.autoRecheckFavoritesMinutes);
    setAutoCleanDeadAfterFailures(settings.autoCleanDeadAfterFailures);
    setDefaultStaleThresholdMinutes(settings.defaultStaleThresholdMinutes);
    setDefaultConcurrency(settings.defaultConcurrency);
    setDefaultTcpTimeoutMs(settings.defaultTcpTimeoutMs);
    setDefaultRequestTimeoutMs(settings.defaultRequestTimeoutMs);
    setMinimizeToTray(settings.minimizeToTray);
    setAutoDisableSystemProxyOnExit(settings.autoDisableSystemProxyOnExit);
    setHomeUrl(settings.homeUrl);
    setMatrixTargets(settings.matrixTargets ?? []);
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        autoHarvestIntervalMinutes,
        autoRecheckFavoritesMinutes,
        autoCleanDeadAfterFailures,
        defaultStaleThresholdMinutes,
        defaultConcurrency,
        defaultTcpTimeoutMs,
        defaultRequestTimeoutMs,
        minimizeToTray,
        autoDisableSystemProxyOnExit,
        homeUrl: homeUrl.trim() || 'https://whoer.net',
        matrixTargets,
      });
      onSettingsUpdated(updated);
      onNotify('Đã lưu cấu hình tự động hóa và hệ thống.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi lưu cài đặt', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleAddMatrixTarget = () => {
    const label = newTargetLabel.trim();
    const rawUrl = newTargetUrl.trim();
    if (!label || !rawUrl) return;
    const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const key = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `site-${Date.now()}`;
    setMatrixTargets((prev) => [...prev, { key, label, url: normalizedUrl }]);
    setNewTargetLabel('');
    setNewTargetUrl('');
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoring(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<FullBackupSnapshot>;
      const res = await api.importFullBackup(parsed);
      onSettingsUpdated(res.settings);
      onBackupRestored();
      onNotify(
        `Khôi phục thành công: ${res.proxiesRestored} proxy, ${res.sourcesRestored} nguồn, ${res.workspacesRestored} workspace.`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File sao lưu JSON không hợp lệ.', 'danger');
    } finally {
      setRestoring(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h2 className="page-title">Cài đặt Hệ thống &amp; Tự động hóa</h2>
          <p className="page-subtitle">
            Lập lịch tự động quét proxy, dọn proxy chết, tùy biến danh sách website kiểm thử ma trận và sao lưu/khôi phục toàn bộ dữ liệu.
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => void handleSave()} disabled={saving}>
          <Save size={14} />
          {saving ? 'Đang lưu...' : 'Lưu tất cả cài đặt'}
        </button>
      </div>

      <div className="grid-2">
        {/* Automation & Schedulers */}
        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Sliders size={14} /> Tự động hóa &amp; Lịch chạy ngầm
            </span>
          </div>

          <div className="field-group">
            <label className="field-label">Tự động quét nguồn Proxy định kỳ</label>
            <select
              className="select"
              value={autoHarvestIntervalMinutes}
              onChange={(e) => setAutoHarvestIntervalMinutes(Number(e.target.value))}
            >
              <option value={0}>Tắt (chỉ quét thủ công)</option>
              <option value={30}>Mỗi 30 phút</option>
              <option value={60}>Mỗi 1 giờ</option>
              <option value={180}>Mỗi 3 giờ</option>
              <option value={360}>Mỗi 6 giờ</option>
            </select>
          </div>

          <div className="field-group">
            <label className="field-label">Tự động kiểm tra lại danh sách Yêu thích</label>
            <select
              className="select"
              value={autoRecheckFavoritesMinutes}
              onChange={(e) => setAutoRecheckFavoritesMinutes(Number(e.target.value))}
            >
              <option value={0}>Tắt</option>
              <option value={15}>Mỗi 15 phút</option>
              <option value={30}>Mỗi 30 phút</option>
              <option value={60}>Mỗi 1 giờ</option>
              <option value={180}>Mỗi 3 giờ</option>
            </select>
          </div>

          <div className="grid-2">
            <div className="field-group">
              <label className="field-label">Tự xóa proxy chết sau N lần lỗi liên tiếp</label>
              <input
                type="number"
                className="input mono"
                min={0}
                max={20}
                value={autoCleanDeadAfterFailures}
                onChange={(e) => setAutoCleanDeadAfterFailures(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>
            <div className="field-group">
              <label className="field-label">Ngưỡng cảnh báo cũ (phút)</label>
              <input
                type="number"
                className="input mono"
                min={10}
                max={4320}
                value={defaultStaleThresholdMinutes}
                onChange={(e) =>
                  setDefaultStaleThresholdMinutes(Math.max(10, Number(e.target.value) || 120))
                }
              />
            </div>
          </div>

          <div className="grid-3">
            <div className="field-group">
              <label className="field-label">Luồng quét</label>
              <input
                type="number"
                className="input mono"
                min={5}
                max={200}
                value={defaultConcurrency}
                onChange={(e) => setDefaultConcurrency(Math.max(5, Number(e.target.value) || 60))}
              />
            </div>
            <div className="field-group">
              <label className="field-label">TCP Timeout (ms)</label>
              <input
                type="number"
                className="input mono"
                min={800}
                max={10000}
                value={defaultTcpTimeoutMs}
                onChange={(e) => setDefaultTcpTimeoutMs(Math.max(800, Number(e.target.value) || 2500))}
              />
            </div>
            <div className="field-group">
              <label className="field-label">HTTP Timeout (ms)</label>
              <input
                type="number"
                className="input mono"
                min={2000}
                max={20000}
                value={defaultRequestTimeoutMs}
                onChange={(e) =>
                  setDefaultRequestTimeoutMs(Math.max(2000, Number(e.target.value) || 6000))
                }
              />
            </div>
          </div>
        </div>

        {/* Desktop Tray, System Proxy Safety & Home URL */}
        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Shield size={14} /> An toàn Windows Desktop &amp; System Tray
            </span>
          </div>

          <label className="toggle-row" style={{ cursor: 'pointer' }}>
            <div>
              <div className="toggle-row-title">Thu nhỏ xuống Khay hệ thống (System Tray) khi đóng cửa sổ</div>
              <div className="toggle-row-desc">
                Giữ Local Proxy Gateway và lịch quét ngầm chạy nền khi nhấn nút X. Bấm chuột phải vào biểu tượng khay để thoát hẳn.
              </div>
            </div>
            <input
              type="checkbox"
              checked={minimizeToTray}
              onChange={(e) => setMinimizeToTray(e.target.checked)}
            />
          </label>

          <label className="toggle-row" style={{ cursor: 'pointer' }}>
            <div>
              <div className="toggle-row-title">Tự tắt Windows System Proxy khi thoát ứng dụng</div>
              <div className="toggle-row-desc">
                Đảm bảo Windows không bao giờ bị mất mạng sau khi bạn đóng hoàn toàn PCGX Proxy Manager.
              </div>
            </div>
            <input
              type="checkbox"
              checked={autoDisableSystemProxyOnExit}
              onChange={(e) => setAutoDisableSystemProxyOnExit(e.target.checked)}
            />
          </label>

          <div className="field-group">
            <label className="field-label">Trang mặc định khi mở Tab Trình duyệt mới</label>
            <input
              type="text"
              className="input mono"
              value={homeUrl}
              onChange={(e) => setHomeUrl(e.target.value)}
              placeholder="https://whoer.net"
            />
          </div>
        </div>
      </div>

      {/* Site Matrix Targets + Full Snapshot Backup */}
      <div className="grid-2">
        <div className="panel-card">
          <div className="panel-heading">
            <span>Ma trận Website Kiểm thử Khả năng Mở khóa (Site Matrix)</span>
            <span className="mono">{matrixTargets.length} mục tiêu</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {matrixTargets.map((item, idx) => (
              <div className="source-item" key={`${item.key}-${idx}`}>
                <div style={{ minWidth: 0 }}>
                  <div className="source-name">{item.label}</div>
                  <div className="source-meta mono">{item.url}</div>
                </div>
                <button
                  className="btn btn-icon btn-secondary"
                  title="Xóa mục tiêu"
                  onClick={() => setMatrixTargets((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              className="input"
              style={{ width: 120 }}
              placeholder="Tên (VD: FB)"
              value={newTargetLabel}
              onChange={(e) => setNewTargetLabel(e.target.value)}
            />
            <input
              type="text"
              className="input mono"
              style={{ flex: 1 }}
              placeholder="https://example.com"
              value={newTargetUrl}
              onChange={(e) => setNewTargetUrl(e.target.value)}
            />
            <button className="btn btn-secondary" onClick={handleAddMatrixTarget}>
              <Plus size={14} /> Thêm
            </button>
          </div>
        </div>

        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <HardDrive size={14} /> Sao lưu &amp; Khôi phục Toàn bộ Hệ thống
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Xuất một tệp JSON duy nhất chứa toàn bộ kho Proxy, danh sách Yêu thích, Nguồn quét tùy chỉnh, Workspaces trình duyệt, Bookmarks và Cấu hình Gateway để chuyển máy nhanh chóng.
          </p>
          <div className="toolbar-group" style={{ marginTop: 4 }}>
            <a className="btn btn-primary" href={api.exportFullBackupUrl()} download>
              <Download size={14} />
              Xuất Bản sao lưu (.json)
            </a>
            <button
              className="btn btn-secondary"
              onClick={() => fileInputRef.current?.click()}
              disabled={restoring}
            >
              <Upload size={14} />
              {restoring ? 'Đang khôi phục...' : 'Khôi phục từ file JSON'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => void handleRestoreFile(e)}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
