import { EventEmitter } from 'node:events';
import {
  AppSettings,
  BenchmarkProgress,
  DashboardStats,
  ProxyCandidate,
  ProxyFilterQuery,
  ProxyProtocol,
  ProxyRecord,
  ProxySource,
  RealtimeEvent,
  RecheckConfig,
  RecheckItemResult,
  RecheckProgress,
  RegionCode,
  ScanConfig,
  ScanLogEntry,
  ScanProgress,
} from '../shared/types';
import { formatProxyUrl, makeProxyId, parseProxyText } from '../shared/parser';
import { countryCodeToFlag } from '../shared/regions';
import { ProxyDatabase } from './db/database';
import { LocalProxyGateway } from './gateway/localGateway';
import { lookupGeo } from './geo/geoip';
import {
  fetchFromSource,
  sortSourcesByReliability,
} from './harvester/harvester';
import { benchmarkProxy } from './tester/benchmark';
import { requestViaProxy } from './tester/proxyClient';
import { detectRealPublicIp, isValidJudgeResponse, verifyProxy } from './tester/verifier';

const MAX_RECENT_LOGS = 120;

export class ProxyManagerEngine extends EventEmitter {
  readonly db: ProxyDatabase;
  readonly gateway: LocalProxyGateway;
  private realIp: string | null = null;
  private scanAbort: AbortController | null = null;
  private scanPaused = false;
  private scanResumeResolvers: Array<() => void> = [];
  private recheckAbort: AbortController | null = null;
  private recheckPaused = false;
  private recheckResumeResolvers: Array<() => void> = [];
  private benchmarkAbort: AbortController | null = null;
  private autoRecheckTimer: NodeJS.Timeout | null = null;
  private autoHarvestTimer: NodeJS.Timeout | null = null;

  private scanProgress: ScanProgress = this.createIdleScanProgress();
  private recheckProgress: RecheckProgress = this.createIdleRecheckProgress();
  private benchmarkProgress: BenchmarkProgress = this.createIdleBenchmarkProgress();

  constructor(db: ProxyDatabase) {
    super();
    this.db = db;
    this.gateway = new LocalProxyGateway(db);
    this.gateway.on('status', (status) => {
      this.emitRealtime({ type: 'gateway:status', payload: status });
    });
    this.configureSchedulers();
  }

  static async create(dbPath: string | null): Promise<ProxyManagerEngine> {
    const db = await ProxyDatabase.open(dbPath);
    const engine = new ProxyManagerEngine(db);
    void engine.refreshRealIp();
    return engine;
  }

  private emitRealtime(event: RealtimeEvent): void {
    this.emit('realtime', event);
  }

  private createIdleScanProgress(): ScanProgress {
    return {
      running: false,
      paused: false,
      phase: 'idle',
      startedAt: null,
      finishedAt: null,
      totalSources: 0,
      completedSources: 0,
      rawFetched: 0,
      deduplicated: 0,
      testedCount: 0,
      tcpPassed: 0,
      aliveFound: 0,
      deadCount: 0,
      ratePerSec: 0,
      recentLogs: [],
    };
  }

  private createIdleRecheckProgress(): RecheckProgress {
    return {
      running: false,
      paused: false,
      startedAt: null,
      finishedAt: null,
      targetUrl: '',
      total: 0,
      completed: 0,
      alive: 0,
      dead: 0,
      revived: 0,
      newlyDead: 0,
      results: [],
    };
  }

  private createIdleBenchmarkProgress(): BenchmarkProgress {
    return {
      running: false,
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
      startedAt: null,
      finishedAt: null,
    };
  }

  private appendScanLog(level: ScanLogEntry['level'], message: string): void {
    const entry: ScanLogEntry = {
      ts: new Date().toISOString(),
      level,
      message,
    };
    this.scanProgress.recentLogs.unshift(entry);
    if (this.scanProgress.recentLogs.length > MAX_RECENT_LOGS) {
      this.scanProgress.recentLogs.length = MAX_RECENT_LOGS;
    }
  }

  async refreshRealIp(): Promise<string | null> {
    try {
      this.realIp = await detectRealPublicIp();
    } catch {
      this.realIp = null;
    }
    this.emitStats();
    return this.realIp;
  }

  getRealIp(): string | null {
    return this.realIp;
  }

  getStats(): DashboardStats {
    return this.db.getStats(this.realIp);
  }

  emitStats(): void {
    this.emitRealtime({ type: 'stats:updated', payload: this.getStats() });
  }

  getScanProgress(): ScanProgress {
    return { ...this.scanProgress, recentLogs: [...this.scanProgress.recentLogs] };
  }

  getRecheckProgress(): RecheckProgress {
    return { ...this.recheckProgress, results: [...this.recheckProgress.results] };
  }

  getBenchmarkProgress(): BenchmarkProgress {
    return { ...this.benchmarkProgress };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const updated = this.db.updateSettings(patch);
    this.configureSchedulers();
    this.emitStats();
    return updated;
  }

  private configureSchedulers(): void {
    if (this.autoRecheckTimer) {
      clearInterval(this.autoRecheckTimer);
      this.autoRecheckTimer = null;
    }
    if (this.autoHarvestTimer) {
      clearInterval(this.autoHarvestTimer);
      this.autoHarvestTimer = null;
    }

    const settings = this.db.getSettings();

    // 1. Periodic Favorites Health Re-check
    const recheckMins = settings.autoRecheckFavoritesMinutes;
    if (recheckMins && recheckMins >= 5) {
      this.autoRecheckTimer = setInterval(() => {
        if (!this.scanProgress.running && !this.recheckProgress.running) {
          void this.startRecheck({
            scope: 'favorites',
            staleThresholdMinutes: settings.defaultStaleThresholdMinutes,
            targetUrl: '',
            concurrency: Math.min(settings.defaultConcurrency, 30),
            timeoutMs: settings.defaultRequestTimeoutMs,
            checkHttps: true,
          });
        }
      }, recheckMins * 60_000);
      this.autoRecheckTimer.unref?.();
    }

    // 2. Periodic Auto-Harvest + Dead Cleanup
    const harvestMins = settings.autoHarvestIntervalMinutes;
    if (harvestMins && harvestMins >= 30) {
      this.autoHarvestTimer = setInterval(() => {
        if (!this.scanProgress.running && !this.recheckProgress.running) {
          if (settings.autoCleanDeadAfterFailures > 0) {
            this.db.cleanDeadProxies(true, settings.autoCleanDeadAfterFailures);
          }
          void this.startScan({
            concurrency: settings.defaultConcurrency,
            tcpTimeoutMs: settings.defaultTcpTimeoutMs,
            requestTimeoutMs: settings.defaultRequestTimeoutMs,
            checkHttps: true,
            saveAliveOnly: true,
          });
        }
      }, harvestMins * 60_000);
      this.autoHarvestTimer.unref?.();
    }
  }

