import { BaseWindow, WebContentsView, session } from 'electron';
import { ProxyManagerEngine } from '../core/engine';
import { requestViaProxy } from '../core/tester/proxyClient';
import { detectRealPublicIp } from '../core/tester/verifier';
import {
  BrowserTabState,
  BrowserWorkspaceTab,
  ProxyRecord,
  USER_AGENT_PRESETS,
} from '../shared/types';
import { countryCodeToFlag } from '../shared/regions';

interface ManagedTab {
  state: BrowserTabState;
  view: WebContentsView;
  rotateTimer: NodeJS.Timeout | null;
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export class DesktopTabManager {
  private window: BaseWindow;
  private engine: ProxyManagerEngine;
  private onChanged: (payload: { tabs: BrowserTabState[]; activeTabId: string | null }) => void;

  private tabs = new Map<string, ManagedTab>();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private attachedView: WebContentsView | null = null;
  private seq = 1;
  private bounds: ViewportBounds = { x: 0, y: 0, width: 0, height: 0, visible: false };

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
    webrtcBlock?: boolean;
    userAgent?: string;
    autoRotateMinutes?: number;
    rotateSameRegion?: boolean;
  }): Promise<BrowserTabState> {
    const num = this.seq++;
    const id = `tab-${num}-${Date.now().toString(36)}`;
    const incognito = Boolean(options.incognito);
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

    const entry: ManagedTab = { state, view, rotateTimer: null };
    this.tabs.set(id, entry);
    this.tabOrder.push(id);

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
      entry.state.url = nextUrl;
      entry.state.lastError = null;
      syncNavState();
    });

    wc.on('did-navigate-in-page', (_ev, nextUrl) => {
      entry.state.url = nextUrl;
      syncNavState();
    });

    wc.on('did-fail-load', (_ev, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // ignore ERR_ABORTED
      entry.state.isLoading = false;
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

    if (this.attachedView === entry.view) {
      try {
        this.window.contentView.removeChildView(entry.view);
      } catch {}
      this.attachedView = null;
    }

    try {
      entry.view.webContents.close();
    } catch {}

    this.tabs.delete(tabId);
    this.tabOrder = this.tabOrder.filter((id) => id !== tabId);

    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] ?? null;
    }

    this.syncVisibleView();
    this.emitState();
  }

  async navigate(tabId: string, url: string): Promise<void> {
    const entry = this.tabs.get(tabId);
    if (!entry) return;
    entry.state.url = url;
    entry.state.lastError = null;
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
      entry.view.webContents.reload();
      this.emitState();
    }
  }

  async setProxy(tabId: string, proxyId: string | null): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry) return null;
    await this.applyProxyToTab(entry, proxyId);
    this.emitState();
    entry.view.webContents.reload();
    return { ...entry.state };
  }

  async updateOptions(
    tabId: string,
    opts: {
      webrtcBlock?: boolean;
      userAgent?: string;
      autoRotateMinutes?: number;
      rotateSameRegion?: boolean;
    },
  ): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry) return null;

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
    );
    if (!res.ok) {
      return { ip: null, country: null, error: res.error || 'Proxy không phản hồi' };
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

  async failover(tabId: string): Promise<BrowserTabState | null> {
    const entry = this.tabs.get(tabId);
    if (!entry) return null;
    const current = entry.state.proxyId ? this.engine.db.getProxyById(entry.state.proxyId) : null;
    const alt = this.engine.pickBestAlternativeProxy({
      excludeProxyId: entry.state.proxyId,
      countryCode: current?.countryCode,
      region: current?.region,
      sameRegionOnly: false,
    });
    if (!alt) return null;
    return this.setProxy(tabId, alt.id);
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
        webrtcBlock: item.webrtcBlock,
        userAgent: item.userAgent,
        autoRotateMinutes: item.autoRotateMinutes,
        rotateSameRegion: item.rotateSameRegion,
      });
    }
  }

  setViewportBounds(bounds: ViewportBounds): void {
    this.bounds = bounds;
    this.syncVisibleView();
  }

  private syncVisibleView(): void {
    const targetEntry = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    const shouldShow =
      this.bounds.visible &&
      this.bounds.width > 20 &&
      this.bounds.height > 20 &&
      Boolean(targetEntry);

    if (!shouldShow || !targetEntry) {
      if (this.attachedView) {
        try {
          this.window.contentView.removeChildView(this.attachedView);
        } catch {}
        this.attachedView = null;
      }
      return;
    }

    if (this.attachedView !== targetEntry.view) {
      if (this.attachedView) {
        try {
          this.window.contentView.removeChildView(this.attachedView);
        } catch {}
      }
      this.window.contentView.addChildView(targetEntry.view);
      this.attachedView = targetEntry.view;
    }

    targetEntry.view.setBounds({
      x: this.bounds.x,
      y: this.bounds.y,
      width: this.bounds.width,
      height: this.bounds.height,
    });
  }

  destroyAll(): void {
    for (const id of [...this.tabOrder]) {
      this.closeTab(id);
    }
  }
}
