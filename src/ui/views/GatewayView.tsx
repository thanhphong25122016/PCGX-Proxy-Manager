import React, { useEffect, useState } from 'react';
import {
  Activity,
  Copy,
  Globe,
  PinOff,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  Terminal,
} from 'lucide-react';
import {
  GatewayPoolFilter,
  GatewayRoutingMode,
  GatewayStatus,
} from '../../shared/types';
import { countryCodeToFlag } from '../../shared/regions';
import { api } from '../lib/api';
import { formatBytes, formatSpeed } from '../lib/format';

export interface GatewayViewProps {
  gatewayStatus: GatewayStatus | null;
  onStatusUpdated: (status: GatewayStatus) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'danger') => void;
}

export const GatewayView: React.FC<GatewayViewProps> = ({
  gatewayStatus,
  onStatusUpdated,
  onNotify,
}) => {
  const [busy, setBusy] = useState(false);
  const [httpPort, setHttpPort] = useState<number>(gatewayStatus?.config.httpPort ?? 10808);
  const [socksPort, setSocksPort] = useState<number>(gatewayStatus?.config.socksPort ?? 10809);
  const [routingMode, setRoutingMode] = useState<GatewayRoutingMode>(
    gatewayStatus?.config.routingMode ?? 'sticky',
  );
  const [poolFilter, setPoolFilter] = useState<GatewayPoolFilter>(
    gatewayStatus?.config.poolFilter ?? 'grade-sa',
  );
  const [rotateIntervalMinutes, setRotateIntervalMinutes] = useState<number>(
    gatewayStatus?.config.rotateIntervalMinutes ?? 5,
  );
  const [rotateEveryRequests, setRotateEveryRequests] = useState<number>(
    gatewayStatus?.config.rotateEveryRequests ?? 25,
  );
  const [autoFailover, setAutoFailover] = useState<boolean>(
    gatewayStatus?.config.autoFailover ?? true,
  );

  useEffect(() => {
    if (!gatewayStatus) {
      void api.gatewayStatus().then(onStatusUpdated).catch(() => {});
      return;
    }
    setHttpPort(gatewayStatus.config.httpPort);
    setSocksPort(gatewayStatus.config.socksPort);
    setRoutingMode(gatewayStatus.config.routingMode);
    setPoolFilter(gatewayStatus.config.poolFilter);
    setRotateIntervalMinutes(gatewayStatus.config.rotateIntervalMinutes);
    setRotateEveryRequests(gatewayStatus.config.rotateEveryRequests);
    setAutoFailover(gatewayStatus.config.autoFailover);
  }, [gatewayStatus]);

  const handleToggleRunning = async () => {
    setBusy(true);
    try {
      if (gatewayStatus?.running) {
        const st = await api.gatewayStop();
        onStatusUpdated(st);
        onNotify('Đã dừng Local Proxy Gateway.', 'info');
      } else {
        const st = await api.gatewayStart({
          httpPort,
          socksPort,
          routingMode,
          poolFilter,
          rotateIntervalMinutes,
          rotateEveryRequests,
          autoFailover,
        });
        onStatusUpdated(st);
        onNotify(
          `Local Proxy Gateway đang chạy tại 127.0.0.1:${st.httpPort} (HTTP) & :${st.socksPort} (SOCKS5).`,
          'success',
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi điều khiển Gateway', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConfig = async () => {
    setBusy(true);
    try {
      const st = await api.gatewayUpdateConfig({
        httpPort,
        socksPort,
        routingMode,
        poolFilter,
        rotateIntervalMinutes,
        rotateEveryRequests,
        autoFailover,
      });
      onStatusUpdated(st);
      onNotify('Đã cập nhật cấu hình Local Proxy Gateway.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể lưu cấu hình Gateway', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleRotateNow = async () => {
    setBusy(true);
    try {
      const res = await api.gatewayRotate();
      onStatusUpdated(res.status);
      if (res.activeProxy) {
        onNotify(
          `Đã xoay đầu ra Gateway sang ${res.activeProxy.host}:${res.activeProxy.port} (${res.activeProxy.countryName}).`,
          'success',
        );
      } else {
        onNotify('Không có proxy sống khả dụng trong pool hiện tại.', 'danger');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi xoay IP Gateway', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleUnpin = async () => {
    try {
      const st = await api.gatewayPin(null);
      onStatusUpdated(st);
      onNotify('Đã gỡ ghim proxy cố định, quay về chế độ chọn từ pool.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi gỡ ghim', 'danger');
    }
  };

  const handleToggleSystemProxy = async () => {
    if (!gatewayStatus) return;
    setBusy(true);
    try {
      const res = await api.gatewayToggleSystemProxy(!gatewayStatus.systemProxyEnabled);
      onStatusUpdated(res.status);
      if (res.error) {
        onNotify(res.error, 'danger');
      } else {
        onNotify(
          res.enabled
            ? `Đã BẬT Windows System Proxy qua 127.0.0.1:${res.status.httpPort}.`
            : 'Đã TẮT Windows System Proxy an toàn.',
          'success',
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi cấu hình System Proxy', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Đã sao chép ${label}: ${text}`, 'success');
    } catch {
      onNotify('Không thể truy cập clipboard.', 'danger');
    }
  };

  const activeHttpPort = gatewayStatus?.httpPort ?? httpPort;
  const activeSocksPort = gatewayStatus?.socksPort ?? socksPort;
  const activeProxy = gatewayStatus?.activeProxy ?? null;
  const isRunning = Boolean(gatewayStatus?.running);

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h2 className="page-title">Local Proxy Gateway &amp; Windows System Proxy</h2>
          <p className="page-subtitle">
            Mở một địa chỉ cục bộ duy nhất cho toàn bộ ứng dụng bên ngoài (Chrome, Telegram, cURL, Python, Antidetect) với cơ chế tự động xoay IP và Auto-Failover.
          </p>
        </div>
        <div className="toolbar-group">
          <button
            className="btn btn-secondary"
            onClick={() => void handleRotateNow()}
            disabled={busy}
          >
            <RotateCw size={14} />
            Xoay IP ngay
          </button>
          <button
            className={`btn ${isRunning ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => void handleToggleRunning()}
            disabled={busy}
          >
            <Power size={14} />
            {isRunning ? 'Dừng Gateway' : 'Khởi chạy Gateway'}
          </button>
        </div>
      </div>

      {/* Live Endpoint Cards */}
      <div className="grid-2">
        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Server size={14} /> Điểm kết nối Cục bộ (Local Endpoints)
            </span>
            <span className={`badge ${isRunning ? 'badge-success' : 'badge-neutral'}`}>
              <span className={`dot ${isRunning ? 'dot-success pulse-live' : 'dot-muted'}`} />
              {isRunning ? 'ĐANG LẮNG NGHE' : 'ĐANG TẮT'}
            </span>
          </div>

          <div className="gw-endpoint-card">
            <div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>
                HTTP / HTTPS CONNECT Proxy
              </div>
              <div className="gw-endpoint-addr mono">http://127.0.0.1:{activeHttpPort}</div>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void copyText(`http://127.0.0.1:${activeHttpPort}`, 'HTTP Gateway')}
            >
              <Copy size={13} /> Copy
            </button>
          </div>

          <div className="gw-endpoint-card">
            <div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>
                SOCKS5 Proxy (RFC 1928)
              </div>
              <div className="gw-endpoint-addr mono">socks5://127.0.0.1:{activeSocksPort}</div>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void copyText(`socks5://127.0.0.1:${activeSocksPort}`, 'SOCKS5 Gateway')}
            >
              <Copy size={13} /> Copy
            </button>
          </div>

          {/* Windows System Proxy Switch */}
          <div className="toggle-row">
            <div>
              <div className="toggle-row-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Shield size={14} style={{ color: 'var(--accent)' }} />
                Windows System Proxy (Toàn hệ thống)
              </div>
              <div className="toggle-row-desc">
                {gatewayStatus?.systemProxySupported
                  ? 'Định tuyến toàn bộ trình duyệt/app Windows qua 127.0.0.1:' + activeHttpPort + ' (tự tắt khi thoát app).'
                  : 'Chỉ khả dụng trên bản Windows Desktop (.exe); trên Linux/Docker hãy cấu hình app kết nối trực tiếp tới cổng trên.'}
              </div>
            </div>
            <button
              className={`btn btn-sm ${gatewayStatus?.systemProxyEnabled ? 'btn-danger' : 'btn-secondary'}`}
              disabled={busy || !gatewayStatus?.systemProxySupported}
              onClick={() => void handleToggleSystemProxy()}
            >
              {gatewayStatus?.systemProxyEnabled ? 'Đang BẬT — Tắt' : 'Bật System Proxy'}
            </button>
          </div>
        </div>

        {/* Active Upstream & Telemetry */}
        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Globe size={14} /> Proxy Đầu ra Hiện tại (Active Upstream)
            </span>
            <span className="mono">Pool: {gatewayStatus?.poolSize ?? 0} proxy</span>
          </div>

          {activeProxy ? (
            <div
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 7,
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 18 }}>{countryCodeToFlag(activeProxy.countryCode)}</span>
                  <div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {activeProxy.protocol.toUpperCase()}://{activeProxy.host}:{activeProxy.port}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {activeProxy.countryName}
                      {activeProxy.city ? ` • ${activeProxy.city}` : ''}
                      {activeProxy.isp ? ` • ${activeProxy.isp}` : ''}
                    </div>
                  </div>
                </div>
                <span className={`grade-badge grade-${activeProxy.qualityGrade}`}>
                  Hạng {activeProxy.qualityGrade} ({activeProxy.qualityScore})
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                  Ping: {activeProxy.latencyMs != null ? `${activeProxy.latencyMs}ms` : '—'} • Tốc độ:{' '}
                  {formatSpeed(activeProxy.speedKbps)}
                </span>
                {gatewayStatus?.config.pinnedProxyId && (
                  <button className="btn btn-secondary btn-sm" onClick={() => void handleUnpin()}>
                    <PinOff size={12} /> Gỡ ghim
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="empty-state" style={{ padding: '20px 10px' }}>
              <span>Chưa có proxy sống nào trong pool đã chọn. Hãy quét proxy hoặc đổi bộ lọc pool.</span>
            </div>
          )}

          <div className="grid-3" style={{ gap: 8 }}>
            <div className="stat-tile">
              <div className="stat-tile-label">Tổng Request</div>
              <div className="stat-tile-val mono">{gatewayStatus?.totalRequests ?? 0}</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {gatewayStatus?.requestsPerMin ?? 0} req/phút
              </div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Lưu lượng</div>
              <div className="stat-tile-val mono" style={{ fontSize: 16 }}>
                {formatBytes((gatewayStatus?.bytesIn ?? 0) + (gatewayStatus?.bytesOut ?? 0))}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                ↓ {formatBytes(gatewayStatus?.bytesIn ?? 0)} / ↑ {formatBytes(gatewayStatus?.bytesOut ?? 0)}
              </div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Auto-Failover</div>
              <div className="stat-tile-val mono" style={{ color: 'var(--warning)' }}>
                {gatewayStatus?.failoverCount ?? 0}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>lần tự cứu kết nối</div>
            </div>
          </div>
        </div>
      </div>

      {/* Routing Rules + Integration Snippet */}
      <div className="harvester-layout">
        <div className="panel-card">
          <div className="panel-heading">
            <span>Cấu hình Định tuyến &amp; Xoay IP Tự động</span>
            <button className="btn btn-primary btn-sm" onClick={() => void handleSaveConfig()} disabled={busy}>
              <RefreshCw size={12} /> Áp dụng cấu hình
            </button>
          </div>

          <div className="grid-2">
            <div className="field-group">
              <label className="field-label">Cổng HTTP/HTTPS cục bộ</label>
              <input
                type="number"
                className="input mono"
                min={1024}
                max={65535}
                value={httpPort}
                onChange={(e) => setHttpPort(Number(e.target.value) || 10808)}
              />
            </div>
            <div className="field-group">
              <label className="field-label">Cổng SOCKS5 cục bộ</label>
              <input
                type="number"
                className="input mono"
                min={1024}
                max={65535}
                value={socksPort}
                onChange={(e) => setSocksPort(Number(e.target.value) || 10809)}
              />
            </div>

            <div className="field-group">
              <label className="field-label">Chế độ xoay IP (Routing Mode)</label>
              <select
                className="select"
                value={routingMode}
                onChange={(e) => setRoutingMode(e.target.value as GatewayRoutingMode)}
              >
                <option value="sticky">Sticky (Giữ 1 IP ổn định + Failover)</option>
                <option value="rotate-interval">Xoay định kỳ theo phút</option>
                <option value="rotate-request">Xoay sau mỗi N request</option>
              </select>
            </div>

            <div className="field-group">
              <label className="field-label">Nguồn Pool Proxy đầu ra</label>
              <select
                className="select"
                value={poolFilter}
                onChange={(e) => setPoolFilter(e.target.value as GatewayPoolFilter)}
              >
                <option value="grade-sa">Ưu tiên Hạng S &amp; A (Tốc độ cao)</option>
                <option value="favorites">Chỉ dùng danh sách Yêu thích</option>
                <option value="all-alive">Tất cả Proxy đang sống</option>
                <option value="region:SEA">Khu vực Đông Nam Á (SEA)</option>
                <option value="region:APAC">Khu vực Châu Á - TBD (APAC)</option>
                <option value="region:EU">Khu vực Châu Âu (EU)</option>
                <option value="region:NA">Khu vực Bắc Mỹ (NA)</option>
              </select>
            </div>

            {routingMode === 'rotate-interval' && (
              <div className="field-group">
                <label className="field-label">Chu kỳ xoay IP (phút)</label>
                <input
                  type="number"
                  className="input mono"
                  min={1}
                  max={240}
                  value={rotateIntervalMinutes}
                  onChange={(e) => setRotateIntervalMinutes(Math.max(1, Number(e.target.value) || 5))}
                />
              </div>
            )}

            {routingMode === 'rotate-request' && (
              <div className="field-group">
                <label className="field-label">Xoay sau mỗi số Request</label>
                <input
                  type="number"
                  className="input mono"
                  min={1}
                  max={5000}
                  value={rotateEveryRequests}
                  onChange={(e) => setRotateEveryRequests(Math.max(1, Number(e.target.value) || 20))}
                />
              </div>
            )}
          </div>

          <label className="toggle-row" style={{ cursor: 'pointer' }}>
            <div>
              <div className="toggle-row-title">Tự động chuyển dự phòng (Auto-Failover)</div>
              <div className="toggle-row-desc">
                Khi proxy đầu ra hiện tại bị lỗi hoặc timeout, Gateway lập tức xoay sang proxy sống khác trong pool để không gián đoạn kết nối.
              </div>
            </div>
            <input
              type="checkbox"
              checked={autoFailover}
              onChange={(e) => setAutoFailover(e.target.checked)}
            />
          </label>
        </div>

        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Terminal size={14} /> Kết nối nhanh từ App ngoài
            </span>
          </div>
          <pre className="gw-code-block mono">{`# Test bằng cURL (HTTP Gateway)
curl -x http://127.0.0.1:${activeHttpPort} https://api.ipify.org

# Test bằng cURL (SOCKS5 Gateway)
curl --socks5-hostname 127.0.0.1:${activeSocksPort} https://api.ipify.org

# Python requests
proxies = {
  "http":  "http://127.0.0.1:${activeHttpPort}",
  "https": "http://127.0.0.1:${activeHttpPort}",
}`}</pre>
          {gatewayStatus?.lastError && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--danger-soft)',
                color: 'var(--danger)',
                fontSize: 12,
              }}
            >
              Lỗi gần nhất: {gatewayStatus.lastError}
            </div>
          )}
        </div>
      </div>

      {/* Live Traffic Monitor */}
      <div className="panel-card">
        <div className="panel-heading">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Activity size={14} /> Nhật ký Lưu lượng Gateway Thời gian thực
          </span>
          <span className="mono">{gatewayStatus?.recentLogs.length ?? 0} sự kiện gần nhất</span>
        </div>
        <div className="log-box">
          <div className="log-lines mono" style={{ maxHeight: 220 }}>
            {(gatewayStatus?.recentLogs ?? []).length === 0 ? (
              <div style={{ color: 'var(--text-muted)', padding: '12px 4px' }}>
                Chưa có lưu lượng đi qua Gateway. Hãy khởi chạy Gateway và gửi request qua 127.0.0.1:{activeHttpPort}.
              </div>
            ) : (
              (gatewayStatus?.recentLogs ?? []).map((entry, idx) => {
                const cls =
                  entry.kind === 'error'
                    ? 'log-line-error'
                    : entry.kind === 'failover'
                      ? 'log-line-warn'
                      : entry.kind === 'rotate'
                        ? 'log-line-info'
                        : 'log-line-alive';
                return (
                  <div key={`${entry.ts}-${idx}`} className={cls}>
                    [{new Date(entry.ts).toLocaleTimeString('vi-VN')}] [{entry.kind.toUpperCase()}]{' '}
                    {entry.target} → {entry.upstream} — {entry.status}
                    {entry.latencyMs != null ? ` (${entry.latencyMs}ms)` : ''}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
