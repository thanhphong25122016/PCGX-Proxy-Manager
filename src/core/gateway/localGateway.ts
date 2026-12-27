import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { SocksClient } from 'socks';
import {
  GatewayConfig,
  GatewayStatus,
  GatewayTrafficEntry,
  ProxyFilterQuery,
  ProxyRecord,
  RegionCode,
} from '../../shared/types';
import { ProxyDatabase } from '../db/database';
import { isSystemProxySupported, setWindowsSystemProxy } from './systemProxy';

const MAX_LOGS = 80;
const UPSTREAM_CONNECT_TIMEOUT_MS = 8000;

export class LocalProxyGateway extends EventEmitter {
  private db: ProxyDatabase;
  private config: GatewayConfig;

  private httpServer: http.Server | null = null;
  private socksServer: net.Server | null = null;
  private rotateTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;

  private running = false;
  private httpListening = false;
  private socksListening = false;
  private systemProxyEnabled = false;
  private activeProxyId: string | null = null;
  private rotateCursor = 0;
  private requestsSinceRotate = 0;

  private totalRequests = 0;
  private recentReqTimestamps: number[] = [];
  private bytesIn = 0;
  private bytesOut = 0;
  private failoverCount = 0;
  private recentLogs: GatewayTrafficEntry[] = [];
  private lastError: string | null = null;

  constructor(db: ProxyDatabase) {
    super();
    this.db = db;
    this.config = { ...db.getSettings().gateway };
    this.activeProxyId = this.config.pinnedProxyId;
  }

  private getPool(): ProxyRecord[] {
    const filter: ProxyFilterQuery = {
      status: 'alive',
      sortBy: 'quality',
      sortDir: 'desc',
      limit: 500,
    };

    const pf = this.config.poolFilter;
    if (pf === 'grade-sa') {
      filter.grade = 'SA';
    } else if (pf === 'favorites') {
      filter.favoritesOnly = true;
    } else if (pf.startsWith('region:')) {
      filter.region = pf.slice('region:'.length) as RegionCode;
    } else if (pf.startsWith('country:')) {
      filter.countryCode = pf.slice('country:'.length);
    }

    const items = this.db.listProxies(filter).items;
    if (items.length > 0) return items;

    // Fallback to any alive proxy if the strict filter pool is empty
    return this.db.listProxies({ status: 'alive', sortBy: 'quality', sortDir: 'desc', limit: 200 }).items;
  }

  private resolveActiveProxy(): ProxyRecord | null {
    if (this.config.pinnedProxyId) {
      const pinned = this.db.getProxyById(this.config.pinnedProxyId);
      if (pinned && pinned.status !== 'dead') {
        this.activeProxyId = pinned.id;
        return pinned;
      }
    }

    if (this.activeProxyId) {
      const current = this.db.getProxyById(this.activeProxyId);
      if (current && current.status !== 'dead') {
        return current;
      }
    }

    const pool = this.getPool();
    if (pool.length === 0) {
      this.activeProxyId = null;
      return null;
    }
    const chosen = pool[this.rotateCursor % pool.length];
    this.activeProxyId = chosen.id;
    return chosen;
  }

  getStatus(): GatewayStatus {
    const now = Date.now();
    this.recentReqTimestamps = this.recentReqTimestamps.filter((ts) => now - ts <= 60_000);
    const activeProxy = this.resolveActiveProxy();

    return {
      running: this.running,
      httpPort: this.getActualHttpPort(),
      socksPort: this.getActualSocksPort(),
      httpListening: this.httpListening,
      socksListening: this.socksListening,
      systemProxyEnabled: this.systemProxyEnabled,
      systemProxySupported: isSystemProxySupported(),
      config: { ...this.config },
      activeProxy,
      poolSize: this.getPool().length,
      totalRequests: this.totalRequests,
      requestsPerMin: this.recentReqTimestamps.length,
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
      failoverCount: this.failoverCount,
      recentLogs: [...this.recentLogs],
      lastError: this.lastError,
    };
  }

  private getActualHttpPort(): number {
    const addr = this.httpServer?.address();
    if (addr && typeof addr === 'object') return addr.port;
    return this.config.httpPort;
  }

