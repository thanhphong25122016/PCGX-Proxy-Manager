import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Download,
  ExternalLink,
  Pencil,
  RefreshCw,
  Search,
  Server,
  Star,
} from 'lucide-react';
import { AppSettings, ProxyRecord } from '../../shared/types';
import { countryCodeToFlag } from '../../shared/regions';
import { formatProxyUrl } from '../../shared/parser';
import { api } from '../lib/api';
import {
  formatIpTypeLabel,
  formatRelativeTime,
  formatSpeed,
  getPingColor,
  getStalenessBadge,
  getUptimePercent,
} from '../lib/format';

interface FavoritesViewProps {
  refreshSignal: number;
  settings: AppSettings;
  onSettingsUpdated: (s: AppSettings) => void;
  onOpenInBrowserTab: (proxy: ProxyRecord) => void;
  onPinToGateway: (proxy: ProxyRecord) => void;
  onEditProxy: (proxy: ProxyRecord) => void;
  onRecheckAllFavorites: () => void;
  onToast: (msg: string, tone?: 'success' | 'warning' | 'danger') => void;
  onDataMutated: () => void;
}

export const FavoritesView: React.FC<FavoritesViewProps> = ({
  refreshSignal,
  settings,
  onSettingsUpdated,
  onOpenInBrowserTab,
  onPinToGateway,
  onEditProxy,
  onRecheckAllFavorites,
  onToast,
  onDataMutated,
}) => {
  const [favorites, setFavorites] = useState<ProxyRecord[]>([]);
  const [search, setSearch] = useState('');
  const [activeTag, setActiveTag] = useState<string>('ALL');
  const [testingId, setTestingId] = useState<string | null>(null);

  const loadFavorites = useCallback(async () => {
    try {
      const res = await api.listProxies({
        favoritesOnly: true,
        limit: 500,
        sortBy: 'quality',
        sortDir: 'desc',
      });
      setFavorites(res.items);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites, refreshSignal]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const p of favorites) {
      for (const t of p.tags) set.add(t);
    }
    return Array.from(set).sort();
  }, [favorites]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return favorites.filter((p) => {
      if (activeTag !== 'ALL' && !p.tags.includes(activeTag)) return false;
      if (q) {
        const hay =
          `${p.host}:${p.port} ${p.alias} ${p.countryName} ${p.city} ${p.notes} ${p.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [favorites, search, activeTag]);

  const handleUnfavorite = async (proxy: ProxyRecord) => {
    await api.updateProxyMeta(proxy.id, { isFavorite: false });
    setFavorites((prev) => prev.filter((p) => p.id !== proxy.id));
    onDataMutated();
    onToast(`Đã bỏ ${proxy.host}:${proxy.port} khỏi Yêu thích`);
  };

  const handleTestOne = async (proxy: ProxyRecord) => {
    setTestingId(proxy.id);
    try {
      const res = await api.testSingleProxy(proxy.id);
      await loadFavorites();
      onDataMutated();
      onToast(
        res.result.newStatus === 'alive'
          ? `OK: ${proxy.alias || proxy.host} (${res.result.newLatencyMs ?? '?'}ms)`
          : `Offline: ${proxy.alias || proxy.host} (vẫn được bảo vệ trong Yêu thích)`,
        res.result.newStatus === 'alive' ? 'success' : 'warning',
      );
    } finally {
      setTestingId(null);
    }
  };

  const handleAutoRecheckChange = async (mins: number) => {
    const updated = await api.updateSettings({ autoRecheckFavoritesMinutes: mins });
    onSettingsUpdated(updated);
    onToast(
      mins > 0
        ? `Đã bật tự động kiểm tra lại Yêu thích mỗi ${mins} phút`
        : 'Đã tắt tự động kiểm tra lại Yêu thích',
    );
  };

  return (
    <section id="view-favorites" className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Proxy Yêu thích &amp; Bộ sưu tập</h1>
          <p className="page-subtitle">
            Các proxy yêu thích được bảo vệ khỏi dọn dẹp tự động. Gắn tên gợi nhớ, nhãn, ghi chú, ghim vào Local Gateway hoặc mở trực tiếp vào Tab trình duyệt.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <select
            className="select"
            value={settings.autoRecheckFavoritesMinutes}
            onChange={(e) => void handleAutoRecheckChange(Number(e.target.value))}
            title="Lịch tự động kiểm tra lại nhóm Yêu thích"
          >
            <option value={0}>Auto Re-check ★: Tắt</option>
            <option value={15}>Auto Re-check ★: Mỗi 15 phút</option>
            <option value={30}>Auto Re-check ★: Mỗi 30 phút</option>
            <option value={60}>Auto Re-check ★: Mỗi 1 giờ</option>
            <option value={360}>Auto Re-check ★: Mỗi 6 giờ</option>
          </select>

          <button
            type="button"
            className="btn"
            onClick={onRecheckAllFavorites}
            disabled={favorites.length === 0}
          >
            <RefreshCw size={13} />
            <span>Test lại tất cả ★</span>
          </button>

          <button
            type="button"
            className="btn"
            onClick={() => window.open(api.exportUrl({ favoritesOnly: true }, 'json'), '_blank')}
            disabled={favorites.length === 0}
          >
            <Download size={13} />
            <span>Xuất JSON</span>
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.open(api.exportUrl({ favoritesOnly: true }, 'txt'), '_blank')}
            disabled={favorites.length === 0}
          >
            <Download size={13} />
            <span>Xuất TXT</span>
          </button>
        </div>
      </div>

      {/* Search & Tag Filter */}
      <div
        className="panel-card"
        style={{ padding: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}
      >
        <div className="search-box" style={{ maxWidth: 320 }}>
          <Search size={14} className="search-icon" />
          <input
            className="input"
            placeholder="Tìm theo tên gợi nhớ, IP, ghi chú..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            className={`btn btn-sm ${activeTag === 'ALL' ? 'btn-primary' : ''}`}
            onClick={() => setActiveTag('ALL')}
          >
            Tất cả ({favorites.length})
          </button>
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`btn btn-sm ${activeTag === tag ? 'btn-primary' : ''}`}
              onClick={() => setActiveTag(tag)}
            >
              #{tag}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty-state">
          <Star size={30} />
          <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-primary)' }}>
            Chưa có Proxy Yêu thích nào
          </div>
          <p style={{ margin: 0 }}>
            Bấm biểu tượng ngôi sao (☆) ở phân hệ <strong>Kho Proxy</strong> để lưu những proxy nhanh và ổn định nhất tại đây.
          </p>
        </div>
      ) : (
        <div className="favorites-grid">
          {filtered.map((p) => {
            const stale = getStalenessBadge(p);
            const uptime = getUptimePercent(p);
            const matrixEntries = Object.entries(p.siteMatrix ?? {});
            return (
              <article key={p.id} className="fav-card">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className="fav-card-top">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <h3 className="fav-card-title" style={{ margin: 0 }}>
                          {p.alias || `${p.countryName} ${p.protocol.toUpperCase()}`}
                        </h3>
                        <span className={`grade-badge grade-${p.qualityGrade}`}>
                          {p.qualityGrade} {p.qualityScore}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {p.protocol}://{p.host}:{p.port}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="star-btn is-fav"
                      onClick={() => void handleUnfavorite(p)}
                      title="Bỏ yêu thích"
                    >
                      <Star size={16} fill="currentColor" />
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span className="badge">
                      {countryCodeToFlag(p.countryCode)} {p.countryName}
                      {p.city ? ` (${p.city})` : ''}
                    </span>
                    <span className="badge mono" style={{ color: getPingColor(p.latencyMs) }}>
                      {p.latencyMs != null ? `${p.latencyMs} ms` : '—'}
                    </span>
                    {p.speedKbps != null && p.speedKbps > 0 && (
                      <span className="badge mono">{formatSpeed(p.speedKbps)}</span>
                    )}
                    {p.ipType && p.ipType !== 'unknown' && (
                      <span className={`iptype-tag ${p.ipType === 'isp' ? 'iptype-isp' : 'iptype-dc'}`}>
                        {formatIpTypeLabel(p.ipType)}
                      </span>
                    )}
                    <span className="badge mono">Uptime {uptime}%</span>
                    {p.supportsHttps && <span className="badge badge-success">SSL</span>}
                    {matrixEntries.map(([k, ok]) => (
                      <span key={k} className={`matrix-pill ${ok ? 'ok' : 'fail'}`}>
                        {k === 'google' ? 'G' : k === 'cloudflare' ? 'CF' : k === 'youtube' ? 'YT' : k.slice(0, 2).toUpperCase()}
                        {ok ? '✓' : '×'}
                      </span>
                    ))}
                    {p.tags.map((t) => (
                      <span key={t} className="badge badge-accent">
                        #{t}
                      </span>
                    ))}
                  </div>

                  {p.notes && <p className="fav-notes">{p.notes}</p>}
                </div>

                <div className="fav-card-footer">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <span className={`dot dot-${stale.tone}`} />
                    <span>
                      {p.status === 'dead'
                        ? 'Offline (Đã bảo vệ)'
                        : formatRelativeTime(p.lastCheckedAt)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 5 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => void handleTestOne(p)}
                      disabled={testingId === p.id}
                      title="Kiểm tra lại ngay"
                    >
                      <RefreshCw size={13} className={testingId === p.id ? 'pulse-live' : ''} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => onPinToGateway(p)}
                      title="Ghim làm đầu ra Local Proxy Gateway"
                    >
                      <Server size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => {
                        navigator.clipboard?.writeText(formatProxyUrl(p)).catch(() => {});
                        onToast(`Đã sao chép ${formatProxyUrl(p)}`);
                      }}
                      title="Sao chép"
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => onEditProxy(p)}
                      title="Sửa tên, nhãn & ghi chú"
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onOpenInBrowserTab(p)}
                    >
                      <span>Mở Tab</span>
                      <ExternalLink size={12} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
