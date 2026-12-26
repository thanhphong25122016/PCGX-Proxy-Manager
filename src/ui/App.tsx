import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AppWindow,
  Globe,
  Menu,
  Moon,
  Radar,
  RefreshCw,
  Star,
  Sun,
} from 'lucide-react';
import {
  AppSettings,
  DashboardStats,
  ProxyRecord,
  RecheckProgress,
  ScanProgress,
} from '../shared/types';
import { api, connectRealtime, initApiBase, isDesktopMode } from './lib/api';
import { formatRelativeTime } from './lib/format';
import { ImportModal } from './components/ImportModal';
import { EditFavoriteModal } from './components/EditFavoriteModal';
import { DirectoryView } from './views/DirectoryView';
import { HarvesterView } from './views/HarvesterView';
import { FavoritesView } from './views/FavoritesView';
import { RecheckView } from './views/RecheckView';
import { BrowserView } from './views/BrowserView';

type ViewId = 'directory' | 'harvester' | 'favorites' | 'recheck' | 'browser';

interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'warning' | 'danger';
}

const EMPTY_STATS: DashboardStats = {
  totalProxies: 0,
  aliveProxies: 0,
  deadProxies: 0,
  favoriteProxies: 0,
  staleCount30m: 0,
  staleCount2h: 0,
  staleCount6h: 0,
  staleCount24h: 0,
  realIp: null,
  lastScanAt: null,
  autoRecheckFavoritesMinutes: 0,
};

const EMPTY_SCAN: ScanProgress = {
  running: false,
  paused: false,
  phase: 'idle',
  startedAt: null,
  finishedAt: null,
  totalSources: 0,
  completedSources: 0,
  rawFetched: 0,
  deduplicated: 0,
  testedCount: 0,
  tcpPassed: 0,
  aliveFound: 0,
  deadCount: 0,
  ratePerSec: 0,
  recentLogs: [],
};

const EMPTY_RECHECK: RecheckProgress = {
  running: false,
  startedAt: null,
  finishedAt: null,
  targetUrl: '',
  total: 0,
  completed: 0,
  alive: 0,
  dead: 0,
  revived: 0,
  newlyDead: 0,
  results: [],
};

const DEFAULT_SETTINGS: AppSettings = {
  autoRecheckFavoritesMinutes: 0,
  defaultStaleThresholdMinutes: 120,
  defaultConcurrency: 60,
  defaultTcpTimeoutMs: 2500,
  defaultRequestTimeoutMs: 6000,
};

