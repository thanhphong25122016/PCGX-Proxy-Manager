import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import {
  AnonymityLevel,
  AppSettings,
  BrowserWorkspace,
  BrowserWorkspaceTab,
  CheckHistoryRecord,
  DashboardAnalytics,
  DashboardStats,
  FullBackupSnapshot,
  GeoCountryBucket,
  GeoRegionBucket,
  IpType,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxyRecord,
  ProxySource,
  ProxySourceType,
  ProxyStatus,
  QualityGrade,
  RegionCode,
} from '../../shared/types';
import {
  REGIONS,
  REGION_LABELS,
  countryCodeToFlag,
  getCountryName,
  getRegionForCountry,
  normalizeCountryCode,
} from '../../shared/regions';
import { makeProxyId } from '../../shared/parser';
import { DEFAULT_PROXY_SOURCES } from '../harvester/sources';
import { classifyIpType, computeQualityScore } from '../tester/quality';

export const DEFAULT_SETTINGS: AppSettings = {
  autoRecheckFavoritesMinutes: 0,
  autoHarvestIntervalMinutes: 0,
  autoCleanDeadAfterFailures: 3,
  defaultStaleThresholdMinutes: 120,
  defaultConcurrency: 60,
  defaultTcpTimeoutMs: 2500,
  defaultRequestTimeoutMs: 6000,
  minimizeToTray: true,
  autoDisableSystemProxyOnExit: true,
  homeUrl: 'https://whoer.net',
  customJudges: [],
  matrixTargets: [
    { key: 'google', label: 'Google', url: 'https://www.google.com/generate_204' },
    { key: 'cloudflare', label: 'Cloudflare', url: 'https://1.1.1.1/cdn-cgi/trace' },
    { key: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/generate_204' },
  ],
  bookmarks: [
    { id: 'bm-whoer', label: 'whoer.net', url: 'https://whoer.net' },
    { id: 'bm-bleaks', label: 'browserleaks.com', url: 'https://browserleaks.com/webrtc' },
    { id: 'bm-ipleak', label: 'ipleak.net', url: 'https://ipleak.net' },
    { id: 'bm-google', label: 'google.com', url: 'https://www.google.com' },
  ],
  gateway: {
    enabled: false,
    httpPort: 10808,
    socksPort: 10809,
    routingMode: 'sticky',
    poolFilter: 'grade-sa',
    rotateIntervalMinutes: 5,
    rotateEveryRequests: 20,
    autoFailover: true,
    pinnedProxyId: null,
  },
};

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function resolveSqlWasmPath(): string {
  const candidates = [
    path.join(__dirname, '../../../node_modules/sql.js/dist/sql-wasm.wasm'),
    path.join(process.cwd(), 'node_modules/sql.js/dist/sql-wasm.wasm'),
  ];
  if (typeof process.resourcesPath === 'string') {
    candidates.unshift(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked/node_modules/sql.js/dist/sql-wasm.wasm',
      ),
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return require.resolve('sql.js/dist/sql-wasm.wasm');
}

async function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const wasmPath = resolveSqlWasmPath();
    sqlJsPromise = initSqlJs({
      locateFile: () => wasmPath,
    });
  }
  return sqlJsPromise;
}

export interface UpsertProxyInput {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  countryCode?: string;
  countryName?: string;
  region?: RegionCode;
  city?: string;
  isp?: string;
  ipType?: IpType;
  anonymity?: AnonymityLevel;
  supportsHttps?: boolean;
  status: ProxyStatus;
  latencyMs?: number | null;
  speedKbps?: number | null;
  siteMatrix?: Record<string, boolean>;
  sources?: string[];
  isFavorite?: boolean;
  alias?: string;
  tags?: string[];
  notes?: string;
  checkedAt?: string | null;
  incrementCheck?: boolean;
}

export class ProxyDatabase {
  private db!: Database;
  private dbPath: string | null;
  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;

  private constructor(dbPath: string | null) {
    this.dbPath = dbPath;
  }

