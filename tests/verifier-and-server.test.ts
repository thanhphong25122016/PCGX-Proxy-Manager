import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ProxyManagerEngine } from '../src/core/engine';
import { requestViaProxy, tcpProbe } from '../src/core/tester/proxyClient';
import { verifyProxy } from '../src/core/tester/verifier';
import { ServerInstance, startApiServer } from '../src/server/app';

/**
 * Minimal RFC 1928 + RFC 1929 SOCKS5 proxy server for end-to-end integration testing.
 */
function createMockSocks5Server(auth?: { username: string; password: string }): net.Server {
  return net.createServer((client) => {
    let stage: 'greeting' | 'auth' | 'request' | 'relay' = 'greeting';
    let upstream: net.Socket | null = null;
    let buf = Buffer.alloc(0);

    const cleanup = () => {
      try {
        upstream?.destroy();
      } catch {}
      try {
        client.destroy();
      } catch {}
    };

    client.on('error', cleanup);

    client.on('data', (chunk) => {
      if (stage === 'relay') {
        upstream?.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);

      if (stage === 'greeting') {
        if (buf.length < 2) return;
        const nMethods = buf[1];
        if (buf.length < 2 + nMethods) return;
        buf = buf.subarray(2 + nMethods);

        if (auth) {
          client.write(Buffer.from([0x05, 0x02])); // Username/Password auth
          stage = 'auth';
        } else {
          client.write(Buffer.from([0x05, 0x00])); // No auth
          stage = 'request';
        }
      }

      if (stage === 'auth') {
        if (buf.length < 2) return;
        const uLen = buf[1];
        if (buf.length < 3 + uLen) return;
        const pLen = buf[2 + uLen];
        if (buf.length < 3 + uLen + pLen) return;

        const user = buf.subarray(2, 2 + uLen).toString('utf8');
        const pass = buf.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
        buf = buf.subarray(3 + uLen + pLen);

        if (auth && user === auth.username && pass === auth.password) {
          client.write(Buffer.from([0x01, 0x00]));
          stage = 'request';
        } else {
          client.write(Buffer.from([0x01, 0x01]));
          client.end();
          return;
        }
      }

      if (stage === 'request') {
        if (buf.length < 7) return;
        const atyp = buf[3];
        let destHost = '';
        let offset = 4;
        if (atyp === 0x01) {
          if (buf.length < 10) return;
          destHost = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          const hostLen = buf[4];
          if (buf.length < 7 + hostLen) return;
          destHost = buf.subarray(5, 5 + hostLen).toString('utf8');
          offset = 5 + hostLen;
        } else {
          client.end();
          return;
        }
        const destPort = buf.readUInt16BE(offset);
        const leftover = buf.subarray(offset + 2);
        buf = Buffer.alloc(0);

        upstream = net.createConnection({ host: destHost, port: destPort }, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          stage = 'relay';
          if (leftover.length > 0) upstream?.write(leftover);
        });
        upstream.on('data', (data) => client.write(data));
        upstream.on('end', () => client.end());
        upstream.on('error', cleanup);
        client.on('end', () => upstream?.end());
      }
    });
  });
}

