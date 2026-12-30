import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, Menu, Tray, app, ipcMain, nativeImage } from 'electron';
import { ProxyManagerEngine } from '../core/engine';
import { ServerInstance, startApiServer } from '../server/app';
import { BrowserCookieItem, BrowserWorkspaceTab } from '../shared/types';
import { DesktopTabManager, SplitViewportBounds, TabFailoverOptions, ViewportBounds } from './tabManager';

let mainWindow: BrowserWindow | null = null;
let engine: ProxyManagerEngine | null = null;
let apiServer: ServerInstance | null = null;
let tabManager: DesktopTabManager | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let shutdownCompleted = false;

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function refreshTrayMenu(): void {
  if (!tray || !engine) return;
  const gw = engine.gateway.getStatus();
  const activeProxyLabel = gw.activeProxy
    ? `${gw.activeProxy.host}:${gw.activeProxy.port} (${gw.activeProxy.countryCode})`
    : 'Chưa chọn proxy';

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Mở PCGX Proxy Manager',
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: gw.running
        ? `● Local Gateway đang chạy (:${gw.httpPort} / :${gw.socksPort})`
        : '○ Local Gateway đang tắt',
      enabled: false,
    },
    ...(gw.running
      ? [
          {
            label: `   Đầu ra: ${activeProxyLabel}`,
            enabled: false,
          },
        ]
      : []),
    {
      label: gw.running ? 'Dừng Local Proxy Gateway' : 'Bật Local Proxy Gateway',
      click: () => {
        if (!engine) return;
        if (gw.running) {
          void engine.gateway.stop();
        } else {
          void engine.gateway.start().catch(() => {});
        }
      },
    },
    {
      label: 'Xoay IP Gateway ngay',
      enabled: gw.running,
      click: () => {
        engine?.gateway.rotateNow('manual');
      },
    },
    ...(gw.systemProxySupported
      ? [
          {
            label: gw.systemProxyEnabled
              ? 'Tắt Windows System Proxy'
              : 'Bật Windows System Proxy',
            click: () => {
              void engine?.gateway.toggleSystemProxy(!gw.systemProxyEnabled).catch(() => {});
            },
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Quét Proxy nhanh',
      click: () => {
        void engine?.startScan();
        showMainWindow();
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hoàn toàn',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(
    gw.running
      ? `PCGX Proxy Manager — Gateway :${gw.httpPort} (${activeProxyLabel})`
      : 'PCGX Proxy Manager v2.0',
  );
}

function setupSystemTray(iconPath: string): void {
  try {
    let icon = fs.existsSync(iconPath)
      ? nativeImage.createFromPath(iconPath)
      : nativeImage.createEmpty();
    if (!icon.isEmpty()) {
      icon = icon.resize({ width: 16, height: 16 });
    }
    tray = new Tray(icon);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    refreshTrayMenu();
    engine?.gateway.on('status', () => refreshTrayMenu());
  } catch {
    tray = null;
  }
}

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
    minWidth: 980,
    minHeight: 620,
    title: 'PCGX Proxy Manager v2.0',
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
  setupSystemTray(iconPath);

  const devUrl = process.env.VITE_DEV_URL;
  await mainWindow.loadURL(devUrl || apiServer.url);

  mainWindow.on('close', (event) => {
    const minimizeToTray = engine?.db.getSettings().minimizeToTray ?? false;
    if (!isQuitting && minimizeToTray && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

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

  ipcMain.handle('pcgx:tabs:getCookies', (_ev, tabId: string) =>
    tabManager?.getCookies(tabId) ?? [],
  );

  ipcMain.handle('pcgx:tabs:setCookies', (_ev, tabId: string, cookies: BrowserCookieItem[]) =>
    tabManager?.setCookies(tabId, Array.isArray(cookies) ? cookies : []) ?? {
      imported: 0,
      failed: 0,
    },
  );

  ipcMain.handle('pcgx:tabs:removeCookie', (_ev, tabId: string, url: string, name: string) =>
    tabManager?.removeCookie(tabId, url, name) ?? false,
  );

  ipcMain.handle('pcgx:tabs:checkIp', (_ev, tabId: string) => tabManager?.checkIp(tabId));

  ipcMain.handle('pcgx:tabs:failover', (_ev, tabId: string, opts?: TabFailoverOptions) =>
    tabManager?.failover(tabId, opts),
  );

  ipcMain.handle('pcgx:tabs:setViewportBounds', (_ev, bounds: ViewportBounds) =>
    tabManager?.setViewportBounds(bounds),
  );

  ipcMain.handle('pcgx:tabs:setSplitViewportBounds', (_ev, split: SplitViewportBounds) =>
    tabManager?.setSplitViewportBounds(split),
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
    } else {
      showMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (!tray || isQuitting)) {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  isQuitting = true;
  if (shutdownCompleted) return;
  event.preventDefault();
  shutdownCompleted = true;

  void (async () => {
    tabManager?.destroyAll();
    tray?.destroy();
    tray = null;
    try {
      await apiServer?.close();
    } catch {}
    if (engine) {
      const autoDisable = engine.db.getSettings().autoDisableSystemProxyOnExit;
      if (autoDisable) {
        await engine.shutdown();
      } else {
        engine.close();
      }
    }
    app.quit();
  })();
});