  static async open(dbPath: string | null): Promise<ProxyDatabase> {
    const instance = new ProxyDatabase(dbPath);
    const SQL = await getSqlJs();

    if (dbPath && fs.existsSync(dbPath)) {
      const fileBytes = fs.readFileSync(dbPath);
      instance.db = new SQL.Database(fileBytes);
    } else {
      instance.db = new SQL.Database();
    }

    instance.initSchema();
    instance.migrateSchemaV2();
    instance.seedDefaultSources();
    instance.saveNow();
    return instance;
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS proxies (
        id TEXT PRIMARY KEY,
        protocol TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        username TEXT,
        password TEXT,
        country_code TEXT NOT NULL DEFAULT 'XX',
        country_name TEXT NOT NULL DEFAULT 'Chưa xác định',
        region TEXT NOT NULL DEFAULT 'OTHER',
        city TEXT NOT NULL DEFAULT '',
        isp TEXT NOT NULL DEFAULT '',
        ip_type TEXT NOT NULL DEFAULT 'unknown',
        anonymity TEXT NOT NULL DEFAULT 'unknown',
        supports_https INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'unchecked',
        latency_ms INTEGER,
        prev_latency_ms INTEGER,
        speed_kbps INTEGER,
        quality_score INTEGER NOT NULL DEFAULT 0,
        quality_grade TEXT NOT NULL DEFAULT 'C',
        site_matrix_json TEXT NOT NULL DEFAULT '{}',
        check_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        is_favorite INTEGER NOT NULL DEFAULT 0,
        alias TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        sources_json TEXT NOT NULL DEFAULT '[]',
        first_seen_at TEXT NOT NULL,
        last_checked_at TEXT,
        last_used_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_proxies_status ON proxies(status);
      CREATE INDEX IF NOT EXISTS idx_proxies_region_country ON proxies(region, country_code);
      CREATE INDEX IF NOT EXISTS idx_proxies_fav ON proxies(is_favorite);
      CREATE INDEX IF NOT EXISTS idx_proxies_latency ON proxies(latency_ms);
      CREATE INDEX IF NOT EXISTS idx_proxies_last_checked ON proxies(last_checked_at);

      CREATE TABLE IF NOT EXISTS proxy_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'text',
        default_protocol TEXT NOT NULL DEFAULT 'http',
        enabled INTEGER NOT NULL DEFAULT 1,
        total_fetched INTEGER NOT NULL DEFAULT 0,
        total_alive INTEGER NOT NULL DEFAULT 0,
        last_fetched_at TEXT
      );

      CREATE TABLE IF NOT EXISTS check_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        proxy_id TEXT NOT NULL,
        target_url TEXT NOT NULL,
        status TEXT NOT NULL,
        latency_ms INTEGER,
        error_message TEXT,
        checked_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_check_history_proxy ON check_history(proxy_id, checked_at DESC);

      CREATE TABLE IF NOT EXISTS browser_workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tabs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
    `);
  }

  /**
   * Additive V2 schema migration for upgrading existing v1.0 SQLite databases seamlessly.
   */
  private migrateSchemaV2(): void {
    const cols = this.queryAll<{ name: string }>(`PRAGMA table_info(proxies)`).map((c) =>
      String(c.name),
    );
    const colSet = new Set(cols);

    if (!colSet.has('ip_type')) {
      this.db.run(`ALTER TABLE proxies ADD COLUMN ip_type TEXT NOT NULL DEFAULT 'unknown'`);
    }
    if (!colSet.has('speed_kbps')) {
      this.db.run(`ALTER TABLE proxies ADD COLUMN speed_kbps INTEGER`);
    }
    if (!colSet.has('quality_score')) {
      this.db.run(`ALTER TABLE proxies ADD COLUMN quality_score INTEGER NOT NULL DEFAULT 0`);
    }
    if (!colSet.has('quality_grade')) {
      this.db.run(`ALTER TABLE proxies ADD COLUMN quality_grade TEXT NOT NULL DEFAULT 'C'`);
    }
    if (!colSet.has('site_matrix_json')) {
      this.db.run(`ALTER TABLE proxies ADD COLUMN site_matrix_json TEXT NOT NULL DEFAULT '{}'`);
    }

    this.db.run(`CREATE INDEX IF NOT EXISTS idx_proxies_quality ON proxies(quality_score DESC)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_proxies_grade ON proxies(quality_grade)`);
  }

  private seedDefaultSources(): void {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO proxy_sources (id, name, url, source_type, default_protocol, enabled)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    try {
      for (const s of DEFAULT_PROXY_SOURCES) {
        stmt.run([s.id, s.name, s.url, s.sourceType, s.defaultProtocol, s.enabled ? 1 : 0]);
      }
    } finally {
      stmt.free();
    }
  }

  private scheduleSave(): void {
    if (!this.dbPath) return;
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 350);
  }

  saveNow(): void {
    if (!this.dbPath) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  close(): void {
    if (this.dirty) {
      this.saveNow();
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.db.close();
  }

  private queryAll<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  private queryOne<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): T | null {
    const rows = this.queryAll<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  private mapProxyRow(row: Record<string, unknown>): ProxyRecord {
    return {
      id: String(row.id),
      protocol: String(row.protocol) as ProxyProtocol,
      host: String(row.host),
      port: Number(row.port),
      username: row.username != null ? String(row.username) : null,
      password: row.password != null ? String(row.password) : null,
      countryCode: String(row.country_code),
      countryName: String(row.country_name),
      region: String(row.region) as RegionCode,
      city: String(row.city ?? ''),
      isp: String(row.isp ?? ''),
      ipType: (String(row.ip_type ?? 'unknown') as IpType) || 'unknown',
      anonymity: String(row.anonymity ?? 'unknown') as AnonymityLevel,
      supportsHttps: Number(row.supports_https) === 1,
      status: String(row.status) as ProxyStatus,
      latencyMs: row.latency_ms != null ? Number(row.latency_ms) : null,
      prevLatencyMs: row.prev_latency_ms != null ? Number(row.prev_latency_ms) : null,
      speedKbps: row.speed_kbps != null ? Number(row.speed_kbps) : null,
      qualityScore: Number(row.quality_score ?? 0),
      qualityGrade: (String(row.quality_grade ?? 'C') as QualityGrade) || 'C',
      siteMatrix: safeParseJsonRecord(row.site_matrix_json),
      checkCount: Number(row.check_count ?? 0),
      successCount: Number(row.success_count ?? 0),
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      isFavorite: Number(row.is_favorite) === 1,
      alias: String(row.alias ?? ''),
      tags: safeParseJsonArray(row.tags_json),
      notes: String(row.notes ?? ''),
      sources: safeParseJsonArray(row.sources_json),
      firstSeenAt: String(row.first_seen_at),
      lastCheckedAt: row.last_checked_at != null ? String(row.last_checked_at) : null,
      lastUsedAt: row.last_used_at != null ? String(row.last_used_at) : null,
    };
  }

  getProxyById(id: string): ProxyRecord | null {
    const row = this.queryOne(`SELECT * FROM proxies WHERE id = ?`, [id]);
    return row ? this.mapProxyRow(row) : null;
  }

  upsertProxy(input: UpsertProxyInput): ProxyRecord {
    const now = new Date().toISOString();
    const id = makeProxyId(input.protocol, input.host, input.port);
    const existing = this.getProxyById(id);

    const countryCode = normalizeCountryCode(input.countryCode ?? existing?.countryCode ?? 'XX');
    const countryName = input.countryName || existing?.countryName || getCountryName(countryCode);
    const region = input.region ?? getRegionForCountry(countryCode);
    const city = input.city ?? existing?.city ?? '';
    const isp = input.isp ?? existing?.isp ?? '';
    const ipType: IpType =
      input.ipType && input.ipType !== 'unknown'
        ? input.ipType
        : existing?.ipType && existing.ipType !== 'unknown'
          ? existing.ipType
          : classifyIpType(isp);

    const anonymity = input.anonymity ?? existing?.anonymity ?? 'unknown';
    const supportsHttps =
      input.supportsHttps !== undefined
        ? input.supportsHttps
        : (existing?.supportsHttps ?? input.protocol === 'https');

    const mergedSources = Array.from(
      new Set([...(existing?.sources ?? []), ...(input.sources ?? [])].filter(Boolean)),
    );

    const incrementCheck = input.incrementCheck ?? input.status !== 'unchecked';
    const checkCount = (existing?.checkCount ?? 0) + (incrementCheck ? 1 : 0);
    const successCount =
      (existing?.successCount ?? 0) + (incrementCheck && input.status === 'alive' ? 1 : 0);
    const consecutiveFailures = !incrementCheck
      ? (existing?.consecutiveFailures ?? 0)
      : input.status === 'alive'
        ? 0
        : (existing?.consecutiveFailures ?? 0) + 1;

    const prevLatencyMs =
      existing?.latencyMs !== undefined && existing?.latencyMs !== null
        ? existing.latencyMs
        : (input.latencyMs ?? null);
    const latencyMs =
      input.status === 'alive'
        ? (input.latencyMs ?? existing?.latencyMs ?? null)
        : (existing?.latencyMs ?? null);

    const speedKbps =
      input.speedKbps !== undefined ? input.speedKbps : (existing?.speedKbps ?? null);

    const siteMatrix: Record<string, boolean> =
      input.siteMatrix !== undefined
        ? { ...(existing?.siteMatrix ?? {}), ...input.siteMatrix }
        : (existing?.siteMatrix ?? {});

    const { score: qualityScore, grade: qualityGrade } = computeQualityScore({
      status: input.status,
      latencyMs,
      checkCount,
      successCount,
      anonymity,
      supportsHttps,
      speedKbps,
      siteMatrix,
      ipType,
    });

    const checkedAt =
      input.checkedAt !== undefined
        ? input.checkedAt
        : incrementCheck
          ? now
          : (existing?.lastCheckedAt ?? null);

    const username = input.username !== undefined ? input.username : (existing?.username ?? null);
    const password = input.password !== undefined ? input.password : (existing?.password ?? null);
    const isFavorite = input.isFavorite ?? existing?.isFavorite ?? false;
    const alias = input.alias ?? existing?.alias ?? '';
    const tags = input.tags ?? existing?.tags ?? [];
    const notes = input.notes ?? existing?.notes ?? '';
    const firstSeenAt = existing?.firstSeenAt ?? now;
    const lastUsedAt = existing?.lastUsedAt ?? null;

    this.db.run(
      `INSERT INTO proxies (
        id, protocol, host, port, username, password,
        country_code, country_name, region, city, isp, ip_type,
        anonymity, supports_https, status, latency_ms, prev_latency_ms,
        speed_kbps, quality_score, quality_grade, site_matrix_json,
        check_count, success_count, consecutive_failures,
        is_favorite, alias, tags_json, notes, sources_json,
        first_seen_at, last_checked_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        username = excluded.username,
        password = excluded.password,
        country_code = excluded.country_code,
        country_name = excluded.country_name,
        region = excluded.region,
        city = excluded.city,
        isp = excluded.isp,
        ip_type = excluded.ip_type,
        anonymity = excluded.anonymity,
        supports_https = excluded.supports_https,
        status = excluded.status,
        latency_ms = excluded.latency_ms,
        prev_latency_ms = excluded.prev_latency_ms,
        speed_kbps = excluded.speed_kbps,
        quality_score = excluded.quality_score,
        quality_grade = excluded.quality_grade,
        site_matrix_json = excluded.site_matrix_json,
        check_count = excluded.check_count,
        success_count = excluded.success_count,
        consecutive_failures = excluded.consecutive_failures,
        is_favorite = excluded.is_favorite,
        alias = excluded.alias,
        tags_json = excluded.tags_json,
        notes = excluded.notes,
        sources_json = excluded.sources_json,
        last_checked_at = excluded.last_checked_at`,
      [
        id,
        input.protocol,
        input.host.toLowerCase(),
        input.port,
        username,
        password,
        countryCode,
        countryName,
        region,
        city,
        isp,
        ipType,
        anonymity,
        supportsHttps ? 1 : 0,
        input.status,
        latencyMs,
        prevLatencyMs,
        speedKbps,
        qualityScore,
        qualityGrade,
        JSON.stringify(siteMatrix),
        checkCount,
        successCount,
        consecutiveFailures,
        isFavorite ? 1 : 0,
        alias,
        JSON.stringify(tags),
        notes,
        JSON.stringify(mergedSources),
        firstSeenAt,
        checkedAt,
        lastUsedAt,
      ],
    );

    this.scheduleSave();
    return this.getProxyById(id)!;
  }

  updateProxyMeta(
    id: string,
    patch: { isFavorite?: boolean; alias?: string; tags?: string[]; notes?: string },
  ): ProxyRecord | null {
    const existing = this.getProxyById(id);
    if (!existing) return null;

    this.db.run(
      `UPDATE proxies
       SET is_favorite = ?, alias = ?, tags_json = ?, notes = ?
       WHERE id = ?`,
      [
        (patch.isFavorite ?? existing.isFavorite) ? 1 : 0,
        patch.alias ?? existing.alias,
        JSON.stringify(patch.tags ?? existing.tags),
        patch.notes ?? existing.notes,
        id,
      ],
    );
    this.scheduleSave();
    return this.getProxyById(id);
  }

  markProxyUsed(id: string): void {
    const now = new Date().toISOString();
    this.db.run(`UPDATE proxies SET last_used_at = ? WHERE id = ?`, [now, id]);
    this.scheduleSave();
  }

  deleteProxy(id: string): boolean {
    const existing = this.getProxyById(id);
    if (!existing) return false;
    this.db.run(`DELETE FROM proxies WHERE id = ?`, [id]);
    this.db.run(`DELETE FROM check_history WHERE proxy_id = ?`, [id]);
    this.scheduleSave();
    return true;
  }

  cleanDeadProxies(keepFavorites = true, minConsecutiveFailures = 0): number {
    const conds = [`status = 'dead'`];
    const params: unknown[] = [];
    if (keepFavorites) conds.push(`is_favorite = 0`);
    if (minConsecutiveFailures > 0) {
      conds.push(`consecutive_failures >= ?`);
      params.push(minConsecutiveFailures);
    }
    const where = conds.join(' AND ');
    const countRow = this.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM proxies WHERE ${where}`,
      params,
    );
    const removed = Number(countRow?.cnt ?? 0);
    if (removed > 0) {
      this.db.run(`DELETE FROM proxies WHERE ${where}`, params as (string | number)[]);
      this.scheduleSave();
    }
    return removed;
  }