describe('Multi-Stage Proxy Verifier & Web API Integration', () => {
  let judgeServer: http.Server;
  let judgeUrl: string;

  let eliteProxyServer: http.Server;
  let eliteProxyPort: number;

  let transparentProxyServer: http.Server;
  let transparentProxyPort: number;

  let authProxyServer: http.Server;
  let authProxyPort: number;

  let socks5Server: net.Server;
  let socks5Port: number;

  let socks5AuthServer: net.Server;
  let socks5AuthPort: number;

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

    // 2. Elite HTTP Proxy
    eliteProxyServer = createMockHttpProxy();
    await new Promise<void>((r) => eliteProxyServer.listen(0, '127.0.0.1', r));
    eliteProxyPort = (eliteProxyServer.address() as { port: number }).port;

    // 3. Transparent HTTP Proxy (leaks real IP in X-Forwarded-For)
    transparentProxyServer = createMockHttpProxy({
      injectHeaders: { 'X-Forwarded-For': '198.51.100.9' },
    });
    await new Promise<void>((r) => transparentProxyServer.listen(0, '127.0.0.1', r));
    transparentProxyPort = (transparentProxyServer.address() as { port: number }).port;

    // 4. Authenticated Private HTTP Proxy (user:pass)
    authProxyServer = createMockHttpProxy({ requireAuth: 'admin:secret99' });
    await new Promise<void>((r) => authProxyServer.listen(0, '127.0.0.1', r));
    authProxyPort = (authProxyServer.address() as { port: number }).port;

    // 5. Real Local SOCKS5 Proxy (no auth) & SOCKS5 Auth Proxy (RFC 1929)
    socks5Server = createMockSocks5Server();
    await new Promise<void>((r) => socks5Server.listen(0, '127.0.0.1', r));
    socks5Port = (socks5Server.address() as { port: number }).port;

    socks5AuthServer = createMockSocks5Server({ username: 'socksuser', password: 'sockspass' });
    await new Promise<void>((r) => socks5AuthServer.listen(0, '127.0.0.1', r));
    socks5AuthPort = (socks5AuthServer.address() as { port: number }).port;

    // 6. Core Engine + API Server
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
    socks5Server?.close();
    socks5AuthServer?.close();
  });

  it('probes TCP ports and distinguishes elite, transparent, and authenticated HTTP proxies', async () => {
    const openRes = await tcpProbe('127.0.0.1', eliteProxyPort, 1500);
    expect(openRes.open).toBe(true);

    const closedRes = await tcpProbe('127.0.0.1', 1, 500);
    expect(closedRes.open).toBe(false);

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

  it('verifies SOCKS5 proxies both without auth and with RFC 1929 username/password auth', async () => {
    const socksOk = await verifyProxy(
      { protocol: 'socks5', host: '127.0.0.1', port: socks5Port },
      {
        tcpTimeoutMs: 1500,
        requestTimeoutMs: 3000,
        checkHttps: false,
        realIp: '198.51.100.9',
        targetUrl: judgeUrl,
      },
    );
    expect(socksOk.alive).toBe(true);
    expect(socksOk.anonymity).toBe('elite');
    expect(socksOk.exitIp).toBe('203.0.113.77');

    const socksAuthFail = await requestViaProxy(
      {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: socks5AuthPort,
        username: 'socksuser',
        password: 'wrong',
      },
      judgeUrl,
      3000,
    );
    expect(socksAuthFail.ok).toBe(false);

    const socksAuthOk = await requestViaProxy(
      {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: socks5AuthPort,
        username: 'socksuser',
        password: 'sockspass',
      },
      judgeUrl,
      3000,
    );
    expect(socksAuthOk.ok).toBe(true);
    expect(socksAuthOk.statusCode).toBe(200);
  });

  it('serves REST API, JSON backup restore, PAC files, exports, and real-time WebSocket updates', async () => {
    const health = await fetch(`${apiServer.url}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);

    // Import standard text proxies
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

    // Import JSON Backup preserving alias, notes, tags, favorite & auth
    const backupJson = JSON.stringify([
      {
        protocol: 'socks5',
        host: '89.58.31.204',
        port: 9050,
        username: 'vip',
        password: 'pw',
        countryCode: 'DE',
        isFavorite: true,
        alias: 'Frankfurt VIP',
        tags: ['EU', 'Private'],
        notes: 'Restored from JSON backup',
      },
    ]);
    const restoreRes = await fetch(`${apiServer.url}/api/proxies/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: backupJson,
        defaultProtocol: 'http',
        testImmediately: false,
      }),
    }).then((r) => r.json());
    expect(restoreRes.imported).toBe(1);
    expect(restoreRes.proxies[0]).toMatchObject({
      alias: 'Frankfurt VIP',
      notes: 'Restored from JSON backup',
      isFavorite: true,
      username: 'vip',
      password: 'pw',
    });

    const favs = await fetch(`${apiServer.url}/api/proxies?favoritesOnly=true`).then((r) =>
      r.json(),
    );
    expect(favs.total).toBe(3);

    const txt = await fetch(`${apiServer.url}/api/proxies/export?format=txt`).then((r) => r.text());
    expect(txt).toContain('socks5://45.77.118.42:1080');

    const pac = await fetch(
      `${apiServer.url}/api/proxies/${encodeURIComponent('socks5://45.77.118.42:1080')}/pac`,
    ).then((r) => r.text());
    expect(pac).toContain('SOCKS5 45.77.118.42:1080');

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
