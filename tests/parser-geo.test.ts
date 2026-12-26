import { describe, expect, it } from 'vitest';
import {
  formatProxyUrl,
  isPrivateOrReservedIpv4,
  parseHtmlProxyTable,
  parseProxyLine,
  parseProxyText,
} from '../src/shared/parser';
import {
  countryCodeToFlag,
  getCountryName,
  getRegionForCountry,
} from '../src/shared/regions';
import { lookupGeoSync } from '../src/core/geo/geoip';
import {
  deduplicateCandidates,
  parseSourcePayload,
  sortSourcesByReliability,
} from '../src/core/harvester/harvester';
import { ProxySource } from '../src/shared/types';

describe('Proxy Parser & Validator', () => {
  it('parses standard, scheme-prefixed, and authenticated user:pass formats', () => {
    const a = parseProxyLine('45.77.118.42:1080', { defaultProtocol: 'socks5' });
    expect(a).toMatchObject({
      protocol: 'socks5',
      host: '45.77.118.42',
      port: 1080,
      username: null,
      password: null,
    });

    const b = parseProxyLine('http://alice:s3cr3t@103.152.220.14:8080');
    expect(b).toMatchObject({
      protocol: 'http',
      host: '103.152.220.14',
      port: 8080,
      username: 'alice',
      password: 's3cr3t',
    });

    const c = parseProxyLine('89.58.31.204:9050:bob:pass123', { defaultProtocol: 'socks5' });
    expect(c).toMatchObject({
      protocol: 'socks5',
      host: '89.58.31.204',
      port: 9050,
      username: 'bob',
      password: 'pass123',
    });

    expect(formatProxyUrl(b!)).toBe('http://alice:s3cr3t@103.152.220.14:8080');
  });

  it('rejects private, loopback, and reserved IPv4 addresses by default', () => {
    expect(isPrivateOrReservedIpv4('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIpv4('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIpv4('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIpv4('172.16.5.2')).toBe(true);
    expect(isPrivateOrReservedIpv4('169.254.1.1')).toBe(true);
    expect(isPrivateOrReservedIpv4('8.8.8.8')).toBe(false);

    expect(parseProxyLine('127.0.0.1:8080')).toBeNull();
    expect(parseProxyLine('192.168.0.1:3128')).toBeNull();
    expect(parseProxyLine('127.0.0.1:8080', { allowPrivate: true })).not.toBeNull();
  });

  it('parses HTML tables and GeoNode JSON feeds accurately', () => {
    const html = `
      <table>
        <tr><td>45.77.118.42</td><td>8080</td><td>US</td><td>United States</td><td>elite proxy</td><td>no</td><td>yes</td></tr>
        <tr><td>160.251.148.91</td><td>1080</td><td>JP</td><td>Japan</td><td>Socks5</td><td>no</td><td>no</td></tr>
      </table>
    `;
    const rows = parseHtmlProxyTable(html, { defaultProtocol: 'http', source: 'html-test' });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ protocol: 'https', host: '45.77.118.42', countryCodeHint: 'US' });
    expect(rows[1]).toMatchObject({ protocol: 'socks5', host: '160.251.148.91', countryCodeHint: 'JP' });

    const geonodeJson = JSON.stringify({
      data: [
        {
          ip: '103.152.220.14',
          port: '1080',
          protocols: ['socks5', 'http'],
          country: 'SG',
          city: 'Singapore',
          isp: 'DigitalOcean',
          anonymityLevel: 'elite',
        },
      ],
    });
    const parsedJson = parseSourcePayload(
      { id: 'geo', name: 'GeoNode', sourceType: 'json-geonode', defaultProtocol: 'mixed' },
      geonodeJson,
    );
    expect(parsedJson).toHaveLength(2);
    expect(parsedJson[0].countryCodeHint).toBe('SG');
    expect(parsedJson[0].anonymityHint).toBe('elite');
  });

  it('deduplicates candidates across multiple sources and sorts sources by reliability', () => {
    const list = [
      ...parseProxyText('45.77.118.42:8080\n103.152.220.14:8080', { source: 'src-a' }),
      ...parseProxyText('45.77.118.42:8080', { source: 'src-b' }),
    ];
    const { unique, sourceMap } = deduplicateCandidates(list);
    expect(unique).toHaveLength(2);
    expect(Array.from(sourceMap.get('http://45.77.118.42:8080') ?? []).sort()).toEqual([
      'src-a',
      'src-b',
    ]);

    const sources: ProxySource[] = [
      { id: 'low', name: 'Low', url: 'https://a.test', sourceType: 'text', defaultProtocol: 'http', enabled: true, totalFetched: 100, totalAlive: 2, lastFetchedAt: null },
      { id: 'high', name: 'High', url: 'https://b.test', sourceType: 'text', defaultProtocol: 'http', enabled: true, totalFetched: 100, totalAlive: 35, lastFetchedAt: null },
    ];
    const sorted = sortSourcesByReliability(sources);
    expect(sorted[0].id).toBe('high');
  });
});

describe('GeoIP & Regional Taxonomy', () => {
  it('maps country codes to regions, Vietnamese names, and emoji flags', () => {
    expect(getRegionForCountry('VN')).toBe('SEA');
    expect(getRegionForCountry('SG')).toBe('SEA');
    expect(getRegionForCountry('JP')).toBe('APAC');
    expect(getRegionForCountry('DE')).toBe('EU');
    expect(getRegionForCountry('US')).toBe('NA');
    expect(getRegionForCountry('BR')).toBe('SA');
    expect(getRegionForCountry('AE')).toBe('MEA');
    expect(getCountryName('VN')).toBe('Việt Nam');
    expect(countryCodeToFlag('VN')).toBe('🇻🇳');
    expect(countryCodeToFlag('US')).toBe('🇺🇸');
  });

  it('resolves public IPs offline via geoip-lite', () => {
    const res = lookupGeoSync('8.8.8.8');
    expect(res.countryCode).toBe('US');
    expect(res.region).toBe('NA');
    expect(res.flag).toBe('🇺🇸');
  });
});
