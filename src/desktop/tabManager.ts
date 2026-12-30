import { BaseWindow, CookiesSetDetails, WebContentsView, session } from 'electron';
import { ProxyManagerEngine } from '../core/engine';
import { requestViaProxy } from '../core/tester/proxyClient';
import { detectRealPublicIp } from '../core/tester/verifier';
import { getGeoFingerprint } from '../shared/geoFingerprint';
import { countryCodeToFlag } from '../shared/regions';
import {
  BrowserCookieItem,
  BrowserTabState,
  BrowserWorkspaceTab,
  ProxyRecord,
  RegionCode,
  USER_AGENT_PRESETS,
} from '../shared/types';

const PROXY_FAILOVER_ERROR_CODES = new Set([
  -100, // ERR_CONNECTION_CLOSED
  -101, // ERR_CONNECTION_RESET
  -102, // ERR_CONNECTION_REFUSED
  -103, // ERR_CONNECTION_ABORTED
  -104, // ERR_CONNECTION_FAILED
  -107, // ERR_SSL_PROTOCOL_ERROR
  -111, // ERR_TUNNEL_CONNECTION_FAILED
  -118, // ERR_CONNECTION_TIMED_OUT
  -120, // ERR_SOCKS_CONNECTION_FAILED
  -121, // ERR_SOCKS_CONNECTION_HOST_UNREACHABLE
  -130, // ERR_PROXY_CONNECTION_FAILED
  -131, // ERR_MANDATORY_PROXY_CONFIGURATION_FAILED
  -200, // ERR_CERT_COMMON_NAME_INVALID
  -201, // ERR_CERT_DATE_INVALID
  -202, // ERR_CERT_AUTHORITY_INVALID
]);

interface ManagedTab {
  state: BrowserTabState;
  view: WebContentsView;
  rotateTimer: NodeJS.Timeout | null;
  acceptLanguageHeader: string | null;
  failedProxyIds: Set<string>;
  autoFailoverRetries: number;
  failoverInProgress: boolean;
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportBounds extends ViewportRect {
  visible: boolean;
}

export interface SplitViewportBounds {
  visible: boolean;
  primaryTabId: string | null;
  secondaryTabId: string | null;
  left: ViewportRect;
  right: ViewportRect | null;
}

export interface TabFailoverOptions {
  region?: RegionCode | 'ALL';
  countryCode?: string;
  sameRegionOnly?: boolean;
}

export class DesktopTabManager {
  private window: BaseWindow;
  private engine: ProxyManagerEngine;
  private onChanged: (payload: { tabs: BrowserTabState[]; activeTabId: string | null }) => void;

  private tabs = new Map<string, ManagedTab>();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private attachedViews = new Set<WebContentsView>();
  private seq = 1;
  private bounds: ViewportBounds = { x: 0, y: 0, width: 0, height: 0, visible: false };
  private splitBounds: SplitViewportBounds | null = null;

  constructor(
    window: BaseWindow,
    engine: ProxyManagerEngine,
    onChanged: (payload: { tabs: BrowserTabState[]; activeTabId: string | null }) => void,
  ) {
    this.window = window;
    this.engine = engine;
    this.onChanged = onChanged;
  }

  getState(): { tabs: BrowserTabState[]; activeTabId: string | null } {
    const list: BrowserTabState[] = [];
    for (const id of this.tabOrder) {
      const entry = this.tabs.get(id);
      if (entry) list.push({ ...entry.state });
    }
    return { tabs: list, activeTabId: this.activeTabId };
  }

  private emitState(): void {
    this.onChanged(this.getState());
  }

  private buildProxyRules(proxy: ProxyRecord | null): string {
    if (!proxy) return 'direct://';
    const scheme =
      proxy.protocol === 'socks5'
        ? 'socks5'
        : proxy.protocol === 'socks4'
          ? 'socks4'
          : proxy.protocol === 'https'
            ? 'https'
            : 'http';
    return `${scheme}://${proxy.host}:${proxy.port}`;
  }

