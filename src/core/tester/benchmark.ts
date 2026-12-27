import { MatrixTargetConfig, ProxyRecord } from '../../shared/types';
import { requestViaProxy } from './proxyClient';

export interface BenchmarkOptions {
  matrixTargets: MatrixTargetConfig[];
  timeoutMs?: number;
  speedTestUrl?: string;
  measureSpeed?: boolean;
}

export interface BenchmarkResult {
  speedKbps: number | null;
  siteMatrix: Record<string, boolean>;
  reachableCount: number;
}

const DEFAULT_SPEED_URLS = [
  'https://speed.cloudflare.com/__down?bytes=102400',
  'http://httpbin.org/bytes/65536',
];

/**
 * Measure download throughput (KB/s) and verify site compatibility matrix
 * (Google, Cloudflare, YouTube, and custom user domains) through a proxy.
 */
export async function benchmarkProxy(
  proxy: Pick<ProxyRecord, 'protocol' | 'host' | 'port' | 'username' | 'password'>,
  options: BenchmarkOptions,
): Promise<BenchmarkResult> {
  const timeoutMs = options.timeoutMs ?? 7000;
  const targets = options.matrixTargets ?? [];

  // Run Site Matrix checks concurrently
  const matrixEntries = await Promise.all(
    targets.map(async (target) => {
      const res = await requestViaProxy(proxy, target.url, Math.min(timeoutMs, 6000));
      return [target.key, res.ok] as const;
    }),
  );

  const siteMatrix: Record<string, boolean> = {};
  let reachableCount = 0;
  for (const [key, ok] of matrixEntries) {
    siteMatrix[key] = ok;
    if (ok) reachableCount += 1;
  }

  // Measure real download speed (KB/s)
  let speedKbps: number | null = null;
  if (options.measureSpeed !== false) {
    const urls = options.speedTestUrl ? [options.speedTestUrl] : DEFAULT_SPEED_URLS;
    for (const url of urls) {
      const start = Date.now();
      const res = await requestViaProxy(proxy, url, Math.max(timeoutMs, 8000));
      if (res.ok && res.body.length > 0) {
        const bytes = Buffer.byteLength(res.body, 'utf8');
        const elapsedSec = Math.max((Date.now() - start) / 1000, 0.05);
        speedKbps = Math.max(1, Math.round(bytes / 1024 / elapsedSec));
        break;
      }
    }
  }

  return {
    speedKbps,
    siteMatrix,
    reachableCount,
  };
}
