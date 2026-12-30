import { AnonymityLevel, ProxyCandidate, RegionCode } from '../../shared/types';
import { lookupGeo } from '../geo/geoip';
import { ProxyHttpResponse, requestViaProxy, tcpProbe } from './proxyClient';

export interface VerifyOptions {
  tcpTimeoutMs: number;
  requestTimeoutMs: number;
  checkHttps: boolean;
  realIp: string | null;
  targetUrl?: string;
  skipTcpProbe?: boolean;
  signal?: AbortSignal;
}

export interface VerificationResult {
  alive: boolean;
  tcpPassed: boolean;
  latencyMs: number | null;
  supportsHttps: boolean;
  anonymity: AnonymityLevel;
  exitIp: string | null;
  countryCode: string;
  countryName: string;
  region: RegionCode;
  city: string;
  isp: string;
  targetUrl: string;
  error?: string;
}

const HTTP_JUDGES = [
  'http://httpbin.org/get',
  'http://ip-api.com/json/?fields=status,countryCode,city,isp,query',
  'http://api.ipify.org?format=json',
];

const HTTPS_JUDGES = [
  'https://1.1.1.1/cdn-cgi/trace',
  'https://api.ipify.org?format=json',
  'https://icanhazip.com',
];

const PROXY_LEAK_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'via',
  'forwarded',
  'proxy-connection',
  'x-real-ip',
  'x-proxy-id',
  'client-ip',
];

let judgeCounter = 0;

function pickJudge(list: string[]): string {
  const idx = judgeCounter++ % list.length;
  return list[idx];
}

export async function detectRealPublicIp(timeoutMs = 4500): Promise<string | null> {
  const endpoints = [
    'https://api.ipify.org?format=json',
    'https://1.1.1.1/cdn-cgi/trace',
    'https://icanhazip.com',
    'http://ip-api.com/json/?fields=query',
  ];

  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      const ip = extractIpFromBody(text);
      if (ip) return ip;
    } catch {
      // Try next endpoint
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export function extractIpFromBody(body: string): string | null {
  if (!body) return null;
  try {
    const json = JSON.parse(body) as Record<string, unknown>;
    const raw = json.ip ?? json.query ?? json.origin;
    if (typeof raw === 'string') {
      const match = raw.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      if (match) return match[1];
    }
  } catch {
    // Plain text / Cloudflare trace fallback
  }
  // Cloudflare trace format: ip=1.2.3.4
  const cfMatch = body.match(/(?:^|\n)ip=(\d{1,3}(?:\.\d{1,3}){3})\b/);
  if (cfMatch) return cfMatch[1];

  // Plain IP response (e.g. icanhazip.com) — reject full HTML error/captive pages
  if (/<html|<body|<head|<!doctype/i.test(body)) {
    return null;
  }
  const match = body.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
  return match ? match[1] : null;
}

/**
 * Ensures a default judge response actually came from the judge (HTTP 2xx + valid IP payload),
 * preventing fake HTTP 302 redirects, captive portals, or proxy HTML block pages from being
 * marked alive or HTTPS-capable.
 */
export function isValidJudgeResponse(res: ProxyHttpResponse, isCustomTarget: boolean): boolean {
  if (!res.ok) return false;
  if (isCustomTarget) return true;
  if (res.statusCode < 200 || res.statusCode >= 300) return false;
  const ip = extractIpFromBody(res.body);
  return Boolean(ip);
}

function analyzeEchoResponse(
  res: ProxyHttpResponse,
  realIp: string | null,
  fallbackAnon: AnonymityLevel,
): {
  anonymity: AnonymityLevel;
  exitIp: string | null;
  countryCodeHint?: string;
  cityHint?: string;
  ispHint?: string;
} {
  let anonymity: AnonymityLevel = fallbackAnon;
  const exitIp: string | null = extractIpFromBody(res.body);
  let countryCodeHint: string | undefined;
  let cityHint: string | undefined;
  let ispHint: string | undefined;

  try {
    const json = JSON.parse(res.body) as Record<string, unknown>;

    // ip-api.com format
    if (typeof json.countryCode === 'string') countryCodeHint = json.countryCode;
    if (typeof json.city === 'string') cityHint = json.city;
    if (typeof json.isp === 'string') ispHint = json.isp;

    // httpbin.org/get format (contains echoed request headers!)
    if (json.headers && typeof json.headers === 'object') {
      const hdrs = json.headers as Record<string, unknown>;
      const lowerHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(hdrs)) {
        lowerHeaders[k.toLowerCase()] = String(v ?? '');
      }

      const fullHeaderBlob = JSON.stringify(lowerHeaders);
      const originStr = String(json.origin ?? '');

      if (realIp && (fullHeaderBlob.includes(realIp) || originStr.includes(realIp))) {
        anonymity = 'transparent';
      } else {
        const hasProxyHeader = PROXY_LEAK_HEADERS.some((h) => h in lowerHeaders);
        anonymity = hasProxyHeader ? 'anonymous' : 'elite';
      }
    } else if (realIp && res.body.includes(realIp)) {
      anonymity = 'transparent';
    } else if (exitIp && realIp && exitIp !== realIp && anonymity === 'unknown') {
      anonymity = 'anonymous';
    }
  } catch {
    if (realIp && res.body.includes(realIp)) {
      anonymity = 'transparent';
    } else if (exitIp && realIp && exitIp !== realIp && anonymity === 'unknown') {
      anonymity = 'anonymous';
    }
  }

  return { anonymity, exitIp, countryCodeHint, cityHint, ispHint };
}

