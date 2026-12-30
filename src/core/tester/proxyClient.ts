import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { SocksClient } from 'socks';
import { ProxyProtocol } from '../../shared/types';

export interface ProxyEndpoint {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}

export interface TcpProbeResult {
  open: boolean;
  connectMs: number;
  error?: string;
}

export interface ProxyHttpResponse {
  ok: boolean;
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  latencyMs: number;
  error?: string;
}

export interface RequestViaProxyOptions {
  signal?: AbortSignal;
  strictTls?: boolean;
}

const MAX_BODY_BYTES = 128 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

/**
 * Stage 0: Fast TCP reachability probe before investing in protocol handshakes.
 */
export function tcpProbe(
  host: string,
  port: number,
  timeoutMs = 2500,
  signal?: AbortSignal,
): Promise<TcpProbeResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    if (signal?.aborted) {
      resolve({ open: false, connectMs: 0, error: 'Aborted' });
      return;
    }

    let settled = false;
    const socket = net.createConnection({ host, port });

    const onAbort = () => {
      done({ open: false, connectMs: Date.now() - start, error: 'Aborted' });
    };

    const done = (result: TcpProbeResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(timeoutMs);

    socket.once('connect', () => {
      done({ open: true, connectMs: Date.now() - start });
    });

    socket.once('timeout', () => {
      done({ open: false, connectMs: Date.now() - start, error: 'TCP timeout' });
    });

    socket.once('error', (err) => {
      done({ open: false, connectMs: Date.now() - start, error: err.message });
    });
  });
}

function buildProxyAuthHeader(proxy: ProxyEndpoint): string | undefined {
  if (!proxy.username) return undefined;
  const raw = `${proxy.username}:${proxy.password ?? ''}`;
  return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
}

/**
 * Send an HTTP or HTTPS GET request routed through an HTTP, HTTPS, SOCKS4, or SOCKS5 proxy.
 */
export async function requestViaProxy(
  proxy: ProxyEndpoint,
  targetUrl: string,
  timeoutMs = 6000,
  opts?: RequestViaProxyOptions,
): Promise<ProxyHttpResponse> {
  const start = Date.now();
  if (opts?.signal?.aborted) {
    return {
      ok: false,
      statusCode: 0,
      headers: {},
      body: '',
      latencyMs: 0,
      error: 'Aborted',
    };
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    return {
      ok: false,
      statusCode: 0,
      headers: {},
      body: '',
      latencyMs: Date.now() - start,
      error: `Invalid target URL: ${targetUrl}`,
    };
  }

  const strictTls = Boolean(opts?.strictTls);
  const signal = opts?.signal;

  try {
    if (proxy.protocol === 'socks4' || proxy.protocol === 'socks5') {
      return await requestViaSocksProxy(proxy, parsedTarget, timeoutMs, start, strictTls, signal);
    }
    if (parsedTarget.protocol === 'https:') {
      return await requestHttpsViaHttpConnect(proxy, parsedTarget, timeoutMs, start, strictTls, signal);
    }
    return await requestHttpViaHttpProxy(proxy, parsedTarget, timeoutMs, start, signal);
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      headers: {},
      body: '',
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function requestHttpViaHttpProxy(
  proxy: ProxyEndpoint,
  target: URL,
  timeoutMs: number,
  start: number,
  signal?: AbortSignal,
): Promise<ProxyHttpResponse> {
  return new Promise((resolve) => {
    let settled = false;
    let req: http.ClientRequest | null = null;

    const onAbort = () => {
      try {
        req?.destroy(new Error('Aborted'));
      } catch {}
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'Aborted',
      });
    };

    const finish = (res: ProxyHttpResponse) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const headers: Record<string, string> = {
      Host: target.host,
      'User-Agent': USER_AGENT,
      Accept: '*/*',
      Connection: 'close',
    };
    const proxyAuth = buildProxyAuthHeader(proxy);
    if (proxyAuth) headers['Proxy-Authorization'] = proxyAuth;

    const reqOptions: http.RequestOptions & https.RequestOptions = {
      host: proxy.host,
      port: proxy.port,
      method: 'GET',
      path: target.toString(),
      headers,
      timeout: timeoutMs,
      rejectUnauthorized: false,
    };

    const client = proxy.protocol === 'https' ? https : http;
    req = client.request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer) => {
        if (totalBytes < MAX_BODY_BYTES) {
          chunks.push(chunk);
          totalBytes += chunk.length;
        }
      });

      res.on('end', () => {
        const statusCode = res.statusCode ?? 0;
        finish({
          ok: statusCode >= 200 && statusCode < 400,
          statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          latencyMs: Date.now() - start,
          error: statusCode >= 400 ? `HTTP ${statusCode}` : undefined,
        });
      });

      res.on('error', (err) => {
        finish({
          ok: false,
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: '',
          latencyMs: Date.now() - start,
          error: err.message,
        });
      });
    });

    req.setTimeout(timeoutMs, () => {
      req?.destroy(new Error('Proxy HTTP request timeout'));
    });

    req.on('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: err.message,
      });
    });

    req.end();
  });
}

