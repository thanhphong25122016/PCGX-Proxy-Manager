import {
  AnonymityLevel,
  ProxyCandidate,
  ProxyProtocol,
  ProxySource,
} from '../../shared/types';
import {
  isValidHost,
  isValidPort,
  makeProxyId,
  normalizeProtocol,
  parseHtmlProxyTable,
  parseProxyText,
} from '../../shared/parser';

export interface HarvestSourceResult {
  sourceId: string;
  sourceName: string;
  candidates: ProxyCandidate[];
  error?: string;
}

const FETCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export function parseSourcePayload(
  source: Pick<ProxySource, 'id' | 'name' | 'sourceType' | 'defaultProtocol'>,
  body: string,
  allowPrivate = false,
): ProxyCandidate[] {
  const fallbackProto: ProxyProtocol =
    source.defaultProtocol === 'mixed' ? 'http' : source.defaultProtocol;

  if (source.sourceType === 'json-geonode') {
    return parseGeoNodeJson(body, source.id, allowPrivate);
  }
  if (source.sourceType === 'json-proxyscrape') {
    return parseProxyScrapeJson(body, source.id, fallbackProto, allowPrivate);
  }
  if (source.sourceType === 'html-table') {
    return parseHtmlProxyTable(body, {
      defaultProtocol: fallbackProto,
      source: source.id,
      allowPrivate,
    });
  }

  // Try JSON automatically for custom sources if payload looks like JSON
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const jsonCandidates = parseGenericJson(trimmed, source.id, fallbackProto, allowPrivate);
    if (jsonCandidates.length > 0) return jsonCandidates;
  }

  return parseProxyText(body, {
    defaultProtocol: fallbackProto,
    source: source.id,
    allowPrivate,
  });
}

function mapAnonymityHint(raw?: string | null): AnonymityLevel | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes('elite') || lower.includes('high')) return 'elite';
  if (lower.includes('anon')) return 'anonymous';
  if (lower.includes('trans')) return 'transparent';
  return undefined;
}

function parseGeoNodeJson(
  body: string,
  sourceId: string,
  allowPrivate: boolean,
): ProxyCandidate[] {
  try {
    const parsed = JSON.parse(body) as { data?: Array<Record<string, unknown>> };
    const list = Array.isArray(parsed.data) ? parsed.data : [];
    const seen = new Map<string, ProxyCandidate>();

    for (const item of list) {
      const host = String(item.ip ?? '').trim().toLowerCase();
      const port = Number(item.port);
      if (!isValidHost(host, allowPrivate) || !isValidPort(port)) continue;

      const protos = Array.isArray(item.protocols) ? item.protocols.map(String) : ['http'];
      for (const rawProto of protos) {
        const protocol = normalizeProtocol(rawProto, 'http');
        const key = makeProxyId(protocol, host, port);
        if (seen.has(key)) continue;
        seen.set(key, {
          protocol,
          host,
          port,
          source: sourceId,
          countryCodeHint: item.country ? String(item.country) : undefined,
          cityHint: item.city ? String(item.city) : undefined,
          ispHint: item.isp ? String(item.isp) : item.org ? String(item.org) : undefined,
          anonymityHint: mapAnonymityHint(
            item.anonymityLevel ? String(item.anonymityLevel) : undefined,
          ),
        });
      }
    }
    return Array.from(seen.values());
  } catch {
    return [];
  }
}

function parseProxyScrapeJson(
  body: string,
  sourceId: string,
  fallbackProto: ProxyProtocol,
  allowPrivate: boolean,
): ProxyCandidate[] {
  try {
    const parsed = JSON.parse(body) as { proxies?: Array<Record<string, unknown>> };
    const list = Array.isArray(parsed.proxies) ? parsed.proxies : [];
    const seen = new Map<string, ProxyCandidate>();

    for (const item of list) {
      const host = String(item.ip ?? '').trim().toLowerCase();
      const port = Number(item.port);
      if (!isValidHost(host, allowPrivate) || !isValidPort(port)) continue;

      const protocol = normalizeProtocol(
        item.protocol ? String(item.protocol) : fallbackProto,
        fallbackProto,
      );
      const ipData = (item.ip_data as Record<string, unknown> | undefined) ?? {};
      const key = makeProxyId(protocol, host, port);
      if (seen.has(key)) continue;

      seen.set(key, {
        protocol,
        host,
        port,
        source: sourceId,
        countryCodeHint: ipData.countryCode ? String(ipData.countryCode) : undefined,
        cityHint: ipData.city ? String(ipData.city) : undefined,
        ispHint: ipData.isp ? String(ipData.isp) : undefined,
        anonymityHint: mapAnonymityHint(item.anonymity ? String(item.anonymity) : undefined),
      });
    }
    return Array.from(seen.values());
  } catch {
    return [];
  }
}

