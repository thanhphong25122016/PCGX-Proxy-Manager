import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Pause, Play, Square, Trash2 } from 'lucide-react';
import {
  ProxyProtocol,
  ProxyRecord,
  RecheckConfig,
  RecheckProgress,
} from '../../shared/types';
import { api } from '../lib/api';
import { formatRelativeTime, getPingColor, getUptimePercent } from '../lib/format';

interface RecheckViewProps {
  recheckProgress: RecheckProgress;
  onRecheckProgressChange: (p: RecheckProgress) => void;
  refreshSignal: number;
  initialScope?: 'stale' | 'favorites' | 'all' | 'ids' | 'adhoc';
  activeTabProxyIds: string[];
  onToast: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  onDataMutated: () => void;
}

const TARGET_PRESETS = [
  { label: 'Mặc định (Xoay vòng Judge)', value: '' },
  { label: 'Cloudflare Trace (1.1.1.1)', value: 'https://1.1.1.1/cdn-cgi/trace' },
  { label: 'ipify HTTPS (api.ipify.org)', value: 'https://api.ipify.org?format=json' },
  { label: 'Google (www.google.com)', value: 'https://www.google.com/generate_204' },
];

export const RecheckView: React.FC<RecheckViewProps> = ({
  recheckProgress,
  onRecheckProgressChange,
  refreshSignal,
  initialScope,
  activeTabProxyIds,
  onToast,
  onDataMutated,
}) => {
  const [scope, setScope] = useState<RecheckConfig['scope']>(initialScope ?? 'stale');
  const [thresholdMinutes, setThresholdMinutes] = useState<number>(120);
  const [targetUrl, setTargetUrl] = useState<string>('');
  const [concurrency, setConcurrency] = useState<number>(40);
  const [timeoutMs, setTimeoutMs] = useState<number>(6000);
  const [adhocText, setAdhocText] = useState('');
  const [adhocProto, setAdhocProto] = useState<ProxyProtocol>('http');
  const [candidates, setCandidates] = useState<ProxyRecord[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);

  useEffect(() => {
    if (initialScope) setScope(initialScope);
  }, [initialScope]);

  const loadCandidates = useCallback(
    async (silent = false) => {
      if (scope === 'adhoc') {
        setCandidates([]);
        return;
      }
      if (scope === 'ids') {
        if (activeTabProxyIds.length === 0) {
          setCandidates([]);
          return;
        }
        if (!silent) setLoadingCandidates(true);
        try {
          const res = await api.listProxies({ status: 'ALL', limit: 1000 });
          const wanted = new Set(activeTabProxyIds);
          setCandidates(res.items.filter((p) => wanted.has(p.id)));
        } finally {
          if (!silent) setLoadingCandidates(false);
        }
        return;
      }
      if (!silent) setLoadingCandidates(true);
      try {
        const res = await api.listProxies({
          status: scope === 'stale' ? 'alive' : 'ALL',
          favoritesOnly: scope === 'favorites' ? true : undefined,
          staleMinMinutes: scope === 'stale' ? thresholdMinutes : undefined,
          sortBy: 'lastChecked',
          sortDir: 'asc',
          limit: 500,
        });
        setCandidates(res.items);
      } finally {
        if (!silent) setLoadingCandidates(false);
      }
    },
    [scope, thresholdMinutes, activeTabProxyIds],
  );

  useEffect(() => {
    void loadCandidates(false);
  }, [loadCandidates]);

  useEffect(() => {
    if (refreshSignal > 0 || recheckProgress.finishedAt) {
      void loadCandidates(true);
    }
  }, [refreshSignal, recheckProgress.finishedAt, loadCandidates]);

  const handleRunRecheck = async (overrideScope?: RecheckConfig['scope']) => {
    const activeScope = overrideScope ?? scope;
    if (overrideScope) setScope(overrideScope);

    if (activeScope === 'adhoc' && !adhocText.trim()) {
      onToast('Vui lòng dán danh sách proxy cần test nhanh', 'warning');
      return;
    }
    if (activeScope === 'ids' && activeTabProxyIds.length === 0) {
      onToast('Hiện chưa có Tab trình duyệt nào đang gán Proxy', 'warning');
      return;
    }
    if (!overrideScope && activeScope !== 'adhoc' && candidates.length === 0) {
      onToast(
        'Không có proxy nào trong nhóm đang chọn — hãy hạ ngưỡng thời gian hoặc chọn "Toàn bộ Kho Proxy".',
        'warning',
      );
      return;
    }

    try {
      const p = await api.startRecheck({
        scope: activeScope,
        staleThresholdMinutes: thresholdMinutes,
        proxyIds: activeScope === 'ids' ? activeTabProxyIds : undefined,
        adhocText: activeScope === 'adhoc' ? adhocText : undefined,
        defaultProtocol: adhocProto,
        targetUrl,
        concurrency,
        timeoutMs,
        checkHttps: true,
      });
      onRecheckProgressChange(p);
      if (p.total === 0) {
        onToast('Không tìm thấy proxy nào khớp điều kiện để kiểm tra lại.', 'warning');
      } else {
        onToast(`Đang kiểm tra lại ${p.total} proxy...`, 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi khởi chạy kiểm tra lại', 'danger');
    }
  };

  const handlePauseResume = async () => {
    try {
      const p = recheckProgress.paused ? await api.resumeRecheck() : await api.pauseRecheck();
      onRecheckProgressChange(p);
      onToast(p.paused ? 'Đã tạm dừng phiên kiểm tra lại' : 'Đã tiếp tục phiên kiểm tra lại', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi tạm dừng kiểm tra lại', 'danger');
    }
  };

  const handleStop = async () => {
    try {
      const p = await api.stopRecheck();
      onRecheckProgressChange(p);
      onToast('Đã dừng hẳn phiên kiểm tra lại', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi dừng kiểm tra lại', 'danger');
    }
  };

  const handleCleanDead = async () => {
    const res = await api.cleanDeadProxies(true);
    onDataMutated();
    await loadCandidates(false);
    onToast(
      res.removed > 0
        ? `Đã dọn ${res.removed} proxy chết (vẫn giữ nguyên nhóm Yêu thích ★)`
        : 'Không có proxy chết nào ngoài Yêu thích cần dọn',
      res.removed > 0 ? 'success' : 'info',
    );
  };

  const pct =
    recheckProgress.total > 0
      ? Math.min(100, Math.round((recheckProgress.completed / recheckProgress.total) * 100))
      : 0;

  return (
    <section id="view-recheck" className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Tab Kiểm tra lại Proxy (Health Check &amp; Stale Re-check)</h1>
          <p className="page-subtitle">
            Chủ động kiểm tra lại những proxy đã lâu không sử dụng, nhóm Yêu thích hoặc proxy đang gắn trên các Tab trình duyệt, so sánh biến động độ trễ Trước/Sau và dọn sạch proxy chết.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-danger" onClick={() => void handleCleanDead()}>
            <Trash2 size={14} />
            <span>Dọn proxy chết (Giữ ★)</span>
          </button>

          {!recheckProgress.running ? (
            <button
              id="btn-run-recheck"
              type="button"
              className="btn btn-primary"
              onClick={() => void handleRunRecheck()}
            >
              <Play size={14} />
              <span>
                Kiểm tra lại ngay
                {scope !== 'adhoc' ? ` (${candidates.length})` : ''}
              </span>
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={() => void handlePauseResume()}>
                {recheckProgress.paused ? <Play size={14} /> : <Pause size={14} />}
                <span>{recheckProgress.paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void handleStop()}>
                <Square size={14} />
                <span>Dừng hẳn</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Controls Panel */}
      <div className="panel-card">
        <div className="grid-3">
          <div className="field-group">
            <label className="field-label" htmlFor="recheck-scope">
              Nhóm đối tượng cần kiểm tra lại
            </label>
            <select
              id="recheck-scope"
              className="select"
              value={scope}
              onChange={(e) => setScope(e.target.value as RecheckConfig['scope'])}
            >
              <option value="stale">Proxy lâu chưa dùng / quá hạn kiểm tra</option>
              <option value="all">Toàn bộ Kho Proxy</option>
              <option value="favorites">Toàn bộ nhóm Proxy Yêu thích (★)</option>
              <option value="ids">
                Proxy đang gắn trên các Tab trình duyệt ({activeTabProxyIds.length})
              </option>
              <option value="adhoc">Test nhanh danh sách tự dán (Ad-hoc)</option>
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="recheck-threshold">
              Ngưỡng thời gian không sử dụng / chưa kiểm tra
            </label>
            <select
              id="recheck-threshold"
              className="select"
              value={thresholdMinutes}
              onChange={(e) => setThresholdMinutes(Number(e.target.value))}
              disabled={scope !== 'stale'}
            >
              <option value={5}>Quá 5 phút</option>
              <option value={15}>Quá 15 phút</option>
              <option value={30}>Quá 30 phút</option>
              <option value={120}>Quá 2 giờ</option>
              <option value={360}>Quá 6 giờ</option>
              <option value={1440}>Quá 24 giờ</option>
              <option value={10080}>Quá 7 ngày</option>
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="recheck-target">
              URL đích kiểm tra thực tế (để trống = Judge tự động)
            </label>
            <input
              id="recheck-target"
              className="input mono"
              type="text"
              placeholder="VD: https://www.google.com/generate_204"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Chọn nhanh đích:</span>
            {TARGET_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`btn btn-sm ${targetUrl === preset.value ? 'btn-primary' : ''}`}
                onClick={() => setTargetUrl(preset.value)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-muted)' }}>Luồng:</span>
              <input
                className="input mono"
                style={{ width: 64, padding: '3px 7px' }}
                type="number"
                min={5}
                max={150}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-muted)' }}>Timeout (ms):</span>
              <input
                className="input mono"
                style={{ width: 80, padding: '3px 7px' }}
                type="number"
                min={2000}
                max={20000}
                step={500}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
              />
            </label>
          </div>
        </div>

        {scope === 'adhoc' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="field-label">Dán danh sách proxy cần test nhanh (proxy sống sẽ tự động lưu vào Kho)</span>
              <select
                className="select"
                value={adhocProto}
                onChange={(e) => setAdhocProto(e.target.value as ProxyProtocol)}
              >
                <option value="http">Mặc định: HTTP</option>
                <option value="https">Mặc định: HTTPS</option>
                <option value="socks4">Mặc định: SOCKS4</option>
                <option value="socks5">Mặc định: SOCKS5</option>
              </select>
            </div>
            <textarea
              className="textarea mono"
              rows={5}
              placeholder={'45.77.118.42:1080\nsocks5://103.152.220.14:1080'}
              value={adhocText}
              onChange={(e) => setAdhocText(e.target.value)}
            />
          </div>
        )}
      </div>

      {/* Live / Latest Diff Summary */}
      {(recheckProgress.running || recheckProgress.results.length > 0) && (
        <div className="panel-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Activity size={16} className={recheckProgress.running && !recheckProgress.paused ? 'pulse-live' : ''} />
              <strong>
                {recheckProgress.running
                  ? recheckProgress.paused
                    ? `Đang tạm dừng (${recheckProgress.completed} / ${recheckProgress.total} proxy)`
                    : `Đang kiểm tra ${recheckProgress.completed} / ${recheckProgress.total} proxy...`
                  : `Kết quả phiên kiểm tra lại gần nhất (${recheckProgress.completed} proxy • Đích: ${recheckProgress.targetUrl})`}
              </strong>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {recheckProgress.running && (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => void handlePauseResume()}>
                    {recheckProgress.paused ? <Play size={12} /> : <Pause size={12} />}
                    <span>{recheckProgress.paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleStop()}>
                    <Square size={12} />
                    <span>Dừng hẳn</span>
                  </button>
                </>
              )}
              <span className="mono" style={{ fontWeight: 600 }}>
                {pct}%
              </span>
            </div>
          </div>

          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>

          <div className="grid-5">
            <div className="stat-tile">
              <div className="stat-tile-label">Tổng kiểm tra</div>
              <div className="stat-tile-val mono">{recheckProgress.completed}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Vẫn sống (Alive)</div>
              <div className="stat-tile-val mono" style={{ color: 'var(--success)' }}>
                {recheckProgress.alive}
              </div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Chết (Offline)</div>
              <div className="stat-tile-val mono" style={{ color: 'var(--danger)' }}>
                {recheckProgress.dead}
              </div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Hồi sinh (Revived)</div>
              <div className="stat-tile-val mono" style={{ color: 'var(--accent)' }}>
                {recheckProgress.revived}
              </div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">Mới chết</div>
              <div className="stat-tile-val mono" style={{ color: 'var(--warning)' }}>
                {recheckProgress.newlyDead}
              </div>
            </div>
          </div>

          <div className="table-scroll" style={{ maxHeight: 300 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Proxy</th>
                  <th>Quốc gia</th>
                  <th>Trạng thái cũ → mới</th>
                  <th>Ping cũ</th>
                  <th>Ping mới (Biến động)</th>
                  <th>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                {recheckProgress.results.map((r, idx) => (
                  <tr key={`${r.proxyId}-${idx}`}>
                    <td className="mono" style={{ fontWeight: 500 }}>
                      {r.isFavorite && <span style={{ color: 'var(--warning)', marginRight: 5 }}>★</span>}
                      {r.protocol.toUpperCase()}://{r.host}:{r.port}
                    </td>
                    <td>
                      <span className="badge mono" style={{ marginRight: 5 }}>{r.countryCode}</span>
                      {r.countryName}
                    </td>
                    <td>
                      <span className="badge">{r.prevStatus}</span>
                      <span style={{ margin: '0 6px' }}>→</span>
                      <span className={`badge ${r.newStatus === 'alive' ? 'badge-success' : 'badge-danger'}`}>
                        {r.newStatus === 'alive' ? 'Sống OK' : 'Chết'}
                      </span>
                    </td>
                    <td className="mono" style={{ color: 'var(--text-muted)' }}>
                      {r.prevLatencyMs != null ? `${r.prevLatencyMs} ms` : '—'}
                    </td>
                    <td className="mono">
                      {r.newStatus === 'alive' ? (
                        <>
                          <strong style={{ color: getPingColor(r.newLatencyMs) }}>
                            {r.newLatencyMs ?? '—'} ms
                          </strong>
                          {r.latencyDeltaMs != null && r.latencyDeltaMs !== 0 && (
                            <span
                              style={{
                                marginLeft: 6,
                                color: r.latencyDeltaMs < 0 ? 'var(--success)' : 'var(--warning)',
                              }}
                            >
                              ({r.latencyDeltaMs > 0 ? '+' : ''}
                              {r.latencyDeltaMs})
                            </span>
                          )}
                        </>
                      ) : (
                        <span style={{ color: 'var(--danger)' }}>Timeout</span>
                      )}
                    </td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      {r.error || 'Phản hồi tốt'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pending Candidates Queue Preview */}
      {scope !== 'adhoc' && (
        <div className="panel-card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="panel-heading">
              Danh sách chờ kiểm tra ({loadingCandidates ? '...' : candidates.length} proxy)
            </span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Sắp xếp theo thời gian lâu chưa kiểm tra nhất lên đầu
            </span>
          </div>

          {candidates.length === 0 ? (
            <div className="empty-state" style={{ padding: 28 }}>
              <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                Không có proxy nào trong ngưỡng quá hạn đã chọn
              </div>
              <span style={{ fontSize: 12 }}>
                Tất cả proxy đều vừa được kiểm tra gần đây. Bạn có thể kiểm tra lại toàn bộ kho ngay hoặc hạ ngưỡng xuống 5 phút.
              </span>
              {scope === 'stale' && (
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleRunRecheck('all')}
                  >
                    <Play size={13} />
                    <span>Kiểm tra lại Toàn bộ Kho Proxy ngay</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setThresholdMinutes(5)}
                  >
                    Hạ ngưỡng xuống 5 phút
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="table-scroll" style={{ maxHeight: 340 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Proxy</th>
                    <th>Quốc gia</th>
                    <th>Kiểm tra gần nhất</th>
                    <th>Lần dùng cuối</th>
                    <th>Ping hiện tại</th>
                    <th>Uptime</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((p) => (
                    <tr key={p.id}>
                      <td className="mono" style={{ fontWeight: 500 }}>
                        {p.isFavorite && <span style={{ color: 'var(--warning)', marginRight: 5 }}>★</span>}
                        {p.protocol.toUpperCase()}://{p.host}:{p.port}
                      </td>
                      <td>
                        <span className="badge mono" style={{ marginRight: 5 }}>{p.countryCode}</span>
                        {p.countryName}
                      </td>
                      <td style={{ color: 'var(--text-secondary)' }}>{formatRelativeTime(p.lastCheckedAt)}</td>
                      <td style={{ color: 'var(--text-muted)' }}>
                        {p.lastUsedAt ? formatRelativeTime(p.lastUsedAt) : 'Chưa dùng'}
                      </td>
                      <td className="mono" style={{ color: getPingColor(p.latencyMs) }}>
                        {p.latencyMs != null ? `${p.latencyMs} ms` : '—'}
                      </td>
                      <td className="mono">{getUptimePercent(p)}%</td>
                      <td>
                        <span
                          className={`badge ${
                            p.status === 'alive'
                              ? 'badge-success'
                              : p.status === 'dead'
                                ? 'badge-danger'
                                : 'badge-warning'
                          }`}
                        >
                          {p.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
