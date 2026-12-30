import { contextBridge, ipcRenderer } from 'electron';
import { BrowserCookieItem, BrowserTabState, BrowserWorkspaceTab } from '../shared/types';
import { SplitViewportBounds, TabFailoverOptions, ViewportBounds } from './tabManager';

const desktopBridge = {
  isDesktop: true as const,
  platform: process.platform,
  getApiBaseUrl: (): Promise<string> => ipcRenderer.invoke('pcgx:getApiBaseUrl'),
  tabs: {
    list: (): Promise<{ tabs: BrowserTabState[]; activeTabId: string | null }> =>
      ipcRenderer.invoke('pcgx:tabs:list'),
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
    }): Promise<BrowserTabState> => ipcRenderer.invoke('pcgx:tabs:create', opts),
    activate: (tabId: string): Promise<void> => ipcRenderer.invoke('pcgx:tabs:activate', tabId),
    close: (tabId: string): Promise<void> => ipcRenderer.invoke('pcgx:tabs:close', tabId),
    navigate: (tabId: string, url: string): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:navigate', tabId, url),
    back: (tabId: string): Promise<void> => ipcRenderer.invoke('pcgx:tabs:back', tabId),
    forward: (tabId: string): Promise<void> => ipcRenderer.invoke('pcgx:tabs:forward', tabId),
    reload: (tabId: string): Promise<void> => ipcRenderer.invoke('pcgx:tabs:reload', tabId),
    setProxy: (tabId: string, proxyId: string | null): Promise<BrowserTabState | null> =>
      ipcRenderer.invoke('pcgx:tabs:setProxy', tabId, proxyId),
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
    ): Promise<BrowserTabState | null> =>
      ipcRenderer.invoke('pcgx:tabs:updateOptions', tabId, opts),
    clearStorage: (tabId: string): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:clearStorage', tabId),
    getCookies: (tabId: string): Promise<BrowserCookieItem[]> =>
      ipcRenderer.invoke('pcgx:tabs:getCookies', tabId),
    setCookies: (
      tabId: string,
      cookies: BrowserCookieItem[],
    ): Promise<{ imported: number; failed: number }> =>
      ipcRenderer.invoke('pcgx:tabs:setCookies', tabId, cookies),
    removeCookie: (tabId: string, url: string, name: string): Promise<boolean> =>
      ipcRenderer.invoke('pcgx:tabs:removeCookie', tabId, url, name),
    checkIp: (
      tabId: string,
    ): Promise<{ ip: string | null; country: string | null; error?: string }> =>
      ipcRenderer.invoke('pcgx:tabs:checkIp', tabId),
    failover: (tabId: string, opts?: TabFailoverOptions): Promise<BrowserTabState | null> =>
      ipcRenderer.invoke('pcgx:tabs:failover', tabId, opts),
    setViewportBounds: (bounds: ViewportBounds): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:setViewportBounds', bounds),
    setSplitViewportBounds: (split: SplitViewportBounds): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:setSplitViewportBounds', split),
    loadWorkspace: (tabs: BrowserWorkspaceTab[]): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:loadWorkspace', tabs),
    onStateChanged: (
      callback: (data: { tabs: BrowserTabState[]; activeTabId: string | null }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        data: { tabs: BrowserTabState[]; activeTabId: string | null },
      ) => callback(data);
      ipcRenderer.on('pcgx:tabs:stateChanged', listener);
      return () => {
        ipcRenderer.removeListener('pcgx:tabs:stateChanged', listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld('pcgxDesktop', desktopBridge);
