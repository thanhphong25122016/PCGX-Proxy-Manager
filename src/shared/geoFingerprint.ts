import { GeoFingerprintProfile } from './types';
import { normalizeCountryCode } from './regions';

const COUNTRY_FINGERPRINTS: Record<string, { timezone: string; locale: string; acceptLanguage: string }> = {
  US: { timezone: 'America/New_York', locale: 'en-US', acceptLanguage: 'en-US,en;q=0.9' },
  CA: { timezone: 'America/Toronto', locale: 'en-CA', acceptLanguage: 'en-CA,en;q=0.9,fr-CA;q=0.7' },
  GB: { timezone: 'Europe/London', locale: 'en-GB', acceptLanguage: 'en-GB,en;q=0.9' },
  DE: { timezone: 'Europe/Berlin', locale: 'de-DE', acceptLanguage: 'de-DE,de;q=0.9,en-US;q=0.7' },
  FR: { timezone: 'Europe/Paris', locale: 'fr-FR', acceptLanguage: 'fr-FR,fr;q=0.9,en-US;q=0.7' },
  NL: { timezone: 'Europe/Amsterdam', locale: 'nl-NL', acceptLanguage: 'nl-NL,nl;q=0.9,en-US;q=0.7' },
  IT: { timezone: 'Europe/Rome', locale: 'it-IT', acceptLanguage: 'it-IT,it;q=0.9,en;q=0.7' },
  ES: { timezone: 'Europe/Madrid', locale: 'es-ES', acceptLanguage: 'es-ES,es;q=0.9,en;q=0.7' },
  PL: { timezone: 'Europe/Warsaw', locale: 'pl-PL', acceptLanguage: 'pl-PL,pl;q=0.9,en;q=0.7' },
  SE: { timezone: 'Europe/Stockholm', locale: 'sv-SE', acceptLanguage: 'sv-SE,sv;q=0.9,en;q=0.7' },
  CH: { timezone: 'Europe/Zurich', locale: 'de-CH', acceptLanguage: 'de-CH,de;q=0.9,en;q=0.7' },
  RU: { timezone: 'Europe/Moscow', locale: 'ru-RU', acceptLanguage: 'ru-RU,ru;q=0.9,en;q=0.6' },
  UA: { timezone: 'Europe/Kyiv', locale: 'uk-UA', acceptLanguage: 'uk-UA,uk;q=0.9,en;q=0.6' },
  JP: { timezone: 'Asia/Tokyo', locale: 'ja-JP', acceptLanguage: 'ja-JP,ja;q=0.9,en-US;q=0.7' },
  KR: { timezone: 'Asia/Seoul', locale: 'ko-KR', acceptLanguage: 'ko-KR,ko;q=0.9,en-US;q=0.7' },
  SG: { timezone: 'Asia/Singapore', locale: 'en-SG', acceptLanguage: 'en-SG,en;q=0.9' },
  VN: { timezone: 'Asia/Ho_Chi_Minh', locale: 'vi-VN', acceptLanguage: 'vi-VN,vi;q=0.9,en-US;q=0.7' },
  TH: { timezone: 'Asia/Bangkok', locale: 'th-TH', acceptLanguage: 'th-TH,th;q=0.9,en;q=0.7' },
  ID: { timezone: 'Asia/Jakarta', locale: 'id-ID', acceptLanguage: 'id-ID,id;q=0.9,en;q=0.7' },
  MY: { timezone: 'Asia/Kuala_Lumpur', locale: 'ms-MY', acceptLanguage: 'ms-MY,ms;q=0.9,en;q=0.8' },
  PH: { timezone: 'Asia/Manila', locale: 'en-PH', acceptLanguage: 'en-PH,en;q=0.9' },
  HK: { timezone: 'Asia/Hong_Kong', locale: 'zh-HK', acceptLanguage: 'zh-HK,zh;q=0.9,en;q=0.8' },
  TW: { timezone: 'Asia/Taipei', locale: 'zh-TW', acceptLanguage: 'zh-TW,zh;q=0.9,en;q=0.7' },
  CN: { timezone: 'Asia/Shanghai', locale: 'zh-CN', acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.6' },
  IN: { timezone: 'Asia/Kolkata', locale: 'en-IN', acceptLanguage: 'en-IN,en;q=0.9,hi;q=0.7' },
  AU: { timezone: 'Australia/Sydney', locale: 'en-AU', acceptLanguage: 'en-AU,en;q=0.9' },
  NZ: { timezone: 'Pacific/Auckland', locale: 'en-NZ', acceptLanguage: 'en-NZ,en;q=0.9' },
  BR: { timezone: 'America/Sao_Paulo', locale: 'pt-BR', acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.6' },
  AR: { timezone: 'America/Argentina/Buenos_Aires', locale: 'es-AR', acceptLanguage: 'es-AR,es;q=0.9,en;q=0.6' },
  MX: { timezone: 'America/Mexico_City', locale: 'es-MX', acceptLanguage: 'es-MX,es;q=0.9,en;q=0.6' },
  AE: { timezone: 'Asia/Dubai', locale: 'ar-AE', acceptLanguage: 'ar-AE,ar;q=0.9,en;q=0.8' },
  TR: { timezone: 'Europe/Istanbul', locale: 'tr-TR', acceptLanguage: 'tr-TR,tr;q=0.9,en;q=0.7' },
  ZA: { timezone: 'Africa/Johannesburg', locale: 'en-ZA', acceptLanguage: 'en-ZA,en;q=0.9' },
};

export function getGeoFingerprint(countryCode?: string | null, timezoneHint?: string): GeoFingerprintProfile {
  const cc = normalizeCountryCode(countryCode);
  const entry = COUNTRY_FINGERPRINTS[cc];
  if (entry) {
    return {
      countryCode: cc,
      timezone: timezoneHint || entry.timezone,
      locale: entry.locale,
      acceptLanguage: entry.acceptLanguage,
    };
  }
  return {
    countryCode: cc,
    timezone: timezoneHint || 'UTC',
    locale: 'en-US',
    acceptLanguage: 'en-US,en;q=0.9',
  };
}
