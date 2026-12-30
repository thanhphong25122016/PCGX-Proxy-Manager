import {
  AppSettings,
  BenchmarkProgress,
  BrowserCookieItem,
  BrowserTabState,
  BrowserWorkspace,
  BrowserWorkspaceTab,
  CheckHistoryRecord,
  DashboardAnalytics,
  DashboardStats,
  FullBackupSnapshot,
  GatewayConfig,
  GatewayStatus,
  GeoRegionBucket,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxyRecord,
  ProxySource,
  ProxySourceType,
  RealtimeEvent,
  RecheckConfig,
  RecheckItemResult,
  RecheckProgress,
  RegionCode,
  ScanConfig,
  ScanProgress,
} from '../../shared/types';

export interface DesktopViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopBridge {
  isDesktop: true;
  platform: string;
  getApiBaseUrl: () => Promise<string>;
  tabs: {
    list: () => Promise<{ tabs: BrowserTabState[]; activeTabId: string | null }>;
    create: (opts: {
      url?: string;
      proxyId?: string | null;
      incognito?: boolean;
      geoSync?: boolean;
      autoFailover?: boolean;
      webrtcBlock?: boolean;
      userAgent?: string;
      autoRotateMinutes?: number;
      rotateSameRegion?: boolean;
    }) => Promise<BrowserTabState>;
    activate: (tabId: string) => Promise<void>;
    close: (tabId: string) => Promise<void>;
    navigate: (tabId: string, url: string) => Promise<void>;
    back: (tabId: string) => Promise<void>;
    forward: (tabId: string) => Promise<void>;
    reload: (tabId: string) => Promise<void>;
    setProxy: (tabId: string, proxyId: string | null) => Promise<BrowserTabState | null>;
    updateOptions: (
      tabId: string,
      opts: {
        geoSync?: boolean;
        autoFailover?: boolean;
        webrtcBlock?: boolean;
        userAgent?: string;
        autoRotateMinutes?: number;
        rotateSameRegion?: boolean;
      },
    ) => Promise<BrowserTabState | null>;
    clearStorage: (tabId: string) => Promise<void>;
    getCookies: (tabId: string) => Promise<BrowserCookieItem[]>;
    setCookies: (
      tabId: string,
      cookies: BrowserCookieItem[],
    ) => Promise<{ imported: number; failed: number }>;
    removeCookie: (tabId: string, url: string, name: string) => Promise<boolean>;
    checkIp: (tabId: string) => Promise<{ ip: string | null; country: string | null; error?: string }>;
    failover: (
      tabId: string,
      opts?: { region?: RegionCode | 'ALL'; countryCode?: string; sameRegionOnly?: boolean },
    ) => Promise<BrowserTabState | null>;
    setViewportBounds: (bounds: DesktopViewportRect & { visible: boolean }) => Promise<void>;
    setSplitViewportBounds: (split: {
      visible: boolean;
      primaryTabId: string | null;
      secondaryTabId: string | null;
      left: DesktopViewportRect;
      right: DesktopViewportRect | null;
    }) => Promise<void>;
    loadWorkspace: (tabs: BrowserWorkspaceTab[]) => Promise<void>;
    onStateChanged: (
      callback: (data: { tabs: BrowserTabState[]; activeTabId: string | null }) => void,
    ) => () => void;
  };
}

declare global {
  interface Window {
    pcgxDesktop?: DesktopBridge;
  }
}

let cachedApiBase = '';

export function isDesktopMode(): boolean {
  return Boolean(window.pcgxDesktop?.isDesktop);
}

export async function initApiBase(): Promise<string> {
  if (cachedApiBase) return cachedApiBase;
  if (window.pcgxDesktop) {
    cachedApiBase = await window.pcgxDesktop.getApiBaseUrl();
  } else {
    cachedApiBase = '';
  }
  return cachedApiBase;
}

