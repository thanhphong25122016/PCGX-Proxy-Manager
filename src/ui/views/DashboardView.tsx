import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Gauge,
  Globe,
  Radar,
  RefreshCw,
  Server,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  BenchmarkProgress,
  DashboardAnalytics,
  DashboardStats,
  GatewayStatus,
  RegionCode,
  ScanProgress,
} from '../../shared/types';
import { api } from '../lib/api';
import { formatBytes, formatRelativeTime, formatSpeed } from '../lib/format';

export interface DashboardViewProps {
  stats: DashboardStats | null;
  analytics: DashboardAnalytics | null;
  gatewayStatus: GatewayStatus | null;
  scanProgress: ScanProgress | null;
  benchmarkProgress: BenchmarkProgress | null;
  onNavigate: (view: 'directory' | 'harvester' | 'favorites' | 'recheck' | 'browser' | 'gateway' | 'settings') => void;
  onJumpRegion: (region: RegionCode) => void;
  onJumpGradeSA: () => void;
  onQuickScan: () => void;
  onStartBenchmark: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'danger') => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  stats,
  analytics: initialAnalytics,
  gatewayStatus,
  scanProgress,
  benchmarkProgress,
  onNavigate,
  onJumpRegion,
  onJumpGradeSA,
  onQuickScan,
  onStartBenchmark,
  onNotify,
}) => {
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(initialAnalytics);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setAnalytics(initialAnalytics);
  }, [initialAnalytics]);

  const refreshAnalytics = async () => {
    setLoading(true);
    try {
      const data = await api.getAnalytics();
      setAnalytics(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi tải phân tích', 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!analytics) {
      void refreshAnalytics();
    }
  }, []);

  const alive = stats?.aliveProxies ?? 0;
  const total = stats?.totalProxies ?? 0;
  const gradeSA = (stats?.gradeSCount ?? 0) + (stats?.gradeACount ?? 0);
  const aliveRatio = total > 0 ? Math.round((alive / total) * 100) : 0;

  const regions = analytics?.regions ?? [];
  const maxRegionAlive = Math.max(1, ...regions.map((r) => r.aliveCount));

  const latBuckets = analytics?.latencyBuckets ?? {
    under100: 0,
    from100To300: 0,
    from300To600: 0,
    over600: 0,
  };
  const maxLatBucket = Math.max(
    1,
    latBuckets.under100,
    latBuckets.from100To300,
    latBuckets.from300To600,
    latBuckets.over600,
  );

  const gradeDist = analytics?.gradeDistribution ?? { S: 0, A: 0, B: 0, C: 0 };
  const totalGraded = Math.max(1, gradeDist.S + gradeDist.A + gradeDist.B + gradeDist.C);

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h2 className="page-title">Trung tâm Điều hành &amp; Thống kê Proxy</h2>
          <p className="page-subtitle">
            Tổng quan chất lượng kho proxy, phân bổ khu vực, hiệu suất nguồn quét và trạng thái Local Gateway.
          </p>
        </div>
        <div className="toolbar-group">
          <button className="btn btn-secondary" onClick={() => void refreshAnalytics()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            Làm mới
          </button>
          <button
            className="btn btn-secondary"
            onClick={onStartBenchmark}
            disabled={benchmarkProgress?.running}
            title="Đo băng thông tải thực & kiểm tra mở khóa Google / Cloudflare / YouTube"
          >
            <Zap size={14} />
            {benchmarkProgress?.running
              ? `Đang đo (${benchmarkProgress.completed}/${benchmarkProgress.total})`
              : 'Đo Tốc độ & Ma trận'}
          </button>
          <button
            className="btn btn-primary"
            onClick={onQuickScan}
            disabled={scanProgress?.running}
          >
            <Radar size={14} />
            {scanProgress?.running ? 'Đang quét proxy...' : 'Quét Proxy mới'}
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid-4">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Proxy Sống / Tổng Kho</span>
            <Activity size={14} style={{ color: 'var(--success)' }} />
          </div>
          <div className="kpi-value mono" style={{ color: 'var(--success)' }}>
            {alive.toLocaleString()}
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-muted)' }}>
              {' '}/ {total.toLocaleString()}
            </span>
          </div>
          <div className="kpi-sub">
            Tỉ lệ sống {aliveRatio}% • {stats?.favoriteProxies ?? 0} yêu thích • Quét: {formatRelativeTime(stats?.lastScanAt)}
          </div>
        </div>

        <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={onJumpGradeSA}>
          <div className="kpi-label">
            <span>Hạng S &amp; A (Tốc độ cao)</span>
            <Sparkles size={14} style={{ color: 'var(--accent)' }} />
          </div>
          <div className="kpi-value mono" style={{ color: 'var(--accent)' }}>
            {gradeSA.toLocaleString()}
          </div>
          <div className="kpi-sub">
            <span className="grade-badge grade-S" style={{ marginRight: 5 }}>S: {stats?.gradeSCount ?? 0}</span>
            <span className="grade-badge grade-A" style={{ marginRight: 5 }}>A: {stats?.gradeACount ?? 0}</span>
            <span>ISP: {stats?.ispCount ?? 0}</span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Ping &amp; Băng thông TB</span>
            <Gauge size={14} style={{ color: 'var(--warning)' }} />
          </div>
          <div className="kpi-value mono">
            {stats?.avgLatencyMs != null ? `${stats.avgLatencyMs} ms` : '—'}
          </div>
          <div className="kpi-sub">
            Băng thông TB: <strong className="mono">{formatSpeed(stats?.avgSpeedKbps)}</strong> • Cũ &gt;2h: {stats?.staleCount2h ?? 0}
          </div>
        </div>

        <div
          className="kpi-card"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('gateway')}
        >
          <div className="kpi-label">
            <span>Local Proxy Gateway</span>
            <Server
              size={14}
              style={{ color: gatewayStatus?.running ? 'var(--success)' : 'var(--text-muted)' }}
            />
          </div>
          <div
            className="kpi-value mono"
            style={{ color: gatewayStatus?.running ? 'var(--success)' : 'var(--text-secondary)' }}
          >
            {gatewayStatus?.running ? `:${gatewayStatus.httpPort}` : 'Đang tắt'}
          </div>
          <div className="kpi-sub">
            {gatewayStatus?.running
              ? `${gatewayStatus.totalRequests} req • ${formatBytes(gatewayStatus.bytesIn + gatewayStatus.bytesOut)} • ${
                  gatewayStatus.activeProxy ? gatewayStatus.activeProxy.countryCode : 'Chưa có IP'
                }`
              : 'Nhấn để mở cổng 127.0.0.1:10808 / :10809'}
          </div>
        </div>
      </div>

      {/* Main Analytics Grid */}
      <div className="grid-2">
        {/* Regional Breakdown */}
        <div className="panel-card">
          <div className="panel-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Globe size={14} /> Phân bổ Proxy theo Khu vực
            </span>
            <span style={{ fontSize: 11, fontWeight: 400, textTransform: 'none' }}>
              Nhấn vào khu vực để lọc nhanh
            </span>
          </div>

          {regions.length === 0 ? (
            <div className="empty-state" style={{ padding: '24px 12px' }}>
              <span>Chưa có dữ liệu proxy theo khu vực. Hãy chạy Quét Proxy mới.</span>
            </div>
          ) : (
            <div className="bar-list">
              {regions.map((reg) => {
                const pct = Math.round((reg.aliveCount / maxRegionAlive) * 100);
                return (
                  <button
                    key={reg.region}
                    type="button"
                    className="bar-row"
                    onClick={() => onJumpRegion(reg.region)}
                  >
                    <div className="bar-row-head">
                      <span>
                        <strong>{reg.label}</strong>
                        <span style={{ color: 'var(--text-muted)', marginLeft: 6, fontSize: 11 }}>
                          ({reg.countries.length} quốc gia)
                        </span>
                      </span>
                      <span className="mono">
                        <strong>{reg.aliveCount}</strong>
                        <span style={{ color: 'var(--text-muted)' }}> / {reg.totalCount}</span>
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          width: `${Math.max(reg.aliveCount > 0 ? 4 : 0, pct)}%`,
                          background: reg.aliveCount > 0 ? 'var(--accent)' : 'var(--border-subtle)',
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Latency Histogram + Grade Breakdown */}
        <div className="panel-card">
          <div className="panel-heading">
            <span>Phân bố Độ trễ (Ping) &amp; Xếp hạng Chất lượng</span>
            <span className="mono">{alive} sống</span>
          </div>

          <div className="histogram-grid">
            {[
              { label: '< 100ms', val: latBuckets.under100, color: 'var(--success)' },
              { label: '100-300ms', val: latBuckets.from100To300, color: 'var(--accent)' },
              { label: '300-600ms', val: latBuckets.from300To600, color: 'var(--warning)' },
              { label: '> 600ms', val: latBuckets.over600, color: 'var(--danger)' },
            ].map((b) => {
              const heightPct = b.val > 0 ? Math.max(10, Math.round((b.val / maxLatBucket) * 100)) : 4;
              return (
                <div className="histogram-col" key={b.label}>
                  <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                    {b.val}
                  </span>
                  <div className="histogram-bar-wrap">
                    <div
                      className="histogram-bar"
                      style={{
                        height: `${heightPct}%`,
                        background: b.val > 0 ? b.color : 'var(--border-subtle)',
                      }}
                    />
                  </div>
                  <span className="histogram-label">{b.label}</span>
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Tỉ trọng Hạng S / A / B / C</div>
            <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', background: 'var(--bg-input)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ width: `${(gradeDist.S / totalGraded) * 100}%`, background: 'var(--success)' }} title={`Hạng S: ${gradeDist.S}`} />
              <div style={{ width: `${(gradeDist.A / totalGraded) * 100}%`, background: 'var(--accent)' }} title={`Hạng A: ${gradeDist.A}`} />
              <div style={{ width: `${(gradeDist.B / totalGraded) * 100}%`, background: 'var(--warning)' }} title={`Hạng B: ${gradeDist.B}`} />
              <div style={{ width: `${(gradeDist.C / totalGraded) * 100}%`, background: 'var(--text-muted)' }} title={`Hạng C: ${gradeDist.C}`} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-secondary)' }}>
              <span><strong style={{ color: 'var(--success)' }}>S</strong>: {gradeDist.S}</span>
              <span><strong style={{ color: 'var(--accent)' }}>A</strong>: {gradeDist.A}</span>
              <span><strong style={{ color: 'var(--warning)' }}>B</strong>: {gradeDist.B}</span>
              <span><strong style={{ color: 'var(--text-muted)' }}>C</strong>: {gradeDist.C}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Row: Source Yield Leaderboard + Quick Actions */}
      <div className="harvester-layout">
        <div className="panel-card">
          <div className="panel-heading">
            <span>Bảng xếp hạng Hiệu suất Nguồn Quét (Top Yield)</span>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigate('harvester')}>
              Quản lý nguồn <ArrowRight size={12} />
            </button>
          </div>
          <div className="table-scroll" style={{ maxHeight: 240 }}>
            <table className="data-table" style={{ minWidth: 460 }}>
              <thead>
                <tr>
                  <th>Nguồn cấp Proxy</th>
                  <th>Đã thu thập</th>
                  <th>Proxy sống</th>
                  <th>Tỉ lệ sống</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {(analytics?.topSources ?? []).map((src) => (
                  <tr key={src.id}>
                    <td style={{ fontWeight: 500 }}>{src.name}</td>
                    <td className="mono">{src.totalFetched.toLocaleString()}</td>
                    <td className="mono" style={{ color: 'var(--success)', fontWeight: 600 }}>
                      {src.totalAlive.toLocaleString()}
                    </td>
                    <td className="mono">{src.yieldPct}%</td>
                    <td>
                      <span className={`badge ${src.enabled ? 'badge-success' : 'badge-neutral'}`}>
                        {src.enabled ? 'Đang bật' : 'Đã tắt'}
                      </span>
                    </td>
                  </tr>
                ))}
                {(!analytics?.topSources || analytics.topSources.length === 0) && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                      Chưa có số liệu thống kê nguồn. Hãy chạy một phiên Quét Proxy.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel-card">
          <div className="panel-heading">
            <span>Lối tắt Điều hành nhanh</span>
            <span className="cmdk-kbd">Ctrl+K</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button className="btn btn-secondary" style={{ justifyContent: 'space-between' }} onClick={() => onNavigate('directory')}>
              <span>Mở Kho Proxy Pro (Điểm S-A-B-C)</span>
              <ArrowRight size={13} />
            </button>
            <button className="btn btn-secondary" style={{ justifyContent: 'space-between' }} onClick={() => onNavigate('gateway')}>
              <span>Cấu hình Local Proxy Gateway (:10808)</span>
              <ArrowRight size={13} />
            </button>
            <button className="btn btn-secondary" style={{ justifyContent: 'space-between' }} onClick={() => onNavigate('browser')}>
              <span>Mở Trình duyệt Đa Tab / Split-View</span>
              <ArrowRight size={13} />
            </button>
            <button className="btn btn-secondary" style={{ justifyContent: 'space-between' }} onClick={() => onNavigate('recheck')}>
              <span>Kiểm tra lại Proxy cũ ({stats?.staleCount2h ?? 0} &gt;2h)</span>
              <ArrowRight size={13} />
            </button>
            <button className="btn btn-secondary" style={{ justifyContent: 'space-between' }} onClick={() => onNavigate('settings')}>
              <span>Tự động hóa &amp; Sao lưu hệ thống</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
