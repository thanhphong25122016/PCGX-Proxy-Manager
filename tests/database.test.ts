import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProxyDatabase } from '../src/core/db/database';

const tempFiles: string[] = [];

afterEach(() => {
  for (const f of tempFiles.splice(0)) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {}
  }
});

describe('ProxyDatabase (SQLite)', () => {
  it('persists proxies to disk, tracks favorites, and protects favorites when cleaning dead proxies', async () => {
    const dbPath = path.join(os.tmpdir(), `pcgx-test-${Date.now()}-${Math.random()}.sqlite`);
    tempFiles.push(dbPath);

    const db = await ProxyDatabase.open(dbPath);
    expect(db.listSources().length).toBeGreaterThanOrEqual(10);

    const pAlive = db.upsertProxy({
      protocol: 'socks5',
      host: '45.77.118.42',
      port: 1080,
      countryCode: 'US',
      city: 'Los Angeles',
      anonymity: 'elite',
      supportsHttps: true,
      status: 'alive',
      latencyMs: 120,
      sources: ['source-a'],
    });

    // Duplicate upsert merges sources and updates latency
    const merged = db.upsertProxy({
      protocol: 'socks5',
      host: '45.77.118.42',
      port: 1080,
      status: 'alive',
      latencyMs: 95,
      sources: ['source-b'],
    });
    expect(merged.sources.sort()).toEqual(['source-a', 'source-b']);
    expect(merged.prevLatencyMs).toBe(120);
    expect(merged.latencyMs).toBe(95);
    expect(merged.checkCount).toBe(2);
    expect(merged.successCount).toBe(2);

    const pDeadNormal = db.upsertProxy({
      protocol: 'http',
      host: '103.152.220.14',
      port: 8080,
      countryCode: 'SG',
      status: 'dead',
      sources: ['source-a'],
    });

    const pDeadFav = db.upsertProxy({
      protocol: 'https',
      host: '89.58.31.204',
      port: 8443,
      countryCode: 'DE',
      status: 'dead',
      isFavorite: true,
      alias: 'My EU Fav',
      tags: ['EU', 'Backup'],
      notes: 'Keep even when temporarily offline',
    });

    // Clean dead keeping favorites
    const removed = db.cleanDeadProxies(true);
    expect(removed).toBe(1);
    expect(db.getProxyById(pDeadNormal.id)).toBeNull();
    expect(db.getProxyById(pDeadFav.id)).not.toBeNull();
    expect(db.getProxyById(pAlive.id)).not.toBeNull();

    // Verify Geo tree
    const tree = db.getGeoTree();
    const na = tree.find((r) => r.region === 'NA');
    expect(na?.aliveCount).toBe(1);
    expect(na?.countries[0].countryCode).toBe('US');

    // Save workspace & reload DB from disk
    db.saveWorkspace({
      name: 'Multi-Region',
      tabs: [
        {
          url: 'https://whoer.net',
          proxyId: pAlive.id,
          webrtcBlock: true,
          userAgent: 'UA',
          autoRotateMinutes: 15,
          rotateSameRegion: true,
        },
      ],
    });
    db.saveNow();
    db.close();

    const reloaded = await ProxyDatabase.open(dbPath);
    expect(reloaded.getProxyById(pAlive.id)?.latencyMs).toBe(95);
    expect(reloaded.getProxyById(pDeadFav.id)?.alias).toBe('My EU Fav');
    expect(reloaded.listWorkspaces()).toHaveLength(1);
    reloaded.close();
  });

  it('detects stale proxies accurately based on last_checked_at and last_used_at', async () => {
    const db = await ProxyDatabase.open(null);

    const oldTime = new Date(Date.now() - 5 * 60 * 60_000).toISOString(); // 5 hours ago
    const freshTime = new Date(Date.now() - 5 * 60_000).toISOString(); // 5 minutes ago

    const staleProxy = db.upsertProxy({
      protocol: 'http',
      host: '45.77.118.42',
      port: 8080,
      countryCode: 'US',
      status: 'alive',
      latencyMs: 140,
      checkedAt: oldTime,
    });

    db.upsertProxy({
      protocol: 'http',
      host: '103.152.220.14',
      port: 8080,
      countryCode: 'SG',
      status: 'alive',
      latencyMs: 50,
      checkedAt: freshTime,
    });

    const stale2h = db.getStaleCandidates(120, 'stale');
    expect(stale2h.map((p) => p.id)).toEqual([staleProxy.id]);

    // Marking the stale proxy as just used refreshes its freshness
    db.markProxyUsed(staleProxy.id);
    const staleAfterUse = db.getStaleCandidates(120, 'stale');
    expect(staleAfterUse).toHaveLength(0);

    db.close();
  });
});