/**
 * Full multi-stage verification pipeline:
 * Stage 0: TCP pre-check (fast port reachability)
 * Stage 1: Protocol handshake & strict judge/target validation + Latency
 * Stage 2: Anonymity classification & real strict-TLS HTTPS tunnel check
 * Stage 3: Offline GeoIP & region resolution
 */
export async function verifyProxy(
  candidate: ProxyCandidate,
  options: VerifyOptions,
): Promise<VerificationResult> {
  const customTarget = options.targetUrl?.trim();
  const isCustom = Boolean(customTarget);
  const primaryTarget =
    customTarget ||
    (candidate.protocol === 'https' || candidate.protocol === 'socks5'
      ? pickJudge(HTTPS_JUDGES)
      : pickJudge(HTTP_JUDGES));

  if (options.signal?.aborted) {
    const geo = await lookupGeo(candidate.host, candidate);
    return {
      alive: false,
      tcpPassed: false,
      latencyMs: null,
      supportsHttps: false,
      anonymity: candidate.anonymityHint ?? 'unknown',
      exitIp: null,
      countryCode: geo.countryCode,
      countryName: geo.countryName,
      region: geo.region,
      city: geo.city,
      isp: geo.isp,
      targetUrl: primaryTarget,
      error: 'Aborted',
    };
  }

  // Stage 0: TCP Pre-Check
  if (!options.skipTcpProbe) {
    const probe = await tcpProbe(
      candidate.host,
      candidate.port,
      options.tcpTimeoutMs,
      options.signal,
    );
    if (!probe.open) {
      const geo = await lookupGeo(candidate.host, candidate);
      return {
        alive: false,
        tcpPassed: false,
        latencyMs: null,
        supportsHttps: false,
        anonymity: candidate.anonymityHint ?? 'unknown',
        exitIp: null,
        countryCode: geo.countryCode,
        countryName: geo.countryName,
        region: geo.region,
        city: geo.city,
        isp: geo.isp,
        targetUrl: primaryTarget,
        error: probe.error ?? 'TCP port closed',
      };
    }
  }

  // Stage 1: Primary Proxy Request
  let response = await requestViaProxy(candidate, primaryTarget, options.requestTimeoutMs, {
    signal: options.signal,
    strictTls: !isCustom && primaryTarget.startsWith('https://'),
  });
  let usedTarget = primaryTarget;
  let valid = isValidJudgeResponse(response, isCustom);

  // If using default judges and primary failed or returned a fake/redirect page, try one fallback judge
  if (!valid && !isCustom && !options.signal?.aborted) {
    const fallbackList = primaryTarget.startsWith('https:') ? HTTP_JUDGES : HTTPS_JUDGES;
    const fallbackUrl = pickJudge(fallbackList);
    const retryRes = await requestViaProxy(candidate, fallbackUrl, options.requestTimeoutMs, {
      signal: options.signal,
      strictTls: fallbackUrl.startsWith('https://'),
    });
    if (isValidJudgeResponse(retryRes, false)) {
      response = retryRes;
      usedTarget = fallbackUrl;
      valid = true;
    }
  }

  if (!valid) {
    const geo = await lookupGeo(candidate.host, candidate);
    return {
      alive: false,
      tcpPassed: true,
      latencyMs: null,
      supportsHttps: false,
      anonymity: candidate.anonymityHint ?? 'unknown',
      exitIp: null,
      countryCode: geo.countryCode,
      countryName: geo.countryName,
      region: geo.region,
      city: geo.city,
      isp: geo.isp,
      targetUrl: usedTarget,
      error: response.error ?? (response.statusCode ? `Invalid judge HTTP ${response.statusCode}` : 'No response'),
    };
  }

  // Stage 2: Anonymity & strict TLS HTTPS Tunnel Check
  const analyzed = analyzeEchoResponse(
    response,
    options.realIp,
    candidate.anonymityHint ?? 'unknown',
  );

  let supportsHttps = usedTarget.startsWith('https://');
  if (!supportsHttps && options.checkHttps && !isCustom && !options.signal?.aborted) {
    const sslTarget = pickJudge(HTTPS_JUDGES);
    const sslRes = await requestViaProxy(
      candidate,
      sslTarget,
      Math.min(options.requestTimeoutMs, 5000),
      { signal: options.signal, strictTls: true },
    );
    supportsHttps = isValidJudgeResponse(sslRes, false);
  }

  // Stage 3: GeoIP & Regional Classification
  const geoIpTarget = analyzed.exitIp || candidate.host;
  const geo = await lookupGeo(geoIpTarget, {
    countryCodeHint: analyzed.countryCodeHint ?? candidate.countryCodeHint,
    cityHint: analyzed.cityHint ?? candidate.cityHint,
    ispHint: analyzed.ispHint ?? candidate.ispHint,
  });

  return {
    alive: true,
    tcpPassed: true,
    latencyMs: response.latencyMs,
    supportsHttps,
    anonymity: analyzed.anonymity,
    exitIp: analyzed.exitIp,
    countryCode: geo.countryCode,
    countryName: geo.countryName,
    region: geo.region,
    city: geo.city,
    isp: geo.isp,
    targetUrl: usedTarget,
  };
}