  // =========================================================
  // STREAMING DISCOVERY & ACTIVE VERIFICATION PIPELINE
  // =========================================================

  async startScan(partialConfig?: Partial<ScanConfig>): Promise<ScanProgress> {
    if (this.scanProgress.running) {
      return this.getScanProgress();
    }

    const settings = this.db.getSettings();
    const config: ScanConfig = {
      sourceIds: partialConfig?.sourceIds,
      protocols: partialConfig?.protocols,
      concurrency: Math.min(Math.max(partialConfig?.concurrency ?? settings.defaultConcurrency, 5), 200),
      tcpTimeoutMs: Math.min(Math.max(partialConfig?.tcpTimeoutMs ?? settings.defaultTcpTimeoutMs, 800), 10000),
      requestTimeoutMs: Math.min(Math.max(partialConfig?.requestTimeoutMs ?? settings.defaultRequestTimeoutMs, 2000), 20000),
      checkHttps: partialConfig?.checkHttps ?? true,
      saveAliveOnly: partialConfig?.saveAliveOnly ?? true,
      maxCandidatesPerSource: Math.min(Math.max(partialConfig?.maxCandidatesPerSource ?? 400, 20), 2500),
    };

    let sources = this.db.listSources().filter((s) => s.enabled);
    if (config.sourceIds && config.sourceIds.length > 0) {
      const wanted = new Set(config.sourceIds);
      sources = this.db.listSources().filter((s) => wanted.has(s.id));
    }
    sources = sortSourcesByReliability(sources);

    this.scanAbort = new AbortController();
    this.scanPaused = false;
    this.scanResumeResolvers = [];

    this.scanProgress = {
      running: true,
      paused: false,
      phase: 'fetching',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      totalSources: sources.length,
      completedSources: 0,
      rawFetched: 0,
      deduplicated: 0,
      testedCount: 0,
      tcpPassed: 0,
      aliveFound: 0,
      deadCount: 0,
      ratePerSec: 0,
      recentLogs: [],
    };

    this.appendScanLog(
      'info',
      `Khởi chạy phiên dò tìm từ ${sources.length} nguồn (${config.concurrency} luồng đồng thời, TCP ${config.tcpTimeoutMs}ms).`,
    );
    this.emitScanProgress();

    // Run pipeline in background so API call responds immediately
    void this.executeScanPipeline(sources, config, this.scanAbort.signal);

    return this.getScanProgress();
  }

  pauseScan(): ScanProgress {
    if (this.scanProgress.running && !this.scanPaused) {
      this.scanPaused = true;
      this.scanProgress.paused = true;
      this.appendScanLog('warn', 'Đã tạm dừng đường ống kiểm thử.');
      this.emitScanProgress();
    }
    return this.getScanProgress();
  }

  resumeScan(): ScanProgress {
    if (this.scanProgress.running && this.scanPaused) {
      this.scanPaused = false;
      this.scanProgress.paused = false;
      const resolvers = this.scanResumeResolvers.splice(0);
      for (const resolve of resolvers) resolve();
      this.appendScanLog('info', 'Tiếp tục đường ống kiểm thử.');
      this.emitScanProgress();
    }
    return this.getScanProgress();
  }

  stopScan(): ScanProgress {
    if (this.scanProgress.running) {
      this.scanAbort?.abort();
      if (this.scanPaused) {
        this.scanPaused = false;
        const resolvers = this.scanResumeResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      }
      this.scanProgress.running = false;
      this.scanProgress.paused = false;
      this.scanProgress.phase = 'stopped';
      this.scanProgress.finishedAt = new Date().toISOString();
      this.appendScanLog('warn', 'Người dùng đã dừng hẳn phiên dò tìm.');
      this.emitScanProgress();
    }
    return this.getScanProgress();
  }