export const App: React.FC = () => {
  const desktop = isDesktopMode();
  const [activeView, setActiveView] = useState<ViewId>('directory');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('pcgx-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [stats, setStats] = useState<DashboardStats>(EMPTY_STATS);
  const [scanProgress, setScanProgress] = useState<ScanProgress>(EMPTY_SCAN);
  const [recheckProgress, setRecheckProgress] = useState<RecheckProgress>(EMPTY_RECHECK);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [aliveProxies, setAliveProxies] = useState<ProxyRecord[]>([]);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [tabsCount, setTabsCount] = useState(1);
  const [activeTabProxyIds, setActiveTabProxyIds] = useState<string[]>([]);

  const [showImport, setShowImport] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyRecord | null>(null);
  const [pendingOpenProxy, setPendingOpenProxy] = useState<ProxyRecord | null>(null);
  const [recheckInitScope, setRecheckInitScope] = useState<
    'stale' | 'favorites' | 'all' | 'ids' | 'adhoc' | undefined
  >(undefined);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pcgx-theme', theme);
  }, [theme]);

  const pushToast = useCallback(
    (message: string, tone: 'success' | 'warning' | 'danger' = 'success') => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
    },
    [],
  );

  const loadAliveProxies = useCallback(async () => {
    try {
      const res = await api.listProxies({ status: 'ALL', sortBy: 'latency', limit: 400 });
      const usable = res.items
        .filter((p) => p.status !== 'dead' || p.isFavorite)
        .sort((a, b) => {
          const rank = (s: ProxyRecord['status']) => (s === 'alive' ? 0 : s === 'unchecked' ? 1 : 2);
          const diff = rank(a.status) - rank(b.status);
          if (diff !== 0) return diff;
          return (a.latencyMs ?? 999999) - (b.latencyMs ?? 999999);
        });
      setAliveProxies(usable);
    } catch {
      // ignore
    }
  }, []);

  const loadInitialState = useCallback(async () => {
    try {
      await initApiBase();
      const data = await api.getStats();
      setStats(data.stats);
      setScanProgress(data.scan);
      setRecheckProgress(data.recheck);
      setSettings(data.settings);
      await loadAliveProxies();
    } catch {
      // retry silently via realtime reconnect
    }
  }, [loadAliveProxies]);

  useEffect(() => {
    void loadInitialState();

    const disconnect = connectRealtime((ev) => {
      if (ev.type === 'stats:updated') {
        setStats(ev.payload);
      } else if (ev.type === 'scan:progress') {
        setScanProgress(ev.payload);
      } else if (ev.type === 'scan:alive') {
        setAliveProxies((prev) => {
          const exists = prev.some((p) => p.id === ev.payload.id);
          const next = exists
            ? prev.map((p) => (p.id === ev.payload.id ? ev.payload : p))
            : [ev.payload, ...prev];
          return next.slice(0, 300);
        });
        setRefreshSignal((s) => s + 1);
      } else if (ev.type === 'recheck:progress') {
        setRecheckProgress(ev.payload);
      } else if (ev.type === 'proxies:changed') {
        setRefreshSignal((s) => s + 1);
        void loadAliveProxies();
      }
    });

    return () => disconnect();
  }, [loadInitialState, loadAliveProxies]);

  const handleDataMutated = useCallback(() => {
    setRefreshSignal((s) => s + 1);
    void loadAliveProxies();
    void api.getStats().then((d) => setStats(d.stats)).catch(() => {});
  }, [loadAliveProxies]);

  const handleOpenInBrowserTab = useCallback((proxy: ProxyRecord) => {
    setPendingOpenProxy(proxy);
    setActiveView('browser');
    setMobileNavOpen(false);
  }, []);

  const handleQuickScan = async () => {
    setActiveView('harvester');
    setMobileNavOpen(false);
    if (!scanProgress.running) {
      const p = await api.startScan({
        concurrency: settings.defaultConcurrency,
        tcpTimeoutMs: settings.defaultTcpTimeoutMs,
        requestTimeoutMs: settings.defaultRequestTimeoutMs,
        checkHttps: true,
        saveAliveOnly: true,
      });
      setScanProgress(p);
      pushToast('Đã bắt đầu quét & kiểm thử proxy tự động');
    }
  };

  const handleRecheckAllFavorites = async () => {
    setRecheckInitScope('favorites');
    setActiveView('recheck');
    const p = await api.startRecheck({
      scope: 'favorites',
      staleThresholdMinutes: 0,
      targetUrl: '',
      concurrency: 40,
      timeoutMs: settings.defaultRequestTimeoutMs,
      checkHttps: true,
    });
    setRecheckProgress(p);
    pushToast(`Đang kiểm tra lại ${p.total} proxy yêu thích...`);
  };

  const navigateView = (view: ViewId) => {
    setActiveView(view);
    setMobileNavOpen(false);
  };

  const isModalOpen = showImport || Boolean(editingProxy);

  return (
    <div className="app-shell">
      {/* Top Header */}
      <header className="app-header">
        <div className="brand-group">
          <button
            type="button"
            className="btn btn-icon btn-ghost mobile-menu-btn"
            onClick={() => setMobileNavOpen((v) => !v)}
            aria-label="Mở menu"
          >
            <Menu size={16} />
          </button>
          <div className="brand-mark">PX</div>
          <span className="brand-title">PCGX Proxy Manager</span>
          <span className="runtime-pill">
            {desktop ? 'Windows Desktop (Chromium)' : 'Web Mode'}
          </span>
        </div>

        <div className="header-actions">
          <div className="status-strip">
            <span className="status-metric">
              <span className="dot dot-success" />
              <span>Sống:</span>
              <strong className="mono">{stats.aliveProxies}</strong>
            </span>
            <span className="status-sep" />
            <span className="status-metric">
              <span className="dot dot-warning" />
              <span>Cần check (&gt;2h):</span>
              <strong className="mono">{stats.staleCount2h}</strong>
            </span>
            <span className="status-sep" />
            <span className="status-metric">
              <span>★ Yêu thích:</span>
              <strong className="mono">{stats.favoriteProxies}</strong>
            </span>
          </div>

          <button
            id="btn-theme-toggle"
            type="button"
            className="btn btn-icon"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Chuyển sang Giao diện Sáng' : 'Chuyển sang Giao diện Tối'}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            id="btn-quick-scan"
            type="button"
            className="btn btn-primary"
            onClick={() => void handleQuickScan()}
          >
            <RefreshCw size={14} className={scanProgress.running ? 'pulse-live' : ''} />
            <span>{scanProgress.running ? 'Đang quét...' : 'Quét & Test ngay'}</span>
          </button>
        </div>
      </header>

      {/* Main Shell */}
      <div className="app-body">
        <nav className={`app-nav ${mobileNavOpen ? 'open' : ''}`} aria-label="Điều hướng chính">
          <div className="nav-section-label">Quản lý Proxy</div>

          <button
            id="nav-directory"
            type="button"
            className={`nav-item ${activeView === 'directory' ? 'active' : ''}`}
            onClick={() => navigateView('directory')}
          >
            <span className="nav-item-left">
              <Globe size={16} />
              <span>Kho Proxy</span>
            </span>
            <span className="nav-badge mono">{stats.aliveProxies}</span>
          </button>

          <button
            id="nav-harvester"
            type="button"
            className={`nav-item ${activeView === 'harvester' ? 'active' : ''}`}
            onClick={() => navigateView('harvester')}
          >
            <span className="nav-item-left">
              <Radar size={16} />
              <span>Dò tìm & Test</span>
            </span>
            {scanProgress.running && <span className="dot dot-success pulse-live" />}
          </button>

          <button
            id="nav-favorites"
            type="button"
            className={`nav-item ${activeView === 'favorites' ? 'active' : ''}`}
            onClick={() => navigateView('favorites')}
          >
            <span className="nav-item-left">
              <Star size={16} />
              <span>Yêu thích</span>
            </span>
            <span className="nav-badge mono">{stats.favoriteProxies}</span>
          </button>

          <button
            id="nav-recheck"
            type="button"
            className={`nav-item ${activeView === 'recheck' ? 'active' : ''}`}
            onClick={() => navigateView('recheck')}
          >
            <span className="nav-item-left">
              <Activity size={16} />
              <span>Kiểm tra lại</span>
            </span>
            <span className={`nav-badge mono ${stats.staleCount2h > 0 ? 'nav-badge-warn' : ''}`}>
              {stats.staleCount2h}
            </span>
          </button>

          <div className="nav-divider" />
          <div className="nav-section-label">Trình duyệt tích hợp</div>

          <button
            id="nav-browser"
            type="button"
            className={`nav-item ${activeView === 'browser' ? 'active' : ''}`}
            onClick={() => navigateView('browser')}
          >
            <span className="nav-item-left">
              <AppWindow size={16} />
              <span>Đa Tab Proxy</span>
            </span>
            <span className="nav-badge mono">{tabsCount}</span>
          </button>

          <div className="nav-footer">
            <div className="nav-footer-row">
              <span>IP máy hiện tại</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost mono"
                style={{ padding: '1px 4px', fontSize: 11.5 }}
                onClick={async () => {
                  const res = await api.refreshRealIp();
                  setStats(res.stats);
                  pushToast(
                    res.realIp ? `IP công khai: ${res.realIp}` : 'Không xác định được IP công khai',
                  );
                }}
                title="Bấm để kiểm tra lại IP gốc của máy"
              >
                {stats.realIp || 'Chưa rõ'}
              </button>
            </div>
            <div className="nav-footer-row">
              <span>GeoIP Offline</span>
              <span style={{ color: 'var(--success)' }}>Sẵn sàng</span>
            </div>
            <div className="nav-footer-row">
              <span>Quét gần nhất</span>
              <span className="mono" style={{ whiteSpace: 'nowrap' }}>
                {stats.lastScanAt ? formatRelativeTime(stats.lastScanAt) : 'Chưa quét'}
              </span>
            </div>
          </div>
        </nav>

        <main className="app-main">
          {activeView === 'directory' && (
            <DirectoryView
              refreshSignal={refreshSignal}
              onOpenInBrowserTab={handleOpenInBrowserTab}
              onOpenImport={() => setShowImport(true)}
              onEditProxy={(p) => setEditingProxy(p)}
              onGoToHarvester={() => navigateView('harvester')}
              onBulkRecheck={async (ids) => {
                setRecheckInitScope('ids');
                setActiveView('recheck');
                const p = await api.startRecheck({
                  scope: 'ids',
                  proxyIds: ids,
                  staleThresholdMinutes: 0,
                  targetUrl: '',
                  concurrency: 40,
                  timeoutMs: settings.defaultRequestTimeoutMs,
                  checkHttps: true,
                });
                setRecheckProgress(p);
                pushToast(`Đang kiểm tra hàng loạt ${p.total} proxy đã chọn...`);
              }}
              onToast={pushToast}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeView === 'harvester' && (
            <HarvesterView
              scanProgress={scanProgress}
              onScanProgressChange={setScanProgress}
              onToast={pushToast}
            />
          )}

          {activeView === 'favorites' && (
            <FavoritesView
              refreshSignal={refreshSignal}
              settings={settings}
              onSettingsUpdated={setSettings}
              onOpenInBrowserTab={handleOpenInBrowserTab}
              onEditProxy={(p) => setEditingProxy(p)}
              onRecheckAllFavorites={() => void handleRecheckAllFavorites()}
              onToast={pushToast}
              onDataMutated={handleDataMutated}
            />
          )}

          {activeView === 'recheck' && (
            <RecheckView
              recheckProgress={recheckProgress}
              onRecheckProgressChange={setRecheckProgress}
              refreshSignal={refreshSignal}
              initialScope={recheckInitScope}
              activeTabProxyIds={activeTabProxyIds}
              onToast={pushToast}
              onDataMutated={handleDataMutated}
            />
          )}

          {/* Keep BrowserView mounted so desktop/web tab state persists seamlessly when switching views */}
          <div
            style={{
              display: activeView === 'browser' ? 'flex' : 'none',
              flex: 1,
              minHeight: 0,
              flexDirection: 'column',
            }}
          >
            <BrowserView
              isActiveView={activeView === 'browser'}
              isModalOpen={isModalOpen}
              aliveProxies={aliveProxies}
              pendingOpenProxy={pendingOpenProxy}
              onPendingOpenHandled={() => setPendingOpenProxy(null)}
              onTabsCountChange={setTabsCount}
              onTabProxyIdsChange={setActiveTabProxyIds}
              onToast={pushToast}
            />
          </div>
        </main>
      </div>

      {/* Modals */}
      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImported={(count, alive) => {
            handleDataMutated();
            pushToast(`Đã nhập ${count} proxy (${alive} sống sau kiểm thử)`);
          }}
        />
      )}

      {editingProxy && (
        <EditFavoriteModal
          proxy={editingProxy}
          onClose={() => setEditingProxy(null)}
          onSaved={() => {
            handleDataMutated();
            pushToast('Đã lưu thông tin & ghi chú proxy');
          }}
        />
      )}

      {/* Toasts */}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast-item">
            <span className={`dot dot-${t.tone}`} />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