  listProxies(filter: ProxyFilterQuery = {}): { items: ProxyRecord[]; total: number } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.region && filter.region !== 'ALL') {
      conditions.push(`region = ?`);
      params.push(filter.region);
    }
    if (filter.countryCode && filter.countryCode !== 'ALL') {
      conditions.push(`country_code = ?`);
      params.push(filter.countryCode.toUpperCase());
    }
    if (filter.protocol && filter.protocol !== 'ALL') {
      conditions.push(`protocol = ?`);
      params.push(filter.protocol);
    }
    if (filter.anonymity && filter.anonymity !== 'ALL') {
      conditions.push(`anonymity = ?`);
      params.push(filter.anonymity);
    }
    if (filter.status && filter.status !== 'ALL') {
      conditions.push(`status = ?`);
      params.push(filter.status);
    }
    if (filter.grade && filter.grade !== 'ALL') {
      if (filter.grade === 'SA') {
        conditions.push(`quality_grade IN ('S', 'A')`);
      } else {
        conditions.push(`quality_grade = ?`);
        params.push(filter.grade);
      }
    }
    if (filter.ipType && filter.ipType !== 'ALL') {
      conditions.push(`ip_type = ?`);
      params.push(filter.ipType);
    }
    if (filter.siteKey && filter.siteKey.trim()) {
      conditions.push(`site_matrix_json LIKE ?`);
      params.push(`%"${filter.siteKey.trim()}":true%`);
    }
    if (filter.maxLatencyMs && filter.maxLatencyMs > 0) {
      conditions.push(`latency_ms IS NOT NULL AND latency_ms <= ?`);
      params.push(filter.maxLatencyMs);
    }
    if (filter.minSpeedKbps && filter.minSpeedKbps > 0) {
      conditions.push(`speed_kbps IS NOT NULL AND speed_kbps >= ?`);
      params.push(filter.minSpeedKbps);
    }
    if (filter.httpsOnly) {
      conditions.push(`supports_https = 1`);
    }
    if (filter.favoritesOnly) {
      conditions.push(`is_favorite = 1`);
    }
    if (filter.staleMinMinutes && filter.staleMinMinutes > 0) {
      const cutoff = new Date(Date.now() - filter.staleMinMinutes * 60_000).toISOString();
      conditions.push(
        `(
          (last_checked_at IS NULL AND last_used_at IS NULL)
          OR MAX(COALESCE(last_checked_at, ''), COALESCE(last_used_at, '')) <= ?
        )`,
      );
      params.push(cutoff);
    }
    if (filter.search && filter.search.trim()) {
      const pattern = `%${filter.search.trim().toLowerCase()}%`;
      conditions.push(
        `(LOWER(host) LIKE ? OR CAST(port AS TEXT) LIKE ? OR LOWER(country_name) LIKE ? OR LOWER(country_code) LIKE ? OR LOWER(city) LIKE ? OR LOWER(isp) LIKE ? OR LOWER(alias) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(notes) LIKE ?)`,
      );
      for (let i = 0; i < 9; i++) params.push(pattern);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const totalRow = this.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM proxies ${where}`,
      params,
    );
    const total = Number(totalRow?.cnt ?? 0);

    const dir = filter.sortDir === 'desc' ? 'DESC' : 'ASC';
    let orderClause = `ORDER BY quality_score DESC, supports_https DESC, CASE WHEN latency_ms IS NULL THEN 999999 ELSE latency_ms END ASC`;
    if (filter.sortBy === 'latency') {
      orderClause = `ORDER BY CASE WHEN latency_ms IS NULL THEN 1 ELSE 0 END ASC, latency_ms ${dir}, quality_score DESC`;
    } else if (filter.sortBy === 'quality') {
      orderClause = `ORDER BY quality_score ${dir}, supports_https DESC, CASE WHEN latency_ms IS NULL THEN 999999 ELSE latency_ms END ASC`;
    } else if (filter.sortBy === 'speed') {
      orderClause = `ORDER BY CASE WHEN speed_kbps IS NULL THEN 1 ELSE 0 END ASC, speed_kbps ${dir}, CASE WHEN latency_ms IS NULL THEN 999999 ELSE latency_ms END ASC`;
    } else if (filter.sortBy === 'lastChecked') {
      orderClause = `ORDER BY COALESCE(last_checked_at, '') ${dir}`;
    } else if (filter.sortBy === 'uptime') {
      orderClause = `ORDER BY CASE WHEN check_count = 0 THEN 0 ELSE (CAST(success_count AS REAL) / check_count) END ${dir}`;
    } else if (filter.sortBy === 'country') {
      orderClause = `ORDER BY country_name ${dir}, quality_score DESC, CASE WHEN latency_ms IS NULL THEN 999999 ELSE latency_ms END ASC`;
    } else if (filter.sortBy === 'firstSeen') {
      orderClause = `ORDER BY first_seen_at ${dir}`;
    } else if (filter.sortBy === 'host') {
      orderClause = `ORDER BY host ${dir}, port ${dir}`;
    }

    const limit = Math.min(Math.max(filter.limit ?? 500, 1), 2000);
    const offset = Math.max(filter.offset ?? 0, 0);

    const rows = this.queryAll(
      `SELECT * FROM proxies ${where} ${orderClause} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: rows.map((r) => this.mapProxyRow(r)),
      total,
    };
  }

  markProxyFailed(id: string): ProxyRecord | null {
    const existing = this.getProxyById(id);
    if (!existing) return null;
    const nextFailures = existing.consecutiveFailures + 1;
    const nextStatus = nextFailures >= 2 ? 'dead' : existing.status;
    return this.upsertProxy({
      protocol: existing.protocol,
      host: existing.host,
      port: existing.port,
      status: nextStatus,
      latencyMs: nextStatus === 'dead' ? null : existing.latencyMs,
      incrementCheck: true,
    });
  }

  getStaleCandidates(thresholdMinutes: number, scope: 'stale' | 'favorites' | 'all'): ProxyRecord[] {
    if (scope === 'favorites') {
      return this.listProxies({ favoritesOnly: true, limit: 2000, sortBy: 'lastChecked', sortDir: 'asc' }).items;
    }
    if (scope === 'all') {
      return this.listProxies({ limit: 2000, sortBy: 'lastChecked', sortDir: 'asc' }).items;
    }
    return this.listProxies({
      status: 'alive',
      staleMinMinutes: thresholdMinutes,
      limit: 2000,
      sortBy: 'lastChecked',
      sortDir: 'asc',
    }).items;
  }

  getGeoTree(): GeoRegionBucket[] {
    const rows = this.queryAll<{
      region: string;
      country_code: string;
      country_name: string;
      alive_cnt: number;
      total_cnt: number;
    }>(
      `SELECT
        region,
        country_code,
        country_name,
        SUM(CASE WHEN status = 'alive' THEN 1 ELSE 0 END) AS alive_cnt,
        COUNT(*) AS total_cnt
       FROM proxies
       GROUP BY region, country_code, country_name
       ORDER BY alive_cnt DESC, country_name ASC`,
    );

    const regionMap = new Map<RegionCode, GeoRegionBucket>();
    for (const def of REGIONS) {
      regionMap.set(def.code, {
        region: def.code,
        label: def.label,
        aliveCount: 0,
        totalCount: 0,
        countries: [],
      });
    }

    for (const row of rows) {
      const reg = (row.region as RegionCode) || 'OTHER';
      const bucket = regionMap.get(reg) ?? {
        region: 'OTHER' as RegionCode,
        label: REGION_LABELS.OTHER,
        aliveCount: 0,
        totalCount: 0,
        countries: [],
      };
      const aliveCount = Number(row.alive_cnt ?? 0);
      const totalCount = Number(row.total_cnt ?? 0);
      bucket.aliveCount += aliveCount;
      bucket.totalCount += totalCount;

      const countryBucket: GeoCountryBucket = {
        countryCode: String(row.country_code),
        countryName: String(row.country_name),
        flag: countryCodeToFlag(String(row.country_code)),
        region: reg,
        aliveCount,
        totalCount,
      };
      bucket.countries.push(countryBucket);
      regionMap.set(reg, bucket);
    }

    return REGIONS.map((r) => regionMap.get(r.code)!).filter(
      (b) => b.totalCount > 0 || b.region !== 'OTHER',
    );
  }

  getStats(realIp: string | null): DashboardStats {
    const counts = this.queryOne<{
      total: number;
      alive: number;
      dead: number;
      fav: number;
      grade_s: number;
      grade_a: number;
      isp_cnt: number;
      avg_lat: number | null;
      avg_spd: number | null;
    }>(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'alive' THEN 1 ELSE 0 END) AS alive,
        SUM(CASE WHEN status = 'dead' THEN 1 ELSE 0 END) AS dead,
        SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) AS fav,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'S' THEN 1 ELSE 0 END) AS grade_s,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'A' THEN 1 ELSE 0 END) AS grade_a,
        SUM(CASE WHEN status = 'alive' AND ip_type = 'isp' THEN 1 ELSE 0 END) AS isp_cnt,
        AVG(CASE WHEN status = 'alive' AND latency_ms IS NOT NULL THEN latency_ms END) AS avg_lat,
        AVG(CASE WHEN status = 'alive' AND speed_kbps IS NOT NULL THEN speed_kbps END) AS avg_spd
       FROM proxies`,
    );

    const countStale = (mins: number): number => {
      const cutoff = new Date(Date.now() - mins * 60_000).toISOString();
      const row = this.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM proxies
         WHERE status = 'alive' AND (
           (last_checked_at IS NULL AND last_used_at IS NULL)
           OR MAX(COALESCE(last_checked_at, ''), COALESCE(last_used_at, '')) <= ?
         )`,
        [cutoff],
      );
      return Number(row?.cnt ?? 0);
    };

    const settings = this.getSettings();
    const lastScanAt = this.getKv<string | null>('last_scan_at', null);

    return {
      totalProxies: Number(counts?.total ?? 0),
      aliveProxies: Number(counts?.alive ?? 0),
      deadProxies: Number(counts?.dead ?? 0),
      favoriteProxies: Number(counts?.fav ?? 0),
      gradeSCount: Number(counts?.grade_s ?? 0),
      gradeACount: Number(counts?.grade_a ?? 0),
      ispCount: Number(counts?.isp_cnt ?? 0),
      avgLatencyMs: counts?.avg_lat != null ? Math.round(Number(counts.avg_lat)) : null,
      avgSpeedKbps: counts?.avg_spd != null ? Math.round(Number(counts.avg_spd)) : null,
      staleCount30m: countStale(30),
      staleCount2h: countStale(120),
      staleCount6h: countStale(360),
      staleCount24h: countStale(1440),
      realIp,
      lastScanAt,
      autoRecheckFavoritesMinutes: settings.autoRecheckFavoritesMinutes,
      autoHarvestIntervalMinutes: settings.autoHarvestIntervalMinutes,
    };
  }

  getAnalytics(): DashboardAnalytics {
    const lat = this.queryOne<{
      u100: number;
      b100_300: number;
      b300_600: number;
      o600: number;
      gs: number;
      ga: number;
      gb: number;
      gc: number;
    }>(
      `SELECT
        SUM(CASE WHEN status = 'alive' AND latency_ms IS NOT NULL AND latency_ms < 100 THEN 1 ELSE 0 END) AS u100,
        SUM(CASE WHEN status = 'alive' AND latency_ms >= 100 AND latency_ms < 300 THEN 1 ELSE 0 END) AS b100_300,
        SUM(CASE WHEN status = 'alive' AND latency_ms >= 300 AND latency_ms < 600 THEN 1 ELSE 0 END) AS b300_600,
        SUM(CASE WHEN status = 'alive' AND latency_ms >= 600 THEN 1 ELSE 0 END) AS o600,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'S' THEN 1 ELSE 0 END) AS gs,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'A' THEN 1 ELSE 0 END) AS ga,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'B' THEN 1 ELSE 0 END) AS gb,
        SUM(CASE WHEN status = 'alive' AND quality_grade = 'C' THEN 1 ELSE 0 END) AS gc
       FROM proxies`,
    );

    const sources = this.listSources()
      .map((s) => ({
        id: s.id,
        name: s.name,
        totalFetched: s.totalFetched,
        totalAlive: s.totalAlive,
        yieldPct:
          s.totalFetched > 0 ? Math.round((s.totalAlive / s.totalFetched) * 1000) / 10 : 0,
        enabled: s.enabled,
      }))
      .sort((a, b) => b.yieldPct - a.yieldPct || b.totalAlive - a.totalAlive)
      .slice(0, 8);

    return {
      latencyBuckets: {
        under100: Number(lat?.u100 ?? 0),
        from100To300: Number(lat?.b100_300 ?? 0),
        from300To600: Number(lat?.b300_600 ?? 0),
        over600: Number(lat?.o600 ?? 0),
      },
      gradeDistribution: {
        S: Number(lat?.gs ?? 0),
        A: Number(lat?.ga ?? 0),
        B: Number(lat?.gb ?? 0),
        C: Number(lat?.gc ?? 0),
      },
      topSources: sources,
      regions: this.getGeoTree(),
    };
  }

  // ---- Sources ----

  listSources(): ProxySource[] {
    const rows = this.queryAll(`SELECT * FROM proxy_sources ORDER BY enabled DESC, name ASC`);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      url: String(r.url),
      sourceType: String(r.source_type) as ProxySourceType,
      defaultProtocol: String(r.default_protocol) as ProxyProtocol | 'mixed',
      enabled: Number(r.enabled) === 1,
      totalFetched: Number(r.total_fetched ?? 0),
      totalAlive: Number(r.total_alive ?? 0),
      lastFetchedAt: r.last_fetched_at != null ? String(r.last_fetched_at) : null,
    }));
  }

  addSource(input: {
    id?: string;
    name: string;
    url: string;
    sourceType: ProxySourceType;
    defaultProtocol: ProxyProtocol | 'mixed';
    enabled?: boolean;
  }): ProxySource {
    const id = input.id || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.db.run(
      `INSERT OR REPLACE INTO proxy_sources (id, name, url, source_type, default_protocol, enabled)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.name.trim(),
        input.url.trim(),
        input.sourceType,
        input.defaultProtocol,
        input.enabled === false ? 0 : 1,
      ],
    );
    this.scheduleSave();
    return this.listSources().find((s) => s.id === id)!;
  }

  updateSource(id: string, patch: { enabled?: boolean; name?: string; url?: string }): ProxySource | null {
    const existing = this.listSources().find((s) => s.id === id);
    if (!existing) return null;
    this.db.run(
      `UPDATE proxy_sources SET enabled = ?, name = ?, url = ? WHERE id = ?`,
      [
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        patch.name ?? existing.name,
        patch.url ?? existing.url,
        id,
      ],
    );
    this.scheduleSave();
    return this.listSources().find((s) => s.id === id) ?? null;
  }

  deleteSource(id: string): boolean {
    const existing = this.listSources().find((s) => s.id === id);
    if (!existing) return false;
    this.db.run(`DELETE FROM proxy_sources WHERE id = ?`, [id]);
    this.scheduleSave();
    return true;
  }

  recordSourceStats(id: string, fetchedDelta: number, aliveDelta: number): void {
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE proxy_sources
       SET total_fetched = total_fetched + ?,
           total_alive = total_alive + ?,
           last_fetched_at = ?
       WHERE id = ?`,
      [fetchedDelta, aliveDelta, now, id],
    );
    this.scheduleSave();
  }

  // ---- Check History ----

  addCheckHistory(entry: {
    proxyId: string;
    targetUrl: string;
    status: 'alive' | 'dead';
    latencyMs: number | null;
    errorMessage?: string | null;
    checkedAt?: string;
  }): void {
    this.db.run(
      `INSERT INTO check_history (proxy_id, target_url, status, latency_ms, error_message, checked_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        entry.proxyId,
        entry.targetUrl,
        entry.status,
        entry.latencyMs,
        entry.errorMessage ?? null,
        entry.checkedAt ?? new Date().toISOString(),
      ],
    );
    this.db.run(
      `DELETE FROM check_history WHERE id NOT IN (SELECT id FROM check_history ORDER BY id DESC LIMIT 5000)`,
    );
    this.scheduleSave();
  }

  getCheckHistory(proxyId: string, limit = 25): CheckHistoryRecord[] {
    const rows = this.queryAll(
      `SELECT * FROM check_history WHERE proxy_id = ? ORDER BY checked_at DESC LIMIT ?`,
      [proxyId, limit],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      proxyId: String(r.proxy_id),
      targetUrl: String(r.target_url),
      status: String(r.status) as 'alive' | 'dead',
      latencyMs: r.latency_ms != null ? Number(r.latency_ms) : null,
      errorMessage: r.error_message != null ? String(r.error_message) : null,
      checkedAt: String(r.checked_at),
    }));
  }

  // ---- Workspaces ----

  listWorkspaces(): BrowserWorkspace[] {
    const rows = this.queryAll(`SELECT * FROM browser_workspaces ORDER BY updated_at DESC`);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      tabs: safeParseJson<BrowserWorkspaceTab[]>(r.tabs_json, []),
      updatedAt: String(r.updated_at),
    }));
  }

  saveWorkspace(input: { id?: string; name: string; tabs: BrowserWorkspaceTab[] }): BrowserWorkspace {
    const id = input.id || `ws-${Date.now()}`;
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO browser_workspaces (id, name, tabs_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, tabs_json = excluded.tabs_json, updated_at = excluded.updated_at`,
      [id, input.name.trim(), JSON.stringify(input.tabs), now],
    );
    this.scheduleSave();
    return this.listWorkspaces().find((w) => w.id === id)!;
  }

  deleteWorkspace(id: string): boolean {
    const exists = this.listWorkspaces().some((w) => w.id === id);
    if (!exists) return false;
    this.db.run(`DELETE FROM browser_workspaces WHERE id = ?`, [id]);
    this.scheduleSave();
    return true;
  }

  // ---- Settings & Full Snapshot Backup ----

  getKv<T>(key: string, fallback: T): T {
    const row = this.queryOne<{ value_json: string }>(`SELECT value_json FROM app_kv WHERE key = ?`, [
      key,
    ]);
    if (!row) return fallback;
    return safeParseJson<T>(row.value_json, fallback);
  }

  setKv(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO app_kv (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      [key, JSON.stringify(value)],
    );
    this.scheduleSave();
  }

  getSettings(): AppSettings {
    const stored = this.getKv<Partial<AppSettings>>('app_settings', {});
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      gateway: {
        ...DEFAULT_SETTINGS.gateway,
        ...(stored.gateway ?? {}),
      },
      matrixTargets:
        Array.isArray(stored.matrixTargets) && stored.matrixTargets.length > 0
          ? stored.matrixTargets
          : DEFAULT_SETTINGS.matrixTargets,
      bookmarks:
        Array.isArray(stored.bookmarks) && stored.bookmarks.length > 0
          ? stored.bookmarks
          : DEFAULT_SETTINGS.bookmarks,
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    const merged: AppSettings = {
      ...current,
      ...patch,
      gateway: patch.gateway ? { ...current.gateway, ...patch.gateway } : current.gateway,
    };
    this.setKv('app_settings', merged);
    return merged;
  }

  exportFullBackup(): FullBackupSnapshot {
    return {
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      proxies: this.listProxies({ status: 'ALL', limit: 2000 }).items,
      sources: this.listSources(),
      workspaces: this.listWorkspaces(),
      settings: this.getSettings(),
    };
  }

  importFullBackup(snapshot: Partial<FullBackupSnapshot>): {
    proxiesRestored: number;
    sourcesRestored: number;
    workspacesRestored: number;
  } {
    let proxiesRestored = 0;
    let sourcesRestored = 0;
    let workspacesRestored = 0;

    if (Array.isArray(snapshot.proxies)) {
      for (const p of snapshot.proxies) {
        if (!p || !p.host || !p.port || !p.protocol) continue;
        this.upsertProxy({
          protocol: p.protocol,
          host: p.host,
          port: p.port,
          username: p.username,
          password: p.password,
          countryCode: p.countryCode,
          countryName: p.countryName,
          region: p.region,
          city: p.city,
          isp: p.isp,
          ipType: p.ipType,
          anonymity: p.anonymity,
          supportsHttps: p.supportsHttps,
          status: p.status ?? 'unchecked',
          latencyMs: p.latencyMs,
          speedKbps: p.speedKbps,
          siteMatrix: p.siteMatrix,
          isFavorite: p.isFavorite,
          alias: p.alias,
          tags: p.tags,
          notes: p.notes,
          sources: p.sources,
          checkedAt: p.lastCheckedAt,
          incrementCheck: false,
        });
        proxiesRestored += 1;
      }
    }

    if (Array.isArray(snapshot.sources)) {
      for (const s of snapshot.sources) {
        if (!s || !s.name || !s.url) continue;
        this.addSource({
          id: s.id,
          name: s.name,
          url: s.url,
          sourceType: s.sourceType ?? 'text',
          defaultProtocol: s.defaultProtocol ?? 'http',
          enabled: s.enabled,
        });
        sourcesRestored += 1;
      }
    }

    if (Array.isArray(snapshot.workspaces)) {
      for (const w of snapshot.workspaces) {
        if (!w || !w.name || !Array.isArray(w.tabs)) continue;
        this.saveWorkspace({ id: w.id, name: w.name, tabs: w.tabs });
        workspacesRestored += 1;
      }
    }

    if (snapshot.settings && typeof snapshot.settings === 'object') {
      this.updateSettings(snapshot.settings);
    }

    this.saveNow();
    return { proxiesRestored, sourcesRestored, workspacesRestored };
  }
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeParseJsonArray(raw: unknown): string[] {
  const parsed = safeParseJson<unknown>(raw, []);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

function safeParseJsonRecord(raw: unknown): Record<string, boolean> {
  const parsed = safeParseJson<unknown>(raw, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    out[k] = Boolean(v);
  }
  return out;
}
