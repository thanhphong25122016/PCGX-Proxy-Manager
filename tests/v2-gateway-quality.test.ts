import http from 'node:http';
import net from 'node:net';
import { SocksClient } from 'socks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProxyDatabase } from '../src/core/db/database';
import { ProxyManagerEngine } from '../src/core/engine';
import { classifyIpType, computeQualityScore } from '../src/core/tester/quality';
import { isValidJudgeResponse } from '../src/core/tester/verifier';
import { startApiServer } from '../src/server/app';
import { getGeoFingerprint } from '../src/shared/geoFingerprint';

function createTargetHttpServer(): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          path: req.url,
          via: req.headers['x-mock-upstream'] ?? null,
        }),
      );
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

function createMockHttpProxy(label: string): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400);
        res.end();
        return;
      }
      const targetUrl = new URL(req.url);
      const upstreamReq = http.request(
        {
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port) || 80,
          path: targetUrl.pathname + targetUrl.search,
          method: req.method,
          headers: {
            ...req.headers,
            host: targetUrl.host,
            'x-mock-upstream': label,
          },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 200, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstreamReq.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(upstreamReq);
    });

    server.on('connect', (req, clientSocket, head) => {
      const [host, portStr] = (req.url ?? '').split(':');
      const port = Number(portStr) || 80;
      const remote = net.connect(port, host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) remote.write(head);
        remote.pipe(clientSocket);
        clientSocket.pipe(remote);
      });
      remote.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => remote.destroy());
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

