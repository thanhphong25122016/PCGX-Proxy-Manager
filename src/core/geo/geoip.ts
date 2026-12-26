import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import {
  countryCodeToFlag,
  getCountryName,
  getRegionForCountry,
  normalizeCountryCode,
} from '../../shared/regions';
import { isValidIpv4 } from '../../shared/parser';
import { RegionCode } from '../../shared/types';

type GeoIpLiteModule = typeof import('geoip-lite');
let geoipInstance: GeoIpLiteModule | null = null;

/**
 * Configure global.geodatadir before loading geoip-lite so that packaged
 * Electron apps (ASAR) read MMDB/DAT files cleanly from app.asar.unpacked.
 */
export function resolveGeoDataDir(): string | undefined {
  if (typeof process.resourcesPath === 'string') {
    const unpackedDir = path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      'geoip-lite',
      'data',
    );
    if (fs.existsSync(unpackedDir)) {
      return unpackedDir;
    }
  }
  return undefined;
}

function getGeoIp(): GeoIpLiteModule {
  if (!geoipInstance) {
    const unpackedDir = resolveGeoDataDir();
    if (unpackedDir) {
      (globalThis as Record<string, unknown>).geodatadir = unpackedDir;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    geoipInstance = require('geoip-lite') as GeoIpLiteModule;
  }
  return geoipInstance;
}

export interface GeoLookupResult {
  countryCode: string;
  countryName: string;
  flag: string;
  region: RegionCode;
  city: string;
  isp: string;
  timezone: string;
}

const geoCache = new Map<string, GeoLookupResult>();
const dnsCache = new Map<string, string | null>();

async function resolveToIpv4(host: string): Promise<string | null> {
  if (isValidIpv4(host)) return host;
  const key = host.toLowerCase();
  if (dnsCache.has(key)) return dnsCache.get(key) ?? null;
  try {
    const res = await dns.lookup(key, { family: 4 });
    dnsCache.set(key, res.address);
    return res.address;
  } catch {
    dnsCache.set(key, null);
    return null;
  }
}

export function lookupGeoSync(
  ipOrHost: string,
  hints?: { countryCodeHint?: string; cityHint?: string; ispHint?: string },
): GeoLookupResult {
  const cacheKey = `${ipOrHost}|${hints?.countryCodeHint ?? ''}|${hints?.cityHint ?? ''}`;
  const cached = geoCache.get(cacheKey);
  if (cached && (!hints?.ispHint || cached.isp)) {
    return cached;
  }

  let countryCode = 'XX';
  let city = '';
  let timezone = '';

  if (isValidIpv4(ipOrHost)) {
    const lookedUp = getGeoIp().lookup(ipOrHost);
    if (lookedUp) {
      countryCode = normalizeCountryCode(lookedUp.country);
      city = lookedUp.city || '';
      timezone = lookedUp.timezone || '';
    }
  }

  if (countryCode === 'XX' && hints?.countryCodeHint) {
    countryCode = normalizeCountryCode(hints.countryCodeHint);
  }
  if (!city && hints?.cityHint) {
    city = hints.cityHint.trim();
  }

  const result: GeoLookupResult = {
    countryCode,
    countryName: getCountryName(countryCode),
    flag: countryCodeToFlag(countryCode),
    region: getRegionForCountry(countryCode),
    city,
    isp: hints?.ispHint?.trim() || '',
    timezone,
  };

  if (geoCache.size > 20000) {
    geoCache.clear();
  }
  geoCache.set(cacheKey, result);
  return result;
}

export async function lookupGeo(
  ipOrHost: string,
  hints?: { countryCodeHint?: string; cityHint?: string; ispHint?: string },
): Promise<GeoLookupResult> {
  const ip = await resolveToIpv4(ipOrHost);
  return lookupGeoSync(ip ?? ipOrHost, hints);
}
