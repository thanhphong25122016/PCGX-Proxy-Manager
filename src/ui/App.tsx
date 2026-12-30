import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  Globe,
  LayoutGrid,
  Menu,
  Moon,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Search,
  Server,
  Settings,
  Square,
  Star,
  Sun,
} from 'lucide-react';
import {
  AppSettings,
  BenchmarkProgress,
  DashboardAnalytics,
  DashboardStats,
  GatewayStatus,
  ProxyRecord,
  RecheckProgress,
  RegionCode,
  ScanProgress,
} from '../shared/types';
import { api, connectRealtime, initApiBase, isDesktopMode } from './lib/api';
import { formatRelativeTime } from './lib/format';
import { CommandPalette, CommandPaletteAction } from './components/CommandPalette';
import { EditFavoriteModal } from './components/EditFavoriteModal';
import { ImportModal } from './components/ImportModal';
import { BrowserCommandSignal, BrowserView } from './views/BrowserView';
import { DashboardView } from './views/DashboardView';
import { DirectoryPreset, DirectoryView } from './views/DirectoryView';
import { FavoritesView } from './views/FavoritesView';
import { GatewayView } from './views/GatewayView';
import { HarvesterView } from './views/HarvesterView';
import { RecheckView } from './views/RecheckView';
import { SettingsView } from './views/SettingsView';

type ViewId =
  | 'dashboard'
  | 'directory'
  | 'harvester'
  | 'favorites'
  | 'recheck'
  | 'gateway'
  | 'browser'
  | 'settings';

interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
}