describe('PCGX v2.0 Quality Intelligence & Geo-Fingerprint', () => {
  it('classifies ISP vs Datacenter networks accurately', () => {
    expect(classifyIpType('VNPT Corporation')).toBe('isp');
    expect(classifyIpType('Viettel Group Telecom')).toBe('isp');
    expect(classifyIpType('Amazon Data Services AWS')).toBe('datacenter');
    expect(classifyIpType('DigitalOcean, LLC')).toBe('datacenter');
    expect(classifyIpType('Hetzner Online GmbH')).toBe('datacenter');
    expect(classifyIpType('')).toBe('unknown');
  });

  it('computes S/A/B/C quality grades from latency, speed, uptime, anonymity, and site matrix', () => {
    const sTier = computeQualityScore({
      status: 'alive',
      latencyMs: 65,
      speedKbps: 3500,
      checkCount: 10,
      successCount: 10,
      anonymity: 'elite',
      supportsHttps: true,
      ipType: 'isp',
      siteMatrix: { google: true, cloudflare: true, youtube: true },
    });
    expect(sTier.grade).toBe('S');
    expect(sTier.score).toBeGreaterThanOrEqual(85);

    const cTier = computeQualityScore({
      status: 'alive',
      latencyMs: 1400,
      speedKbps: 40,
      checkCount: 10,
      successCount: 3,
      anonymity: 'transparent',
      supportsHttps: false,
      ipType: 'datacenter',
      siteMatrix: { google: false, cloudflare: false, youtube: false },
    });
    expect(cTier.grade).toBe('C');
    expect(cTier.score).toBeLessThan(50);
  });

  it('resolves Geo-Fingerprint profiles matching proxy country', () => {
    const jp = getGeoFingerprint('JP');
    expect(jp.timezone).toBe('Asia/Tokyo');
    expect(jp.locale).toBe('ja-JP');
    expect(jp.acceptLanguage).toContain('ja-JP');

    const vn = getGeoFingerprint('VN');
    expect(vn.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(vn.locale).toBe('vi-VN');

    const fallback = getGeoFingerprint('XX');
    expect(fallback.timezone).toBe('UTC');
    expect(fallback.locale).toBe('en-US');
  });

  it('rejects 302 redirects and HTML captive portals in strict default judge validation', () => {
    expect(
      isValidJudgeResponse(
        { ok: true, statusCode: 302, headers: {}, body: 'Redirecting 1.2.3.4', latencyMs: 50 },
        false,
      ),
    ).toBe(false);
    expect(
      isValidJudgeResponse(
        {
          ok: true,
          statusCode: 200,
          headers: {},
          body: '<html><body>Blocked by proxy 1.2.3.4</body></html>',
          latencyMs: 50,
        },
        false,
      ),
    ).toBe(false);
    expect(
      isValidJudgeResponse(
        {
          ok: true,
          statusCode: 200,
          headers: {},
          body: 'fl=123\nip=43.213.46.8\nts=1234',
          latencyMs: 42,
        },
        false,
      ),
    ).toBe(true);
    expect(
      isValidJudgeResponse(
        {
          ok: true,
          statusCode: 200,
          headers: {},
          body: JSON.stringify({ ip: '103.152.165.42' }),
          latencyMs: 35,
        },
        false,
      ),
    ).toBe(true);
  });
});

describe('PCGX v2.0 Database Analytics, Filters & Full Backup', () => {
  it('filters by quality grade, IP type, siteMatrix and exports/restores full backup snapshot', async () => {
    const db1 = await ProxyDatabase.open(null);

    db1.upsertProxy({
      protocol: 'socks5',
      host: '103.1.2.3',
      port: 1080,
      countryCode: 'VN',
      countryName: 'Việt Nam',
      region: 'SEA',
      isp: 'VNPT Telecom',
      anonymity: 'elite',
      supportsHttps: true,
      status: 'alive',
      latencyMs: 55,
      speedKbps: 2800,
      siteMatrix: { google: true, cloudflare: true, youtube: true },
      isFavorite: true,
      alias: 'VN S-Tier',
      incrementCheck: true,
    });

    db1.upsertProxy({
      protocol: 'http',
      host: '45.8.9.10',
      port: 8080,
      countryCode: 'DE',
      countryName: 'Đức',
      region: 'EU',
      isp: 'Hetzner Cloud',
      anonymity: 'transparent',
      supportsHttps: false,
      status: 'alive',
      latencyMs: 780,
      speedKbps: 90,
      siteMatrix: { google: false, cloudflare: true },
      incrementCheck: true,
    });

    db1.saveWorkspace({
      name: 'Dual Workspace',
      tabs: [
        {
          url: 'https://whoer.net',
          proxyId: 'socks5://103.1.2.3:1080',
          geoSync: true,
          webrtcBlock: true,
          userAgent: 'UA',
          autoRotateMinutes: 0,
          rotateSameRegion: true,
        },
      ],
    });

    const saList = db1.listProxies({ grade: 'SA' });
    expect(saList.items.length).toBe(1);
    expect(saList.items[0].host).toBe('103.1.2.3');
    expect(saList.items[0].ipType).toBe('isp');

    const googleOk = db1.listProxies({ siteKey: 'google' });
    expect(googleOk.items.length).toBe(1);
    expect(googleOk.items[0].host).toBe('103.1.2.3');

    const analytics = db1.getAnalytics();
    expect(analytics.latencyBuckets.under100).toBe(1);
    expect(analytics.latencyBuckets.over600).toBe(1);
    expect(analytics.gradeDistribution.S + analytics.gradeDistribution.A).toBeGreaterThanOrEqual(1);

    // Full snapshot export -> restore into fresh DB
    const snapshot = db1.exportFullBackup();
    expect(snapshot.version).toBe('2.0.0');
    expect(snapshot.proxies.length).toBe(2);
    expect(snapshot.workspaces.length).toBe(1);

    const db2 = await ProxyDatabase.open(null);
    const restored = db2.importFullBackup(snapshot);
    expect(restored.proxiesRestored).toBe(2);
    expect(restored.workspacesRestored).toBe(1);
    const restoredProxy = db2.getProxyById('socks5://103.1.2.3:1080');
    expect(restoredProxy?.alias).toBe('VN S-Tier');
    expect(restoredProxy?.speedKbps).toBe(2800);
    expect(restoredProxy?.siteMatrix.google).toBe(true);

    db1.close();
    db2.close();
  });
});

describe('PCGX v2.0 Local Proxy Gateway (HTTP, CONNECT, SOCKS5, Failover) & V2 API', () => {
  let targetSrv: { server: http.Server; port: number };
  let upstreamSrv: { server: http.Server; port: number };
  let engine: ProxyManagerEngine;
  let apiSrv: Awaited<ReturnType<typeof startApiServer>>;

  beforeAll(async () => {
    targetSrv = await createTargetHttpServer();
    upstreamSrv = await createMockHttpProxy('mock-gw-upstream-1');

    engine = await ProxyManagerEngine.create(null);
    // Insert a healthy local mock upstream proxy
    engine.db.upsertProxy({
      protocol: 'http',
      host: '127.0.0.1',
      port: upstreamSrv.port,
      countryCode: 'SG',
      countryName: 'Singapore',
      region: 'SEA',
      isp: 'Singtel ISP',
      anonymity: 'elite',
      supportsHttps: true,
      status: 'alive',
      latencyMs: 35,
      speedKbps: 4200,
      siteMatrix: { google: true, cloudflare: true },
      incrementCheck: true,
    });

    // Insert an unreachable dead-port proxy to prove Auto-Failover rescues requests
    engine.db.upsertProxy({
      protocol: 'http',
      host: '127.0.0.1',
      port: 1, // closed port
      countryCode: 'US',
      countryName: 'Hoa Kỳ',
      region: 'NA',
      anonymity: 'elite',
      supportsHttps: true,
      status: 'alive',
      latencyMs: 20,
      speedKbps: 5000,
      incrementCheck: true,
    });

    apiSrv = await startApiServer({ engine, port: 0, host: '127.0.0.1', runtimeMode: 'web' });
  });

  afterAll(async () => {
    await apiSrv.close();
    await engine.shutdown();
    await new Promise<void>((r) => upstreamSrv.server.close(() => r()));
    await new Promise<void>((r) => targetSrv.server.close(() => r()));
  });

  it('forwards HTTP, CONNECT tunnel, and RFC 1928 SOCKS5 traffic with automatic failover', async () => {
    // Pin the unreachable proxy first so Auto-Failover must rescue it to upstreamSrv
    engine.gateway.pinProxy('http://127.0.0.1:1');
    const started = await engine.gateway.start({
      httpPort: 0,
      socksPort: 0,
      poolFilter: 'all-alive',
      autoFailover: true,
    });
    expect(started.running).toBe(true);
    expect(started.httpPort).toBeGreaterThan(0);
    expect(started.socksPort).toBeGreaterThan(0);

    // 1. HTTP Request through Local HTTP Gateway (triggers Auto-Failover from port 1 -> upstreamSrv)
    const httpBody = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: started.httpPort,
          method: 'GET',
          path: `http://127.0.0.1:${targetSrv.port}/hello-http`,
          headers: { host: `127.0.0.1:${targetSrv.port}` },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        },
      );
      req.on('error', reject);
      req.end();
    });
    const parsedHttp = JSON.parse(httpBody) as { ok: boolean; path: string; via: string };
    expect(parsedHttp.ok).toBe(true);
    expect(parsedHttp.path).toBe('/hello-http');
    expect(parsedHttp.via).toBe('mock-gw-upstream-1');

    // 2. HTTP CONNECT Tunnel through Local HTTP Gateway
    const connectBody = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: started.httpPort,
        method: 'CONNECT',
        path: `127.0.0.1:${targetSrv.port}`,
      });
      req.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          reject(new Error(`CONNECT failed: ${res.statusCode}`));
          return;
        }
        socket.write(
          `GET /hello-connect HTTP/1.1\r\nHost: 127.0.0.1:${targetSrv.port}\r\nConnection: close\r\n\r\n`,
        );
        const chunks: Buffer[] = [];
        socket.on('data', (d) => chunks.push(d));
        socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        socket.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
    expect(connectBody).toContain('"path":"/hello-connect"');

    // 3. Local SOCKS5 Gateway client -> bridged through upstream HTTP proxy -> targetServer
    const socksConn = await SocksClient.createConnection({
      proxy: { host: '127.0.0.1', port: started.socksPort, type: 5 },
      command: 'connect',
      destination: { host: '127.0.0.1', port: targetSrv.port },
      timeout: 5000,
    });
    const socksBody = await new Promise<string>((resolve, reject) => {
      const sock = socksConn.socket;
      const chunks: Buffer[] = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', reject);
      sock.write(
        `GET /hello-socks5 HTTP/1.1\r\nHost: 127.0.0.1:${targetSrv.port}\r\nConnection: close\r\n\r\n`,
      );
    });
    expect(socksBody).toContain('"path":"/hello-socks5"');

    const statusAfter = engine.gateway.getStatus();
    expect(statusAfter.totalRequests).toBeGreaterThanOrEqual(3);
    expect(statusAfter.failoverCount).toBeGreaterThanOrEqual(1);
    expect(statusAfter.bytesIn + statusAfter.bytesOut).toBeGreaterThan(0);

    // 4. Verify V2 REST API responses
    const healthRes = await fetch(`${apiSrv.url}/api/health`).then((r) => r.json());
    expect(healthRes.version).toBe('2.0.1');

    const geoRes = await fetch(`${apiSrv.url}/api/geo/tree`);
    expect(geoRes.status).toBe(200);
    const geoJson = (await geoRes.json()) as { regions: unknown[] };
    expect(geoJson.regions.length).toBeGreaterThan(0);

    const listRes = await fetch(
      `${apiSrv.url}/api/proxies?status=alive&sortBy=quality&sortDir=desc&limit=500`,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: unknown[]; total: number };
    expect(listJson.total).toBeGreaterThanOrEqual(2);

    // Verify NULL-last speed sorting & host sorting via API
    const speedAsc = await fetch(`${apiSrv.url}/api/proxies?status=alive&sortBy=speed&sortDir=asc`);
    expect(speedAsc.status).toBe(200);
    const hostAsc = await fetch(`${apiSrv.url}/api/proxies?status=alive&sortBy=host&sortDir=asc`);
    expect(hostAsc.status).toBe(200);

    // Verify live-verified failover skips dead port 1 and selects real working upstreamSrv
    const livePick = await engine.pickLiveVerifiedProxy({
      probeUrl: `http://127.0.0.1:${targetSrv.port}/live-probe`,
      timeoutMs: 2500,
    });
    expect(livePick).not.toBeNull();
    expect(livePick?.port).toBe(upstreamSrv.port);

    // Verify recheck pause/resume/stop endpoints respond cleanly
    const pauseRec = await fetch(`${apiSrv.url}/api/recheck/pause`, { method: 'POST' });
    expect(pauseRec.status).toBe(200);
    const resumeRec = await fetch(`${apiSrv.url}/api/recheck/resume`, { method: 'POST' });
    expect(resumeRec.status).toBe(200);
    const stopRec = await fetch(`${apiSrv.url}/api/recheck/stop`, { method: 'POST' });
    expect(stopRec.status).toBe(200);

    const gwRes = await fetch(`${apiSrv.url}/api/gateway/status`).then((r) => r.json());
    expect(gwRes.running).toBe(true);

    const rotRes = await fetch(`${apiSrv.url}/api/gateway/rotate`, { method: 'POST' });
    expect(rotRes.status).toBe(200);

    const stopRes = await fetch(`${apiSrv.url}/api/gateway/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as { running: boolean };
    expect(stopJson.running).toBe(false);

    const restartRes = await fetch(`${apiSrv.url}/api/gateway/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ httpPort: 0, socksPort: 0 }),
    });
    expect(restartRes.status).toBe(200);
    const restartJson = (await restartRes.json()) as { running: boolean };
    expect(restartJson.running).toBe(true);

    const analyticsRes = await fetch(`${apiSrv.url}/api/analytics`).then((r) => r.json());
    expect(analyticsRes.regions.length).toBeGreaterThan(0);

    const backupRes = await fetch(`${apiSrv.url}/api/backup/export`).then((r) => r.json());
    expect(backupRes.version).toBe('2.0.0');
    expect(Array.isArray(backupRes.proxies)).toBe(true);
  });
});
