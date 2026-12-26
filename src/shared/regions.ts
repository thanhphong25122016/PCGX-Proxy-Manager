import { RegionCode } from './types';

export interface RegionInfo {
  code: RegionCode;
  label: string;
  englishLabel: string;
  order: number;
}

export const REGIONS: RegionInfo[] = [
  { code: 'SEA', label: 'Đông Nam Á', englishLabel: 'Southeast Asia', order: 1 },
  { code: 'APAC', label: 'Đông Á & TBD', englishLabel: 'Asia-Pacific', order: 2 },
  { code: 'EU', label: 'Châu Âu', englishLabel: 'Europe', order: 3 },
  { code: 'NA', label: 'Bắc Mỹ', englishLabel: 'North America', order: 4 },
  { code: 'SA', label: 'Nam Mỹ', englishLabel: 'South America', order: 5 },
  { code: 'MEA', label: 'Trung Đông & Châu Phi', englishLabel: 'Middle East & Africa', order: 6 },
  { code: 'OTHER', label: 'Khu vực khác / Chưa rõ', englishLabel: 'Other / Unknown', order: 7 },
];

export const REGION_LABELS: Record<RegionCode, string> = REGIONS.reduce(
  (acc, item) => {
    acc[item.code] = item.label;
    return acc;
  },
  {} as Record<RegionCode, string>,
);

const SEA_COUNTRIES = new Set([
  'VN', 'SG', 'TH', 'ID', 'MY', 'PH', 'KH', 'LA', 'MM', 'BN', 'TL',
]);

const APAC_COUNTRIES = new Set([
  'JP', 'KR', 'HK', 'TW', 'CN', 'MO', 'IN', 'PK', 'BD', 'LK', 'NP', 'BT', 'MV',
  'AU', 'NZ', 'FJ', 'PG', 'MN', 'KZ', 'UZ', 'KG', 'TJ', 'TM', 'AF',
]);

const EU_COUNTRIES = new Set([
  'DE', 'GB', 'FR', 'NL', 'IT', 'ES', 'PL', 'SE', 'NO', 'FI', 'DK', 'CH', 'AT',
  'BE', 'IE', 'PT', 'CZ', 'RO', 'HU', 'BG', 'GR', 'HR', 'SK', 'SI', 'LT', 'LV',
  'EE', 'UA', 'RU', 'BY', 'MD', 'RS', 'BA', 'ME', 'MK', 'AL', 'IS', 'LU', 'MT',
  'CY', 'GE', 'AM', 'AZ',
]);

const NA_COUNTRIES = new Set([
  'US', 'CA', 'MX', 'GT', 'BZ', 'SV', 'HN', 'NI', 'CR', 'PA', 'CU', 'DO', 'HT',
  'JM', 'TT', 'BS', 'BB', 'PR',
]);

const SA_COUNTRIES = new Set([
  'BR', 'AR', 'CL', 'CO', 'PE', 'VE', 'EC', 'BO', 'PY', 'UY', 'GY', 'SR',
]);

const MEA_COUNTRIES = new Set([
  'AE', 'SA', 'TR', 'IL', 'QA', 'KW', 'BH', 'OM', 'JO', 'LB', 'IQ', 'IR', 'YE',
  'SY', 'PS', 'EG', 'ZA', 'NG', 'KE', 'MA', 'DZ', 'TN', 'LY', 'GH', 'ET', 'TZ',
  'UG', 'SN', 'CM', 'CI', 'AO', 'MZ', 'ZW', 'BW', 'NA', 'MU', 'SC', 'RW', 'SD',
]);

