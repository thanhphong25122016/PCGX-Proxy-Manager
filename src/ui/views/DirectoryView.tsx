import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Square,
  Star,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AnonymityLevel,
  BenchmarkProgress,
  GeoRegionBucket,
  IpType,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxyRecord,
  ProxyStatus,
  QualityGrade,
  RegionCode,
} from '../../shared/types';
import { REGION_LABELS } from '../../shared/regions';
import { formatProxyUrl } from '../../shared/parser';
import { api } from '../lib/api';
import {
  formatAnonymityLabel,
  formatIpTypeLabel,
  formatRelativeTime,
  formatSpeed,
  getPingColor,
  getStalenessBadge,
} from '../lib/format';

export interface DirectoryPreset {
  region?: RegionCode | 'ALL';
  grade?: 'ALL' | 'SA' | QualityGrade;
  ipType?: IpType | 'ALL';
  seq: number;
}

interface DirectoryViewProps {
  refreshSignal: number;
  preset?: DirectoryPreset | null;
  benchmarkProgress?: BenchmarkProgress | null;
  onOpenInBrowserTab: (proxy: ProxyRecord) => void;
  onPinToGateway: (proxy: ProxyRecord) => void;
  onStartBenchmark: (proxyIds?: string[]) => void;
  onStopBenchmark?: () => void;
  onOpenImport: () => void;
  onEditProxy: (proxy: ProxyRecord) => void;
  onGoToHarvester: () => void;
  onBulkRecheck: (proxyIds: string[]) => Promise<void> | void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  onDataMutated: () => void;
}

type SortField = NonNullable<ProxyFilterQuery['sortBy']>;

function defaultDirForSort(field: SortField): 'asc' | 'desc' {
  if (field === 'quality' || field === 'speed' || field === 'uptime' || field === 'lastChecked') {
    return 'desc';
  }
  return 'asc';
}