export function getApiBase(): string {
  return cachedApiBase;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const base = await initApiBase();
  const headers: Record<string, string> = {
    ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

function toQueryString(filter: ProxyFilterQuery): string {
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(filter)) {
    if (val === undefined || val === null || val === '' || val === 'ALL') continue;
    params.set(key, String(val));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const api = {
  getStats: () =>
    apiFetch<{
      stats: DashboardStats;
      scan: ScanProgress;
      recheck: RecheckProgress;
      benchmark: BenchmarkProgress;
      gateway: GatewayStatus;
      analytics: DashboardAnalytics;
      settings: AppSettings;
    }>('/api/stats'),

  getAnalytics: () => apiFetch<DashboardAnalytics>('/api/analytics'),

  refreshRealIp: () =>
    apiFetch<{ realIp: string | null; stats: DashboardStats }>('/api/stats/refresh-ip', {
      method: 'POST',
    }),

  updateSettings: (patch: Partial<AppSettings>) =>
    apiFetch<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  exportFullBackupUrl: () => `${getApiBase()}/api/backup/export`,

  importFullBackup: (snapshot: Partial<FullBackupSnapshot>) =>
    apiFetch<{
      ok: boolean;
      proxiesRestored: number;
      sourcesRestored: number;
      workspacesRestored: number;
      settings: AppSettings;
    }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(snapshot),
    }),

  getGeoTree: () => apiFetch<{ regions: GeoRegionBucket[] }>('/api/geo/tree'),

  listProxies: (filter: ProxyFilterQuery) =>
    apiFetch<{ items: ProxyRecord[]; total: number }>(`/api/proxies${toQueryString(filter)}`),

  getProxyDetail: (id: string) =>
    apiFetch<{ proxy: ProxyRecord; history: CheckHistoryRecord[] }>(
      `/api/proxies/${encodeURIComponent(id)}`,
    ),

  updateProxyMeta: (
    id: string,
    patch: { isFavorite?: boolean; alias?: string; tags?: string[]; notes?: string },
  ) =>
    apiFetch<{ proxy: ProxyRecord }>(`/api/proxies/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  testSingleProxy: (id: string, targetUrl?: string) =>
    apiFetch<{ result: RecheckItemResult; proxy: ProxyRecord }>(
      `/api/proxies/${encodeURIComponent(id)}/test`,
      {
        method: 'POST',
        body: JSON.stringify({ targetUrl }),
      },
    ),

  benchmarkSingleProxy: (id: string) =>
    apiFetch<{ proxy: ProxyRecord }>(`/api/proxies/${encodeURIComponent(id)}/benchmark`, {
      method: 'POST',
    }),

  startBenchmark: (payload?: { proxyIds?: string[]; limit?: number; concurrency?: number }) =>
    apiFetch<BenchmarkProgress>('/api/proxies/benchmark', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  stopBenchmark: () =>
    apiFetch<BenchmarkProgress>('/api/proxies/benchmark/stop', {
      method: 'POST',
    }),

  markProxyUsed: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/proxies/${encodeURIComponent(id)}/used`, { method: 'POST' }),

  deleteProxy: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/proxies/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  cleanDeadProxies: (keepFavorites = true, minConsecutiveFailures?: number) =>
    apiFetch<{ removed: number }>('/api/proxies/clean-dead', {
      method: 'POST',
      body: JSON.stringify({ keepFavorites, minConsecutiveFailures }),
    }),

  importProxies: (payload: {
    text: string;
    defaultProtocol: ProxyProtocol;
    markFavorite?: boolean;
    tags?: string[];
    testImmediately?: boolean;
  }) =>
    apiFetch<{ imported: number; alive: number; proxies: ProxyRecord[] }>('/api/proxies/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  pickFailoverProxy: (payload: {
    excludeProxyId?: string | null;
    excludeProxyIds?: string[];
    countryCode?: string;
    region?: RegionCode | 'ALL';
    sameRegionOnly?: boolean;
    requireHttps?: boolean;
    verifyLive?: boolean;
  }) =>
    apiFetch<{ proxy: ProxyRecord }>('/api/proxies/failover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exportUrl: (filter: ProxyFilterQuery, format: 'txt' | 'csv' | 'json') => {
    const qs = toQueryString(filter);
    const sep = qs ? '&' : '?';
    return `${getApiBase()}/api/proxies/export${qs}${sep}format=${format}`;
  },

  pacUrl: (proxyId: string) => `${getApiBase()}/api/proxies/${encodeURIComponent(proxyId)}/pac`,

  // Gateway
  gatewayStatus: () => apiFetch<GatewayStatus>('/api/gateway/status'),

  gatewayStart: (override?: Partial<GatewayConfig>) =>
    apiFetch<GatewayStatus>('/api/gateway/start', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  gatewayStop: () => apiFetch<GatewayStatus>('/api/gateway/stop', { method: 'POST' }),

  gatewayUpdateConfig: (patch: Partial<GatewayConfig>) =>
    apiFetch<GatewayStatus>('/api/gateway/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  gatewayRotate: () =>
    apiFetch<{ activeProxy: ProxyRecord | null; status: GatewayStatus }>('/api/gateway/rotate', {
      method: 'POST',
    }),

  gatewayPin: (proxyId: string | null) =>
    apiFetch<GatewayStatus>('/api/gateway/pin', {
      method: 'POST',
      body: JSON.stringify({ proxyId }),
    }),

  gatewayToggleSystemProxy: (enable: boolean) =>
    apiFetch<{ supported: boolean; enabled: boolean; error?: string; status: GatewayStatus }>(
      '/api/gateway/system-proxy',
      {
        method: 'POST',
        body: JSON.stringify({ enable }),
      },
    ),

  // Sources
  listSources: () => apiFetch<{ sources: ProxySource[] }>('/api/sources'),

  addSource: (payload: {
    name: string;
    url: string;
    sourceType: ProxySourceType;
    defaultProtocol: ProxyProtocol | 'mixed';
  }) =>
    apiFetch<{ source: ProxySource }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSource: (id: string, patch: { enabled?: boolean; name?: string; url?: string }) =>
    apiFetch<{ source: ProxySource }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteSource: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Scan
  startScan: (cfg: Partial<ScanConfig>) =>
    apiFetch<ScanProgress>('/api/scan/start', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),

  pauseScan: () => apiFetch<ScanProgress>('/api/scan/pause', { method: 'POST' }),
  resumeScan: () => apiFetch<ScanProgress>('/api/scan/resume', { method: 'POST' }),
  stopScan: () => apiFetch<ScanProgress>('/api/scan/stop', { method: 'POST' }),

  // Recheck
  startRecheck: (cfg: Partial<RecheckConfig>) =>
    apiFetch<RecheckProgress>('/api/recheck/start', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),

  pauseRecheck: () => apiFetch<RecheckProgress>('/api/recheck/pause', { method: 'POST' }),
  resumeRecheck: () => apiFetch<RecheckProgress>('/api/recheck/resume', { method: 'POST' }),
  stopRecheck: () => apiFetch<RecheckProgress>('/api/recheck/stop', { method: 'POST' }),

  // Workspaces
  listWorkspaces: () => apiFetch<{ workspaces: BrowserWorkspace[] }>('/api/workspaces'),

  saveWorkspace: (payload: { id?: string; name: string; tabs: BrowserWorkspaceTab[] }) =>
    apiFetch<{ workspace: BrowserWorkspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteWorkspace: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Web Mode Isolated Browser Launcher
  launchWebBrowserProfile: (payload: {
    proxyId: string | null;
    url: string;
    profileKey: string;
    userAgent?: string;
    incognito?: boolean;
  }) =>
    apiFetch<{
      launched: boolean;
      executable?: string;
      profileDir?: string;
      commandPreview?: string;
      error?: string;
    }>('/api/web-browser/launch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export function connectRealtime(onEvent: (ev: RealtimeEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | null = null;

  const connect = async () => {
    if (closed) return;
    const base = await initApiBase();
    let wsUrl: string;
    if (base) {
      wsUrl = base.replace(/^http/, 'ws') + '/ws';
    } else {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${proto}//${window.location.host}/ws`;
    }

    try {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as RealtimeEvent;
          onEvent(parsed);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(() => void connect(), 2000);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    } catch {
      if (!closed) {
        reconnectTimer = window.setTimeout(() => void connect(), 2500);
      }
    }
  };

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    ws?.close();
  };
}
