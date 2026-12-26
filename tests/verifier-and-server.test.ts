import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ProxyManagerEngine } from '../src/core/engine';
import { requestViaProxy, tcpProbe } from '../src/core/tester/proxyClient';
import { verifyProxy } from '../src/core/tester/verifier';
import { ServerInstance, startApiServer } from '../src/server/app';

describe('Multi-Stage Proxy Verifier & Web API Integration', () => {
  let judgeServer: http.Server;
  let judgeUrl: string;

  let eliteProxyServer: http.Server;
  let eliteProxyPort: number;

  let transparentProxyServer: http.Server;
  let transparentProxyPort: number;

  let authProxyServer: http.Server;
  let authProxyPort: number;

  let engine: ProxyManagerEngine;
  let apiServer: ServerInstance;

  beforeAll(async () => {
    // 1. Local Echo Judge Server (mimics httpbin.org/get)
    judgeServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          origin: '203.0.113.77',
          headers: req.headers,
        }),
      );
    });
    await new Promise<void>((r) => judgeServer.listen(0, '127.0.0.1', r));
    const judgePort = (judgeServer.address() as { port: number }).port;
    judgeUrl = `http://127.0.0.1:${judgePort}/get`;

    // Helper to create forwarding HTTP proxy server
    const createMockHttpProxy = (opts?: {
      injectHeaders?: Record<string, string>;
      requireAuth?: string;
    }) =>
      http.createServer((clientReq, clientRes) => {
        if (opts?.requireAuth) {
          const expected = `Basic ${Buffer.from(opts.requireAuth).toString('base64')}`;
          if (clientReq.headers['proxy-authorization'] !== expected) {
            clientRes.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="PCGX"' });
            clientRes.end('Proxy auth required');
            return;
          }
        }
        const target = new URL(clientReq.url || judgeUrl);
        const proxyReq = http.request(
          {
            hostname: target.hostname,
            port: target.port || 80,
            path: target.pathname + target.search,
            method: clientReq.method,
            headers: {
              Host: target.host,
              ...(opts?.injectHeaders ?? {}),
            },
          },
          (upstreamRes) => {
            clientRes.writeHead(upstreamRes.statusCode ?? 200, upstreamRes.headers);
            upstreamRes.pipe(clientRes);
          },
        );
        proxyReq.on('error', (err) => {
          clientRes.writeHead(502);
          clientRes.end(err.message);
        });
        proxyReq.end();
      });

    // 2. Elite Proxy (no proxy headers forwarded)
    eliteProxyServer = createMockHttpProxy();
    await new Promise<void>((r) => eliteProxyServer.listen(0, '127.0.0.1', r));
    eliteProxyPort = (eliteProxyServer.address() as { port: number }).port;

    // 3. Transparent Proxy (leaks real IP in X-Forwarded-For)
    transparentProxyServer = createMockHttpProxy({
      injectHeaders: { 'X-Forwarded-For': '198.51.100.9' },
    });
    await new Promise<void>((r) => transparentProxyServer.listen(0, '127.0.0.1', r));
    transparentProxyPort = (transparentProxyServer.address() as { port: number }).port;

    // 4. Authenticated Private Proxy (user:pass)
    authProxyServer = createMockHttpProxy({ requireAuth: 'admin:secret99' });
    await new Promise<void>((r) => authProxyServer.listen(0, '127.0.0.1', r));
    authProxyPort = (authProxyServer.address() as { port: number }).port;

    // 5. Core Engine + API Server
    engine = await ProxyManagerEngine.create(null);
    apiServer = await startApiServer({ engine, port: 0, host: '127.0.0.1', runtimeMode: 'web' });
  });

  afterAll(async () => {
    await apiServer?.close();
    engine?.close();
    judgeServer?.close();
    eliteProxyServer?.close();
    transparentProxyServer?.close();
    authProxyServer?.close();
  });

  it('probes TCP ports and distinguishes elite, transparent, and authenticated proxies', async () => {
    const openRes = await tcpProbe('127.0.0.1', eliteProxyPort, 1500);
    expect(openRes.open).toBe(true);

    const closedRes = await tcpProbe('127.0.0.1', 1, 500);
    expect(closedRes.open).toBe(false);

    // Elite verification
    const eliteRes = await verifyProxy(
      { protocol: 'http', host: '127.0.0.1', port: eliteProxyPort },
      {
        tcpTimeoutMs: 1500,
        requestTimeoutMs: 3000,
        checkHttps: false,
        realIp: '198.51.100.9',
        targetUrl: judgeUrl,
      },
    );
    expect(eliteRes.alive).toBe(true);
    expect(eliteRes.anonymity).toBe('elite');
    expect(eliteRes.exitIp).toBe('203.0.113.77');

    // Transparent verification (real IP leaked in X-Forwarded-For)
    const transRes = await verifyProxy(
      { protocol: 'http', host: '127.0.0.1', port: transparentProxyPort },
      {
        tcpTimeoutMs: 1500,
        requestTimeoutMs: 3000,
        checkHttps: false,
        realIp: '198.51.100.9',
        targetUrl: judgeUrl,
      },
    );
    expect(transRes.alive).toBe(true);
    expect(transRes.anonymity).toBe('transparent');

    // Auth proxy rejects bad creds and succeeds with valid creds
    const badAuth = await requestViaProxy(
      { protocol: 'http', host: '127.0.0.1', port: authProxyPort, username: 'admin', password: 'wrong' },
      judgeUrl,
      3000,
    );
    expect(badAuth.ok).toBe(false);
    expect(badAuth.statusCode).toBe(407);

    const goodAuth = await requestViaProxy(
      { protocol: 'http', host: '127.0.0.1', port: authProxyPort, username: 'admin', password: 'secret99' },
      judgeUrl,
      3000,
    );
    expect(goodAuth.ok).toBe(true);
    expect(goodAuth.statusCode).toBe(200);
  });

  it('serves full REST API, PAC files, exports, and real-time WebSocket updates', async () => {
    // Health check
    const health = await fetch(`${apiServer.url}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);

    // Import proxy via REST API
    const importRes = await fetch(`${apiServer.url}/api/proxies/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'socks5://45.77.118.42:1080\nhttp://103.152.220.14:8080',
        defaultProtocol: 'http',
        markFavorite: true,
        tags: ['TestTag'],
        testImmediately: false,
      }),
    }).then((r) => r.json());
    expect(importRes.imported).toBe(2);

    // List & Filter Favorites
    const favs = await fetch(`${apiServer.url}/api/proxies?favoritesOnly=true`).then((r) =>
      r.json(),
    );
    expect(favs.total).toBe(2);

    // Export TXT
    const txt = await fetch(`${apiServer.url}/api/proxies/export?format=txt`).then((r) => r.text());
    expect(txt).toContain('socks5://45.77.118.42:1080');

    // PAC generation
    const pac = await fetch(
      `${apiServer.url}/api/proxies/${encodeURIComponent('socks5://45.77.118.42:1080')}/pac`,
    ).then((r) => r.text());
    expect(pac).toContain('SOCKS5 45.77.118.42:1080');

    // WebSocket initial snapshot push
    const wsMessage = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`${apiServer.url.replace(/^http/, 'ws')}/ws`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('WS timeout'));
      }, 3000);
      ws.once('message', (data) => {
        clearTimeout(timer);
        ws.close();
        resolve(String(data));
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const parsedWs = JSON.parse(wsMessage) as { type: string };
    expect(parsedWs.type).toBe('stats:updated');
  });
});
