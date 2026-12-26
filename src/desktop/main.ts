import path from 'node:path';
import { BrowserWindow, app, ipcMain } from 'electron';
import { ProxyManagerEngine } from '../core/engine';
import { ServerInstance, startApiServer } from '../server/app';
import { DesktopTabManager, ViewportBounds } from './tabManager';
import { BrowserWorkspaceTab } from '../shared/types';

let mainWindow: BrowserWindow | null = null;
let engine: ProxyManagerEngine | null = null;
let apiServer: ServerInstance | null = null;
let tabManager: DesktopTabManager | null = null;

async function bootstrapDesktop(): Promise<void> {
  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'pcgx-proxies.sqlite');

  engine = await ProxyManagerEngine.create(dbPath);
  apiServer = await startApiServer({
    engine,
    port: 0, // Ephemeral free localhost port to avoid conflicts
    host: '127.0.0.1',
    staticDir: path.join(__dirname, '../ui'),
    runtimeMode: 'desktop',
  });

  const iconPath = path.join(__dirname, '../../build-resources/icon.png');

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'PCGX Proxy Manager',
    icon: iconPath,
    backgroundColor: '#0c1017',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  tabManager = new DesktopTabManager(mainWindow, engine, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('pcgx:tabs:stateChanged', state);
    }
  });

  registerIpcHandlers();

  const devUrl = process.env.VITE_DEV_URL;
  await mainWindow.loadURL(devUrl || apiServer.url);

  mainWindow.on('closed', () => {
    tabManager?.destroyAll();
    tabManager = null;
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('pcgx:getApiBaseUrl', () => apiServer?.url ?? '');

  ipcMain.handle('pcgx:tabs:list', () => tabManager?.getState() ?? { tabs: [], activeTabId: null });

  ipcMain.handle('pcgx:tabs:create', (_ev, opts) => tabManager?.createTab(opts ?? {}));

  ipcMain.handle('pcgx:tabs:activate', (_ev, tabId: string) => tabManager?.activateTab(tabId));

  ipcMain.handle('pcgx:tabs:close', (_ev, tabId: string) => tabManager?.closeTab(tabId));

  ipcMain.handle('pcgx:tabs:navigate', (_ev, tabId: string, url: string) =>
    tabManager?.navigate(tabId, url),
  );

  ipcMain.handle('pcgx:tabs:back', (_ev, tabId: string) => tabManager?.back(tabId));

  ipcMain.handle('pcgx:tabs:forward', (_ev, tabId: string) => tabManager?.forward(tabId));

  ipcMain.handle('pcgx:tabs:reload', (_ev, tabId: string) => tabManager?.reload(tabId));

  ipcMain.handle('pcgx:tabs:setProxy', (_ev, tabId: string, proxyId: string | null) =>
    tabManager?.setProxy(tabId, proxyId),
  );

  ipcMain.handle('pcgx:tabs:updateOptions', (_ev, tabId: string, opts) =>
    tabManager?.updateOptions(tabId, opts ?? {}),
  );

  ipcMain.handle('pcgx:tabs:clearStorage', (_ev, tabId: string) =>
    tabManager?.clearStorage(tabId),
  );

  ipcMain.handle('pcgx:tabs:checkIp', (_ev, tabId: string) => tabManager?.checkIp(tabId));

  ipcMain.handle('pcgx:tabs:failover', (_ev, tabId: string) => tabManager?.failover(tabId));

  ipcMain.handle('pcgx:tabs:setViewportBounds', (_ev, bounds: ViewportBounds) =>
    tabManager?.setViewportBounds(bounds),
  );

  ipcMain.handle('pcgx:tabs:loadWorkspace', (_ev, tabs: BrowserWorkspaceTab[]) =>
    tabManager?.loadWorkspace(tabs),
  );
}

app.whenReady().then(() => {
  void bootstrapDesktop();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void bootstrapDesktop();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  tabManager?.destroyAll();
  void apiServer?.close();
  engine?.close();
});