  private async applyGeoSync(entry: ManagedTab, proxy: ProxyRecord | null): Promise<void> {
    const wc = entry.view.webContents;
    if (!entry.state.geoSync || !proxy || proxy.countryCode === 'XX') {
      entry.acceptLanguageHeader = null;
      entry.state.syncedTimezone = null;
      entry.state.syncedLocale = null;
      try {
        if (wc.debugger.isAttached()) {
          await wc.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: '' }).catch(() => {});
          await wc.debugger.sendCommand('Emulation.setLocaleOverride', { locale: '' }).catch(() => {});
          wc.debugger.detach();
        }
      } catch {
        // ignore CDP cleanup errors
      }
      return;
    }

    const fp = getGeoFingerprint(proxy.countryCode);
    entry.acceptLanguageHeader = fp.acceptLanguage;
    entry.state.syncedTimezone = fp.timezone;
    entry.state.syncedLocale = fp.locale;

    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3');
      }
      await wc.debugger.sendCommand('Emulation.setTimezoneOverride', {
        timezoneId: fp.timezone,
      });
      await wc.debugger
        .sendCommand('Emulation.setLocaleOverride', {
          locale: fp.locale,
        })
        .catch(() => {});
    } catch {
      // CDP emulation unavailable on some pages; Accept-Language header still active
    }
  }

  private async applyProxyToTab(entry: ManagedTab, proxyId: string | null): Promise<void> {
    const proxy = proxyId ? this.engine.db.getProxyById(proxyId) : null;
    entry.state.proxyId = proxy ? proxy.id : null;
    entry.state.lastError = null;
    entry.state.verifiedIp = null;
    entry.state.verifiedCountry = null;

    const tabSession = entry.view.webContents.session;
    const proxyRules = this.buildProxyRules(proxy);

    if (proxy) {
      await tabSession.setProxy({
        mode: 'fixed_servers',
        proxyRules,
        proxyBypassRules: '<local>',
      });
      this.engine.db.markProxyUsed(proxy.id);
    } else {
      await tabSession.setProxy({ mode: 'direct' });
    }

    await this.applyGeoSync(entry, proxy);

    try {
      await tabSession.closeAllConnections();
    } catch {
      // ignore if unsupported
    }
  }

  private configureAutoRotate(entry: ManagedTab): void {
    if (entry.rotateTimer) {
      clearInterval(entry.rotateTimer);
      entry.rotateTimer = null;
    }
    const mins = entry.state.autoRotateMinutes;
    if (mins && mins >= 1) {
      entry.rotateTimer = setInterval(() => {
        void this.failover(entry.state.id);
      }, mins * 60_000);
    }
  }

  async createTab(options: {
    url?: string;
    proxyId?: string | null;
    incognito?: boolean;
    geoSync?: boolean;
    autoFailover?: boolean;
    webrtcBlock?: boolean;
    userAgent?: string;
    autoRotateMinutes?: number;
    rotateSameRegion?: boolean;
  }): Promise<BrowserTabState> {
    const num = this.seq++;
    const id = `tab-${num}-${Date.now().toString(36)}`;
    const incognito = Boolean(options.incognito);
    const geoSync = options.geoSync ?? true;
    const autoFailover = options.autoFailover ?? true;
    // Omitting "persist:" creates an in-memory ephemeral Chromium partition (Incognito)
    const partition = incognito ? `pcgx-incognito-${num}` : `persist:pcgx-tab-${num}`;
    const url = options.url?.trim() || 'https://whoer.net';
    const webrtcBlock = options.webrtcBlock ?? true;
    const userAgent = options.userAgent || USER_AGENT_PRESETS[0].value;

    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });

    const wc = view.webContents;
    wc.setUserAgent(userAgent);
    wc.setWebRTCIPHandlingPolicy(webrtcBlock ? 'disable_non_proxied_udp' : 'default');

    const state: BrowserTabState = {
      id,
      partition,
      incognito,
      geoSync,
      autoFailover,
      syncedTimezone: null,
      syncedLocale: null,
      title: 'Đang tải...',
      url,
      proxyId: options.proxyId ?? null,
      webrtcBlock,
      userAgent,
      autoRotateMinutes: options.autoRotateMinutes ?? 0,
      rotateSameRegion: options.rotateSameRegion ?? true,
      isLoading: true,
      canGoBack: false,
      canGoForward: false,
      lastError: null,
      verifiedIp: null,
      verifiedCountry: null,
    };

    const entry: ManagedTab = {
      state,
      view,
      rotateTimer: null,
      acceptLanguageHeader: null,
      failedProxyIds: new Set<string>(),
      autoFailoverRetries: 0,
      failoverInProgress: false,
    };
    this.tabs.set(id, entry);
    this.tabOrder.push(id);

    // Per-tab Accept-Language header sync matching proxy country
    wc.session.webRequest.onBeforeSendHeaders((details, callback) => {
      if (entry.acceptLanguageHeader) {
        details.requestHeaders['Accept-Language'] = entry.acceptLanguageHeader;
      }
      callback({ requestHeaders: details.requestHeaders });
    });

    // Handle HTTP/SOCKS proxy authentication automatically for private proxies
    wc.on('login', (event, _details, authInfo, callback) => {
      if (!authInfo.isProxy) return;
      const currentProxy = entry.state.proxyId
        ? this.engine.db.getProxyById(entry.state.proxyId)
        : null;
      if (currentProxy?.username) {
        event.preventDefault();
        callback(currentProxy.username, currentProxy.password ?? '');
      }
    });

    // Open target="_blank" links inside the same tab to preserve proxy isolation cleanly
    wc.setWindowOpenHandler(({ url: nextUrl }) => {
      if (nextUrl && /^https?:\/\//i.test(nextUrl)) {
        void wc.loadURL(nextUrl);
      }
      return { action: 'deny' };
    });

    const syncNavState = () => {
      entry.state.canGoBack = wc.navigationHistory.canGoBack();
      entry.state.canGoForward = wc.navigationHistory.canGoForward();
      this.emitState();
    };

    wc.on('did-start-loading', () => {
      entry.state.isLoading = true;
      this.emitState();
    });

    wc.on('did-stop-loading', () => {
      entry.state.isLoading = false;
      syncNavState();
    });

    wc.on('page-title-updated', (_ev, title) => {
      entry.state.title = title || entry.state.url;
      this.emitState();
    });

    wc.on('did-navigate', (_ev, nextUrl) => {
      if (nextUrl && !nextUrl.startsWith('chrome-error://')) {
        entry.state.url = nextUrl;
        entry.state.lastError = null;
        entry.autoFailoverRetries = 0;
      }
      syncNavState();
    });

    wc.on('did-navigate-in-page', (_ev, nextUrl) => {
      entry.state.url = nextUrl;
      syncNavState();
    });

    wc.on('did-fail-load', (_ev, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // ignore ERR_ABORTED
      entry.state.isLoading = false;

      if (entry.state.proxyId && PROXY_FAILOVER_ERROR_CODES.has(errorCode)) {
        entry.failedProxyIds.add(entry.state.proxyId);
        this.engine.markProxyBrowserError(entry.state.proxyId);

        if (
          entry.state.autoFailover !== false &&
          entry.autoFailoverRetries < 2 &&
          !entry.failoverInProgress
        ) {
          entry.autoFailoverRetries += 1;
          entry.state.lastError = `${errorDescription} (${errorCode}) — đang tự đổi sang proxy sống tốc độ cao...`;
          this.emitState();
          void this.failover(entry.state.id);
          return;
        }
      }

      entry.state.lastError = `${errorDescription} (${errorCode})`;
      this.emitState();
    });

    await this.applyProxyToTab(entry, options.proxyId ?? null);
    this.configureAutoRotate(entry);
    this.activeTabId = id;
    this.syncVisibleView();
    this.emitState();

    void wc.loadURL(url).catch(() => {
      // handled by did-fail-load
    });

    return { ...entry.state };
  }

  activateTab(tabId: string): void {
    if (!this.tabs.has(tabId)) return;
    this.activeTabId = tabId;
    this.syncVisibleView();
    this.emitState();
  }

  closeTab(tabId: string): void {
    const entry = this.tabs.get(tabId);
    if (!entry) return;

    if (entry.rotateTimer) {
      clearInterval(entry.rotateTimer);
    }

    if (this.attachedViews.has(entry.view)) {
      try {
        this.window.contentView.removeChildView(entry.view);
      } catch {}
      this.attachedViews.delete(entry.view);
    }

    try {
      if (entry.view.webContents.debugger.isAttached()) {
        entry.view.webContents.debugger.detach();
      }
    } catch {}

    try {
      entry.view.webContents.close();
    } catch {}

    this.tabs.delete(tabId);
    this.tabOrder = this.tabOrder.filter((id) => id !== tabId);

    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] ?? null;
    }
    if (this.splitBounds) {
      if (this.splitBounds.primaryTabId === tabId) {
        this.splitBounds.primaryTabId = this.activeTabId;
      }
      if (this.splitBounds.secondaryTabId === tabId) {
        this.splitBounds.secondaryTabId =
          this.tabOrder.find((id) => id !== this.splitBounds?.primaryTabId) ?? null;
      }
    }

    this.syncVisibleView();
    this.emitState();
  }

  async navigate(tabId: string, url: string): Promise<void> {
    const entry = this.tabs.get(tabId);
    if (!entry) return;
    entry.state.url = url;
    entry.state.lastError = null;
    entry.autoFailoverRetries = 0;
    this.emitState();
    await entry.view.webContents.loadURL(url).catch(() => {});
  }

  back(tabId: string): void {
    const entry = this.tabs.get(tabId);
    if (entry && entry.view.webContents.navigationHistory.canGoBack()) {
      entry.view.webContents.navigationHistory.goBack();
    }
  }

  forward(tabId: string): void {
    const entry = this.tabs.get(tabId);
    if (entry && entry.view.webContents.navigationHistory.canGoForward()) {
      entry.view.webContents.navigationHistory.goForward();
    }
  }

  reload(tabId: string): void {
    const entry = this.tabs.get(tabId);
    if (entry) {
      entry.state.lastError = null;
      entry.autoFailoverRetries = 0;
      const targetUrl = entry.state.url;
      if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
        void entry.view.webContents.loadURL(targetUrl).catch(() => {});
      } else {
        entry.view.webContents.reload();
      }
      this.emitState();
    }
  }

  async setProxy(tabId: string, proxyId: string | null): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry) return null;
    await this.applyProxyToTab(entry, proxyId);
    this.emitState();
    const targetUrl = entry.state.url;
    if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
      void entry.view.webContents.loadURL(targetUrl).catch(() => {});
    } else {
      entry.view.webContents.reload();
    }
    return { ...entry.state };
  }

  async updateOptions(
    tabId: string,
    opts: {
      geoSync?: boolean;
      autoFailover?: boolean;
      webrtcBlock?: boolean;
      userAgent?: string;
      autoRotateMinutes?: number;
      rotateSameRegion?: boolean;
    },
  ): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry) return null;

    if (opts.geoSync !== undefined) {
      entry.state.geoSync = opts.geoSync;
      const proxy = entry.state.proxyId ? this.engine.db.getProxyById(entry.state.proxyId) : null;
      await this.applyGeoSync(entry, proxy);
    }
    if (opts.autoFailover !== undefined) {
      entry.state.autoFailover = opts.autoFailover;
    }
    if (opts.webrtcBlock !== undefined) {
      entry.state.webrtcBlock = opts.webrtcBlock;
      entry.view.webContents.setWebRTCIPHandlingPolicy(
        opts.webrtcBlock ? 'disable_non_proxied_udp' : 'default',
      );
    }
    if (opts.userAgent) {
      entry.state.userAgent = opts.userAgent;
      entry.view.webContents.setUserAgent(opts.userAgent);
    }
    if (opts.rotateSameRegion !== undefined) {
      entry.state.rotateSameRegion = opts.rotateSameRegion;
    }
    if (opts.autoRotateMinutes !== undefined) {
      entry.state.autoRotateMinutes = opts.autoRotateMinutes;
      this.configureAutoRotate(entry);
    }

    this.emitState();
    return { ...entry.state };
  }

  async clearStorage(tabId: string): Promise<void> {
    const entry = this.tabs.get(tabId);
    if (!entry) return;
    const tabSession = session.fromPartition(entry.state.partition);
    await tabSession.clearStorageData();
    await tabSession.clearCache();
    entry.view.webContents.reload();
  }

  // ---- Pillar 3: Per-Tab Cookie Manager ----

  async getCookies(tabId: string): Promise<BrowserCookieItem[]> {
    const entry = this.tabs.get(tabId);
    if (!entry) return [];
    const tabSession = session.fromPartition(entry.state.partition);
    const list = await tabSession.cookies.get({});
    return list.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      path: c.path ?? '/',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: c.sameSite,
      expirationDate: c.expirationDate,
    }));
  }

  async setCookies(
    tabId: string,
    cookies: BrowserCookieItem[],
  ): Promise<{ imported: number; failed: number }> {
    const entry = this.tabs.get(tabId);
    if (!entry) return { imported: 0, failed: cookies.length };
    const tabSession = session.fromPartition(entry.state.partition);

    let imported = 0;
    let failed = 0;
    for (const c of cookies) {
      if (!c?.name || !c?.domain) {
        failed += 1;
        continue;
      }
      const cleanDomain = c.domain.replace(/^\./, '');
      const protocol = c.secure ? 'https' : 'http';
      const cookiePath = c.path && c.path.startsWith('/') ? c.path : '/';
      const details: CookiesSetDetails = {
        url: `${protocol}://${cleanDomain}${cookiePath}`,
        name: c.name,
        value: c.value ?? '',
        domain: c.domain,
        path: cookiePath,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : undefined,
      };
      if (
        c.sameSite === 'unspecified' ||
        c.sameSite === 'no_restriction' ||
        c.sameSite === 'lax' ||
        c.sameSite === 'strict'
      ) {
        details.sameSite = c.sameSite;
      }
      try {
        await tabSession.cookies.set(details);
        imported += 1;
      } catch {
        failed += 1;
      }
    }
    return { imported, failed };
  }

  async removeCookie(tabId: string, url: string, name: string): Promise<boolean> {
    const entry = this.tabs.get(tabId);
    if (!entry) return false;
    const tabSession = session.fromPartition(entry.state.partition);
    try {
      await tabSession.cookies.remove(url, name);
      return true;
    } catch {
      return false;
    }
  }

  async checkIp(
    tabId: string,
  ): Promise<{ ip: string | null; country: string | null; error?: string }> {
    const entry = this.tabs.get(tabId);
    if (!entry) return { ip: null, country: null, error: 'Tab không tồn tại' };

    const proxy = entry.state.proxyId ? this.engine.db.getProxyById(entry.state.proxyId) : null;
    if (!proxy) {
      const ip = await detectRealPublicIp(5000);
      entry.state.verifiedIp = ip;
      entry.state.verifiedCountry = 'Direct IP';
      this.emitState();
      return { ip, country: 'Direct IP' };
    }

    const res = await requestViaProxy(
      proxy,
      'https://api.ipify.org?format=json',
      6500,
      { strictTls: true },
    );
    if (!res.ok) {
      return { ip: null, country: null, error: res.error || 'Proxy không phản hồi HTTPS' };
    }

    let ip: string | null = null;
    try {
      const parsed = JSON.parse(res.body) as { ip?: string };
      ip = parsed.ip ?? null;
    } catch {
      const match = res.body.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      ip = match ? match[1] : null;
    }

    const country = `${countryCodeToFlag(proxy.countryCode)} ${proxy.countryName}`;
    entry.state.verifiedIp = ip || proxy.host;
    entry.state.verifiedCountry = country;
    this.emitState();
    return { ip: entry.state.verifiedIp, country };
  }

  async failover(tabId: string, opts?: TabFailoverOptions): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry || entry.failoverInProgress) return null;

    entry.failoverInProgress = true;
    try {
      const current = entry.state.proxyId ? this.engine.db.getProxyById(entry.state.proxyId) : null;
      if (entry.state.proxyId) {
        entry.failedProxyIds.add(entry.state.proxyId);
      }

      const preferredCountry =
        opts?.countryCode && opts.countryCode !== 'ALL'
          ? opts.countryCode
          : !opts?.region || opts.region === 'ALL'
            ? current?.countryCode
            : undefined;
      const preferredRegion =
        opts?.region && opts.region !== 'ALL'
          ? opts.region
          : !opts?.countryCode
            ? current?.region
            : undefined;

      const alt = await this.engine.pickLiveVerifiedProxy({
        excludeProxyIds: Array.from(entry.failedProxyIds),
        countryCode: preferredCountry,
        region: preferredRegion,
        sameRegionOnly: Boolean(opts?.sameRegionOnly),
        requireHttps: true,
      });

      if (!alt) {
        // Reset failed list once if user exhausted all tried proxies
        if (entry.failedProxyIds.size > 1) {
          const onlyCurrent = entry.state.proxyId ? [entry.state.proxyId] : [];
          entry.failedProxyIds = new Set(onlyCurrent);
        }
        return null;
      }

      return await this.setProxy(tabId, alt.id);
    } finally {
      entry.failoverInProgress = false;
    }
  }

  async loadWorkspace(workspaceTabs: BrowserWorkspaceTab[]): Promise<void> {
    if (workspaceTabs.length === 0) return;
    const existingIds = [...this.tabOrder];
    for (const id of existingIds) {
      this.closeTab(id);
    }
    for (const item of workspaceTabs) {
      await this.createTab({
        url: item.url,
        proxyId: item.proxyId,
        incognito: item.incognito,
        geoSync: item.geoSync ?? true,
        autoFailover: item.autoFailover ?? true,
        webrtcBlock: item.webrtcBlock,
        userAgent: item.userAgent,
        autoRotateMinutes: item.autoRotateMinutes,
        rotateSameRegion: item.rotateSameRegion,
      });
    }
  }

  setViewportBounds(bounds: ViewportBounds): void {
    this.splitBounds = null;
    this.bounds = bounds;
    this.syncVisibleView();
  }

  setSplitViewportBounds(split: SplitViewportBounds): void {
    this.splitBounds = split;
    this.bounds = {
      ...split.left,
      visible: split.visible,
    };
    this.syncVisibleView();
  }

  private syncVisibleView(): void {
    const desired: Array<{ view: WebContentsView; rect: ViewportRect }> = [];

    if (this.splitBounds) {
      if (this.splitBounds.visible) {
        const primaryId = this.splitBounds.primaryTabId ?? this.activeTabId;
        const primaryEntry = primaryId ? this.tabs.get(primaryId) : null;
        if (
          primaryEntry &&
          this.splitBounds.left.width > 20 &&
          this.splitBounds.left.height > 20
        ) {
          desired.push({ view: primaryEntry.view, rect: this.splitBounds.left });
        }

        const secondaryId = this.splitBounds.secondaryTabId;
        const secondaryEntry =
          secondaryId && secondaryId !== primaryId ? this.tabs.get(secondaryId) : null;
        if (
          secondaryEntry &&
          this.splitBounds.right &&
          this.splitBounds.right.width > 20 &&
          this.splitBounds.right.height > 20
        ) {
          desired.push({ view: secondaryEntry.view, rect: this.splitBounds.right });
        }
      }
    } else if (this.bounds.visible && this.bounds.width > 20 && this.bounds.height > 20) {
      const targetEntry = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
      if (targetEntry) {
        desired.push({
          view: targetEntry.view,
          rect: {
            x: this.bounds.x,
            y: this.bounds.y,
            width: this.bounds.width,
            height: this.bounds.height,
          },
        });
      }
    }

    const desiredSet = new Set(desired.map((d) => d.view));

    for (const view of Array.from(this.attachedViews)) {
      if (!desiredSet.has(view)) {
        try {
          this.window.contentView.removeChildView(view);
        } catch {}
        this.attachedViews.delete(view);
      }
    }

    for (const { view, rect } of desired) {
      if (!this.attachedViews.has(view)) {
        this.window.contentView.addChildView(view);
        this.attachedViews.add(view);
      }
      view.setBounds({
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }
  }

  destroyAll(): void {
    for (const id of [...this.tabOrder]) {
      this.closeTab(id);
    }
  }
}