export const COUNTRY_NAMES_VI: Record<string, string> = {
  VN: 'Việt Nam',
  SG: 'Singapore',
  TH: 'Thái Lan',
  ID: 'Indonesia',
  MY: 'Malaysia',
  PH: 'Philippines',
  KH: 'Campuchia',
  LA: 'Lào',
  MM: 'Myanmar',
  BN: 'Brunei',
  JP: 'Nhật Bản',
  KR: 'Hàn Quốc',
  HK: 'Hồng Kông',
  TW: 'Đài Loan',
  CN: 'Trung Quốc',
  IN: 'Ấn Độ',
  AU: 'Úc',
  NZ: 'New Zealand',
  PK: 'Pakistan',
  BD: 'Bangladesh',
  KZ: 'Kazakhstan',
  DE: 'Đức',
  GB: 'Vương quốc Anh',
  FR: 'Pháp',
  NL: 'Hà Lan',
  IT: 'Ý',
  ES: 'Tây Ban Nha',
  PL: 'Ba Lan',
  SE: 'Thụy Điển',
  NO: 'Na Uy',
  FI: 'Phần Lan',
  DK: 'Đan Mạch',
  CH: 'Thụy Sĩ',
  AT: 'Áo',
  BE: 'Bỉ',
  IE: 'Ireland',
  PT: 'Bồ Đào Nha',
  CZ: 'Séc',
  RO: 'Romania',
  HU: 'Hungary',
  BG: 'Bulgaria',
  GR: 'Hy Lạp',
  UA: 'Ukraine',
  RU: 'Nga',
  LU: 'Luxembourg',
  MD: 'Moldova',
  RS: 'Serbia',
  SK: 'Slovakia',
  LT: 'Litva',
  LV: 'Latvia',
  EE: 'Estonia',
  US: 'Hoa Kỳ',
  CA: 'Canada',
  MX: 'Mexico',
  PA: 'Panama',
  BR: 'Brazil',
  AR: 'Argentina',
  CL: 'Chile',
  CO: 'Colombia',
  PE: 'Peru',
  EC: 'Ecuador',
  VE: 'Venezuela',
  UY: 'Uruguay',
  AE: 'UAE',
  SA: 'Ả Rập Xê Út',
  TR: 'Thổ Nhĩ Kỳ',
  IL: 'Israel',
  QA: 'Qatar',
  EG: 'Ai Cập',
  ZA: 'Nam Phi',
  NG: 'Nigeria',
  KE: 'Kenya',
  MA: 'Maroc',
  IR: 'Iran',
  IQ: 'Iraq',
  XX: 'Chưa xác định',
};

export function normalizeCountryCode(code?: string | null): string {
  if (!code) return 'XX';
  const clean = code.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(clean)) return clean;
  return 'XX';
}

export function getRegionForCountry(countryCode?: string | null): RegionCode {
  const cc = normalizeCountryCode(countryCode);
  if (SEA_COUNTRIES.has(cc)) return 'SEA';
  if (APAC_COUNTRIES.has(cc)) return 'APAC';
  if (EU_COUNTRIES.has(cc)) return 'EU';
  if (NA_COUNTRIES.has(cc)) return 'NA';
  if (SA_COUNTRIES.has(cc)) return 'SA';
  if (MEA_COUNTRIES.has(cc)) return 'MEA';
  return 'OTHER';
}

export function getCountryName(countryCode?: string | null): string {
  const cc = normalizeCountryCode(countryCode);
  if (COUNTRY_NAMES_VI[cc]) return COUNTRY_NAMES_VI[cc];
  try {
    const display = new Intl.DisplayNames(['vi', 'en'], { type: 'region' });
    const resolved = display.of(cc);
    if (resolved && resolved !== cc) return resolved;
  } catch {
    // Fallback to code
  }
  return cc === 'XX' ? 'Chưa xác định' : cc;
}

export function countryCodeToFlag(countryCode?: string | null): string {
  const cc = normalizeCountryCode(countryCode);
  if (cc === 'XX') return '🌐';
  const base = 0x1f1e6;
  const first = cc.charCodeAt(0) - 65;
  const second = cc.charCodeAt(1) - 65;
  if (first < 0 || first > 25 || second < 0 || second > 25) return '🌐';
  return String.fromCodePoint(base + first, base + second);
}