function requestHttpsViaHttpConnect(
  proxy: ProxyEndpoint,
  target: URL,
  timeoutMs: number,
  start: number,
  strictTls: boolean,
  signal?: AbortSignal,
): Promise<ProxyHttpResponse> {
  return new Promise((resolve) => {
    let settled = false;
    let tlsSocket: tls.TLSSocket | null = null;
    let connectReq: http.ClientRequest | null = null;

    const onAbort = () => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'Aborted',
      });
    };

    const finish = (res: ProxyHttpResponse) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(globalTimer);
      try {
        tlsSocket?.destroy();
      } catch {}
      try {
        connectReq?.destroy();
      } catch {}
      resolve(res);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const globalTimer = setTimeout(() => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'HTTPS CONNECT tunnel timeout',
      });
    }, timeoutMs);

    const targetPort = target.port ? Number(target.port) : 443;
    const connectHeaders: Record<string, string> = {
      Host: `${target.hostname}:${targetPort}`,
      'Proxy-Connection': 'Keep-Alive',
      'User-Agent': USER_AGENT,
    };
    const proxyAuth = buildProxyAuthHeader(proxy);
    if (proxyAuth) connectHeaders['Proxy-Authorization'] = proxyAuth;

    const client = proxy.protocol === 'https' ? https : http;
    connectReq = client.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
      rejectUnauthorized: false,
    });

    connectReq.on('connect', (res, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 200) {
        socket.destroy();
        finish({
          ok: false,
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: '',
          latencyMs: Date.now() - start,
          error: `CONNECT failed with HTTP ${res.statusCode}`,
        });
        return;
      }

      if (head && head.length > 0) {
        socket.unshift(head);
      }

      tlsSocket = tls.connect({
        socket,
        servername: net.isIP(target.hostname) ? undefined : target.hostname,
        rejectUnauthorized: strictTls,
      });

      tlsSocket.once('secureConnect', () => {
        const remaining = Math.max(1000, timeoutMs - (Date.now() - start));
        sendRawHttpOverSocket(tlsSocket!, target, remaining, start, signal)
          .then(finish)
          .catch((err) =>
            finish({
              ok: false,
              statusCode: 0,
              headers: {},
              body: '',
              latencyMs: Date.now() - start,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      });

      tlsSocket.once('error', (err) => {
        finish({
          ok: false,
          statusCode: 0,
          headers: {},
          body: '',
          latencyMs: Date.now() - start,
          error: `TLS handshake error: ${err.message}`,
        });
      });
    });

    connectReq.on('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: err.message,
      });
    });

    connectReq.end();
  });
}

