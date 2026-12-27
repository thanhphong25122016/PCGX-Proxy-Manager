import { AnonymityLevel, IpType, ProxyStatus, QualityGrade } from '../../shared/types';

const DATACENTER_KEYWORDS = [
  'vultr',
  'digitalocean',
  'amazon',
  'aws',
  'google cloud',
  'google llc',
  'microsoft',
  'azure',
  'linode',
  'akamai',
  'hetzner',
  'ovh',
  'scaleway',
  'choopa',
  'contabo',
  'oracle',
  'alibaba',
  'aliyun',
  'tencent',
  'leaseweb',
  'netcup',
  'worldstream',
  'cloudflare',
  'fastly',
  'rackspace',
  'godaddy',
  'hostinger',
  'ionos',
  'm247',
  'datacamp',
  'packet',
  'equinix',
  'upcloud',
  'kamatera',
  'datacenter',
  'data center',
  'hosting',
  'cloud',
  'server',
  'vps',
  'colocation',
  'colo',
  'idc',
];

const ISP_KEYWORDS = [
  'viettel',
  'vnpt',
  'fpt',
  'cmc telecom',
  'mobifone',
  'vinaphone',
  'singtel',
  'starhub',
  'm1 limited',
  'true internet',
  'ais ',
  'tot ',
  'telkom',
  'indosat',
  'pldt',
  'globe telecom',
  'ntt',
  'kddi',
  'softbank',
  'gmo internet',
  'kt corp',
  'sk broadband',
  'lg uplus',
  'comcast',
  'xfinity',
  'verizon',
  'at&t',
  't-mobile',
  'charter',
  'spectrum',
  'cox communications',
  'rogers',
  'bell canada',
  'telus',
  'deutsche telekom',
  'vodafone',
  'orange',
  'telefonica',
  'british telecom',
  'bt plc',
  'virgin media',
  'sky uk',
  'telstra',
  'optus',
  'claro',
  'vivo',
  'telecom',
  'broadband',
  'cable',
  'fiber',
  'fibre',
  'wireless',
  'mobile',
  'communications',
  'isp',
];

export function classifyIpType(isp?: string | null): IpType {
  if (!isp || !isp.trim()) return 'unknown';
  const lower = isp.toLowerCase();
  // Check datacenter patterns first (e.g., "Viettel IDC" or "True IDC" is IDC/datacenter)
  if (DATACENTER_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'datacenter';
  }
  if (ISP_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'isp';
  }
  return 'unknown';
}

export interface QualityScoreInput {
  status: ProxyStatus;
  latencyMs: number | null;
  checkCount: number;
  successCount: number;
  anonymity: AnonymityLevel;
  supportsHttps: boolean;
  speedKbps: number | null;
  siteMatrix: Record<string, boolean>;
  ipType?: IpType;
}

export function computeQualityScore(input: QualityScoreInput): {
  score: number;
  grade: QualityGrade;
} {
  if (input.status === 'dead') {
    return { score: 0, grade: 'C' };
  }
  if (input.status === 'unchecked' && input.latencyMs === null) {
    return { score: 0, grade: 'C' };
  }

  // 1. Latency score (max 30)
  let latencyPts = 8;
  if (input.latencyMs !== null) {
    if (input.latencyMs <= 100) latencyPts = 30;
    else if (input.latencyMs <= 200) latencyPts = 26;
    else if (input.latencyMs <= 350) latencyPts = 21;
    else if (input.latencyMs <= 600) latencyPts = 14;
    else if (input.latencyMs <= 1000) latencyPts = 8;
    else latencyPts = 4;
  }

  // 2. Historical Uptime score (max 30)
  let uptimePts = 20;
  if (input.checkCount > 0) {
    const ratio = Math.min(1, Math.max(0, input.successCount / input.checkCount));
    // Slight confidence ramp for 1 check vs multi-check stability
    const confidence = input.checkCount >= 3 ? 1 : 0.92;
    uptimePts = Math.round(ratio * 30 * confidence);
  }

  // 3. Anonymity score (max 20)
  let anonPts = 10;
  if (input.anonymity === 'elite') anonPts = 20;
  else if (input.anonymity === 'anonymous') anonPts = 14;
  else if (input.anonymity === 'transparent') anonPts = 4;

  // 4. Capabilities: HTTPS + Bandwidth Speed + Site Reachability Matrix (max 20)
  let capPts = 0;
  if (input.supportsHttps) capPts += 8;

  if (input.speedKbps !== null && input.speedKbps > 0) {
    if (input.speedKbps >= 3000) capPts += 6;
    else if (input.speedKbps >= 1000) capPts += 5;
    else if (input.speedKbps >= 300) capPts += 3;
    else capPts += 1;
  } else if (input.supportsHttps) {
    capPts += 2; // Neutral baseline before bandwidth benchmark is run
  }

  const matrixVals = Object.values(input.siteMatrix || {});
  if (matrixVals.length > 0) {
    const passRatio = matrixVals.filter(Boolean).length / matrixVals.length;
    capPts += Math.round(passRatio * 6);
  } else if (input.supportsHttps) {
    capPts += 2; // Neutral baseline before site matrix is run
  }

  // Small residential/ISP bonus (capped at 100)
  const ispBonus = input.ipType === 'isp' ? 3 : 0;

  const score = Math.min(100, Math.max(0, latencyPts + uptimePts + anonPts + capPts + ispBonus));
  const grade: QualityGrade = score >= 85 ? 'S' : score >= 70 ? 'A' : score >= 50 ? 'B' : 'C';
  return { score, grade };
}