function parseGenericJson(
  body: string,
  sourceId: string,
  fallbackProto: ProxyProtocol,
  allowPrivate: boolean,
): ProxyCandidate[] {
  try {
    const parsed = JSON.parse(body) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { data?: unknown[] })?.data)
        ? (parsed as { data: unknown[] }).data
        : Array.isArray((parsed as { proxies?: unknown[] })?.proxies)
          ? (parsed as { proxies: unknown[] }).proxies
          : [];

    const seen = new Map<string, ProxyCandidate>();
    for (const entry of arr) {
      if (typeof entry === 'string') {
        const parsedLine = parseProxyText(entry, {
          defaultProtocol: fallbackProto,
          source: sourceId,
          allowPrivate,
        });
        for (const c of parsedLine) {
          seen.set(makeProxyId(c.protocol, c.host, c.port), c);
        }
      } else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const host = String(obj.ip ?? obj.host ?? '').trim().toLowerCase();
        const port = Number(obj.port);
        if (!isValidHost(host, allowPrivate) || !isValidPort(port)) continue;
        const protocol = normalizeProtocol(
          obj.protocol ? String(obj.protocol) : fallbackProto,
          fallbackProto,
        );
        const key = makeProxyId(protocol, host, port);
        if (!seen.has(key)) {
          seen.set(key, {
            protocol,
            host,
            port,
            username: obj.username ? String(obj.username) : null,
            password: obj.password ? String(obj.password) : null,
            source: sourceId,
            countryCodeHint: obj.country ? String(obj.country) : undefined,
            cityHint: obj.city ? String(obj.city) : undefined,
            ispHint: obj.isp ? String(obj.isp) : undefined,
          });
        }
      }
    }
    return Array.from(seen.values());
  } catch {
    return [];
  }
}

/**
 * Sort sources by historical reliability (alive ratio descending) so higher-yield
 * sources enter the verification pipeline first.
 */
export function sortSourcesByReliability(sources: ProxySource[]): ProxySource[] {
  return [...sources].sort((a, b) => {
    const scoreA = a.totalFetched > 0 ? a.totalAlive / a.totalFetched : 0.15;
    const scoreB = b.totalFetched > 0 ? b.totalAlive / b.totalFetched : 0.15;
    return scoreB - scoreA;
  });
}

export async function fetchFromSource(
  source: ProxySource,
  options?: { timeoutMs?: number; maxCandidates?: number; signal?: AbortSignal },
): Promise<HarvestSourceResult> {
  const timeoutMs = options?.timeoutMs ?? 12000;
  const maxCandidates = options?.maxCandidates ?? 800;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(source.url, {
      headers: {
        'User-Agent': FETCH_USER_AGENT,
        Accept: 'application/json, text/plain, text/html;q=0.9, */*;q=0.8',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        sourceId: source.id,
        sourceName: source.name,
        candidates: [],
        error: `HTTP ${res.status} ${res.statusText}`,
      };
    }

    const body = await res.text();
    let candidates = parseSourcePayload(source, body, false);
    if (maxCandidates > 0 && candidates.length > maxCandidates) {
      candidates = candidates.slice(0, maxCandidates);
    }

    return {
      sourceId: source.id,
      sourceName: source.name,
      candidates,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      sourceId: source.id,
      sourceName: source.name,
      candidates: [],
      error: message,
    };
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onParentAbort);
  }
}

export function deduplicateCandidates(
  candidates: ProxyCandidate[],
): { unique: ProxyCandidate[]; sourceMap: Map<string, Set<string>> } {
  const uniqueMap = new Map<string, ProxyCandidate>();
  const sourceMap = new Map<string, Set<string>>();

  for (const c of candidates) {
    const key = makeProxyId(c.protocol, c.host, c.port);
    if (!sourceMap.has(key)) {
      sourceMap.set(key, new Set());
    }
    if (c.source) {
      sourceMap.get(key)!.add(c.source);
    }

    const existing = uniqueMap.get(key);
    if (!existing) {
      uniqueMap.set(key, c);
    } else {
      // Enrich missing hints from duplicate sightings
      if (!existing.countryCodeHint && c.countryCodeHint) {
        existing.countryCodeHint = c.countryCodeHint;
      }
      if (!existing.cityHint && c.cityHint) {
        existing.cityHint = c.cityHint;
      }
      if (!existing.ispHint && c.ispHint) {
        existing.ispHint = c.ispHint;
      }
      if (!existing.anonymityHint && c.anonymityHint) {
        existing.anonymityHint = c.anonymityHint;
      }
    }
  }

  return {
    unique: Array.from(uniqueMap.values()),
    sourceMap,
  };
}