async function requestViaSocksProxy(
  proxy: ProxyEndpoint,
  target: URL,
  timeoutMs: number,
  start: number,
  strictTls: boolean,
  signal?: AbortSignal,
): Promise<ProxyHttpResponse> {
  const isHttps = target.protocol === 'https:';
  const targetPort = target.port ? Number(target.port) : isHttps ? 443 : 80;

  if (signal?.aborted) {
    return { ok: false, statusCode: 0, headers: {}, body: '', latencyMs: 0, error: 'Aborted' };
  }

  let abortReject: ((err: Error) => void) | null = null;
  const onAbortBeforeConnect = () => {
    abortReject?.(new Error('Aborted'));
  };
  signal?.addEventListener('abort', onAbortBeforeConnect, { once: true });

  let socket: net.Socket;
  try {
    const conn = await Promise.race([
      SocksClient.createConnection({
        proxy: {
          host: proxy.host,
          port: proxy.port,
          type: proxy.protocol === 'socks4' ? 4 : 5,
          userId: proxy.username || undefined,
          password: proxy.password || undefined,
        },
        command: 'connect',
        destination: {
          host: target.hostname,
          port: targetPort,
        },
        timeout: timeoutMs,
      }),
      new Promise<never>((_resolve, reject) => {
        abortReject = reject;
      }),
    ]);
    socket = conn.socket;
  } finally {
    signal?.removeEventListener('abort', onAbortBeforeConnect);
  }

  if (signal?.aborted) {
    socket.destroy();
    return { ok: false, statusCode: 0, headers: {}, body: '', latencyMs: Date.now() - start, error: 'Aborted' };
  }

  const remaining = Math.max(1000, timeoutMs - (Date.now() - start));

  if (!isHttps) {
    try {
      return await sendRawHttpOverSocket(socket, target, remaining, start, signal);
    } finally {
      socket.destroy();
    }
  }

  return await new Promise<ProxyHttpResponse>((resolve) => {
    let settled = false;
    const tlsSocket = tls.connect({
      socket,
      servername: net.isIP(target.hostname) ? undefined : target.hostname,
      rejectUnauthorized: strictTls,
    });

    const onAbort = () => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'Aborted',
      });
    };

    const finish = (res: ProxyHttpResponse) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      tlsSocket.destroy();
      socket.destroy();
      resolve(res);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'SOCKS TLS timeout',
      });
    }, remaining);

    tlsSocket.once('secureConnect', () => {
      const rem = Math.max(1000, timeoutMs - (Date.now() - start));
      sendRawHttpOverSocket(tlsSocket, target, rem, start, signal)
        .then(finish)
        .catch((err) =>
          finish({
            ok: false,
            statusCode: 0,
            headers: {},
            body: '',
            latencyMs: Date.now() - start,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
    });

    tlsSocket.once('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: `SOCKS TLS error: ${err.message}`,
      });
    });
  });
}

/**
 * Executes an HTTP/1.1 GET request over an already-connected net.Socket or tls.TLSSocket
 * using Node's native http client with createConnection override.
 */
function sendRawHttpOverSocket(
  socket: net.Socket | tls.TLSSocket,
  target: URL,
  timeoutMs: number,
  start: number,
  signal?: AbortSignal,
): Promise<ProxyHttpResponse> {
  return new Promise((resolve) => {
    let settled = false;
    let req: http.ClientRequest | null = null;

    const onAbort = () => {
      try {
        req?.destroy(new Error('Aborted'));
      } catch {}
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: 'Aborted',
      });
    };

    const finish = (res: ProxyHttpResponse) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    req = http.request(
      {
        host: target.hostname,
        port: target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80,
        method: 'GET',
        path: `${target.pathname || '/'}${target.search || ''}`,
        headers: {
          Host: target.host,
          'User-Agent': USER_AGENT,
          Accept: '*/*',
          Connection: 'close',
        },
        createConnection: () => socket as net.Socket,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          if (totalBytes < MAX_BODY_BYTES) {
            chunks.push(chunk);
            totalBytes += chunk.length;
          }
        });

        res.on('end', () => {
          const statusCode = res.statusCode ?? 0;
          finish({
            ok: statusCode >= 200 && statusCode < 400,
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            latencyMs: Date.now() - start,
            error: statusCode >= 400 ? `HTTP ${statusCode}` : undefined,
          });
        });

        res.on('error', (err) => {
          finish({
            ok: false,
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: '',
            latencyMs: Date.now() - start,
            error: err.message,
          });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req?.destroy(new Error('HTTP over tunnel timeout'));
    });

    req.on('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        latencyMs: Date.now() - start,
        error: err.message,
      });
    });

    req.end();
  });
}
