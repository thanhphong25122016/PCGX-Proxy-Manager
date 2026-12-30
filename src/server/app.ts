import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { ProxyManagerEngine } from '../core/engine';
import {
  AnonymityLevel,
  AppSettings,
  BrowserWorkspaceTab,
  FullBackupSnapshot,
  GatewayConfig,
  IpType,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxySourceType,
  ProxyStatus,
  QualityGrade,
  RealtimeEvent,
  RecheckConfig,
  RegionCode,
  ScanConfig,
} from '../shared/types';
import { generatePacScript, launchIsolatedBrowserProfile } from './browserLauncher';

export interface ServerInstance {
  app: express.Express;
  server: http.Server;
  wss: WebSocketServer;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export interface CreateServerOptions {
  engine: ProxyManagerEngine;
  port?: number;
  host?: string;
  staticDir?: string;
  runtimeMode?: 'desktop' | 'web';
}

export async function startApiServer(options: CreateServerOptions): Promise<ServerInstance> {
  const { engine } = options;
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 3845;
  const runtimeMode = options.runtimeMode ?? 'web';

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // CORS headers for Vite dev mode / LAN access
  app.use((_req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (_req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // ---- Health & Runtime Info ----
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      app: 'PCGX Proxy Manager',
      version: '2.0.1',
      runtimeMode,
      platform: process.platform,
    });
  });

  app.get('/api/stats', (_req, res) => {
    res.json({
      stats: engine.getStats(),
      scan: engine.getScanProgress(),
      recheck: engine.getRecheckProgress(),
      benchmark: engine.getBenchmarkProgress(),
      gateway: engine.gateway.getStatus(),
      analytics: engine.db.getAnalytics(),
      settings: engine.db.getSettings(),
    });
  });

  app.get('/api/analytics', (_req, res) => {
    res.json(engine.db.getAnalytics());
  });

  app.post('/api/stats/refresh-ip', async (_req, res) => {
    const realIp = await engine.refreshRealIp();
    res.json({ realIp, stats: engine.getStats() });
  });

  // ---- Settings ----
  app.get('/api/settings', (_req, res) => {
    res.json(engine.db.getSettings());
  });

  app.patch('/api/settings', (req, res) => {
    const patch = (req.body ?? {}) as Partial<AppSettings>;
    const updated = engine.updateSettings(patch);
    res.json(updated);
  });

  // ---- Full Snapshot Backup & Restore ----
  app.get('/api/backup/export', (_req, res) => {
    const snapshot = engine.db.exportFullBackup();
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pcgx-backup-${stamp}.json"`);
    res.send(JSON.stringify(snapshot, null, 2));
  });

