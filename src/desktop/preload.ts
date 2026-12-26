import { contextBridge, ipcRenderer } from 'electron';
import { BrowserTabState, BrowserWorkspaceTab } from '../shared/types';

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
        webrtcBlock?: boolean;
        userAgent?: string;
        autoRotateMinutes?: number;
        rotateSameRegion?: boolean;
      },
    ): Promise<BrowserTabState | null> =>
      ipcRenderer.invoke('pcgx:tabs:updateOptions', tabId, opts),
    clearStorage: (tabId: string): Promise<void> =>
      ipcRenderer.invoke('pcgx:tabs:clearStorage', tabId),
    checkIp: (
      tabId: string,
    ): Promise<{ ip: string | null; country: string | null; error?: string }> =>
      ipcRenderer.invoke('pcgx:tabs:checkIp', tabId),
    failover: (tabId: string): Promise<BrowserTabState | null> =>
      ipcRenderer.invoke('pcgx:tabs:failover', tabId),
    setViewportBounds: (bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
      visible: boolean;
    }): Promise<void> => ipcRenderer.invoke('pcgx:tabs:setViewportBounds', bounds),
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
