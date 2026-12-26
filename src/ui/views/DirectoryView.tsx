import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Download,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import {
  AnonymityLevel,
  GeoRegionBucket,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxyRecord,
  ProxyStatus,
  RegionCode,
} from '../../shared/types';
import { REGION_LABELS, countryCodeToFlag } from '../../shared/regions';
import { formatProxyUrl } from '../../shared/parser';
import { api } from '../lib/api';
import {
  formatAnonymityLabel,
  formatRelativeTime,
  getPingColor,
  getStalenessBadge,
} from '../lib/format';

interface DirectoryViewProps {
  refreshSignal: number;
  onOpenInBrowserTab: (proxy: ProxyRecord) => void;
  onOpenImport: () => void;
  onEditProxy: (proxy: ProxyRecord) => void;
  onGoToHarvester: () => void;
  onBulkRecheck: (proxyIds: string[]) => Promise<void> | void;
  onToast: (msg: string, tone?: 'success' | 'warning' | 'danger') => void;
  onDataMutated: () => void;
}

export const DirectoryView: React.FC<DirectoryViewProps> = ({
  refreshSignal,
  onOpenInBrowserTab,
  onOpenImport,
  onEditProxy,
  onGoToHarvester,
  onBulkRecheck,
  onToast,
  onDataMutated,
}) => {
  const [regions, setRegions] = useState<GeoRegionBucket[]>([]);
  const [proxies, setProxies] = useState<ProxyRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [selectedRegion, setSelectedRegion] = useState<RegionCode | 'ALL'>('ALL');
  const [selectedCountry, setSelectedCountry] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [protocol, setProtocol] = useState<ProxyProtocol | 'ALL'>('ALL');
  const [anonymity, setAnonymity] = useState<AnonymityLevel | 'ALL'>('ALL');
  const [status, setStatus] = useState<ProxyStatus | 'ALL'>('alive');
  const [maxLatencyMs, setMaxLatencyMs] = useState<number>(0);
  const [httpsOnly, setHttpsOnly] = useState(false);
  const [sortBy, setSortBy] = useState<ProxyFilterQuery['sortBy']>('latency');

  const activeFilter: ProxyFilterQuery = useMemo(
    () => ({
      region: selectedRegion,
      countryCode: selectedCountry,
      protocol,
      anonymity,
      status,
      maxLatencyMs: maxLatencyMs || undefined,
      httpsOnly: httpsOnly || undefined,
      search: search.trim() || undefined,
      sortBy,
      sortDir: sortBy === 'uptime' ? 'desc' : 'asc',
      limit: 500,
    }),
    [selectedRegion, selectedCountry, protocol, anonymity, status, maxLatencyMs, httpsOnly, search, sortBy],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [treeRes, listRes] = await Promise.all([
        api.getGeoTree(),
        api.listProxies(activeFilter),
      ]);
      setRegions(treeRes.regions);
      setProxies(listRes.items);
      setTotal(listRes.total);
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(listRes.items.map((x) => x.id));
        const next = new Set(Array.from(prev).filter((id) => valid.has(id)));
        return next.size === prev.size ? prev : next;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Không thể tải danh sách proxy', 'danger');
    } finally {
      setLoading(false);
    }
  }, [activeFilter, onToast]);

  const allSelected = proxies.length > 0 && selectedIds.size === proxies.length;

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(proxies.map((p) => p.id)));
    }
  };

  const handleBulkFavorite = async () => {
    const ids = Array.from(selectedIds);
    await Promise.all(ids.map((id) => api.updateProxyMeta(id, { isFavorite: true })));
    setSelectedIds(new Set());
    onDataMutated();
    await loadData();
    onToast(`Đã thêm ${ids.length} proxy vào nhóm ★ Yêu thích`);
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    await Promise.all(ids.map((id) => api.deleteProxy(id)));
    setSelectedIds(new Set());
    onDataMutated();
    await loadData();
    onToast(`Đã xóa ${ids.length} proxy đã chọn`);
  };

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const totalAliveInTree = useMemo(
    () => regions.reduce((sum, r) => sum + r.aliveCount, 0),
    [regions],
  );

  const breadcrumb = useMemo(() => {
    if (selectedCountry !== 'ALL') {
      const country = regions
        .flatMap((r) => r.countries)
        .find((c) => c.countryCode === selectedCountry);
      const regLabel = selectedRegion !== 'ALL' ? REGION_LABELS[selectedRegion] : '';
      return country
        ? `${regLabel ? `${regLabel} › ` : ''}${country.flag} ${country.countryName}`
        : selectedCountry;
    }
    if (selectedRegion !== 'ALL') return REGION_LABELS[selectedRegion];
    return 'Tất cả khu vực';
  }, [regions, selectedRegion, selectedCountry]);

  const handleToggleFavorite = async (proxy: ProxyRecord) => {
    try {
      const res = await api.updateProxyMeta(proxy.id, {
        isFavorite: !proxy.isFavorite,
        alias: !proxy.isFavorite && !proxy.alias ? `${proxy.countryName} ${proxy.protocol.toUpperCase()}` : proxy.alias,
      });
      setProxies((prev) => prev.map((p) => (p.id === proxy.id ? res.proxy : p)));
      onDataMutated();
      onToast(
        res.proxy.isFavorite
          ? `Đã lưu ${proxy.host}:${proxy.port} vào Yêu thích`
          : `Đã bỏ yêu thích ${proxy.host}:${proxy.port}`,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi cập nhật', 'danger');
    }
  };

  const handleTestOne = async (proxy: ProxyRecord) => {
    setTestingId(proxy.id);
    try {
      const res = await api.testSingleProxy(proxy.id);
      onDataMutated();
      await loadData();
      if (res.result.newStatus === 'alive') {
        onToast(
          `Sống OK: ${proxy.host}:${proxy.port} — ${res.result.newLatencyMs ?? '?'}ms`,
          'success',
        );
      } else {
        onToast(
          `Proxy ngừng phản hồi: ${proxy.host}:${proxy.port} (${res.result.error || 'Timeout'})`,
          'warning',
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi khi test proxy', 'danger');
    } finally {
      setTestingId(null);
    }
  };

  const handleCopy = (proxy: ProxyRecord) => {
    const formatted = formatProxyUrl(proxy);
    navigator.clipboard?.writeText(formatted).catch(() => {});
    onToast(`Đã sao chép: ${formatted}`);
  };

  const handleDelete = async (proxy: ProxyRecord) => {
    try {
      await api.deleteProxy(proxy.id);
      setProxies((prev) => prev.filter((p) => p.id !== proxy.id));
      setTotal((t) => Math.max(0, t - 1));
      onDataMutated();
      onToast(`Đã xóa ${proxy.host}:${proxy.port}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi xóa proxy', 'danger');
    }
  };

  const handleExport = (format: 'txt' | 'csv' | 'json') => {
    const url = api.exportUrl(activeFilter, format);
    window.open(url, '_blank');
  };

  return (
    <section id="view-directory" className="split-view">
      {/* Left Region -> Country Tree */}
      <aside className="geo-sidebar">
        <div className="geo-sidebar-header">
          <span className="geo-sidebar-title">Khu vực & Quốc gia</span>
          {(selectedRegion !== 'ALL' || selectedCountry !== 'ALL') && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setSelectedRegion('ALL');
                setSelectedCountry('ALL');
              }}
            >
              Đặt lại
            </button>
          )}
        </div>

        <div className="geo-tree-scroll">
          <button
            type="button"
            className={`geo-node ${selectedRegion === 'ALL' && selectedCountry === 'ALL' ? 'active' : ''}`}
            onClick={() => {
              setSelectedRegion('ALL');
              setSelectedCountry('ALL');
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Globe size={14} />
              <span>Tất cả khu vực</span>
            </span>
            <span className="mono">{totalAliveInTree}</span>
          </button>

          {regions.map((reg) => {
            const isRegActive = selectedRegion === reg.region && selectedCountry === 'ALL';
            return (
              <div key={reg.region}>
                <button
                  type="button"
                  className={`geo-node region-node ${isRegActive ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedRegion(reg.region);
                    setSelectedCountry('ALL');
                  }}
                >
                  <span>{reg.label}</span>
                  <span className="mono">{reg.aliveCount}</span>
                </button>
                {reg.countries.length > 0 && (
                  <div className="geo-countries">
                    {reg.countries.map((c) => {
                      const isCountryActive = selectedCountry === c.countryCode;
                      return (
                        <button
                          key={c.countryCode}
                          type="button"
                          className={`geo-node ${isCountryActive ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedRegion(reg.region);
                            setSelectedCountry(c.countryCode);
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.flag} {c.countryName}
                          </span>
                          <span className="mono">{c.aliveCount}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>

      {/* Main Proxy Table */}
      <div className="directory-main">
        <div className="filter-toolbar">
          <div className="search-box">
            <Search size={14} className="search-icon" />
            <input
              id="directory-search"
              className="input"
              type="text"
              placeholder="Tìm IP, cổng, quốc gia, thành phố, nhà mạng, nhãn..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            id="directory-protocol"
            className="select"
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as ProxyProtocol | 'ALL')}
          >
            <option value="ALL">Giao thức: Tất cả</option>
            <option value="socks5">SOCKS5</option>
            <option value="socks4">SOCKS4</option>
            <option value="https">HTTPS</option>
            <option value="http">HTTP</option>
          </select>

          <select
            id="directory-anon"
            className="select"
            value={anonymity}
            onChange={(e) => setAnonymity(e.target.value as AnonymityLevel | 'ALL')}
          >
            <option value="ALL">Ẩn danh: Tất cả</option>
            <option value="elite">Elite (Cao nhất)</option>
            <option value="anonymous">Anonymous</option>
            <option value="transparent">Transparent</option>
          </select>

          <select
            id="directory-status"
            className="select"
            value={status}
            onChange={(e) => setStatus(e.target.value as ProxyStatus | 'ALL')}
          >
            <option value="alive">Chỉ Proxy Sống</option>
            <option value="ALL">Mọi trạng thái</option>
            <option value="dead">Ngừng hoạt động</option>
            <option value="unchecked">Chưa kiểm tra</option>
          </select>

          <select
            id="directory-ping"
            className="select"
            value={maxLatencyMs}
            onChange={(e) => setMaxLatencyMs(Number(e.target.value))}
          >
            <option value={0}>Ping: Mọi mức</option>
            <option value={200}>Ping &lt; 200 ms</option>
            <option value={500}>Ping &lt; 500 ms</option>
            <option value={1000}>Ping &lt; 1000 ms</option>
          </select>

          <select
            id="directory-sort"
            className="select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as ProxyFilterQuery['sortBy'])}
          >
            <option value="latency">Sắp xếp: Ping thấp nhất</option>
            <option value="uptime">Sắp xếp: Uptime cao nhất</option>
            <option value="lastChecked">Sắp xếp: Kiểm tra gần nhất</option>
            <option value="country">Sắp xếp: Quốc gia</option>
          </select>

          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={httpsOnly}
              onChange={(e) => setHttpsOnly(e.target.checked)}
            />
            <span>Hỗ trợ HTTPS</span>
          </label>
        </div>

        <div className="sub-toolbar">
          {selectedIds.size > 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', width: '100%', justifyContent: 'space-between' }}>
              <strong style={{ color: 'var(--accent)' }}>Đã chọn {selectedIds.size} proxy</strong>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    const ids = Array.from(selectedIds);
                    setSelectedIds(new Set());
                    void onBulkRecheck(ids);
                  }}
                >
                  <RefreshCw size={12} />
                  <span>Test hàng loạt ({selectedIds.size})</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void handleBulkFavorite()}>
                  <Star size={12} />
                  <span>★ Yêu thích</span>
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleBulkDelete()}>
                  <Trash2 size={12} />
                  <span>Xóa</span>
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedIds(new Set())}>
                  Bỏ chọn
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ color: 'var(--text-primary)' }}>{breadcrumb}</strong>
                <span>•</span>
                <span className="mono">{loading ? 'Đang tải...' : `Hiển thị ${proxies.length} / ${total} proxy`}</span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm" onClick={() => void loadData()}>
                  <RefreshCw size={13} />
                  <span>Làm mới</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('txt')}>
                  <Download size={13} />
                  <span>Xuất TXT</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('csv')}>
                  <span>CSV</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('json')}>
                  <span>JSON</span>
                </button>
                <button type="button" className="btn btn-sm btn-primary" onClick={onOpenImport}>
                  <Plus size={13} />
                  <span>Nhập Proxy</span>
                </button>
              </div>
            </>
          )}
        </div>

        <div className="table-scroll">
          {!loading && proxies.length === 0 ? (
            <div className="empty-state">
              <Globe size={32} />
              <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-primary)' }}>
                Chưa có proxy phù hợp trong Kho
              </div>
              <p style={{ margin: 0, maxWidth: 420 }}>
                Bấm <strong>Dò tìm & Test ngay</strong> để tự động thu thập hàng trăm proxy miễn phí từ Internet và kiểm thử sống/chết trực tiếp, hoặc nhập danh sách thủ công.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button type="button" className="btn btn-primary" onClick={onGoToHarvester}>
                  Mở phân hệ Dò tìm & Test
                </button>
                <button type="button" className="btn" onClick={onOpenImport}>
                  Nhập Proxy thủ công
                </button>
              </div>
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 52 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        aria-label="Chọn tất cả proxy"
                        style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
                      />
                      <span>★</span>
                    </div>
                  </th>
                  <th>Proxy</th>
                  <th>Loại</th>
                  <th>Vị trí</th>
                  <th>Ẩn danh</th>
                  <th>Ping</th>
                  <th>Kiểm tra</th>
                  <th style={{ textAlign: 'right' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {proxies.map((p) => {
                  const stale = getStalenessBadge(p);
                  return (
                    <tr key={p.id}>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={selectedIds.has(p.id)}
                            onChange={() => toggleSelectRow(p.id)}
                            aria-label={`Chọn ${p.host}:${p.port}`}
                            style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
                          />
                          <button
                            type="button"
                            className={`star-btn ${p.isFavorite ? 'is-fav' : ''}`}
                            onClick={() => void handleToggleFavorite(p)}
                            title={p.isFavorite ? 'Bỏ yêu thích' : 'Lưu vào Yêu thích'}
                          >
                            <Star size={14} fill={p.isFavorite ? 'currentColor' : 'none'} />
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="mono" style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>
                          {p.host}:{p.port}
                          {p.username && (
                            <span className="badge badge-accent" style={{ marginLeft: 5 }}>
                              Auth
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--text-muted)',
                            maxWidth: 165,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {p.alias ? `${p.alias} • ` : ''}
                          {p.isp || (p.sources.length > 0 ? p.sources[0] : 'Thủ công')}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span className="badge mono">{p.protocol.toUpperCase()}</span>
                          {p.supportsHttps && <span className="badge badge-success">SSL</span>}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>
                          {countryCodeToFlag(p.countryCode)} {p.countryName}
                          {p.city && (
                            <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>
                              {' '}
                              ({p.city})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {REGION_LABELS[p.region]}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            p.anonymity === 'elite'
                              ? 'badge-success'
                              : p.anonymity === 'transparent'
                                ? 'badge-warning'
                                : ''
                          }`}
                        >
                          {formatAnonymityLabel(p.anonymity)}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span
                          className="mono"
                          style={{ fontWeight: 600, color: getPingColor(p.latencyMs) }}
                        >
                          {p.latencyMs != null ? `${p.latencyMs}ms` : '—'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span className={`dot dot-${stale.tone}`} />
                          <span>{formatRelativeTime(p.lastCheckedAt)}</span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => void handleTestOne(p)}
                            disabled={testingId === p.id}
                            title="Kiểm tra lại proxy này ngay"
                          >
                            <RefreshCw size={12} className={testingId === p.id ? 'pulse-live' : ''} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => handleCopy(p)}
                            title="Sao chép địa chỉ Proxy"
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => onEditProxy(p)}
                            title="Ghi chú, Nhãn & Lịch sử"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            style={{ padding: '4px 7px', fontSize: 11.5 }}
                            onClick={() => onOpenInBrowserTab(p)}
                            title="Mở Tab trình duyệt mới gắn riêng Proxy này"
                          >
                            <span>Mở Tab</span>
                            <ExternalLink size={11} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon btn-ghost"
                            onClick={() => void handleDelete(p)}
                            title="Xóa Proxy"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
};