  private async waitIfPaused(signal: AbortSignal): Promise<void> {
    if (!this.scanPaused || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => resolve();
      signal.addEventListener('abort', onAbort, { once: true });
      this.scanResumeResolvers.push(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  private async executeScanPipeline(
    sources: ProxySource[],
    config: ScanConfig,
    signal: AbortSignal,
  ): Promise<void> {
    const startedMs = Date.now();
    if (!this.realIp) {
      await this.refreshRealIp();
    }

    const queue: Array<{ candidate: ProxyCandidate; sources: Set<string> }> = [];
    const seenKeys = new Map<string, { candidate: ProxyCandidate; sources: Set<string> }>();
    const sourceAliveCounters = new Map<string, number>();
    const sourceFetchedCounters = new Map<string, number>();
    let fetchingDone = false;
    const queueWaiters: Array<() => void> = [];

    const notifyQueue = () => {
      const list = queueWaiters.splice(0);
      for (const fn of list) fn();
    };

    const allowedProtocols =
      config.protocols && config.protocols.length > 0 ? new Set(config.protocols) : null;

    // Periodic progress emitter (every 400ms) to keep WebSocket traffic smooth
    const progressTicker = setInterval(() => {
      if (signal.aborted) return;
      const elapsedSec = Math.max((Date.now() - startedMs) / 1000, 0.25);
      this.scanProgress.ratePerSec = Math.round(this.scanProgress.testedCount / elapsedSec);
      this.emitScanProgress();
    }, 400);

    // Producer: Fetch sources (4 concurrent fetchers) and stream unique candidates straight into queue
    const producerPromise = (async () => {
      const sourceQueue = [...sources];
      const fetcherWorkers = Array.from({ length: Math.min(4, Math.max(sources.length, 1)) }, async () => {
        while (sourceQueue.length > 0 && !signal.aborted) {
          const src = sourceQueue.shift();
          if (!src) break;
          const res = await fetchFromSource(src, {
            timeoutMs: 12000,
            maxCandidates: config.maxCandidatesPerSource,
            signal,
          });
          if (signal.aborted) break;

          this.scanProgress.completedSources += 1;
          if (res.error) {
            this.appendScanLog('warn', `[Nguồn] ${src.name} lỗi: ${res.error}`);
          } else {
            const fetchedCount = res.candidates.length;
            this.scanProgress.rawFetched += fetchedCount;
            sourceFetchedCounters.set(src.id, fetchedCount);
            let added = 0;

            for (const c of res.candidates) {
              if (allowedProtocols && !allowedProtocols.has(c.protocol)) continue;
              const key = makeProxyId(c.protocol, c.host, c.port);
              const existing = seenKeys.get(key);
              if (!existing) {
                const item = { candidate: c, sources: new Set([src.id]) };
                seenKeys.set(key, item);
                queue.push(item);
                added += 1;
              } else {
                existing.sources.add(src.id);
              }
            }
            this.scanProgress.deduplicated = seenKeys.size;
            this.appendScanLog(
              'info',
              `[Nguồn] ${src.name}: tải ${fetchedCount} ứng viên (+${added} mới sau khử trùng lặp).`,
            );
            if (added > 0) {
              this.scanProgress.phase = 'verifying';
              notifyQueue();
            }
          }
        }
      });

      await Promise.all(fetcherWorkers);
      fetchingDone = true;
      notifyQueue();
    })();

    // Consumers: Async verification worker pool
    const consumerWorkers = Array.from({ length: config.concurrency }, async () => {
      while (!signal.aborted) {
        await this.waitIfPaused(signal);
        if (signal.aborted) break;

        const nextItem = queue.shift();
        if (!nextItem) {
          if (fetchingDone) break;
          await new Promise<void>((resolve) => {
            const onAbort = () => resolve();
            signal.addEventListener('abort', onAbort, { once: true });
            queueWaiters.push(() => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });
          continue;
        }

        const { candidate, sources: candidateSources } = nextItem;
        const result = await verifyProxy(candidate, {
          tcpTimeoutMs: config.tcpTimeoutMs,
          requestTimeoutMs: config.requestTimeoutMs,
          checkHttps: config.checkHttps,
          realIp: this.realIp,
          signal,
        });
        if (signal.aborted) break;

        this.scanProgress.testedCount += 1;
        if (result.tcpPassed) this.scanProgress.tcpPassed += 1;

        if (result.alive) {
          this.scanProgress.aliveFound += 1;
          for (const srcId of candidateSources) {
            sourceAliveCounters.set(srcId, (sourceAliveCounters.get(srcId) ?? 0) + 1);
          }

          const saved = this.db.upsertProxy({
            protocol: candidate.protocol,
            host: candidate.host,
            port: candidate.port,
            username: candidate.username ?? null,
            password: candidate.password ?? null,
            countryCode: result.countryCode,
            countryName: result.countryName,
            region: result.region,
            city: result.city,
            isp: result.isp,
            anonymity: result.anonymity,
            supportsHttps: result.supportsHttps,
            status: 'alive',
            latencyMs: result.latencyMs,
            sources: Array.from(candidateSources),
            incrementCheck: true,
          });

          this.db.addCheckHistory({
            proxyId: saved.id,
            targetUrl: result.targetUrl,
            status: 'alive',
            latencyMs: result.latencyMs,
          });

          const flag = countryCodeToFlag(saved.countryCode);
          this.appendScanLog(
            'alive',
            `[SỐNG] ${saved.protocol.toUpperCase()} ${saved.host}:${saved.port} • ${flag} ${saved.countryName}${saved.city ? ` (${saved.city})` : ''} • ${saved.latencyMs}ms • ${saved.anonymity}${saved.supportsHttps ? ' • SSL' : ''}`,
          );
          this.emitRealtime({ type: 'scan:alive', payload: saved });
        } else {
          this.scanProgress.deadCount += 1;
          if (!config.saveAliveOnly) {
            this.db.upsertProxy({
              protocol: candidate.protocol,
              host: candidate.host,
              port: candidate.port,
              countryCode: result.countryCode,
              countryName: result.countryName,
              region: result.region,
              city: result.city,
              isp: result.isp,
              anonymity: result.anonymity,
              supportsHttps: false,
              status: 'dead',
              latencyMs: null,
              sources: Array.from(candidateSources),
              incrementCheck: true,
            });
          }
        }
      }
    });

    await Promise.all([producerPromise, ...consumerWorkers]);
    clearInterval(progressTicker);

    // Persist source reliability stats
    for (const [srcId, fetched] of sourceFetchedCounters.entries()) {
      this.db.recordSourceStats(srcId, fetched, sourceAliveCounters.get(srcId) ?? 0);
    }

    const finishedAt = new Date().toISOString();
    this.db.setKv('last_scan_at', finishedAt);
    this.db.saveNow();

    const elapsedSec = Math.max((Date.now() - startedMs) / 1000, 0.25);
    if (this.scanAbort?.signal === signal) {
      this.scanProgress.running = false;
      this.scanProgress.paused = false;
      this.scanProgress.finishedAt = finishedAt;
      this.scanProgress.ratePerSec = Math.round(this.scanProgress.testedCount / elapsedSec);
      this.scanProgress.phase = signal.aborted ? 'stopped' : 'completed';

      this.appendScanLog(
        'info',
        signal.aborted
          ? `Đã dừng sau khi kiểm thử ${this.scanProgress.testedCount} proxy (tìm thấy ${this.scanProgress.aliveFound} sống).`
          : `Hoàn tất! Đã kiểm thử ${this.scanProgress.testedCount} proxy — tìm thấy ${this.scanProgress.aliveFound} proxy sống và cập nhật vào Kho.`,
      );

      this.emitScanProgress();
    }
    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'scan-finished' } });
    this.emitStats();
  }

  private emitScanProgress(): void {
    this.emitRealtime({ type: 'scan:progress', payload: this.getScanProgress() });
  }

  // =========================================================
  // STALE PROXY RE-CHECK / HEALTH LAB
  // =========================================================

  async testSingleProxy(proxyId: string, targetUrl?: string): Promise<RecheckItemResult | null> {
    const existing = this.db.getProxyById(proxyId);
    if (!existing) return null;

    if (!this.realIp) {
      await this.refreshRealIp();
    }

    const settings = this.db.getSettings();
    const res = await verifyProxy(
      {
        protocol: existing.protocol,
        host: existing.host,
        port: existing.port,
        username: existing.username,
        password: existing.password,
        countryCodeHint: existing.countryCode !== 'XX' ? existing.countryCode : undefined,
        cityHint: existing.city || undefined,
        ispHint: existing.isp || undefined,
        anonymityHint: existing.anonymity,
      },
      {
        tcpTimeoutMs: settings.defaultTcpTimeoutMs,
        requestTimeoutMs: settings.defaultRequestTimeoutMs,
        checkHttps: true,
        realIp: this.realIp,
        targetUrl: targetUrl?.trim() || undefined,
      },
    );

    const checkedAt = new Date().toISOString();
    const updated = this.db.upsertProxy({
      protocol: existing.protocol,
      host: existing.host,
      port: existing.port,
      countryCode: res.countryCode,
      countryName: res.countryName,
      region: res.region,
      city: res.city || existing.city,
      isp: res.isp || existing.isp,
      anonymity: res.anonymity !== 'unknown' ? res.anonymity : existing.anonymity,
      supportsHttps: res.alive ? res.supportsHttps : existing.supportsHttps,
      status: res.alive ? 'alive' : 'dead',
      latencyMs: res.latencyMs,
      checkedAt,
      incrementCheck: true,
    });

    this.db.addCheckHistory({
      proxyId: existing.id,
      targetUrl: res.targetUrl,
      status: res.alive ? 'alive' : 'dead',
      latencyMs: res.latencyMs,
      errorMessage: res.error ?? null,
      checkedAt,
    });

    const delta =
      res.alive && res.latencyMs != null && existing.latencyMs != null
        ? res.latencyMs - existing.latencyMs
        : null;

    const item: RecheckItemResult = {
      proxyId: updated.id,
      host: updated.host,
      port: updated.port,
      protocol: updated.protocol,
      countryCode: updated.countryCode,
      countryName: updated.countryName,
      isFavorite: updated.isFavorite,
      prevStatus: existing.status,
      newStatus: res.alive ? 'alive' : 'dead',
      prevLatencyMs: existing.latencyMs,
      newLatencyMs: res.latencyMs,
      latencyDeltaMs: delta,
      error: res.error,
      checkedAt,
    };

    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'single-recheck' } });
    this.emitStats();
    return item;
  }

  async startRecheck(config: RecheckConfig): Promise<RecheckProgress> {
    if (this.recheckProgress.running) {
      return this.getRecheckProgress();
    }

    let targets: Array<{
      candidate: ProxyCandidate;
      existing: ProxyRecord | null;
    }> = [];

    if (config.scope === 'adhoc') {
      const parsed = parseProxyText(config.adhocText ?? '', {
        defaultProtocol: config.defaultProtocol ?? 'http',
      });
      targets = parsed.map((c) => {
        const id = makeProxyId(c.protocol, c.host, c.port);
        return { candidate: c, existing: this.db.getProxyById(id) };
      });
    } else if (config.scope === 'ids' && config.proxyIds?.length) {
      for (const id of config.proxyIds) {
        const p = this.db.getProxyById(id);
        if (p) {
          targets.push({
            existing: p,
            candidate: {
              protocol: p.protocol,
              host: p.host,
              port: p.port,
              username: p.username,
              password: p.password,
              countryCodeHint: p.countryCode !== 'XX' ? p.countryCode : undefined,
              cityHint: p.city || undefined,
              ispHint: p.isp || undefined,
              anonymityHint: p.anonymity,
            },
          });
        }
      }
    } else {
      const dbTargets = this.db.getStaleCandidates(
        config.staleThresholdMinutes || 120,
        config.scope === 'favorites' ? 'favorites' : config.scope === 'all' ? 'all' : 'stale',
      );
      targets = dbTargets.map((p) => ({
        existing: p,
        candidate: {
          protocol: p.protocol,
          host: p.host,
          port: p.port,
          username: p.username,
          password: p.password,
          countryCodeHint: p.countryCode !== 'XX' ? p.countryCode : undefined,
          cityHint: p.city || undefined,
          ispHint: p.isp || undefined,
          anonymityHint: p.anonymity,
        },
      }));
    }

    this.recheckAbort = new AbortController();
    this.recheckPaused = false;
    this.recheckResumeResolvers = [];

    if (targets.length === 0) {
      this.recheckProgress = {
        running: false,
        paused: false,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        targetUrl: config.targetUrl?.trim() || 'Auto Judge',
        total: 0,
        completed: 0,
        alive: 0,
        dead: 0,
        revived: 0,
        newlyDead: 0,
        results: [],
      };
      this.emitRecheckProgress();
      return this.getRecheckProgress();
    }

    this.recheckProgress = {
      running: true,
      paused: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      targetUrl: config.targetUrl?.trim() || 'Auto Judge',
      total: targets.length,
      completed: 0,
      alive: 0,
      dead: 0,
      revived: 0,
      newlyDead: 0,
      results: [],
    };
    this.emitRecheckProgress();

    void this.executeRecheckBatch(targets, config, this.recheckAbort.signal);
    return this.getRecheckProgress();
  }

  pauseRecheck(): RecheckProgress {
    if (this.recheckProgress.running && !this.recheckPaused) {
      this.recheckPaused = true;
      this.recheckProgress.paused = true;
      this.emitRecheckProgress();
    }
    return this.getRecheckProgress();
  }

  resumeRecheck(): RecheckProgress {
    if (this.recheckProgress.running && this.recheckPaused) {
      this.recheckPaused = false;
      this.recheckProgress.paused = false;
      const resolvers = this.recheckResumeResolvers.splice(0);
      for (const resolve of resolvers) resolve();
      this.emitRecheckProgress();
    }
    return this.getRecheckProgress();
  }

  stopRecheck(): RecheckProgress {
    if (this.recheckProgress.running) {
      this.recheckAbort?.abort();
      if (this.recheckPaused) {
        this.recheckPaused = false;
        const resolvers = this.recheckResumeResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      }
      this.recheckProgress.running = false;
      this.recheckProgress.paused = false;
      this.recheckProgress.finishedAt = new Date().toISOString();
      this.emitRecheckProgress();
    }
    return this.getRecheckProgress();
  }

  private async waitIfRecheckPaused(signal: AbortSignal): Promise<void> {
    if (!this.recheckPaused || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => resolve();
      signal.addEventListener('abort', onAbort, { once: true });
      this.recheckResumeResolvers.push(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  private async executeRecheckBatch(
    targets: Array<{ candidate: ProxyCandidate; existing: ProxyRecord | null }>,
    config: RecheckConfig,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.realIp) {
      await this.refreshRealIp();
    }

    const queue = [...targets];
    const workersCount = Math.min(Math.max(config.concurrency || 40, 1), 150);
    const timeoutMs = Math.min(Math.max(config.timeoutMs || 6000, 1500), 20000);
    const tcpTimeoutMs = Math.min(timeoutMs, 3000);

    const ticker = setInterval(() => {
      if (!signal.aborted) this.emitRecheckProgress();
    }, 300);

    const workers = Array.from({ length: Math.min(workersCount, Math.max(queue.length, 1)) }, async () => {
      while (queue.length > 0 && !signal.aborted) {
        await this.waitIfRecheckPaused(signal);
        if (signal.aborted) break;

        const item = queue.shift();
        if (!item) break;
        const { candidate, existing } = item;

        const res = await verifyProxy(candidate, {
          tcpTimeoutMs,
          requestTimeoutMs: timeoutMs,
          checkHttps: config.checkHttps,
          realIp: this.realIp,
          targetUrl: config.targetUrl?.trim() || undefined,
          signal,
        });
        if (signal.aborted) break;

        const checkedAt = new Date().toISOString();
        const prevStatus = existing?.status ?? 'unchecked';
        const prevLatencyMs = existing?.latencyMs ?? null;

        // Persist updates for existing proxies or newly alive ad-hoc proxies
        let savedRecord = existing;
        if (existing || res.alive) {
          savedRecord = this.db.upsertProxy({
            protocol: candidate.protocol,
            host: candidate.host,
            port: candidate.port,
            username: candidate.username ?? existing?.username ?? null,
            password: candidate.password ?? existing?.password ?? null,
            countryCode: res.countryCode,
            countryName: res.countryName,
            region: res.region,
            city: res.city || existing?.city || '',
            isp: res.isp || existing?.isp || '',
            anonymity: res.anonymity !== 'unknown' ? res.anonymity : (existing?.anonymity ?? 'unknown'),
            supportsHttps: res.alive ? res.supportsHttps : (existing?.supportsHttps ?? false),
            status: res.alive ? 'alive' : 'dead',
            latencyMs: res.latencyMs,
            sources: existing ? undefined : ['adhoc-recheck'],
            checkedAt,
            incrementCheck: true,
          });

          this.db.addCheckHistory({
            proxyId: savedRecord.id,
            targetUrl: res.targetUrl,
            status: res.alive ? 'alive' : 'dead',
            latencyMs: res.latencyMs,
            errorMessage: res.error ?? null,
            checkedAt,
          });
        }

        const latencyDeltaMs =
          res.alive && res.latencyMs != null && prevLatencyMs != null
            ? res.latencyMs - prevLatencyMs
            : null;

        const resultEntry: RecheckItemResult = {
          proxyId: makeProxyId(candidate.protocol, candidate.host, candidate.port),
          host: candidate.host,
          port: candidate.port,
          protocol: candidate.protocol,
          countryCode: savedRecord?.countryCode ?? res.countryCode,
          countryName: savedRecord?.countryName ?? res.countryName,
          isFavorite: savedRecord?.isFavorite ?? false,
          prevStatus,
          newStatus: res.alive ? 'alive' : 'dead',
          prevLatencyMs,
          newLatencyMs: res.latencyMs,
          latencyDeltaMs,
          error: res.error,
          checkedAt,
        };

        this.recheckProgress.completed += 1;
        if (res.alive) {
          this.recheckProgress.alive += 1;
          if (prevStatus === 'dead') this.recheckProgress.revived += 1;
        } else {
          this.recheckProgress.dead += 1;
          if (prevStatus === 'alive') this.recheckProgress.newlyDead += 1;
        }
        this.recheckProgress.results.unshift(resultEntry);
      }
    });

    await Promise.all(workers);
    clearInterval(ticker);

    this.db.saveNow();
    if (this.recheckAbort?.signal === signal) {
      this.recheckProgress.running = false;
      this.recheckProgress.paused = false;
      this.recheckProgress.finishedAt = new Date().toISOString();
      this.emitRecheckProgress();
    }
    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'recheck-finished' } });
    this.emitStats();
  }

  private emitRecheckProgress(): void {
    this.emitRealtime({ type: 'recheck:progress', payload: this.getRecheckProgress() });
  }

  // =========================================================
  // MANUAL IMPORT, EXPORT & SMART FAILOVER / ROTATION
  // =========================================================

  async importManualProxies(params: {
    text: string;
    defaultProtocol: ProxyProtocol;
    markFavorite?: boolean;
    tags?: string[];
    testImmediately?: boolean;
  }): Promise<{ imported: number; alive: number; proxies: ProxyRecord[] }> {
    interface ImportEntry {
      candidate: ProxyCandidate;
      alias?: string;
      tags?: string[];
      notes?: string;
      isFavorite?: boolean;
    }

    const entries: ImportEntry[] = [];
    const trimmed = params.text.trim();

    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsedJson = JSON.parse(trimmed) as unknown;
        const arr = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray((parsedJson as { proxies?: unknown[] })?.proxies)
            ? (parsedJson as { proxies: unknown[] }).proxies
            : [];
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const host = String(obj.host ?? obj.ip ?? '').trim().toLowerCase();
          const port = Number(obj.port);
          if (!host || !Number.isInteger(port) || port < 1 || port > 65535) continue;
          const rawProto = String(obj.protocol ?? params.defaultProtocol).toLowerCase();
          const protocol: ProxyProtocol =
            rawProto === 'https' || rawProto === 'socks4' || rawProto === 'socks5'
              ? rawProto
              : rawProto === 'http'
                ? 'http'
                : params.defaultProtocol;
          const itemTags = Array.isArray(obj.tags) ? obj.tags.map(String) : [];
          const mergedTags = Array.from(new Set([...itemTags, ...(params.tags ?? [])]));
          entries.push({
            candidate: {
              protocol,
              host,
              port,
              username: obj.username ? String(obj.username) : null,
              password: obj.password ? String(obj.password) : null,
              source: 'json-backup-import',
              countryCodeHint: obj.countryCode ? String(obj.countryCode) : undefined,
              cityHint: obj.city ? String(obj.city) : undefined,
              ispHint: obj.isp ? String(obj.isp) : undefined,
            },
            alias: typeof obj.alias === 'string' ? obj.alias : undefined,
            tags: mergedTags,
            notes: typeof obj.notes === 'string' ? obj.notes : undefined,
            isFavorite:
              params.markFavorite || (typeof obj.isFavorite === 'boolean' ? obj.isFavorite : undefined),
          });
        }
      } catch {
        // Fallback to plain-text parsing below
      }
    }

    if (entries.length === 0) {
      const candidates = parseProxyText(params.text, {
        defaultProtocol: params.defaultProtocol,
        source: 'manual-import',
      });
      for (const c of candidates) {
        entries.push({
          candidate: c,
          tags: params.tags,
          isFavorite: params.markFavorite,
        });
      }
    }

    const savedList: ProxyRecord[] = [];
    let aliveCount = 0;
    const settings = this.db.getSettings();
    const queue = [...entries];
    const workerCount = params.testImmediately ? Math.min(16, Math.max(queue.length, 1)) : 1;

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length > 0) {
          const entry = queue.shift();
          if (!entry) break;
          const c = entry.candidate;
          if (params.testImmediately) {
            const res = await verifyProxy(c, {
              tcpTimeoutMs: settings.defaultTcpTimeoutMs,
              requestTimeoutMs: settings.defaultRequestTimeoutMs,
              checkHttps: true,
              realIp: this.realIp,
            });
            if (res.alive) aliveCount += 1;
            const saved = this.db.upsertProxy({
              protocol: c.protocol,
              host: c.host,
              port: c.port,
              username: c.username ?? null,
              password: c.password ?? null,
              countryCode: res.countryCode,
              countryName: res.countryName,
              region: res.region,
              city: res.city,
              isp: res.isp,
              anonymity: res.anonymity,
              supportsHttps: res.supportsHttps,
              status: res.alive ? 'alive' : 'dead',
              latencyMs: res.latencyMs,
              isFavorite: entry.isFavorite,
              alias: entry.alias,
              tags: entry.tags,
              notes: entry.notes,
              sources: [c.source || 'manual-import'],
              incrementCheck: true,
            });
            savedList.push(saved);
          } else {
            const geo = await lookupGeo(c.host, c);
            const saved = this.db.upsertProxy({
              protocol: c.protocol,
              host: c.host,
              port: c.port,
              username: c.username ?? null,
              password: c.password ?? null,
              countryCode: geo.countryCode,
              countryName: geo.countryName,
              region: geo.region,
              city: geo.city,
              isp: geo.isp,
              status: 'unchecked',
              isFavorite: entry.isFavorite,
              alias: entry.alias,
              tags: entry.tags,
              notes: entry.notes,
              sources: [c.source || 'manual-import'],
              incrementCheck: false,
            });
            savedList.push(saved);
          }
        }
      }),
    );

    this.db.saveNow();
    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'manual-import' } });
    this.emitStats();
    return { imported: savedList.length, alive: aliveCount, proxies: savedList };
  }

  exportProxies(filter: ProxyFilterQuery, format: 'txt' | 'csv' | 'json'): string {
    const { items } = this.db.listProxies({ ...filter, limit: 2000, offset: 0 });
    if (format === 'json') {
      return JSON.stringify(items, null, 2);
    }
    if (format === 'csv') {
      const header =
        'protocol,host,port,username,country_code,country_name,region,city,anonymity,https,status,latency_ms,favorite,alias,notes';
      const rows = items.map((p) =>
        [
          p.protocol,
          p.host,
          p.port,
          csvEscape(p.username ?? ''),
          p.countryCode,
          csvEscape(p.countryName),
          p.region,
          csvEscape(p.city),
          p.anonymity,
          p.supportsHttps ? 'yes' : 'no',
          p.status,
          p.latencyMs ?? '',
          p.isFavorite ? 'yes' : 'no',
          csvEscape(p.alias),
          csvEscape(p.notes),
        ].join(','),
      );
      return [header, ...rows].join('\n');
    }
    return items.map((p) => formatProxyUrl(p)).join('\n');
  }

  /**
   * Build a prioritized list of candidate alive proxies for Browser Failover / Auto-Rotate:
   * prioritizes HTTPS-capable, high Quality Score, high bandwidth, low latency, and avoids
   * recently failed proxies & failing /24 subnets.
   */
  private rankAlternativeCandidates(options: {
    excludeProxyId?: string | null;
    excludeProxyIds?: string[];
    countryCode?: string;
    region?: RegionCode | 'ALL';
    sameRegionOnly?: boolean;
    requireHttps?: boolean;
  }): ProxyRecord[] {
    const excluded = new Set<string>();
    if (options.excludeProxyId) excluded.add(options.excludeProxyId);
    for (const id of options.excludeProxyIds ?? []) {
      if (id) excluded.add(id);
    }

    const failedSubnets = new Set<string>();
    for (const id of excluded) {
      const m = id.match(/(\d+\.\d+\.\d+)\.\d+/);
      if (m) failedSubnets.add(m[1]);
    }

    const allAlive = this.db.listProxies({
      status: 'alive',
      sortBy: 'quality',
      sortDir: 'desc',
      limit: 600,
    }).items;

    let candidates = allAlive.filter((p) => !excluded.has(p.id));
    if (candidates.length === 0) return [];

    // Filter by HTTPS support first if requested and HTTPS candidates exist
    if (options.requireHttps !== false) {
      const httpsOnly = candidates.filter((p) => p.supportsHttps);
      if (httpsOnly.length > 0) {
        candidates = httpsOnly;
      }
    }

    const subnetOf = (host: string) => {
      const m = host.match(/^(\d+\.\d+\.\d+)\.\d+$/);
      return m ? m[1] : '';
    };

    const scoreCandidate = (p: ProxyRecord): number => {
      let s = p.qualityScore * 10;
      if (p.supportsHttps) s += 350;
      if (p.protocol === 'socks5' || p.protocol === 'https') s += 45;
      if (p.anonymity === 'elite') s += 30;
      if (p.speedKbps && p.speedKbps > 0) s += Math.min(200, Math.round(p.speedKbps / 20));
      if (p.latencyMs != null) s += Math.max(0, 180 - Math.round(p.latencyMs / 8));
      if (p.countryCode === 'XX') s -= 120;
      // Strongly deprioritize proxies sharing a /24 subnet with a proxy that just failed
      const sub = subnetOf(p.host);
      if (sub && failedSubnets.has(sub)) s -= 260;
      return s;
    };

    candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

    const cc = options.countryCode && options.countryCode !== 'ALL' ? options.countryCode.toUpperCase() : null;
    const reg = options.region && options.region !== 'ALL' ? options.region : null;

    if (cc) {
      const sameCountry = candidates.filter((p) => p.countryCode === cc);
      if (sameCountry.length > 0) {
        if (options.sameRegionOnly) return sameCountry;
        const rest = candidates.filter((p) => p.countryCode !== cc);
        return [...sameCountry, ...rest];
      }
    }

    if (reg) {
      const sameRegion = candidates.filter((p) => p.region === reg);
      if (sameRegion.length > 0) {
        if (options.sameRegionOnly) return sameRegion;
        const rest = candidates.filter((p) => p.region !== reg);
        return [...sameRegion, ...rest];
      }
      if (options.sameRegionOnly) return [];
    }

    return candidates;
  }

  /**
   * Pick the best alternative alive proxy synchronously from ranked DB candidates.
   */
  pickBestAlternativeProxy(options: {
    excludeProxyId?: string | null;
    excludeProxyIds?: string[];
    countryCode?: string;
    region?: RegionCode | 'ALL';
    sameRegionOnly?: boolean;
    requireHttps?: boolean;
  }): ProxyRecord | null {
    const ranked = this.rankAlternativeCandidates(options);
    return ranked[0] ?? null;
  }

  /**
   * Pick a live-verified HTTPS-working high-quality proxy by probing top candidates in parallel.
   * Prevents browser tabs from repeatedly hitting ERR_CONNECTION_CLOSED on stale free proxies.
   */
  async pickLiveVerifiedProxy(options: {
    excludeProxyId?: string | null;
    excludeProxyIds?: string[];
    countryCode?: string;
    region?: RegionCode | 'ALL';
    sameRegionOnly?: boolean;
    requireHttps?: boolean;
    probeUrl?: string;
    timeoutMs?: number;
  }): Promise<ProxyRecord | null> {
    const ranked = this.rankAlternativeCandidates(options);
    if (ranked.length === 0) return null;

    const probeUrl = options.probeUrl || 'https://1.1.1.1/cdn-cgi/trace';
    const isCustomProbe = Boolean(options.probeUrl);
    const timeoutMs = options.timeoutMs ?? 3800;

    // Test up to 2 batches of 5 top candidates concurrently — return the FIRST live working proxy!
    const batches = [ranked.slice(0, 5), ranked.slice(5, 10)].filter((b) => b.length > 0);
    for (const batch of batches) {
      const batchAbort = new AbortController();
      let winner: ProxyRecord | null = null;

      await new Promise<void>((resolve) => {
        let remaining = batch.length;
        for (const candidate of batch) {
          void requestViaProxy(candidate, probeUrl, timeoutMs, {
            signal: batchAbort.signal,
            strictTls: !isCustomProbe && probeUrl.startsWith('https://'),
          }).then((res) => {
            if (!winner && isValidJudgeResponse(res, isCustomProbe)) {
              winner = this.db.upsertProxy({
                protocol: candidate.protocol,
                host: candidate.host,
                port: candidate.port,
                status: 'alive',
                latencyMs: res.latencyMs,
                supportsHttps: probeUrl.startsWith('https://') ? true : candidate.supportsHttps,
                incrementCheck: true,
              });
              batchAbort.abort();
              resolve();
              return;
            }
            if (!batchAbort.signal.aborted && res.error !== 'Aborted') {
              this.db.markProxyFailed(candidate.id);
            }
            remaining -= 1;
            if (remaining <= 0 && !winner) {
              resolve();
            }
          });
        }
      });

      if (winner) {
        this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'live-failover-pick' } });
        this.emitStats();
        return winner;
      }
    }

    // Fallback to top ranked DB candidate if offline or all probes timed out
    return ranked[0] ?? null;
  }

  markProxyBrowserError(proxyId: string): void {
    this.db.markProxyFailed(proxyId);
    this.emitStats();
  }

  // =========================================================
  // DEEP BENCHMARK: BANDWIDTH SPEED + TARGET SITE MATRIX
  // =========================================================

  async benchmarkSingleProxy(proxyId: string): Promise<ProxyRecord | null> {
    const proxy = this.db.getProxyById(proxyId);
    if (!proxy) return null;

    const settings = this.db.getSettings();
    const result = await benchmarkProxy(proxy, {
      matrixTargets: settings.matrixTargets,
      timeoutMs: Math.max(settings.defaultRequestTimeoutMs, 7000),
      measureSpeed: true,
    });

    const updated = this.db.upsertProxy({
      protocol: proxy.protocol,
      host: proxy.host,
      port: proxy.port,
      status: proxy.status === 'dead' && result.reachableCount > 0 ? 'alive' : proxy.status,
      speedKbps: result.speedKbps ?? proxy.speedKbps,
      siteMatrix: result.siteMatrix,
      incrementCheck: false,
    });

    this.db.saveNow();
    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'benchmark-single' } });
    this.emitStats();
    return updated;
  }

  async startBenchmark(options?: {
    proxyIds?: string[];
    limit?: number;
    concurrency?: number;
  }): Promise<BenchmarkProgress> {
    if (this.benchmarkProgress.running) {
      return this.getBenchmarkProgress();
    }

    let targets: ProxyRecord[] = [];
    if (options?.proxyIds && options.proxyIds.length > 0) {
      targets = options.proxyIds
        .map((id) => this.db.getProxyById(id))
        .filter((p): p is ProxyRecord => Boolean(p));
    } else {
      targets = this.db.listProxies({
        status: 'alive',
        sortBy: 'quality',
        sortDir: 'desc',
        limit: Math.min(options?.limit ?? 30, 200),
      }).items;
    }

    this.benchmarkAbort = new AbortController();
    this.benchmarkProgress = {
      running: true,
      total: targets.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.emitRealtime({ type: 'benchmark:progress', payload: this.getBenchmarkProgress() });

    void this.executeBenchmarkBatch(targets, options?.concurrency ?? 10, this.benchmarkAbort.signal);
    return this.getBenchmarkProgress();
  }

  stopBenchmark(): BenchmarkProgress {
    if (this.benchmarkProgress.running) {
      this.benchmarkAbort?.abort();
      this.benchmarkProgress.running = false;
      this.benchmarkProgress.finishedAt = new Date().toISOString();
      this.emitRealtime({ type: 'benchmark:progress', payload: this.getBenchmarkProgress() });
    }
    return this.getBenchmarkProgress();
  }

  private async executeBenchmarkBatch(
    targets: ProxyRecord[],
    concurrency: number,
    signal: AbortSignal,
  ): Promise<void> {
    const queue = [...targets];
    const settings = this.db.getSettings();
    const workersCount = Math.min(Math.max(concurrency, 1), 25);

    const ticker = setInterval(() => {
      this.emitRealtime({ type: 'benchmark:progress', payload: this.getBenchmarkProgress() });
    }, 350);

    await Promise.all(
      Array.from({ length: Math.min(workersCount, Math.max(queue.length, 1)) }, async () => {
        while (queue.length > 0 && !signal.aborted) {
          const proxy = queue.shift();
          if (!proxy) break;
          try {
            const res = await benchmarkProxy(proxy, {
              matrixTargets: settings.matrixTargets,
              timeoutMs: Math.max(settings.defaultRequestTimeoutMs, 7000),
              measureSpeed: true,
            });
            this.db.upsertProxy({
              protocol: proxy.protocol,
              host: proxy.host,
              port: proxy.port,
              status: proxy.status,
              speedKbps: res.speedKbps ?? proxy.speedKbps,
              siteMatrix: res.siteMatrix,
              incrementCheck: false,
            });
            if (res.speedKbps != null || res.reachableCount > 0) {
              this.benchmarkProgress.succeeded += 1;
            } else {
              this.benchmarkProgress.failed += 1;
            }
          } catch {
            this.benchmarkProgress.failed += 1;
          } finally {
            this.benchmarkProgress.completed += 1;
          }
        }
      }),
    );

    clearInterval(ticker);
    this.db.saveNow();
    this.benchmarkProgress.running = false;
    this.benchmarkProgress.finishedAt = new Date().toISOString();
    this.emitRealtime({ type: 'benchmark:progress', payload: this.getBenchmarkProgress() });
    this.emitRealtime({ type: 'proxies:changed', payload: { reason: 'benchmark-finished' } });
    this.emitStats();
  }

  async shutdown(): Promise<void> {
    try {
      await this.gateway.stop();
    } catch {
      // ignore
    }
    this.close();
  }

  close(): void {
    if (this.autoRecheckTimer) {
      clearInterval(this.autoRecheckTimer);
      this.autoRecheckTimer = null;
    }
    if (this.autoHarvestTimer) {
      clearInterval(this.autoHarvestTimer);
      this.autoHarvestTimer = null;
    }
    this.scanAbort?.abort();
    this.recheckAbort?.abort();
    this.benchmarkAbort?.abort();
    this.db.close();
  }
}

function csvEscape(val: string): string {
  if (/[,"\n\r]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}