const EMPTY_STATS: DashboardStats = {
  totalProxies: 0,
  aliveProxies: 0,
  deadProxies: 0,
  favoriteProxies: 0,
  gradeSCount: 0,
  gradeACount: 0,
  ispCount: 0,
  avgLatencyMs: null,
  avgSpeedKbps: null,
  staleCount30m: 0,
  staleCount2h: 0,
  staleCount6h: 0,
  staleCount24h: 0,
  realIp: null,
  lastScanAt: null,
  autoRecheckFavoritesMinutes: 0,
  autoHarvestIntervalMinutes: 0,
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

const EMPTY_BENCHMARK: BenchmarkProgress = {
  running: false,
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
};

const DEFAULT_SETTINGS: AppSettings = {
  autoRecheckFavoritesMinutes: 0,
  autoHarvestIntervalMinutes: 0,
  autoCleanDeadAfterFailures: 3,
  defaultStaleThresholdMinutes: 120,
  defaultConcurrency: 60,
  defaultTcpTimeoutMs: 2500,
  defaultRequestTimeoutMs: 6000,
  minimizeToTray: true,
  autoDisableSystemProxyOnExit: true,
  homeUrl: 'https://whoer.net',
  customJudges: [],
  matrixTargets: [
    { key: 'google', label: 'Google', url: 'https://www.google.com/generate_204' },
    { key: 'cloudflare', label: 'Cloudflare', url: 'https://1.1.1.1/cdn-cgi/trace' },
    { key: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/generate_204' },
  ],
  bookmarks: [
    { id: 'bm-whoer', label: 'Whoer IP', url: 'https://whoer.net' },
    { id: 'bm-ipinfo', label: 'IPInfo', url: 'https://ipinfo.io' },
    { id: 'bm-browserleaks', label: 'BrowserLeaks', url: 'https://browserleaks.com/webrtc' },
    { id: 'bm-google', label: 'Google', url: 'https://www.google.com' },
  ],
  gateway: {
    enabled: false,
    httpPort: 10808,
    socksPort: 10809,
    routingMode: 'sticky',
    poolFilter: 'grade-sa',
    rotateIntervalMinutes: 5,
    rotateEveryRequests: 25,
    autoFailover: true,
    pinnedProxyId: null,
  },
};

export const App: React.FC = () => {
  const desktop = isDesktopMode();
  const [activeView, setActiveView] = useState<ViewId>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('pcgx-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [stats, setStats] = useState<DashboardStats>(EMPTY_STATS);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgress>(EMPTY_SCAN);
  const [recheckProgress, setRecheckProgress] = useState<RecheckProgress>(EMPTY_RECHECK);
  const [benchmarkProgress, setBenchmarkProgress] = useState<BenchmarkProgress>(EMPTY_BENCHMARK);
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [aliveProxies, setAliveProxies] = useState<ProxyRecord[]>([]);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [tabsCount, setTabsCount] = useState(1);
  const [activeTabProxyIds, setActiveTabProxyIds] = useState<string[]>([]);

  const [showImport, setShowImport] = useState(false);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyRecord | null>(null);
  const [pendingOpenProxy, setPendingOpenProxy] = useState<ProxyRecord | null>(null);
  const [directoryPreset, setDirectoryPreset] = useState<DirectoryPreset | null>(null);
  const [browserCommand, setBrowserCommand] = useState<BrowserCommandSignal | null>(null);
  const [recheckInitScope, setRecheckInitScope] = useState<
    'stale' | 'favorites' | 'all' | 'ids' | 'adhoc' | undefined
  >(undefined);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pcgx-theme', theme);
  }, [theme]);

  // Global Ctrl+K / Cmd+K Command Palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const pushToast = useCallback(
    (message: string, tone: 'info' | 'success' | 'warning' | 'danger' = 'success') => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    [],
  );

  const scanRefreshTimerRef = useRef<number | null>(null);

  const loadAliveProxies = useCallback(async () => {
    try {
      const res = await api.listProxies({ status: 'ALL', sortBy: 'quality', sortDir: 'desc', limit: 600 });
      const usable = res.items
        .filter((p) => p.status !== 'dead' || p.isFavorite)
        .sort((a, b) => {
          const rank = (s: ProxyRecord['status']) => (s === 'alive' ? 0 : s === 'unchecked' ? 1 : 2);
          const diff = rank(a.status) - rank(b.status);
          if (diff !== 0) return diff;
          if (a.supportsHttps !== b.supportsHttps) return a.supportsHttps ? -1 : 1;
          if ((b.qualityScore ?? 0) !== (a.qualityScore ?? 0)) {
            return (b.qualityScore ?? 0) - (a.qualityScore ?? 0);
          }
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
      setBenchmarkProgress(data.benchmark);
      setGatewayStatus(data.gateway);
      setAnalytics(data.analytics);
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
          return next.slice(0, 600);
        });
        // Throttle table reload to at most once every 2s so Kho Proxy Pro doesn't flicker during live scans
        if (!scanRefreshTimerRef.current) {
          scanRefreshTimerRef.current = window.setTimeout(() => {
            scanRefreshTimerRef.current = null;
            setRefreshSignal((s) => s + 1);
          }, 2000);
        }
      } else if (ev.type === 'recheck:progress') {
        setRecheckProgress(ev.payload);
      } else if (ev.type === 'benchmark:progress') {
        setBenchmarkProgress(ev.payload);
      } else if (ev.type === 'gateway:status') {
        setGatewayStatus(ev.payload);
      } else if (ev.type === 'proxies:changed') {
        if (scanRefreshTimerRef.current) {
          window.clearTimeout(scanRefreshTimerRef.current);
          scanRefreshTimerRef.current = null;
        }
        setRefreshSignal((s) => s + 1);
        void loadAliveProxies();
        void api.getAnalytics().then(setAnalytics).catch(() => {});
      }
    });

    return () => {
      if (scanRefreshTimerRef.current) {
        window.clearTimeout(scanRefreshTimerRef.current);
        scanRefreshTimerRef.current = null;
      }
      disconnect();
    };
  }, [loadInitialState, loadAliveProxies]);

  const handleDataMutated = useCallback(() => {
    setRefreshSignal((s) => s + 1);
    void loadAliveProxies();
    void api
      .getStats()
      .then((d) => {
        setStats(d.stats);
        setAnalytics(d.analytics);
        setGatewayStatus(d.gateway);
      })
      .catch(() => {});
  }, [loadAliveProxies]);

  const navigateView = useCallback((view: ViewId) => {
    setActiveView(view);
    setMobileNavOpen(false);
  }, []);

  const handleOpenInBrowserTab = useCallback((proxy: ProxyRecord) => {
    setPendingOpenProxy(proxy);
    setActiveView('browser');
    setMobileNavOpen(false);
  }, []);

  const handlePinToGateway = useCallback(
    async (proxy: ProxyRecord) => {
      try {
        const st = await api.gatewayPin(proxy.id);
        setGatewayStatus(st);
        pushToast(
          `Đã ghim ${proxy.host}:${proxy.port} làm đầu ra Local Gateway (127.0.0.1:${st.httpPort}).`,
          'success',
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Lỗi ghim proxy vào Gateway', 'danger');
      }
    },
    [pushToast],
  );

  const handleStartBenchmark = useCallback(
    async (proxyIds?: string[]) => {
      try {
        const prog = await api.startBenchmark({ proxyIds, limit: 25, concurrency: 8 });
        setBenchmarkProgress(prog);
        pushToast(
          `Đang đo băng thông & ma trận website cho ${prog.total} proxy...`,
          'info',
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Lỗi đo tốc độ', 'danger');
      }
    },
    [pushToast],
  );

  const handleStopBenchmark = useCallback(async () => {
    try {
      const prog = await api.stopBenchmark();
      setBenchmarkProgress(prog);
      pushToast('Đã dừng tiến trình đo tốc độ & ma trận.', 'warning');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Lỗi dừng đo tốc độ', 'danger');
    }
  }, [pushToast]);

  const handleQuickScan = useCallback(async () => {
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
      pushToast('Đã bắt đầu quét & kiểm thử proxy tự động', 'info');
    }
  }, [scanProgress.running, settings, pushToast]);

  const handleTogglePauseScan = useCallback(async () => {
    try {
      const p = scanProgress.paused ? await api.resumeScan() : await api.pauseScan();
      setScanProgress(p);
      pushToast(p.paused ? 'Đã tạm dừng quét proxy' : 'Đã tiếp tục quét proxy', 'warning');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Lỗi tạm dừng quét', 'danger');
    }
  }, [scanProgress.paused, pushToast]);

  const handleStopScan = useCallback(async () => {
    try {
      const p = await api.stopScan();
      setScanProgress(p);
      pushToast('Đã dừng hẳn tiến trình quét proxy', 'warning');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Lỗi dừng quét', 'danger');
    }
  }, [pushToast]);

  const handleRecheckAllFavorites = useCallback(async () => {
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
    pushToast(`Đang kiểm tra lại ${p.total} proxy yêu thích...`, 'info');
  }, [settings.defaultRequestTimeoutMs, pushToast]);

  const jumpDirectoryPreset = useCallback(
    (patch: Omit<DirectoryPreset, 'seq'>) => {
      setDirectoryPreset({ ...patch, seq: Date.now() });
      navigateView('directory');
    },
    [navigateView],
  );

  // Command Palette actions list
  const paletteActions: CommandPaletteAction[] = useMemo(
    () => [
      {
        id: 'go-dashboard',
        title: 'Mở Trung tâm Tổng quan (Dashboard)',
        subtitle: 'Biểu đồ khu vực, độ trễ và bảng xếp hạng nguồn',
        keywords: 'dashboard tong quan thong ke analytics',
        run: () => navigateView('dashboard'),
      },
      {
        id: 'go-directory',
        title: 'Mở Kho Proxy Pro',
        subtitle: 'Lọc theo khu vực, Hạng S/A, ISP, Ma trận Google/CF/YT',
        keywords: 'kho proxy directory list table',
        run: () => navigateView('directory'),
      },
      {
        id: 'filter-grade-sa',
        title: 'Lọc nhanh Proxy Hạng S & A',
        subtitle: 'Mở Kho Proxy và chỉ hiển thị proxy chất lượng cao nhất',
        keywords: 'hang s a quality score fast',
        run: () => jumpDirectoryPreset({ grade: 'SA', region: 'ALL', ipType: 'ALL' }),
      },
      {
        id: 'filter-sea',
        title: 'Lọc nhanh Khu vực Đông Nam Á (SEA)',
        subtitle: 'Việt Nam, Singapore, Thái Lan, Indonesia...',
        keywords: 'sea vn sg dong nam a vietnam singapore',
        run: () => jumpDirectoryPreset({ region: 'SEA', grade: 'ALL', ipType: 'ALL' }),
      },
      {
        id: 'filter-eu',
        title: 'Lọc nhanh Khu vực Châu Âu (EU)',
        subtitle: 'Đức, Anh, Pháp, Hà Lan...',
        keywords: 'eu europe chau au de gb nl',
        run: () => jumpDirectoryPreset({ region: 'EU', grade: 'ALL', ipType: 'ALL' }),
      },
      {
        id: 'filter-na',
        title: 'Lọc nhanh Khu vực Bắc Mỹ (NA / US)',
        subtitle: 'Mỹ, Canada...',
        keywords: 'us na bac my usa canada',
        run: () => jumpDirectoryPreset({ region: 'NA', grade: 'ALL', ipType: 'ALL' }),
      },
      {
        id: 'go-gateway',
        title: 'Mở Local Proxy Gateway (:10808 / :10809)',
        subtitle: 'Quản lý cổng HTTP/SOCKS5 cục bộ & Windows System Proxy',
        keywords: 'gateway local socks5 http system proxy 10808',
        run: () => navigateView('gateway'),
      },
      {
        id: 'gw-toggle',
        title: gatewayStatus?.running ? 'Dừng Local Proxy Gateway' : 'Khởi chạy Local Proxy Gateway ngay',
        subtitle: gatewayStatus?.running
          ? `Đang chạy tại 127.0.0.1:${gatewayStatus.httpPort}`
          : 'Mở cổng cục bộ 127.0.0.1:10808 & :10809',
        keywords: 'start stop bat tat gateway',
        run: () => {
          const call = gatewayStatus?.running ? api.gatewayStop() : api.gatewayStart();
          void call
            .then((st) => {
              setGatewayStatus(st);
              pushToast(
                st.running ? `Gateway đã chạy tại :${st.httpPort}` : 'Đã dừng Local Gateway.',
                'success',
              );
            })
            .catch((e) => pushToast(e instanceof Error ? e.message : 'Lỗi Gateway', 'danger'));
        },
      },
      {
        id: 'gw-rotate',
        title: 'Xoay IP đầu ra Local Gateway ngay',
        subtitle: 'Chuyển lập tức sang proxy sống tiếp theo trong pool',
        keywords: 'rotate xoay ip gateway',
        run: () => {
          void api
            .gatewayRotate()
            .then((r) => {
              setGatewayStatus(r.status);
              pushToast(
                r.activeProxy
                  ? `Gateway đã xoay sang ${r.activeProxy.host}:${r.activeProxy.port}`
                  : 'Không có proxy khả dụng trong pool.',
                r.activeProxy ? 'success' : 'warning',
              );
            })
            .catch(() => {});
        },
      },
      {
        id: 'go-browser-split',
        title: 'Mở Trình duyệt Đa Tab — Chế độ Split-View',
        subtitle: 'Chia đôi 2 màn hình chạy 2 IP & Cookie độc lập song song',
        shortcut: 'Alt+S',
        keywords: 'split view chia doi browser trinh duyet',
        run: () => {
          navigateView('browser');
          setBrowserCommand({ action: 'split', seq: Date.now() });
        },
      },
      {
        id: 'browser-incognito',
        title: 'Mở Tab Ẩn danh mới (RAM-only)',
        subtitle: 'Không lưu Cookie/Cache xuống ổ đĩa',
        shortcut: 'Alt+Shift+N',
        keywords: 'incognito an danh tab',
        run: () => {
          navigateView('browser');
          setBrowserCommand({ action: 'new-incognito', seq: Date.now() });
        },
      },
      {
        id: 'quick-scan',
        title: 'Quét & Kiểm thử Proxy mới từ Internet',
        subtitle: 'Thu thập và kiểm tra sống/chết tự động từ 16+ nguồn',
        keywords: 'scan harvest quet tim proxy',
        run: () => void handleQuickScan(),
      },
      {
        id: 'run-benchmark',
        title: 'Đo Tốc độ Băng thông & Ma trận Website đích',
        subtitle: 'Đo KB/s và kiểm tra mở khóa Google / Cloudflare / YouTube',
        keywords: 'benchmark speed test matrix toc do',
        run: () => void handleStartBenchmark(),
      },
      {
        id: 'go-recheck',
        title: 'Mở Kiểm tra lại Proxy cũ (Stale Re-check)',
        subtitle: `Hiện có ${stats.staleCount2h} proxy quá 2 giờ chưa kiểm tra`,
        keywords: 'recheck stale kiem tra lai',
        run: () => navigateView('recheck'),
      },
      {
        id: 'go-settings',
        title: 'Mở Cài đặt Hệ thống & Sao lưu JSON',
        subtitle: 'Lịch quét tự động, System Tray, Backup/Restore toàn bộ',
        keywords: 'settings cai dat backup restore tray',
        run: () => navigateView('settings'),
      },
      {
        id: 'toggle-theme',
        title: theme === 'dark' ? 'Chuyển sang Giao diện Sáng (Light)' : 'Chuyển sang Giao diện Tối (Dark)',
        subtitle: 'Đổi tông màu toàn ứng dụng',
        keywords: 'theme dark light sang toi',
        run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
      },
    ],
    [
      navigateView,
      jumpDirectoryPreset,
      gatewayStatus,
      pushToast,
      handleQuickScan,
      handleStartBenchmark,
      stats.staleCount2h,
      theme,
    ],
  );

  const isModalOpen = showImport || Boolean(editingProxy) || cmdPaletteOpen;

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
            {desktop ? 'v2.0.1 Desktop' : 'v2.0.1 Web'}
          </span>
        </div>

        <div className="header-actions">
          <button
            id="btn-cmd-palette"
            type="button"
            className="cmdk-trigger"
            onClick={() => setCmdPaletteOpen(true)}
            title="Mở bảng lệnh nhanh (Ctrl+K)"
          >
            <Search size={13} />
            <span>Tìm lệnh nhanh...</span>
            <span className="cmdk-kbd">Ctrl+K</span>
          </button>

          <button
            id="btn-header-gateway"
            type="button"
            className={`gw-header-pill ${gatewayStatus?.running ? 'live' : ''}`}
            onClick={() => navigateView('gateway')}
            title="Trạng thái Local Proxy Gateway"
          >
            <span
              className={`dot ${gatewayStatus?.running ? 'dot-success pulse-live' : 'dot-muted'}`}
            />
            <span className="mono">
              {gatewayStatus?.running ? `GW :${gatewayStatus.httpPort}` : 'GW: Tắt'}
            </span>
          </button>

          <div className="status-strip">
            <span className="status-metric">
              <span className="dot dot-success" />
              <span>Sống:</span>
              <strong className="mono">{stats.aliveProxies}</strong>
            </span>
            <span className="status-sep" />
            <span className="status-metric">
              <span>S/A:</span>
              <strong className="mono" style={{ color: 'var(--accent)' }}>
                {stats.gradeSCount + stats.gradeACount}
              </strong>
            </span>
            <span className="status-sep" />
            <span className="status-metric">
              <span>★</span>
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

          {scanProgress.running ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <button
                id="btn-header-pause-scan"
                type="button"
                className="btn btn-sm"
                onClick={() => void handleTogglePauseScan()}
                title={scanProgress.paused ? 'Tiếp tục tiến trình quét' : 'Tạm dừng tiến trình quét'}
              >
                {scanProgress.paused ? <Play size={13} /> : <Pause size={13} />}
                <span>{scanProgress.paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
              </button>
              <button
                id="btn-header-stop-scan"
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => void handleStopScan()}
                title="Dừng hẳn tiến trình quét proxy"
              >
                <Square size={12} />
                <span>Dừng hẳn</span>
              </button>
            </div>
          ) : (
            <button
              id="btn-quick-scan"
              type="button"
              className="btn btn-primary"
              onClick={() => void handleQuickScan()}
            >
              <RefreshCw size={14} />
              <span>Quét ngay</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Shell */}
      <div className="app-body">
        <nav className={`app-nav ${mobileNavOpen ? 'open' : ''}`} aria-label="Điều hướng chính">
          <div className="nav-section-label">Điều hành Proxy</div>

          <button
            id="nav-dashboard"
            type="button"
            className={`nav-item ${activeView === 'dashboard' ? 'active' : ''}`}
            onClick={() => navigateView('dashboard')}
          >
            <span className="nav-item-left">
              <LayoutGrid size={16} />
              <span>Tổng quan</span>
            </span>
          </button>

          <button
            id="nav-directory"
            type="button"
            className={`nav-item ${activeView === 'directory' ? 'active' : ''}`}
            onClick={() => navigateView('directory')}
          >
            <span className="nav-item-left">
              <Globe size={16} />
              <span>Kho Proxy Pro</span>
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
              <span>Dò tìm &amp; Test</span>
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
          <div className="nav-section-label">Định tuyến &amp; Duyệt</div>

          <button
            id="nav-gateway"
            type="button"
            className={`nav-item ${activeView === 'gateway' ? 'active' : ''}`}
            onClick={() => navigateView('gateway')}
          >
            <span className="nav-item-left">
              <Server size={16} />
              <span>Local Gateway</span>
            </span>
            <span
              className={`dot ${gatewayStatus?.running ? 'dot-success pulse-live' : 'dot-muted'}`}
            />
          </button>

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

          <div className="nav-divider" />

          <button
            id="nav-settings"
            type="button"
            className={`nav-item ${activeView === 'settings' ? 'active' : ''}`}
            onClick={() => navigateView('settings')}
          >
            <span className="nav-item-left">
              <Settings size={16} />
              <span>Cài đặt</span>
            </span>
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
                    'info',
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
          {activeView === 'dashboard' && (
            <DashboardView
              stats={stats}
              analytics={analytics}
              gatewayStatus={gatewayStatus}
              scanProgress={scanProgress}
              benchmarkProgress={benchmarkProgress}
              onNavigate={navigateView}
              onJumpRegion={(region: RegionCode) =>
                jumpDirectoryPreset({ region, grade: 'ALL', ipType: 'ALL' })
              }
              onJumpGradeSA={() => jumpDirectoryPreset({ grade: 'SA', region: 'ALL', ipType: 'ALL' })}
              onQuickScan={() => void handleQuickScan()}
              onStartBenchmark={() => void handleStartBenchmark()}
              onNotify={pushToast}
            />
          )}

          {activeView === 'directory' && (
            <DirectoryView
              refreshSignal={refreshSignal}
              preset={directoryPreset}
              benchmarkProgress={benchmarkProgress}
              onOpenInBrowserTab={handleOpenInBrowserTab}
              onPinToGateway={(p) => void handlePinToGateway(p)}
              onStartBenchmark={(ids) => void handleStartBenchmark(ids)}
              onStopBenchmark={() => void handleStopBenchmark()}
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
                pushToast(`Đang kiểm tra hàng loạt ${p.total} proxy đã chọn...`, 'info');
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
              onPinToGateway={(p) => void handlePinToGateway(p)}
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

          {activeView === 'gateway' && (
            <GatewayView
              gatewayStatus={gatewayStatus}
              onStatusUpdated={setGatewayStatus}
              onNotify={pushToast}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              settings={settings}
              onSettingsUpdated={setSettings}
              onBackupRestored={handleDataMutated}
              onNotify={pushToast}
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
              settings={settings}
              onSettingsUpdated={setSettings}
              aliveProxies={aliveProxies}
              pendingOpenProxy={pendingOpenProxy}
              onPendingOpenHandled={() => setPendingOpenProxy(null)}
              commandSignal={browserCommand}
              onTabsCountChange={setTabsCount}
              onTabProxyIdsChange={setActiveTabProxyIds}
              onToast={pushToast}
            />
          </div>
        </main>
      </div>

      {/* Modals & Command Palette */}
      <CommandPalette
        open={cmdPaletteOpen}
        actions={paletteActions}
        onClose={() => setCmdPaletteOpen(false)}
      />

      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImported={(count, alive) => {
            handleDataMutated();
            pushToast(`Đã nhập ${count} proxy (${alive} sống sau kiểm thử)`, 'success');
          }}
        />
      )}

      {editingProxy && (
        <EditFavoriteModal
          proxy={editingProxy}
          onClose={() => setEditingProxy(null)}
          onSaved={() => {
            handleDataMutated();
            pushToast('Đã lưu thông tin & ghi chú proxy', 'success');
          }}
        />
      )}

      {/* Toasts */}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast-item">
            <span
              className={`dot ${
                t.tone === 'danger'
                  ? 'dot-danger'
                  : t.tone === 'warning'
                    ? 'dot-warning'
                    : t.tone === 'info'
                      ? 'dot-muted'
                      : 'dot-success'
              }`}
              style={t.tone === 'info' ? { background: 'var(--accent)' } : undefined}
            />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
