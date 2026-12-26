import { ProxyCandidate, ProxyProtocol } from './types';

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

const HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

export function makeProxyId(protocol: ProxyProtocol, host: string, port: number): string {
  return `${protocol}://${host.toLowerCase()}:${port}`;
}

export function isValidIpv4(host: string): boolean {
  return IPV4_REGEX.test(host);
}

export function isPrivateOrReservedIpv4(host: string): boolean {
  if (!isValidIpv4(host)) return false;
  const parts = host.split('.').map(Number);
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

export function isValidHost(host: string, allowPrivate = false): boolean {
  const clean = host.trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost') return allowPrivate;
  if (isValidIpv4(clean)) {
    return allowPrivate || !isPrivateOrReservedIpv4(clean);
  }
  return HOSTNAME_REGEX.test(clean);
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function normalizeProtocol(raw?: string | null, fallback: ProxyProtocol = 'http'): ProxyProtocol {
  if (!raw) return fallback;
  const clean = raw.trim().toLowerCase();
  if (clean === 'http' || clean === 'https' || clean === 'socks4' || clean === 'socks5') {
    return clean;
  }
  if (clean === 'socks4a') return 'socks4';
  if (clean === 'socks5h' || clean === 'socks') return 'socks5';
  if (clean === 'ssl') return 'https';
  return fallback;
}

export interface ParseOptions {
  defaultProtocol?: ProxyProtocol;
  source?: string;
  allowPrivate?: boolean;
}

/**
 * Parse a single proxy entry. Supports:
 * - protocol://user:pass@host:port
 * - protocol://host:port
 * - user:pass@host:port
 * - host:port:user:pass
 * - host:port
 */
export function parseProxyLine(line: string, opts: ParseOptions = {}): ProxyCandidate | null {
  const defaultProtocol = opts.defaultProtocol ?? 'http';
  const allowPrivate = opts.allowPrivate ?? false;
  const trimmed = line.trim().replace(/^['"`\s]+|['"`,;\s]+$/g, '');
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;

  // Format 1: explicit scheme protocol://[user:pass@]host:port
  const schemeMatch = trimmed.match(/^(https?|socks4a?|socks5h?|socks):\/\/(.+)$/i);
  if (schemeMatch) {
    const protocol = normalizeProtocol(schemeMatch[1], defaultProtocol);
    const rest = schemeMatch[2].split('/')[0];
    return parseAuthority(rest, protocol, opts.source, allowPrivate);
  }

  // Format 2: user:pass@host:port
  if (trimmed.includes('@')) {
    return parseAuthority(trimmed, defaultProtocol, opts.source, allowPrivate);
  }

  // Format 3: host:port:user:pass
  const colonParts = trimmed.split(':');
  if (colonParts.length === 4) {
    const [host, portStr, username, password] = colonParts;
    const port = Number(portStr);
    if (isValidHost(host, allowPrivate) && isValidPort(port)) {
      return {
        protocol: defaultProtocol,
        host: host.trim().toLowerCase(),
        port,
        username: username || null,
        password: password || null,
        source: opts.source,
      };
    }
  }

  // Format 4: host:port (possibly with trailing metadata separated by whitespace/tab)
  const ipPortMatch = trimmed.match(/([a-zA-Z0-9.-]+):(\d{1,5})/);
  if (ipPortMatch) {
    const host = ipPortMatch[1].trim().toLowerCase();
    const port = Number(ipPortMatch[2]);
    if (isValidHost(host, allowPrivate) && isValidPort(port)) {
      return {
        protocol: defaultProtocol,
        host,
        port,
        username: null,
        password: null,
        source: opts.source,
      };
    }
  }

  return null;
}

function parseAuthority(
  authority: string,
  protocol: ProxyProtocol,
  source: string | undefined,
  allowPrivate: boolean,
): ProxyCandidate | null {
  let username: string | null = null;
  let password: string | null = null;
  let hostPort = authority;

  const atIdx = authority.lastIndexOf('@');
  if (atIdx !== -1) {
    const creds = authority.slice(0, atIdx);
    hostPort = authority.slice(atIdx + 1);
    const sep = creds.indexOf(':');
    if (sep !== -1) {
      username = decodeURIComponentSafe(creds.slice(0, sep));
      password = decodeURIComponentSafe(creds.slice(sep + 1));
    } else {
      username = decodeURIComponentSafe(creds);
    }
  }

  const lastColon = hostPort.lastIndexOf(':');
  if (lastColon === -1) return null;
  const host = hostPort.slice(0, lastColon).trim().toLowerCase();
  const port = Number(hostPort.slice(lastColon + 1));

  if (!isValidHost(host, allowPrivate) || !isValidPort(port)) return null;

  return {
    protocol,
    host,
    port,
    username,
    password,
    source,
  };
}

function decodeURIComponentSafe(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

/**
 * Parse multiline text containing proxies and deduplicate by (protocol, host, port).
 */
export function parseProxyText(text: string, opts: ParseOptions = {}): ProxyCandidate[] {
  const seen = new Map<string, ProxyCandidate>();
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const candidate = parseProxyLine(line, opts);
    if (!candidate) continue;
    const key = makeProxyId(candidate.protocol, candidate.host, candidate.port);
    if (!seen.has(key)) {
      seen.set(key, candidate);
    }
  }

  return Array.from(seen.values());
}

/**
 * Extract proxy rows from standard HTML free-proxy tables (free-proxy-list.net, sslproxies.org, socks-proxy.net).
 */
export function parseHtmlProxyTable(html: string, opts: ParseOptions = {}): ProxyCandidate[] {
  const defaultProtocol = opts.defaultProtocol ?? 'http';
  const allowPrivate = opts.allowPrivate ?? false;
  const seen = new Map<string, ProxyCandidate>();

  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    const cells: string[] = [];
    const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
      cells.push(cellMatch[1].replace(/<[^>]+>/g, '').trim());
    }

    if (cells.length < 2) continue;
    const host = cells[0].trim();
    const port = Number(cells[1].trim());
    if (!isValidHost(host, allowPrivate) || !isValidPort(port)) continue;

    // Detect protocol from table columns (e.g., Socks4/Socks5 column or HTTPS yes/no)
    let protocol: ProxyProtocol = defaultProtocol;
    const joinedLower = cells.slice(2).join(' ').toLowerCase();
    if (joinedLower.includes('socks5')) {
      protocol = 'socks5';
    } else if (joinedLower.includes('socks4')) {
      protocol = 'socks4';
    } else if (cells.length >= 7 && cells[6].toLowerCase() === 'yes') {
      protocol = 'https';
    }

    const countryCodeHint = cells[2] && /^[A-Z]{2}$/i.test(cells[2]) ? cells[2].toUpperCase() : undefined;

    const key = makeProxyId(protocol, host, port);
    if (!seen.has(key)) {
      seen.set(key, {
        protocol,
        host: host.toLowerCase(),
        port,
        username: null,
        password: null,
        source: opts.source,
        countryCodeHint,
      });
    }
  }

  // Fallback to scanning raw ip:port pairs if HTML structure differed
  if (seen.size === 0) {
    const fallbackMatches = html.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\b/g);
    for (const m of fallbackMatches) {
      const host = m[1];
      const port = Number(m[2]);
      if (!isValidHost(host, allowPrivate) || !isValidPort(port)) continue;
      const key = makeProxyId(defaultProtocol, host, port);
      if (!seen.has(key)) {
        seen.set(key, {
          protocol: defaultProtocol,
          host,
          port,
          username: null,
          password: null,
          source: opts.source,
        });
      }
    }
  }

  return Array.from(seen.values());
}

export function formatProxyUrl(proxy: {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}): string {
  const auth =
    proxy.username && proxy.password
      ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}@`
      : proxy.username
        ? `${encodeURIComponent(proxy.username)}@`
        : '';
  return `${proxy.protocol}://${auth}${proxy.host}:${proxy.port}`;
}
