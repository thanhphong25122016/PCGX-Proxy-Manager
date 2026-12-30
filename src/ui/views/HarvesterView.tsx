import React, { useEffect, useState } from 'react';
import { Pause, Play, Plus, Square, Trash2 } from 'lucide-react';
import {
  ProxyProtocol,
  ProxySource,
  ProxySourceType,
  ScanProgress,
} from '../../shared/types';
import { api } from '../lib/api';

interface HarvesterViewProps {
  scanProgress: ScanProgress;
  onScanProgressChange: (p: ScanProgress) => void;
  onToast: (msg: string, tone?: 'success' | 'warning' | 'danger') => void;
}

export const HarvesterView: React.FC<HarvesterViewProps> = ({
  scanProgress,
  onScanProgressChange,
  onToast,
}) => {
  const [sources, setSources] = useState<ProxySource[]>([]);
  const [selectedProtocols, setSelectedProtocols] = useState<ProxyProtocol[]>([
    'http',
    'https',
    'socks4',
    'socks5',
  ]);
  const [concurrency, setConcurrency] = useState(60);
  const [tcpTimeoutMs, setTcpTimeoutMs] = useState(2500);
  const [requestTimeoutMs, setRequestTimeoutMs] = useState(6000);
  const [maxCandidatesPerSource, setMaxCandidatesPerSource] = useState(300);
  const [checkHttps, setCheckHttps] = useState(true);
  const [saveAliveOnly, setSaveAliveOnly] = useState(true);

  const [showAddSource, setShowAddSource] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newType, setNewType] = useState<ProxySourceType>('text');
  const [newProto, setNewProto] = useState<ProxyProtocol | 'mixed'>('http');

  const toggleProtocol = (proto: ProxyProtocol) => {
    setSelectedProtocols((prev) =>
      prev.includes(proto) ? prev.filter((p) => p !== proto) : [...prev, proto],
    );
  };

  const loadSources = async () => {
    try {
      const res = await api.listSources();
      setSources(res.sources);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadSources();
  }, [scanProgress.finishedAt]);

  const handleToggleSource = async (src: ProxySource) => {
    try {
      const res = await api.updateSource(src.id, { enabled: !src.enabled });
      setSources((prev) => prev.map((s) => (s.id === src.id ? res.source : s)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi cập nhật nguồn', 'danger');
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.addSource({
        name: newName,
        url: newUrl,
        sourceType: newType,
        defaultProtocol: newProto,
      });
      setSources((prev) => [res.source, ...prev]);
      setNewName('');
      setNewUrl('');
      setShowAddSource(false);
      onToast(`Đã thêm nguồn dò tìm: ${res.source.name}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'URL hoặc tên nguồn không hợp lệ', 'danger');
    }
  };

  const handleDeleteSource = async (src: ProxySource) => {
    try {
      await api.deleteSource(src.id);
      setSources((prev) => prev.filter((s) => s.id !== src.id));
      onToast(`Đã xóa nguồn: ${src.name}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi xóa nguồn', 'danger');
    }
  };

  const handleStart = async () => {
    if (selectedProtocols.length === 0) {
      onToast('Vui lòng chọn ít nhất 1 giao thức cần dò tìm (HTTP/HTTPS/SOCKS4/SOCKS5)', 'warning');
      return;
    }
    try {
      const p = await api.startScan({
        protocols: selectedProtocols,
        concurrency,
        tcpTimeoutMs,
        requestTimeoutMs,
        maxCandidatesPerSource,
        checkHttps,
        saveAliveOnly,
      });
      onScanProgressChange(p);
      onToast('Đã khởi chạy đường ống Dò tìm & Kiểm thử đa tầng');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Không thể bắt đầu quét', 'danger');
    }
  };

  const handlePauseResume = async () => {
    try {
      const p = scanProgress.paused ? await api.resumeScan() : await api.pauseScan();
      onScanProgressChange(p);
      onToast(p.paused ? 'Đã tạm dừng quét proxy' : 'Đã tiếp tục quét proxy', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi tạm dừng/tiếp tục', 'danger');
    }
  };

  const handleStop = async () => {
    try {
      const p = await api.stopScan();
      onScanProgressChange(p);
      onToast('Đã dừng hẳn tiến trình quét proxy', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi dừng quét', 'danger');
    }
  };

  const progressPct =
    scanProgress.deduplicated > 0
      ? Math.min(100, Math.round((scanProgress.testedCount / scanProgress.deduplicated) * 100))
      : scanProgress.totalSources > 0
        ? Math.min(25, Math.round((scanProgress.completedSources / scanProgress.totalSources) * 25))
        : 0;

  const enabledCount = sources.filter((s) => s.enabled).length;

  return (
    <section id="view-harvester" className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Dò tìm & Kiểm thử Proxy Chủ động</h1>
          <p className="page-subtitle">
            Thu thập đa nguồn từ Internet, khử trùng lặp, kiểm thử song song qua 3 tầng (TCP → Handshake → Judge & GeoIP) và tự động cập nhật vào Kho Proxy.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!scanProgress.running ? (
            <button
              id="btn-start-scan"
              type="button"
              className="btn btn-primary"
              onClick={() => void handleStart()}
              disabled={enabledCount === 0}
            >
              <Play size={14} />
              <span>Bắt đầu Dò tìm & Test ({enabledCount} nguồn)</span>
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={() => void handlePauseResume()}>
                {scanProgress.paused ? <Play size={14} /> : <Pause size={14} />}
                <span>{scanProgress.paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void handleStop()}>
                <Square size={14} />
                <span>Dừng hẳn</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sources + Engine Parameters */}
      <div className="harvester-layout">
        <div className="panel-card">
          <div className="panel-heading">
            <span>Nguồn thu thập Internet ({enabledCount}/{sources.length} đang bật)</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowAddSource((v) => !v)}
            >
              <Plus size={13} />
              <span>Thêm nguồn riêng</span>
            </button>
          </div>

          {showAddSource && (
            <form
              onSubmit={handleAddSource}
              className="card"
              style={{ padding: 10, background: 'var(--bg-input)', display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div className="grid-2">
                <input
                  className="input"
                  placeholder="Tên nguồn (VD: My Feed)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  required
                />
                <input
                  className="input mono"
                  placeholder="https://example.com/proxies.txt"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  className="select"
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as ProxySourceType)}
                >
                  <option value="text">Danh sách Text (ip:port)</option>
                  <option value="html-table">Bảng HTML</option>
                  <option value="json-geonode">JSON GeoNode</option>
                  <option value="json-proxyscrape">JSON ProxyScrape</option>
                  <option value="custom">Tự động nhận diện</option>
                </select>
                <select
                  className="select"
                  value={newProto}
                  onChange={(e) => setNewProto(e.target.value as ProxyProtocol | 'mixed')}
                >
                  <option value="http">HTTP</option>
                  <option value="https">HTTPS</option>
                  <option value="socks4">SOCKS4</option>
                  <option value="socks5">SOCKS5</option>
                  <option value="mixed">Hỗn hợp</option>
                </select>
                <button type="submit" className="btn btn-sm btn-primary">
                  Lưu nguồn
                </button>
              </div>
            </form>
          )}

          <div className="source-grid">
            {sources.map((src) => {
              const ratio =
                src.totalFetched > 0
                  ? `${((src.totalAlive / src.totalFetched) * 100).toFixed(1)}%`
                  : 'Mới';
              const isCustom = src.id.startsWith('custom-');
              return (
                <div key={src.id} className="source-item">
                  <label className="source-item-main">
                    <input
                      type="checkbox"
                      checked={src.enabled}
                      onChange={() => void handleToggleSource(src)}
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div className="source-name" title={src.url}>
                        {src.name}
                      </div>
                      <div className="source-meta">
                        {src.sourceType} • {src.defaultProtocol.toUpperCase()}
                      </div>
                    </div>
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <span
                      className={`badge mono ${src.totalAlive > 0 ? 'badge-success' : ''}`}
                      title={`Sống ${src.totalAlive} / ${src.totalFetched} đã cào`}
                    >
                      {ratio}
                    </span>
                    {isCustom && (
                      <button
                        type="button"
                        className="btn btn-sm btn-icon btn-ghost"
                        onClick={() => void handleDeleteSource(src)}
                        title="Xóa nguồn tùy chỉnh"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Engine Pipeline Controls */}
        <div className="panel-card">
          <div className="panel-heading">
            <span>Cấu hình Đường ống Kiểm thử</span>
          </div>

          <div className="field-group">
            <span className="field-label">Giao thức thu thập & kiểm thử</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {(['http', 'https', 'socks4', 'socks5'] as ProxyProtocol[]).map((proto) => (
                <label key={proto} className="checkbox-label mono">
                  <input
                    type="checkbox"
                    checked={selectedProtocols.includes(proto)}
                    onChange={() => toggleProtocol(proto)}
                  />
                  <span>{proto.toUpperCase()}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span>Luồng đồng thời (Workers)</span>
              <strong className="mono">{concurrency} luồng</strong>
            </div>
            <input
              type="range"
              min={10}
              max={200}
              step={10}
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value))}
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span>Tầng 0 — TCP Pre-Check Timeout</span>
              <strong className="mono">{(tcpTimeoutMs / 1000).toFixed(1)}s</strong>
            </div>
            <input
              type="range"
              min={1000}
              max={6000}
              step={500}
              value={tcpTimeoutMs}
              onChange={(e) => setTcpTimeoutMs(Number(e.target.value))}
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span>Tầng 1/2 — Proxy Handshake Timeout</span>
              <strong className="mono">{(requestTimeoutMs / 1000).toFixed(1)}s</strong>
            </div>
            <input
              type="range"
              min={3000}
              max={15000}
              step={1000}
              value={requestTimeoutMs}
              onChange={(e) => setRequestTimeoutMs(Number(e.target.value))}
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span>Giới hạn ứng viên mỗi nguồn</span>
              <strong className="mono">{maxCandidatesPerSource}</strong>
            </div>
            <input
              type="range"
              min={50}
              max={1000}
              step={50}
              value={maxCandidatesPerSource}
              onChange={(e) => setMaxCandidatesPerSource(Number(e.target.value))}
            />
          </div>

          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={checkHttps}
              onChange={(e) => setCheckHttps(e.target.checked)}
            />
            <span>Kiểm tra hỗ trợ HTTPS (CONNECT 443)</span>
          </label>

          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={saveAliveOnly}
              onChange={(e) => setSaveAliveOnly(e.target.checked)}
            />
            <span>Chỉ lưu Proxy Sống (Alive) vào Kho chính</span>
          </label>
        </div>
      </div>

      {/* Live Telemetry & Stream */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              className={`dot ${
                scanProgress.running
                  ? scanProgress.paused
                    ? 'dot-warning'
                    : 'dot-success pulse-live'
                  : scanProgress.phase === 'completed'
                    ? 'dot-success'
                    : 'dot-muted'
              }`}
            />
            <strong>
              {scanProgress.running
                ? scanProgress.paused
                  ? 'Đang tạm dừng đường ống kiểm thử'
                  : `Đang ${scanProgress.phase === 'fetching' ? 'thu thập nguồn' : 'kiểm thử trực tiếp'} (${scanProgress.completedSources}/${scanProgress.totalSources} nguồn • ${scanProgress.ratePerSec} proxy/giây)`
                : scanProgress.phase === 'completed'
                  ? `Hoàn tất — đã tìm thấy ${scanProgress.aliveFound} proxy sống và cập nhật vào Kho Proxy`
                  : scanProgress.phase === 'stopped'
                    ? `Đã dừng — tìm thấy ${scanProgress.aliveFound} proxy sống`
                    : 'Sẵn sàng thu thập và kiểm thử tự động'}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {scanProgress.running && (
              <>
                <button type="button" className="btn btn-sm" onClick={() => void handlePauseResume()}>
                  {scanProgress.paused ? <Play size={12} /> : <Pause size={12} />}
                  <span>{scanProgress.paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleStop()}>
                  <Square size={12} />
                  <span>Dừng hẳn</span>
                </button>
              </>
            )}
            <span className="mono" style={{ fontWeight: 600 }}>
              {progressPct}%
            </span>
          </div>
        </div>

        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        <div className="grid-5">
          <div className="stat-tile">
            <div className="stat-tile-label">Đã thu thập (Raw)</div>
            <div className="stat-tile-val mono">{scanProgress.rawFetched}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-tile-label">Sau khử trùng lặp</div>
            <div className="stat-tile-val mono">{scanProgress.deduplicated}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-tile-label">Qua tầng TCP</div>
            <div className="stat-tile-val mono">{scanProgress.tcpPassed}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-tile-label">Sống & Đã lưu</div>
            <div className="stat-tile-val mono" style={{ color: 'var(--success)' }}>
              {scanProgress.aliveFound}
            </div>
          </div>
          <div className="stat-tile">
            <div className="stat-tile-label">Đã loại (Chết)</div>
            <div className="stat-tile-val mono" style={{ color: 'var(--danger)' }}>
              {scanProgress.deadCount}
            </div>
          </div>
        </div>

        <div className="log-box">
          <div className="log-header">
            <span>Nhật ký kiểm thử trực tiếp (Live Verification Stream)</span>
            <span className="mono">
              Đã test: {scanProgress.testedCount} / {scanProgress.deduplicated}
            </span>
          </div>
          <div className="log-lines mono">
            {scanProgress.recentLogs.length === 0 ? (
              <div className="log-line-info">
                [Hệ thống] Bấm &ldquo;Bắt đầu Dò tìm &amp; Test&rdquo; để cào proxy miễn phí từ Internet và tự động kiểm thử ngay lập tức.
              </div>
            ) : (
              scanProgress.recentLogs.map((log, idx) => (
                <div key={`${log.ts}-${idx}`} className={`log-line-${log.level}`}>
                  <span style={{ opacity: 0.55, marginRight: 6 }}>
                    {new Date(log.ts).toLocaleTimeString('vi-VN')}
                  </span>
                  {log.message}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