  private getActualSocksPort(): number {
    const addr = this.socksServer?.address();
    if (addr && typeof addr === 'object') return addr.port;
    return this.config.socksPort;
  }

  private pushLog(entry: Omit<GatewayTrafficEntry, 'ts'>): void {
    this.recentLogs.unshift({ ts: new Date().toISOString(), ...entry });
    if (this.recentLogs.length > MAX_LOGS) {
      this.recentLogs.length = MAX_LOGS;
    }
    this.scheduleEmit();
  }

  private scheduleEmit(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit('status', this.getStatus());
    }, 220);
  }

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.emit('status', this.getStatus());
  }

  private configureRotationTimer(): void {
    if (this.rotateTimer) {
      clearInterval(this.rotateTimer);
      this.rotateTimer = null;
    }
    if (this.running && this.config.routingMode === 'rotate-interval') {
      const mins = Math.max(1, this.config.rotateIntervalMinutes || 5);
      this.rotateTimer = setInterval(() => {
        this.rotateNow('interval');
      }, mins * 60_000);
      this.rotateTimer.unref?.();
    }
  }

  async start(overrideConfig?: Partial<GatewayConfig>): Promise<GatewayStatus> {
    if (overrideConfig) {
      this.config = { ...this.config, ...overrideConfig };
    }
    if (this.running) {
      await this.stop();
    }

    this.lastError = null;
    this.config.enabled = true;
    this.db.updateSettings({ gateway: this.config });

    try {
      // 1. Start local HTTP / HTTPS CONNECT forwarding server
      this.httpServer = http.createServer((req, res) => {
        void this.handleLocalHttpRequest(req, res);
      });
      this.httpServer.on('connect', (req, clientSocket, head) => {
        void this.handleLocalConnectTunnel(req, clientSocket as net.Socket, head);
      });
      this.httpServer.on('error', (err) => {
        this.lastError = `HTTP Gateway lỗi: ${err.message}`;
        this.emitNow();
      });

      await new Promise<void>((resolve, reject) => {
        this.httpServer!.once('error', reject);
        this.httpServer!.listen(this.config.httpPort, '127.0.0.1', () => {
          this.httpServer!.off('error', reject);
          this.httpListening = true;
          resolve();
        });
      });

      // 2. Start local SOCKS5 forwarding server
      this.socksServer = net.createServer((clientSocket) => {
        this.handleLocalSocks5Client(clientSocket);
      });
      this.socksServer.on('error', (err) => {
        this.lastError = `SOCKS5 Gateway lỗi: ${err.message}`;
        this.emitNow();
      });

      await new Promise<void>((resolve, reject) => {
        this.socksServer!.once('error', reject);
        this.socksServer!.listen(this.config.socksPort, '127.0.0.1', () => {
          this.socksServer!.off('error', reject);
          this.socksListening = true;
          resolve();
        });
      });

      this.running = true;
      this.resolveActiveProxy();
      this.configureRotationTimer();
      this.pushLog({
        kind: 'rotate',
        target: `127.0.0.1:${this.getActualHttpPort()} / :${this.getActualSocksPort()}`,
        upstream: this.activeProxyId || 'Chưa có proxy trong kho',
        status: 'Gateway đã khởi chạy',
      });
      this.emitNow();
      return this.getStatus();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      await this.stop();
      throw err;
    }
  }

  async stop(): Promise<GatewayStatus> {
    if (this.rotateTimer) {
      clearInterval(this.rotateTimer);
      this.rotateTimer = null;
    }

    if (this.systemProxyEnabled) {
      await setWindowsSystemProxy(false);
      this.systemProxyEnabled = false;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
      this.httpListening = false;
    }
    if (this.socksServer) {
      await new Promise<void>((resolve) => this.socksServer!.close(() => resolve()));
      this.socksServer = null;
      this.socksListening = false;
    }

    this.running = false;
    this.config.enabled = false;
    this.db.updateSettings({ gateway: this.config });
    this.emitNow();
    return this.getStatus();
  }

  async updateConfig(patch: Partial<GatewayConfig>): Promise<GatewayStatus> {
    const portChanged =
      (patch.httpPort !== undefined && patch.httpPort !== this.config.httpPort) ||
      (patch.socksPort !== undefined && patch.socksPort !== this.config.socksPort);

    this.config = { ...this.config, ...patch };
    if (patch.pinnedProxyId !== undefined) {
      this.activeProxyId = patch.pinnedProxyId;
    }
    this.db.updateSettings({ gateway: this.config });

    if (this.running && portChanged) {
      await this.start();
      return this.getStatus();
    }

    this.configureRotationTimer();
    this.emitNow();
    return this.getStatus();
  }

  pinProxy(proxyId: string | null): GatewayStatus {
    this.config.pinnedProxyId = proxyId;
    this.activeProxyId = proxyId;
    this.config.routingMode = proxyId ? 'sticky' : this.config.routingMode;
    this.db.updateSettings({ gateway: this.config });
    if (proxyId) {
      this.db.markProxyUsed(proxyId);
      this.pushLog({
        kind: 'rotate',
        target: 'Pin Upstream',
        upstream: proxyId,
        status: 'Đã gắn cố định vào Gateway',
      });
    }
    this.emitNow();
    return this.getStatus();
  }

  rotateNow(reason: 'manual' | 'interval' | 'request' | 'failover' = 'manual'): ProxyRecord | null {
    const pool = this.getPool();
    if (pool.length === 0) {
      this.activeProxyId = null;
      this.emitNow();
      return null;
    }

    const candidates = pool.filter((p) => p.id !== this.activeProxyId);
    let next: ProxyRecord;
    if (candidates.length > 0) {
      this.rotateCursor = (this.rotateCursor + 1) % candidates.length;
      next = candidates[this.rotateCursor];
    } else {
      next = pool[0];
    }

    const prev = this.activeProxyId;
    this.activeProxyId = next.id;
    this.config.pinnedProxyId = null;
    this.requestsSinceRotate = 0;
    this.db.markProxyUsed(next.id);

    if (reason === 'failover') {
      this.failoverCount += 1;
    }

    this.pushLog({
      kind: reason === 'failover' ? 'failover' : 'rotate',
      target: prev ? `${prev} → mới` : 'Chọn đầu ra mới',
      upstream: `${next.protocol}://${next.host}:${next.port}`,
      status:
        reason === 'failover'
          ? 'Auto-Failover thành công'
          : reason === 'interval'
            ? 'Xoay định kỳ'
            : reason === 'request'
              ? 'Xoay theo lượt request'
              : 'Xoay thủ công',
    });

    this.emitNow();
    return next;
  }

  async toggleSystemProxy(enable: boolean): Promise<{
    supported: boolean;
    enabled: boolean;
    error?: string;
    status: GatewayStatus;
  }> {
    if (enable && !this.running) {
      await this.start();
    }
    const res = await setWindowsSystemProxy(enable, '127.0.0.1', this.getActualHttpPort());
    this.systemProxyEnabled = res.enabled;
    this.emitNow();
    return {
      supported: res.supported,
      enabled: res.enabled,
      error: res.error,
      status: this.getStatus(),
    };
  }

  private selectProxyForRequest(): ProxyRecord | null {
    if (
      this.config.routingMode === 'rotate-request' &&
      this.requestsSinceRotate >= Math.max(1, this.config.rotateEveryRequests || 20)
    ) {
      this.rotateNow('request');
    }
    this.requestsSinceRotate += 1;
    this.totalRequests += 1;
    this.recentReqTimestamps.push(Date.now());
    const proxy = this.resolveActiveProxy();
    if (proxy) {
      this.db.markProxyUsed(proxy.id);
    }
    return proxy;
  }

  // =========================================================================
  // UPSTREAM TUNNEL BUILDER (Supports HTTP / HTTPS / SOCKS4 / SOCKS5 upstream)
  // =========================================================================

  private async openTunnelViaUpstream(
    upstream: ProxyRecord,
    destHost: string,
    destPort: number,
  ): Promise<net.Socket> {
    if (upstream.protocol === 'socks4' || upstream.protocol === 'socks5') {
      const { socket } = await SocksClient.createConnection({
        proxy: {
          host: upstream.host,
          port: upstream.port,
          type: upstream.protocol === 'socks4' ? 4 : 5,
          userId: upstream.username || undefined,
          password: upstream.password || undefined,
        },
        command: 'connect',
        destination: { host: destHost, port: destPort },
        timeout: UPSTREAM_CONNECT_TIMEOUT_MS,
      });
      return socket;
    }

    // Upstream is HTTP or HTTPS proxy -> send CONNECT destHost:destPort
    return await new Promise<net.Socket>((resolve, reject) => {
      const headers: Record<string, string> = {
        Host: `${destHost}:${destPort}`,
        'Proxy-Connection': 'Keep-Alive',
      };
      if (upstream.username) {
        const token = Buffer.from(`${upstream.username}:${upstream.password ?? ''}`).toString('base64');
        headers['Proxy-Authorization'] = `Basic ${token}`;
      }

      const client = upstream.protocol === 'https' ? https : http;
      const req = client.request({
        host: upstream.host,
        port: upstream.port,
        method: 'CONNECT',
        path: `${destHost}:${destPort}`,
        headers,
        timeout: UPSTREAM_CONNECT_TIMEOUT_MS,
        rejectUnauthorized: false,
      });

      req.once('connect', (res, socket, head) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`Upstream CONNECT HTTP ${res.statusCode}`));
          return;
        }
        if (head && head.length > 0) {
          socket.unshift(head);
        }
        resolve(socket);
      });

      req.once('timeout', () => {
        req.destroy(new Error('Upstream CONNECT timeout'));
      });
      req.once('error', reject);
      req.end();
    });
  }

  private async openTunnelWithFailover(
    destHost: string,
    destPort: number,
  ): Promise<{ socket: net.Socket; proxy: ProxyRecord }> {
    let proxy = this.selectProxyForRequest();
    if (!proxy) {
      throw new Error('Không có proxy sống nào trong Kho để định tuyến');
    }

    try {
      const socket = await this.openTunnelViaUpstream(proxy, destHost, destPort);
      return { socket, proxy };
    } catch (firstErr) {
      if (!this.config.autoFailover) throw firstErr;

      // Rotate to alternative upstream and retry once transparently
      const next = this.rotateNow('failover');
      if (!next || next.id === proxy.id) throw firstErr;
      const socket = await this.openTunnelViaUpstream(next, destHost, destPort);
      return { socket, proxy: next };
    }
  }

  // =========================================================================
  // LOCAL HTTP PROXY HANDLER (Plain HTTP requests)
  // =========================================================================

  private async handleLocalHttpRequest(
    clientReq: http.IncomingMessage,
    clientRes: http.ServerResponse,
  ): Promise<void> {
    const start = Date.now();
    const rawUrl = clientReq.url || '';
    let targetUrl: URL;
    try {
      targetUrl = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
        ? new URL(rawUrl)
        : new URL(`http://${clientReq.headers.host || 'localhost'}${rawUrl}`);
    } catch {
      clientRes.writeHead(400);
      clientRes.end('Invalid proxy request URL');
      return;
    }

    const attempt = async (proxy: ProxyRecord): Promise<void> => {
      if (proxy.protocol === 'socks4' || proxy.protocol === 'socks5') {
        const destPort = targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === 'https:' ? 443 : 80;
        const rawSock = await this.openTunnelViaUpstream(proxy, targetUrl.hostname, destPort);
        const transportSock: net.Socket =
          targetUrl.protocol === 'https:'
            ? (tls.connect({ socket: rawSock, servername: targetUrl.hostname, rejectUnauthorized: false }) as unknown as net.Socket)
            : rawSock;

        await this.forwardHttpOverSocket(clientReq, clientRes, targetUrl, transportSock, proxy, start);
        return;
      }

      // Forward directly to upstream HTTP/HTTPS proxy
      await new Promise<void>((resolve, reject) => {
        const headers: Record<string, string | string[] | undefined> = { ...clientReq.headers };
        delete headers['proxy-connection'];
        if (proxy.username) {
          const token = Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64');
          headers['proxy-authorization'] = `Basic ${token}`;
        }

        const client = proxy.protocol === 'https' ? https : http;
        const upReq = client.request(
          {
            host: proxy.host,
            port: proxy.port,
            method: clientReq.method,
            path: targetUrl.toString(),
            headers,
            timeout: UPSTREAM_CONNECT_TIMEOUT_MS,
            rejectUnauthorized: false,
          },
          (upRes) => {
            clientRes.writeHead(upRes.statusCode ?? 200, upRes.headers);
            upRes.on('data', (chunk: Buffer) => {
              this.bytesIn += chunk.length;
            });
            upRes.pipe(clientRes);
            upRes.once('end', () => {
              this.pushLog({
                kind: 'http',
                target: `${clientReq.method} ${targetUrl.host}${targetUrl.pathname}`,
                upstream: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
                status: `HTTP ${upRes.statusCode ?? 200}`,
                latencyMs: Date.now() - start,
              });
              resolve();
            });
            upRes.once('error', reject);
          },
        );

        upReq.once('timeout', () => upReq.destroy(new Error('Upstream HTTP timeout')));
        upReq.once('error', reject);
        clientReq.on('data', (chunk: Buffer) => {
          this.bytesOut += chunk.length;
        });
        clientReq.pipe(upReq);
      });
    };

    const firstProxy = this.selectProxyForRequest();
    if (!firstProxy) {
      clientRes.writeHead(503);
      clientRes.end('PCGX Gateway: Không có proxy sống nào khả dụng');
      return;
    }

    try {
      await attempt(firstProxy);
    } catch (err) {
      if (this.config.autoFailover && !clientRes.headersSent) {
        const fallback = this.rotateNow('failover');
        if (fallback && fallback.id !== firstProxy.id) {
          try {
            await attempt(fallback);
            return;
          } catch {
            // fall through to 502
          }
        }
      }
      if (!clientRes.headersSent) {
        clientRes.writeHead(502);
        clientRes.end(`PCGX Gateway error: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.pushLog({
        kind: 'error',
        target: targetUrl.host,
        upstream: `${firstProxy.protocol}://${firstProxy.host}:${firstProxy.port}`,
        status: err instanceof Error ? err.message : '502 Bad Gateway',
      });
    }
  }

  private forwardHttpOverSocket(
    clientReq: http.IncomingMessage,
    clientRes: http.ServerResponse,
    targetUrl: URL,
    socket: net.Socket,
    proxy: ProxyRecord,
    start: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string | string[] | undefined> = { ...clientReq.headers };
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      headers.host = targetUrl.host;

      const upReq = http.request(
        {
          host: targetUrl.hostname,
          port: targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === 'https:' ? 443 : 80,
          method: clientReq.method,
          path: `${targetUrl.pathname || '/'}${targetUrl.search || ''}`,
          headers,
          createConnection: () => socket,
        },
        (upRes) => {
          clientRes.writeHead(upRes.statusCode ?? 200, upRes.headers);
          upRes.on('data', (chunk: Buffer) => {
            this.bytesIn += chunk.length;
          });
          upRes.pipe(clientRes);
          upRes.once('end', () => {
            this.pushLog({
              kind: 'http',
              target: `${clientReq.method} ${targetUrl.host}${targetUrl.pathname}`,
              upstream: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
              status: `HTTP ${upRes.statusCode ?? 200}`,
              latencyMs: Date.now() - start,
            });
            resolve();
          });
          upRes.once('error', reject);
        },
      );
      upReq.once('error', reject);
      clientReq.on('data', (chunk: Buffer) => {
        this.bytesOut += chunk.length;
      });
      clientReq.pipe(upReq);
    });
  }

  // =========================================================================
  // LOCAL HTTPS CONNECT TUNNEL HANDLER
  // =========================================================================

  private async handleLocalConnectTunnel(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> {
    const start = Date.now();
    const [destHost, portStr] = (req.url || '').split(':');
    const destPort = Number(portStr) || 443;

    try {
      const { socket: upstreamSocket, proxy } = await this.openTunnelWithFailover(destHost, destPort);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: PCGX-Gateway/2.0\r\n\r\n');
      if (head && head.length > 0) {
        this.bytesOut += head.length;
        upstreamSocket.write(head);
      }

      this.relaySockets(clientSocket, upstreamSocket);
      this.pushLog({
        kind: 'connect',
        target: `${destHost}:${destPort}`,
        upstream: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
        status: '200 Tunnel',
        latencyMs: Date.now() - start,
      });
    } catch (err) {
      try {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        clientSocket.destroy();
      } catch {}
      this.pushLog({
        kind: 'error',
        target: `${destHost}:${destPort}`,
        upstream: this.activeProxyId || 'none',
        status: err instanceof Error ? err.message : 'CONNECT failed',
      });
    }
  }

  // =========================================================================
  // LOCAL SOCKS5 SERVER HANDLER (RFC 1928)
  // =========================================================================

  private handleLocalSocks5Client(clientSocket: net.Socket): void {
    let stage: 'greeting' | 'request' | 'relay' = 'greeting';
    let buf = Buffer.alloc(0);

    const onError = () => {
      try {
        clientSocket.destroy();
      } catch {}
    };
    clientSocket.on('error', onError);

    const onData = (chunk: Buffer) => {
      if (stage === 'relay') return;
      buf = Buffer.concat([buf, chunk]);

      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05) {
          clientSocket.destroy();
          return;
        }
        const nMethods = buf[1];
        if (buf.length < 2 + nMethods) return;
        buf = buf.subarray(2 + nMethods);
        clientSocket.write(Buffer.from([0x05, 0x00])); // Accept No Auth locally
        stage = 'request';
      }

      if (stage === 'request') {
        if (buf.length < 7) return;
        if (buf[0] !== 0x05 || buf[1] !== 0x01) {
          clientSocket.write(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          clientSocket.destroy();
          return;
        }
        const atyp = buf[3];
        let destHost = '';
        let offset = 4;

        if (atyp === 0x01) {
          if (buf.length < 10) return;
          destHost = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          const len = buf[4];
          if (buf.length < 7 + len) return;
          destHost = buf.subarray(5, 5 + len).toString('utf8');
          offset = 5 + len;
        } else {
          clientSocket.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          clientSocket.destroy();
          return;
        }

        const destPort = buf.readUInt16BE(offset);
        const leftover = buf.subarray(offset + 2);
        buf = Buffer.alloc(0);
        stage = 'relay';
        clientSocket.off('data', onData);

        const start = Date.now();
        this.openTunnelWithFailover(destHost, destPort)
          .then(({ socket: upstreamSocket, proxy }) => {
            clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            if (leftover.length > 0) {
              this.bytesOut += leftover.length;
              upstreamSocket.write(leftover);
            }
            this.relaySockets(clientSocket, upstreamSocket);
            this.pushLog({
              kind: 'socks5',
              target: `${destHost}:${destPort}`,
              upstream: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
              status: 'SOCKS5 OK',
              latencyMs: Date.now() - start,
            });
          })
          .catch((err) => {
            try {
              clientSocket.write(Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              clientSocket.destroy();
            } catch {}
            this.pushLog({
              kind: 'error',
              target: `${destHost}:${destPort}`,
              upstream: this.activeProxyId || 'none',
              status: err instanceof Error ? err.message : 'SOCKS5 failed',
            });
          });
      }
    };

    clientSocket.on('data', onData);
  }

  private relaySockets(clientSocket: net.Socket, upstreamSocket: net.Socket): void {
    const closeBoth = () => {
      try {
        clientSocket.destroy();
      } catch {}
      try {
        upstreamSocket.destroy();
      } catch {}
    };

    clientSocket.on('data', (chunk: Buffer) => {
      this.bytesOut += chunk.length;
    });
    upstreamSocket.on('data', (chunk: Buffer) => {
      this.bytesIn += chunk.length;
    });

    clientSocket.pipe(upstreamSocket);
    upstreamSocket.pipe(clientSocket);

    clientSocket.once('error', closeBoth);
    upstreamSocket.once('error', closeBoth);
    clientSocket.once('close', () => {
      try {
        upstreamSocket.end();
      } catch {}
    });
    upstreamSocket.once('close', () => {
      try {
        clientSocket.end();
      } catch {}
    });
  }
}
