import { AnonymityLevel, IpType, ProxyRecord, QualityGrade } from '../../shared/types';

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'Chưa kiểm tra';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'Vừa xong';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Vừa xong';
  if (mins < 60) return `${mins} phút trước`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} giờ trước`;
  const days = Math.floor(hrs / 24);
  return `${days} ngày trước`;
}

export function getStaleMinutes(proxy: Pick<ProxyRecord, 'lastCheckedAt' | 'lastUsedAt'>): number {
  const checked = proxy.lastCheckedAt ? new Date(proxy.lastCheckedAt).getTime() : 0;
  const used = proxy.lastUsedAt ? new Date(proxy.lastUsedAt).getTime() : 0;
  const latest = Math.max(checked, used);
  if (!latest) return 999_999;
  return Math.max(0, Math.floor((Date.now() - latest) / 60_000));
}

export function getStalenessBadge(proxy: ProxyRecord): {
  label: string;
  tone: 'success' | 'warning' | 'danger';
} {
  if (proxy.status === 'dead') {
    return { label: 'Ngừng hoạt động', tone: 'danger' };
  }
  const mins = getStaleMinutes(proxy);
  if (mins < 30) return { label: 'Mới kiểm tra', tone: 'success' };
  if (mins < 360) return { label: 'Cần kiểm tra lại', tone: 'warning' };
  return { label: 'Lâu chưa dùng', tone: 'danger' };
}

export function getPingColor(latencyMs: number | null): string {
  if (latencyMs === null) return 'var(--text-muted)';
  if (latencyMs < 200) return 'var(--success)';
  if (latencyMs < 550) return 'var(--warning)';
  return 'var(--danger)';
}

export function getUptimePercent(proxy: Pick<ProxyRecord, 'checkCount' | 'successCount'>): number {
  if (proxy.checkCount <= 0) return 0;
  return Math.round((proxy.successCount / proxy.checkCount) * 100);
}

export function formatAnonymityLabel(anon: AnonymityLevel): string {
  if (anon === 'elite') return 'Elite';
  if (anon === 'anonymous') return 'Anonymous';
  if (anon === 'transparent') return 'Transparent';
  return 'Chưa rõ';
}

export function formatSpeed(speedKbps: number | null | undefined): string {
  if (speedKbps == null || !Number.isFinite(speedKbps) || speedKbps <= 0) return '—';
  if (speedKbps >= 1024) {
    return `${(speedKbps / 1024).toFixed(1)} MB/s`;
  }
  return `${Math.round(speedKbps)} KB/s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatIpTypeLabel(ipType: IpType | undefined): string {
  if (ipType === 'isp') return 'ISP';
  if (ipType === 'datacenter') return 'DC';
  return '—';
}

export function getGradeColor(grade: QualityGrade): string {
  if (grade === 'S') return 'var(--success)';
  if (grade === 'A') return 'var(--accent)';
  if (grade === 'B') return 'var(--warning)';
  return 'var(--text-muted)';
}
