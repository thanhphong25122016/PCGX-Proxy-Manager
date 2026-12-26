export type ProxyProtocol = 'http' | 'https' | 'socks4' | 'socks5';
export type AnonymityLevel = 'elite' | 'anonymous' | 'transparent' | 'unknown';
export type ProxyStatus = 'alive' | 'dead' | 'unchecked';
export type RegionCode = 'SEA' | 'APAC' | 'EU' | 'NA' | 'SA' | 'MEA' | 'OTHER';

export interface ProxyCandidate {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  source?: string;
  countryCodeHint?: string;
  cityHint?: string;
  ispHint?: string;
  anonymityHint?: AnonymityLevel;
}

export interface ProxyRecord {
  id: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
  countryCode: string;
  countryName: string;
  region: RegionCode;
  city: string;
  isp: string;
  anonymity: AnonymityLevel;
  supportsHttps: boolean;
  status: ProxyStatus;
  latencyMs: number | null;
  prevLatencyMs: number | null;
  checkCount: number;
  successCount: number;
  consecutiveFailures: number;
  isFavorite: boolean;
  alias: string;
  tags: string[];
  notes: string;
  sources: string[];
  firstSeenAt: string;
  lastCheckedAt: string | null;
  lastUsedAt: string | null;
}

export type ProxySourceType =
  | 'text'
  | 'json-geonode'
  | 'json-proxyscrape'
  | 'html-table'
  | 'custom';

export interface ProxySource {
  id: string;
  name: string;
  url: string;
  sourceType: ProxySourceType;
  defaultProtocol: ProxyProtocol | 'mixed';
  enabled: boolean;
  totalFetched: number;
  totalAlive: number;
  lastFetchedAt: string | null;
}

export interface CheckHistoryRecord {
  id: number;
  proxyId: string;
  targetUrl: string;
  status: 'alive' | 'dead';
  latencyMs: number | null;
  errorMessage: string | null;
  checkedAt: string;
}

export interface ScanConfig {
  sourceIds?: string[];
  protocols?: ProxyProtocol[];
  concurrency: number;
  tcpTimeoutMs: number;
  requestTimeoutMs: number;
  checkHttps: boolean;
  saveAliveOnly: boolean;
  maxCandidatesPerSource: number;
}

export interface ScanLogEntry {
  ts: string;
  level: 'info' | 'alive' | 'warn' | 'error';
  message: string;
}

export interface ScanProgress {
  running: boolean;
  paused: boolean;
  phase: 'idle' | 'fetching' | 'verifying' | 'completed' | 'stopped';
  startedAt: string | null;
  finishedAt: string | null;
  totalSources: number;
  completedSources: number;
  rawFetched: number;
  deduplicated: number;
  testedCount: number;
  tcpPassed: number;
  aliveFound: number;
  deadCount: number;
  ratePerSec: number;
  recentLogs: ScanLogEntry[];
}

export interface RecheckConfig {
  scope: 'stale' | 'favorites' | 'all' | 'ids' | 'adhoc';
  staleThresholdMinutes: number;
  proxyIds?: string[];
  adhocText?: string;
  defaultProtocol?: ProxyProtocol;
  targetUrl: string;
  concurrency: number;
  timeoutMs: number;
  checkHttps: boolean;
}

export interface RecheckItemResult {
  proxyId: string;
  host: string;
  port: number;
  protocol: ProxyProtocol;
  countryCode: string;
  countryName: string;
  isFavorite: boolean;
  prevStatus: ProxyStatus;
  newStatus: 'alive' | 'dead';
  prevLatencyMs: number | null;
  newLatencyMs: number | null;
  latencyDeltaMs: number | null;
  error?: string;
  checkedAt: string;
}

export interface RecheckProgress {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  targetUrl: string;
  total: number;
  completed: number;
  alive: number;
  dead: number;
  revived: number;
  newlyDead: number;
  results: RecheckItemResult[];
}

export interface ProxyFilterQuery {
  region?: RegionCode | 'ALL';
  countryCode?: string | 'ALL';
  protocol?: ProxyProtocol | 'ALL';
  anonymity?: AnonymityLevel | 'ALL';
  status?: ProxyStatus | 'ALL';
  maxLatencyMs?: number;
  httpsOnly?: boolean;
  favoritesOnly?: boolean;
  staleMinMinutes?: number;
  search?: string;
  sortBy?: 'latency' | 'lastChecked' | 'uptime' | 'country' | 'firstSeen';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface GeoCountryBucket {
  countryCode: string;
  countryName: string;
  flag: string;
  region: RegionCode;
  aliveCount: number;
  totalCount: number;
}

export interface GeoRegionBucket {
  region: RegionCode;
  label: string;
  aliveCount: number;
  totalCount: number;
  countries: GeoCountryBucket[];
}

export interface DashboardStats {
  totalProxies: number;
  aliveProxies: number;
  deadProxies: number;
  favoriteProxies: number;
  staleCount30m: number;
  staleCount2h: number;
  staleCount6h: number;
  staleCount24h: number;
  realIp: string | null;
  lastScanAt: string | null;
  autoRecheckFavoritesMinutes: number;
}

export interface BrowserTabState {
  id: string;
  partition: string;
  incognito?: boolean;
  title: string;
  url: string;
  proxyId: string | null;
  webrtcBlock: boolean;
  userAgent: string;
  autoRotateMinutes: number;
  rotateSameRegion: boolean;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  lastError: string | null;
  verifiedIp: string | null;
  verifiedCountry: string | null;
}

export interface BrowserWorkspaceTab {
  url: string;
  proxyId: string | null;
  incognito?: boolean;
  webrtcBlock: boolean;
  userAgent: string;
  autoRotateMinutes: number;
  rotateSameRegion: boolean;
}

export interface BrowserWorkspace {
  id: string;
  name: string;
  tabs: BrowserWorkspaceTab[];
  updatedAt: string;
}

export interface AppSettings {
  autoRecheckFavoritesMinutes: number;
  defaultStaleThresholdMinutes: number;
  defaultConcurrency: number;
  defaultTcpTimeoutMs: number;
  defaultRequestTimeoutMs: number;
}

export interface UserAgentPreset {
  id: string;
  label: string;
  value: string;
}

export const USER_AGENT_PRESETS: UserAgentPreset[] = [
  {
    id: 'chrome-win',
    label: 'Chrome 134 (Windows 11)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  },
  {
    id: 'edge-win',
    label: 'Edge 134 (Windows 11)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0',
  },
  {
    id: 'safari-mac',
    label: 'Safari 18 (macOS)',
    value:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  },
  {
    id: 'firefox-win',
    label: 'Firefox 136 (Windows)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0',
  },
  {
    id: 'chrome-android',
    label: 'Chrome Mobile (Android)',
    value:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
  },
];

export type RealtimeEvent =
  | { type: 'scan:progress'; payload: ScanProgress }
  | { type: 'scan:alive'; payload: ProxyRecord }
  | { type: 'recheck:progress'; payload: RecheckProgress }
  | { type: 'proxies:changed'; payload: { reason: string } }
  | { type: 'stats:updated'; payload: DashboardStats };