  app.post('/api/backup/import', (req, res) => {
    const payload = (req.body ?? {}) as Partial<FullBackupSnapshot>;
    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ error: 'Dữ liệu sao lưu không hợp lệ.' });
      return;
    }
    const result = engine.db.importFullBackup(payload);
    engine.emit('realtime', { type: 'proxies:changed', payload: { reason: 'backup-restore' } });
    engine.emitStats();
    res.json({ ok: true, ...result, settings: engine.db.getSettings() });
  });

  // ---- Geo Tree ----
  app.get('/api/geo/tree', (_req, res) => {
    res.json({ regions: engine.db.getGeoTree() });
  });

  // ---- Proxies CRUD & Query ----
  app.get('/api/proxies', (req, res) => {
    const filter = parseFilterQuery(req);
    const result = engine.db.listProxies(filter);
    res.json(result);
  });

  app.get('/api/proxies/export', (req, res) => {
    const filter = parseFilterQuery(req);
    const format = (String(req.query.format ?? 'txt').toLowerCase() as 'txt' | 'csv' | 'json');
    const safeFormat = format === 'csv' || format === 'json' ? format : 'txt';
    const content = engine.exportProxies(filter, safeFormat);
    const mime =
      safeFormat === 'json'
        ? 'application/json; charset=utf-8'
        : safeFormat === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'text/plain; charset=utf-8';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="pcgx-proxies.${safeFormat}"`);
    res.send(content);
  });

  app.post('/api/proxies/import', async (req, res) => {
    const { text, defaultProtocol, markFavorite, tags, testImmediately } = (req.body ?? {}) as {
      text?: string;
      defaultProtocol?: ProxyProtocol;
      markFavorite?: boolean;
      tags?: string[];
      testImmediately?: boolean;
    };

    if (!text || !text.trim()) {
      res.status(400).json({ error: 'Vui lòng nhập danh sách proxy cần thêm.' });
      return;
    }

    const result = await engine.importManualProxies({
      text,
      defaultProtocol: defaultProtocol ?? 'http',
      markFavorite: Boolean(markFavorite),
      tags: Array.isArray(tags) ? tags : [],
      testImmediately: Boolean(testImmediately),
    });
    res.json(result);
  });

  app.post('/api/proxies/clean-dead', (req, res) => {
    const keepFavorites = req.body?.keepFavorites !== false;
    const minConsecutiveFailures =
      typeof req.body?.minConsecutiveFailures === 'number' ? req.body.minConsecutiveFailures : undefined;
    const removed = engine.db.cleanDeadProxies(keepFavorites, minConsecutiveFailures);
    engine.emit('realtime', { type: 'proxies:changed', payload: { reason: 'clean-dead' } });
    engine.emitStats();
    res.json({ removed, keepFavorites });
  });

  app.post('/api/proxies/benchmark', async (req, res) => {
    const { proxyIds, limit, concurrency } = (req.body ?? {}) as {
      proxyIds?: string[];
      limit?: number;
      concurrency?: number;
    };
    const progress = await engine.startBenchmark({
      proxyIds: Array.isArray(proxyIds) ? proxyIds : undefined,
      limit: typeof limit === 'number' ? limit : undefined,
      concurrency: typeof concurrency === 'number' ? concurrency : undefined,
    });
    res.json(progress);
  });

  app.post('/api/proxies/benchmark/stop', (_req, res) => {
    res.json(engine.stopBenchmark());
  });

  app.post('/api/proxies/failover', async (req, res) => {
    const { excludeProxyId, excludeProxyIds, countryCode, region, sameRegionOnly, requireHttps, verifyLive } =
      (req.body ?? {}) as {
        excludeProxyId?: string | null;
        excludeProxyIds?: string[];
        countryCode?: string;
        region?: RegionCode;
        sameRegionOnly?: boolean;
        requireHttps?: boolean;
        verifyLive?: boolean;
      };
    const proxy =
      verifyLive === false
        ? engine.pickBestAlternativeProxy({
            excludeProxyId,
            excludeProxyIds,
            countryCode,
            region,
            sameRegionOnly,
            requireHttps: requireHttps !== false,
          })
        : await engine.pickLiveVerifiedProxy({
            excludeProxyId,
            excludeProxyIds,
            countryCode,
            region,
            sameRegionOnly,
            requireHttps: requireHttps !== false,
          });
    if (!proxy) {
      res.status(404).json({ error: 'Không tìm thấy proxy sống thay thế phù hợp.' });
      return;
    }
    res.json({ proxy });
  });

  app.get('/api/proxies/:id', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const proxy = engine.db.getProxyById(id);
    if (!proxy) {
      res.status(404).json({ error: 'Không tìm thấy proxy.' });
      return;
    }
    const history = engine.db.getCheckHistory(id, 20);
    res.json({ proxy, history });
  });

  app.patch('/api/proxies/:id', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const { isFavorite, alias, tags, notes } = (req.body ?? {}) as {
      isFavorite?: boolean;
      alias?: string;
      tags?: string[];
      notes?: string;
    };
    const updated = engine.db.updateProxyMeta(id, { isFavorite, alias, tags, notes });
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy proxy.' });
      return;
    }
    engine.emitStats();
    res.json({ proxy: updated });
  });

  app.post('/api/proxies/:id/used', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    engine.db.markProxyUsed(id);
    res.json({ ok: true });
  });

  app.post('/api/proxies/:id/test', async (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const targetUrl = typeof req.body?.targetUrl === 'string' ? req.body.targetUrl : undefined;
    const result = await engine.testSingleProxy(id, targetUrl);
    if (!result) {
      res.status(404).json({ error: 'Không tìm thấy proxy.' });
      return;
    }
    res.json({ result, proxy: engine.db.getProxyById(id) });
  });

  app.post('/api/proxies/:id/benchmark', async (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const proxy = await engine.benchmarkSingleProxy(id);
    if (!proxy) {
      res.status(404).json({ error: 'Không tìm thấy proxy.' });
      return;
    }
    res.json({ proxy });
  });

  app.get('/api/proxies/:id/pac', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const proxy = engine.db.getProxyById(id);
    if (!proxy) {
      res.status(404).send('// Proxy not found');
      return;
    }
    res.setHeader('Content-Type', 'application/x-ns-proxy-autoconfig; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pcgx-${proxy.host}-${proxy.port}.pac"`);
    res.send(generatePacScript(proxy));
  });

  app.delete('/api/proxies/:id', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const ok = engine.db.deleteProxy(id);
    if (!ok) {
      res.status(404).json({ error: 'Không tìm thấy proxy.' });
      return;
    }
    engine.emitStats();
    res.json({ deleted: true });
  });

  // ---- Sources ----
  app.get('/api/sources', (_req, res) => {
    res.json({ sources: engine.db.listSources() });
  });

  app.post('/api/sources', (req, res) => {
    const { name, url, sourceType, defaultProtocol } = (req.body ?? {}) as {
      name?: string;
      url?: string;
      sourceType?: ProxySourceType;
      defaultProtocol?: ProxyProtocol | 'mixed';
    };
    if (!name?.trim() || !url?.trim()) {
      res.status(400).json({ error: 'Tên nguồn và URL không được để trống.' });
      return;
    }
    try {
      new URL(url.trim());
    } catch {
      res.status(400).json({ error: 'URL nguồn không hợp lệ.' });
      return;
    }
    const source = engine.db.addSource({
      name: name.trim(),
      url: url.trim(),
      sourceType: sourceType ?? 'text',
      defaultProtocol: defaultProtocol ?? 'http',
    });
    res.status(201).json({ source });
  });

  app.patch('/api/sources/:id', (req, res) => {
    const source = engine.db.updateSource(req.params.id, {
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      url: typeof req.body?.url === 'string' ? req.body.url : undefined,
    });
    if (!source) {
      res.status(404).json({ error: 'Không tìm thấy nguồn.' });
      return;
    }
    res.json({ source });
  });

  app.delete('/api/sources/:id', (req, res) => {
    const ok = engine.db.deleteSource(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Không tìm thấy nguồn.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ---- Discovery / Scan Pipeline ----
  app.get('/api/scan/status', (_req, res) => {
    res.json(engine.getScanProgress());
  });

  app.post('/api/scan/start', async (req, res) => {
    const cfg = (req.body ?? {}) as Partial<ScanConfig>;
    const progress = await engine.startScan(cfg);
    res.json(progress);
  });

  app.post('/api/scan/pause', (_req, res) => {
    res.json(engine.pauseScan());
  });

  app.post('/api/scan/resume', (_req, res) => {
    res.json(engine.resumeScan());
  });

  app.post('/api/scan/stop', (_req, res) => {
    res.json(engine.stopScan());
  });

  // ---- Stale Re-check / Health Lab ----
  app.get('/api/recheck/status', (_req, res) => {
    res.json(engine.getRecheckProgress());
  });

  app.post('/api/recheck/start', async (req, res) => {
    const body = (req.body ?? {}) as Partial<RecheckConfig>;
    const settings = engine.db.getSettings();
    const progress = await engine.startRecheck({
      scope: body.scope ?? 'stale',
      staleThresholdMinutes: body.staleThresholdMinutes ?? settings.defaultStaleThresholdMinutes,
      proxyIds: body.proxyIds,
      adhocText: body.adhocText,
      defaultProtocol: body.defaultProtocol ?? 'http',
      targetUrl: body.targetUrl ?? '',
      concurrency: body.concurrency ?? Math.min(settings.defaultConcurrency, 50),
      timeoutMs: body.timeoutMs ?? settings.defaultRequestTimeoutMs,
      checkHttps: body.checkHttps ?? true,
    });
    res.json(progress);
  });

  app.post('/api/recheck/pause', (_req, res) => {
    res.json(engine.pauseRecheck());
  });

  app.post('/api/recheck/resume', (_req, res) => {
    res.json(engine.resumeRecheck());
  });

  app.post('/api/recheck/stop', (_req, res) => {
    res.json(engine.stopRecheck());
  });

  // ---- Workspaces ----
  app.get('/api/workspaces', (_req, res) => {
    res.json({ workspaces: engine.db.listWorkspaces() });
  });

  app.post('/api/workspaces', (req, res) => {
    const { id, name, tabs } = (req.body ?? {}) as {
      id?: string;
      name?: string;
      tabs?: BrowserWorkspaceTab[];
    };
    if (!name?.trim() || !Array.isArray(tabs)) {
      res.status(400).json({ error: 'Thiếu tên workspace hoặc danh sách tab.' });
      return;
    }
    const workspace = engine.db.saveWorkspace({ id, name: name.trim(), tabs });
    res.status(201).json({ workspace });
  });

  app.delete('/api/workspaces/:id', (req, res) => {
    const ok = engine.db.deleteWorkspace(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Không tìm thấy workspace.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ---- Local Proxy Gateway ----
  app.get('/api/gateway/status', (_req, res) => {
    res.json(engine.gateway.getStatus());
  });

  app.post('/api/gateway/start', async (req, res) => {
    try {
      const override = (req.body ?? {}) as Partial<GatewayConfig>;
      const status = await engine.gateway.start(Object.keys(override).length ? override : undefined);
      res.json(status);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể khởi động Local Proxy Gateway.',
        status: engine.gateway.getStatus(),
      });
    }
  });

  app.post('/api/gateway/stop', async (_req, res) => {
    const status = await engine.gateway.stop();
    res.json(status);
  });

  app.patch('/api/gateway/config', async (req, res) => {
    try {
      const patch = (req.body ?? {}) as Partial<GatewayConfig>;
      const status = await engine.gateway.updateConfig(patch);
      res.json(status);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể cập nhật cấu hình Gateway.',
        status: engine.gateway.getStatus(),
      });
    }
  });

  app.post('/api/gateway/rotate', (_req, res) => {
    const activeProxy = engine.gateway.rotateNow('manual');
    res.json({ activeProxy, status: engine.gateway.getStatus() });
  });

  app.post('/api/gateway/pin', (req, res) => {
    const proxyId = typeof req.body?.proxyId === 'string' && req.body.proxyId.trim() ? req.body.proxyId.trim() : null;
    const status = engine.gateway.pinProxy(proxyId);
    res.json(status);
  });

  app.post('/api/gateway/system-proxy', async (req, res) => {
    try {
      const enable = Boolean(req.body?.enable);
      const result = await engine.gateway.toggleSystemProxy(enable);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể thay đổi Windows System Proxy.',
        status: engine.gateway.getStatus(),
      });
    }
  });

  // ---- Web Mode Isolated Browser Launcher ----
  app.post('/api/web-browser/launch', (req, res) => {
    const { proxyId, url, profileKey, userAgent, incognito } = (req.body ?? {}) as {
      proxyId?: string | null;
      url?: string;
      profileKey?: string;
      userAgent?: string;
      incognito?: boolean;
    };

    const proxy = proxyId ? engine.db.getProxyById(proxyId) : null;
    if (proxy) {
      engine.db.markProxyUsed(proxy.id);
    }

    const result = launchIsolatedBrowserProfile({
      proxy,
      url: url || 'https://whoer.net',
      profileKey: profileKey || `tab-${Date.now()}`,
      userAgent,
      incognito: Boolean(incognito),
    });
    res.json(result);
  });

  // ---- Serve Built Frontend Static Assets (when available) ----
  const staticDir = options.staticDir ?? path.join(__dirname, '../ui');
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.use((req: Request, res: Response, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      const indexHtml = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        next();
      }
    });
  }

  // ---- HTTP + WebSocket Server ----
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const broadcast = (event: RealtimeEvent) => {
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  const realtimeHandler = (event: RealtimeEvent) => broadcast(event);
  engine.on('realtime', realtimeHandler);

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'stats:updated', payload: engine.getStats() }));
    socket.send(JSON.stringify({ type: 'scan:progress', payload: engine.getScanProgress() }));
    socket.send(JSON.stringify({ type: 'recheck:progress', payload: engine.getRecheckProgress() }));
    socket.send(JSON.stringify({ type: 'benchmark:progress', payload: engine.getBenchmarkProgress() }));
    socket.send(JSON.stringify({ type: 'gateway:status', payload: engine.gateway.getStatus() }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : requestedPort;
  const url = `http://${host}:${actualPort}`;

  return {
    app,
    server,
    wss,
    port: actualPort,
    url,
    close: async () => {
      engine.off('realtime', realtimeHandler);
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function parseFilterQuery(req: Request): ProxyFilterQuery {
  const q = req.query;
  const parseNum = (val: unknown): number | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const n = Number(val);
    return Number.isFinite(n) ? n : undefined;
  };
  const parseBool = (val: unknown): boolean | undefined => {
    if (val === 'true' || val === '1') return true;
    if (val === 'false' || val === '0') return false;
    return undefined;
  };

  return {
    region: q.region ? (String(q.region) as RegionCode | 'ALL') : undefined,
    countryCode: q.countryCode ? String(q.countryCode) : undefined,
    protocol: q.protocol ? (String(q.protocol) as ProxyProtocol | 'ALL') : undefined,
    anonymity: q.anonymity ? (String(q.anonymity) as AnonymityLevel | 'ALL') : undefined,
    status: q.status ? (String(q.status) as ProxyStatus | 'ALL') : undefined,
    grade: q.grade ? (String(q.grade) as 'ALL' | 'SA' | QualityGrade) : undefined,
    ipType: q.ipType ? (String(q.ipType) as IpType | 'ALL') : undefined,
    siteKey: q.siteKey ? String(q.siteKey) : undefined,
    maxLatencyMs: parseNum(q.maxLatencyMs),
    minSpeedKbps: parseNum(q.minSpeedKbps),
    httpsOnly: parseBool(q.httpsOnly),
    favoritesOnly: parseBool(q.favoritesOnly),
    staleMinMinutes: parseNum(q.staleMinMinutes),
    search: q.search ? String(q.search) : undefined,
    sortBy: q.sortBy as ProxyFilterQuery['sortBy'],
    sortDir: q.sortDir === 'desc' ? 'desc' : q.sortDir === 'asc' ? 'asc' : undefined,
    limit: parseNum(q.limit),
    offset: parseNum(q.offset),
  };
}