export const DirectoryView: React.FC<DirectoryViewProps> = ({
  refreshSignal,
  preset,
  benchmarkProgress,
  onOpenInBrowserTab,
  onPinToGateway,
  onStartBenchmark,
  onStopBenchmark,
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
  const [benchmarkingId, setBenchmarkingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [selectedRegion, setSelectedRegion] = useState<RegionCode | 'ALL'>('ALL');
  const [selectedCountry, setSelectedCountry] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [protocol, setProtocol] = useState<ProxyProtocol | 'ALL'>('ALL');
  const [anonymity, setAnonymity] = useState<AnonymityLevel | 'ALL'>('ALL');
  const [status, setStatus] = useState<ProxyStatus | 'ALL'>('alive');
  const [grade, setGrade] = useState<'ALL' | 'SA' | QualityGrade>('ALL');
  const [ipType, setIpType] = useState<IpType | 'ALL'>('ALL');
  const [siteKey, setSiteKey] = useState<string>('');
  const [maxLatencyMs, setMaxLatencyMs] = useState<number>(0);
  const [httpsOnly, setHttpsOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortField>('quality');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    if (!preset) return;
    if (preset.region !== undefined) {
      setSelectedRegion(preset.region);
      setSelectedCountry('ALL');
    }
    if (preset.grade !== undefined) setGrade(preset.grade);
    if (preset.ipType !== undefined) setIpType(preset.ipType);
  }, [preset?.seq]);

  const handleSortHeaderClick = (field: SortField) => {
    if (sortBy === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir(defaultDirForSort(field));
    }
  };

  const handleSortDropdownChange = (field: SortField) => {
    setSortBy(field);
    setSortDir(defaultDirForSort(field));
  };

  const renderSortArrow = (field: SortField) => {
    if (sortBy !== field) return <span className="th-sort-arrow">⇅</span>;
    return <span className="th-sort-arrow">{sortDir === 'asc' ? '▲' : '▼'}</span>;
  };

  const activeFilter: ProxyFilterQuery = useMemo(
    () => ({
      region: selectedRegion,
      countryCode: selectedCountry,
      protocol,
      anonymity,
      status,
      grade,
      ipType,
      siteKey: siteKey || undefined,
      maxLatencyMs: maxLatencyMs || undefined,
      httpsOnly: httpsOnly || undefined,
      search: search.trim() || undefined,
      sortBy,
      sortDir,
      limit: 500,
    }),
    [
      selectedRegion,
      selectedCountry,
      protocol,
      anonymity,
      status,
      grade,
      ipType,
      siteKey,
      maxLatencyMs,
      httpsOnly,
      search,
      sortBy,
      sortDir,
    ],
  );

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent || !hasLoadedOnceRef.current) setLoading(true);
      try {
        const [treeRes, listRes] = await Promise.all([
          api.getGeoTree(),
          api.listProxies(activeFilter),
        ]);
        hasLoadedOnceRef.current = true;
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
    },
    [activeFilter, onToast],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void loadData(true);
    }
  }, [refreshSignal, loadData]);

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
    await loadData(true);
    onToast(`Đã thêm ${ids.length} proxy vào nhóm ★ Yêu thích`);
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    await Promise.all(ids.map((id) => api.deleteProxy(id)));
    setSelectedIds(new Set());
    onDataMutated();
    await loadData(true);
    onToast(`Đã xóa ${ids.length} proxy đã chọn`);
  };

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
        ? `${regLabel ? `${regLabel} › ` : ''}${country.countryName} (${country.countryCode})`
        : selectedCountry;
    }
    if (selectedRegion !== 'ALL') return REGION_LABELS[selectedRegion];
    return 'Tất cả khu vực';
  }, [regions, selectedRegion, selectedCountry]);

  const handleToggleFavorite = async (proxy: ProxyRecord) => {
    try {
      const res = await api.updateProxyMeta(proxy.id, {
        isFavorite: !proxy.isFavorite,
        alias:
          !proxy.isFavorite && !proxy.alias
            ? `${proxy.countryName} ${proxy.protocol.toUpperCase()}`
            : proxy.alias,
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
      await loadData(true);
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

  const handleBenchmarkOne = async (proxy: ProxyRecord) => {
    setBenchmarkingId(proxy.id);
    try {
      const res = await api.benchmarkSingleProxy(proxy.id);
      setProxies((prev) => prev.map((p) => (p.id === proxy.id ? res.proxy : p)));
      onDataMutated();
      onToast(
        `Đo xong ${proxy.host}:${proxy.port} — Hạng ${res.proxy.qualityGrade} (${res.proxy.qualityScore}đ) • ${formatSpeed(res.proxy.speedKbps)}`,
        'success',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi đo tốc độ & ma trận', 'danger');
    } finally {
      setBenchmarkingId(null);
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

  const resetQuickChips = () => {
    setGrade('ALL');
    setIpType('ALL');
    setSiteKey('');
  };

  return (
    <section id="view-directory" className="split-view">
      {/* Left Region -> Country Tree */}
      <aside className="geo-sidebar">
        <div className="geo-sidebar-header">
          <span className="geo-sidebar-title">Khu vực &amp; Quốc gia</span>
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
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span className="mono" style={{ fontSize: 10.5, opacity: 0.72 }}>
                              {c.countryCode}
                            </span>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {c.countryName}
                            </span>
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
        <div className="filter-toolbar" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 7 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <div className="search-box" style={{ flex: 1, minWidth: 180 }}>
              <Search size={14} className="search-icon" />
              <input
                id="directory-search"
                className="input"
                type="text"
                placeholder="Tìm IP, cổng, quốc gia, nhà mạng, nhãn..."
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
              <option value="ALL">Giao thức</option>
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
              <option value="ALL">Ẩn danh</option>
              <option value="elite">Elite</option>
              <option value="anonymous">Anonymous</option>
              <option value="transparent">Transparent</option>
            </select>

            <select
              id="directory-status"
              className="select"
              value={status}
              onChange={(e) => setStatus(e.target.value as ProxyStatus | 'ALL')}
            >
              <option value="alive">Chỉ Sống</option>
              <option value="ALL">Mọi trạng thái</option>
              <option value="dead">Ngừng hoạt động</option>
              <option value="unchecked">Chưa test</option>
            </select>

            <select
              id="directory-ping"
              className="select"
              value={maxLatencyMs}
              onChange={(e) => setMaxLatencyMs(Number(e.target.value))}
            >
              <option value={0}>Ping: Mọi mức</option>
              <option value={200}>&lt; 200 ms</option>
              <option value={500}>&lt; 500 ms</option>
              <option value={1000}>&lt; 1000 ms</option>
            </select>

            <select
              id="directory-sort"
              className="select"
              value={sortBy}
              onChange={(e) => handleSortDropdownChange(e.target.value as SortField)}
            >
              <option value="quality">Xếp: Điểm S→C</option>
              <option value="speed">Xếp: Tốc độ cao</option>
              <option value="latency">Xếp: Ping thấp</option>
              <option value="country">Xếp: Vị trí / Quốc gia</option>
              <option value="uptime">Xếp: Uptime cao</option>
              <option value="lastChecked">Xếp: Mới kiểm tra</option>
            </select>

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={httpsOnly}
                onChange={(e) => setHttpsOnly(e.target.checked)}
              />
              <span>SSL</span>
            </label>
          </div>

          {/* Quick Intelligence Filter Chips */}
          <div className="chip-row">
            <button
              type="button"
              className={`filter-chip ${grade === 'ALL' && ipType === 'ALL' && !siteKey ? 'active' : ''}`}
              onClick={resetQuickChips}
            >
              Tất cả
            </button>
            <button
              type="button"
              className={`filter-chip ${grade === 'SA' ? 'active' : ''}`}
              onClick={() => setGrade((prev) => (prev === 'SA' ? 'ALL' : 'SA'))}
            >
              Chỉ Hạng S &amp; A
            </button>
            <button
              type="button"
              className={`filter-chip ${ipType === 'isp' ? 'active' : ''}`}
              onClick={() => setIpType((prev) => (prev === 'isp' ? 'ALL' : 'isp'))}
            >
              IP Dân cư / ISP
            </button>
            <button
              type="button"
              className={`filter-chip ${siteKey === 'google' ? 'active' : ''}`}
              onClick={() => setSiteKey((prev) => (prev === 'google' ? '' : 'google'))}
            >
              Mở khóa Google ✓
            </button>
            <button
              type="button"
              className={`filter-chip ${siteKey === 'cloudflare' ? 'active' : ''}`}
              onClick={() => setSiteKey((prev) => (prev === 'cloudflare' ? '' : 'cloudflare'))}
            >
              Mở khóa CF ✓
            </button>
            <button
              type="button"
              className={`filter-chip ${siteKey === 'youtube' ? 'active' : ''}`}
              onClick={() => setSiteKey((prev) => (prev === 'youtube' ? '' : 'youtube'))}
            >
              Mở khóa YouTube ✓
            </button>
          </div>
        </div>

        <div className="sub-toolbar">
          {selectedIds.size > 0 ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                width: '100%',
                justifyContent: 'space-between',
              }}
            >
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
                  <span>Test ({selectedIds.size})</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const ids = Array.from(selectedIds);
                    setSelectedIds(new Set());
                    onStartBenchmark(ids);
                  }}
                >
                  <Zap size={12} />
                  <span>Đo Tốc độ &amp; Ma trận</span>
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
                <span className="mono">
                  {loading ? 'Đang tải...' : `${proxies.length} / ${total} proxy`}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {benchmarkProgress?.running ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onStopBenchmark?.()}
                    title="Dừng tiến trình đo tốc độ & ma trận"
                  >
                    <Square size={12} />
                    <span>
                      Dừng đo ({benchmarkProgress.completed}/{benchmarkProgress.total})
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onStartBenchmark()}
                    title="Đo băng thông tải thực & kiểm tra mở khóa Google / Cloudflare / YouTube cho các proxy sống"
                  >
                    <Zap size={13} />
                    <span>Đo Tốc độ &amp; Ma trận</span>
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={() => void loadData(false)} title="Làm mới danh sách">
                  <RefreshCw size={13} />
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('txt')}>
                  <Download size={13} />
                  <span>TXT</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('csv')}>
                  <span>CSV</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={() => handleExport('json')}>
                  <span>JSON</span>
                </button>
                <button type="button" className="btn btn-sm btn-primary" onClick={onOpenImport}>
                  <Plus size={13} />
                  <span>Nhập</span>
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
                Bấm <strong>Dò tìm &amp; Test ngay</strong> để tự động thu thập hàng trăm proxy miễn phí từ Internet và kiểm thử sống/chết trực tiếp, hoặc điều chỉnh bộ lọc.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button type="button" className="btn btn-primary" onClick={onGoToHarvester}>
                  Mở phân hệ Dò tìm &amp; Test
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
                  <th style={{ width: 46 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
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
                  <th>
                    <button
                      id="th-sort-host"
                      type="button"
                      className={`th-sort-btn ${sortBy === 'host' ? 'active' : ''}`}
                      onClick={() => handleSortHeaderClick('host')}
                      title="Sắp xếp theo địa chỉ IP / Host"
                    >
                      <span>Proxy</span>
                      {renderSortArrow('host')}
                    </button>
                  </th>
                  <th>
                    <button
                      id="th-sort-quality"
                      type="button"
                      className={`th-sort-btn ${sortBy === 'quality' ? 'active' : ''}`}
                      onClick={() => handleSortHeaderClick('quality')}
                      title="Bấm để sắp xếp theo Hạng / Điểm chất lượng (S→C hoặc C→S)"
                    >
                      <span>Hạng / Loại</span>
                      {renderSortArrow('quality')}
                    </button>
                  </th>
                  <th>
                    <button
                      id="th-sort-country"
                      type="button"
                      className={`th-sort-btn ${sortBy === 'country' ? 'active' : ''}`}
                      onClick={() => handleSortHeaderClick('country')}
                      title="Bấm để sắp xếp theo Vị trí / Quốc gia (A–Z hoặc Z–A)"
                    >
                      <span>Vị trí</span>
                      {renderSortArrow('country')}
                    </button>
                  </th>
                  <th>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button
                        id="th-sort-latency"
                        type="button"
                        className={`th-sort-btn ${sortBy === 'latency' ? 'active' : ''}`}
                        onClick={() => handleSortHeaderClick('latency')}
                        title="Bấm để sắp xếp theo độ trễ Ping (ms)"
                      >
                        <span>Ping</span>
                        {renderSortArrow('latency')}
                      </button>
                      <span style={{ opacity: 0.45 }}>/</span>
                      <button
                        id="th-sort-speed"
                        type="button"
                        className={`th-sort-btn ${sortBy === 'speed' ? 'active' : ''}`}
                        onClick={() => handleSortHeaderClick('speed')}
                        title="Bấm để sắp xếp theo Tốc độ tải (KB/s - MB/s)"
                      >
                        <span>Tốc độ</span>
                        {renderSortArrow('speed')}
                      </button>
                    </div>
                  </th>
                  <th>Ma trận</th>
                  <th style={{ textAlign: 'right' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {proxies.map((p) => {
                  const stale = getStalenessBadge(p);
                  const matrixEntries = Object.entries(p.siteMatrix ?? {});
                  return (
                    <tr key={p.id}>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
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
                        <div className="mono" style={{ fontWeight: 500, whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span>{p.host}:{p.port}</span>
                          {p.ipType && p.ipType !== 'unknown' && (
                            <span
                              className={`iptype-tag ${p.ipType === 'isp' ? 'iptype-isp' : 'iptype-dc'}`}
                              title={p.ipType === 'isp' ? 'IP Dân cư / Nhà mạng (ISP)' : 'IP Datacenter / Cloud'}
                            >
                              {formatIpTypeLabel(p.ipType)}
                            </span>
                          )}
                          {p.username && <span className="badge badge-accent">Auth</span>}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--text-muted)',
                            maxWidth: 140,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={`${p.isp || ''} • ${formatAnonymityLabel(p.anonymity)} • ${formatRelativeTime(p.lastCheckedAt)}`}
                        >
                          <span className={`dot dot-${stale.tone}`} style={{ marginRight: 5 }} />
                          {p.alias ? `${p.alias} • ` : ''}
                          {p.isp || formatAnonymityLabel(p.anonymity)}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span
                            className={`grade-badge grade-${p.qualityGrade}`}
                            title={`Điểm chất lượng: ${p.qualityScore}/100`}
                          >
                            {p.qualityGrade} {p.qualityScore}
                          </span>
                          <span className="badge mono">{p.protocol.toUpperCase()}</span>
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                          {formatAnonymityLabel(p.anonymity)}
                          {p.supportsHttps ? ' • SSL' : ''}
                        </div>
                      </td>
                      <td>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontWeight: 500,
                            whiteSpace: 'nowrap',
                            maxWidth: 122,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          <span className="iso-code-pill mono">{p.countryCode}</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {p.countryName}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--text-muted)',
                            whiteSpace: 'nowrap',
                            maxWidth: 122,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={REGION_LABELS[p.region]}
                        >
                          {p.city ? `${p.city} • ${p.region}` : p.region}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div
                          className="mono"
                          style={{ fontWeight: 600, color: getPingColor(p.latencyMs) }}
                        >
                          {p.latencyMs != null ? `${p.latencyMs}ms` : '—'}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          {formatSpeed(p.speedKbps)}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {matrixEntries.length > 0 ? (
                          <div
                            className="matrix-strip"
                            style={{ cursor: 'pointer' }}
                            onClick={() => void handleBenchmarkOne(p)}
                            title="Bấm để đo lại tốc độ & ma trận website đích"
                          >
                            {matrixEntries.slice(0, 3).map(([k, ok]) => {
                              const shortLabel =
                                k === 'google'
                                  ? 'G'
                                  : k === 'cloudflare'
                                    ? 'CF'
                                    : k === 'youtube'
                                      ? 'YT'
                                      : k.slice(0, 2).toUpperCase();
                              return (
                                <span
                                  key={k}
                                  className={`matrix-pill ${ok ? 'ok' : 'fail'}`}
                                  title={`${k}: ${ok ? 'Truy cập OK' : 'Bị chặn / Lỗi'}`}
                                >
                                  {shortLabel}
                                  {ok ? '✓' : '×'}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ padding: '2px 5px', fontSize: 11 }}
                            onClick={() => void handleBenchmarkOne(p)}
                            disabled={benchmarkingId === p.id}
                            title="Đo tốc độ & kiểm tra mở khóa web đích"
                          >
                            <Zap size={11} /> {benchmarkingId === p.id ? '...' : 'Đo'}
                          </button>
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => void handleTestOne(p)}
                            disabled={testingId === p.id}
                            title="Kiểm tra lại sống/chết"
                          >
                            <RefreshCw size={12} className={testingId === p.id ? 'pulse-live' : ''} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => onPinToGateway(p)}
                            title="Ghim làm đầu ra Local Proxy Gateway (:10808)"
                          >
                            <Server size={12} />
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
                            style={{ padding: '3px 6px', fontSize: 11 }}
                            onClick={() => onOpenInBrowserTab(p)}
                            title="Mở Tab trình duyệt mới gắn riêng Proxy này"
                          >
                            <span>Tab</span>
                            <ExternalLink size={10} />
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
