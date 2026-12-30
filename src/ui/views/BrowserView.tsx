import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Columns2,
  Cookie,
  Download,
  ExternalLink,
  EyeOff,
  FolderOpen,
  Globe,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  AppSettings,
  BookmarkItem,
  BrowserTabState,
  BrowserWorkspace,
  ProxyRecord,
  RegionCode,
  USER_AGENT_PRESETS,
} from '../../shared/types';
import { getGeoFingerprint } from '../../shared/geoFingerprint';
import { REGIONS, REGION_LABELS } from '../../shared/regions';
import { CookieManagerModal } from '../components/CookieManagerModal';
import { api, isDesktopMode } from '../lib/api';
import { formatSpeed } from '../lib/format';

export interface BrowserCommandSignal {
  action: 'split' | 'new-incognito' | 'new-tab';
  seq: number;
}

interface BrowserViewProps {
  isActiveView: boolean;
  isModalOpen: boolean;
  settings: AppSettings;
  onSettingsUpdated: (s: AppSettings) => void;
  aliveProxies: ProxyRecord[];
  pendingOpenProxy: ProxyRecord | null;
  onPendingOpenHandled: () => void;
  commandSignal?: BrowserCommandSignal | null;
  onTabsCountChange: (count: number) => void;
  onTabProxyIdsChange?: (proxyIds: string[]) => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
}

function rankBrowserProxy(p: ProxyRecord): number {
  let score = (p.qualityScore ?? 0) * 10;
  if (p.status === 'alive') score += 500;
  else if (p.status === 'unchecked') score += 100;
  if (p.supportsHttps) score += 320;
  if (p.protocol === 'socks5' || p.protocol === 'https') score += 45;
  if (p.anonymity === 'elite') score += 25;
  if (p.speedKbps && p.speedKbps > 0) score += Math.min(200, Math.round(p.speedKbps / 20));
  if (p.latencyMs != null) score += Math.max(0, 180 - Math.round(p.latencyMs / 8));
  if (p.countryCode === 'XX') score -= 120;
  return score;
}

export const BrowserView: React.FC<BrowserViewProps> = ({
  isActiveView,
  isModalOpen,
  settings,
  onSettingsUpdated,
  aliveProxies,
  pendingOpenProxy,
  onPendingOpenHandled,
  commandSignal,
  onTabsCountChange,
  onTabProxyIdsChange,
  onToast,
}) => {
  const desktop = isDesktopMode();
  const defaultHomeUrl = settings.homeUrl || 'https://whoer.net';
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const leftSplitRef = useRef<HTMLDivElement | null>(null);
  const rightSplitRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const [tabs, setTabs] = useState<BrowserTabState[]>(() =>
    desktop
      ? []
      : [
          {
            id: 'web-tab-1',
            partition: 'persist:pcgx-tab-1',
            incognito: false,
            geoSync: true,
            autoFailover: true,
            syncedTimezone: null,
            syncedLocale: null,
            title: 'Phiên Tab #1',
            url: defaultHomeUrl,
            proxyId: null,
            webrtcBlock: true,
            userAgent: USER_AGENT_PRESETS[0].value,
            autoRotateMinutes: 0,
            rotateSameRegion: true,
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
            lastError: null,
            verifiedIp: null,
            verifiedCountry: null,
          },
        ],
  );
  const [activeTabId, setActiveTabId] = useState<string | null>(desktop ? null : 'web-tab-1');
  const [splitMode, setSplitMode] = useState(false);
  const [secondaryTabId, setSecondaryTabId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState(defaultHomeUrl);
  const [workspaces, setWorkspaces] = useState<BrowserWorkspace[]>([]);
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const [showCookieModal, setShowCookieModal] = useState(false);
  const [checkingIp, setCheckingIp] = useState(false);
  const [failoverLoading, setFailoverLoading] = useState(false);
  const [launchingWebId, setLaunchingWebId] = useState<string | null>(null);
  const [pinnedProxies, setPinnedProxies] = useState<Record<string, ProxyRecord>>({});
  const webTabSeqRef = useRef(2);

  // Region / Country / High-Quality HTTPS Proxy filters for the Browser Tab Selector
  const [filterRegion, setFilterRegion] = useState<RegionCode | 'ALL'>('ALL');
  const [filterCountry, setFilterCountry] = useState<string>('ALL');
  const [onlyQualityHttps, setOnlyQualityHttps] = useState<boolean>(true);
  const webFailedIdsRef = useRef<Record<string, string[]>>({});

  const mergedProxies = useMemo(() => {
    const map = new Map<string, ProxyRecord>();
    for (const p of aliveProxies) map.set(p.id, p);
    for (const p of Object.values(pinnedProxies)) {
      if (!map.has(p.id)) map.set(p.id, p);
    }
    return Array.from(map.values()).sort((a, b) => rankBrowserProxy(b) - rankBrowserProxy(a));
  }, [aliveProxies, pinnedProxies]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;

  // Region counts for the Region Filter dropdown
  const regionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of mergedProxies) {
      if (p.status === 'dead') continue;
      counts[p.region] = (counts[p.region] ?? 0) + 1;
    }
    return counts;
  }, [mergedProxies]);

  // Available countries inside the currently selected region
  const availableCountries = useMemo(() => {
    const map = new Map<string, { code: string; name: string; count: number }>();
    for (const p of mergedProxies) {
      if (p.status === 'dead') continue;
      if (filterRegion !== 'ALL' && p.region !== filterRegion) continue;
      const cur = map.get(p.countryCode);
      if (cur) cur.count += 1;
      else map.set(p.countryCode, { code: p.countryCode, name: p.countryName, count: 1 });
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [mergedProxies, filterRegion]);

  // Filtered + Quality/Speed/HTTPS prioritized proxies for the Browser selector
  const selectorProxies = useMemo(() => {
    let list = mergedProxies.filter((p) => p.status !== 'dead' || p.id === activeTab?.proxyId);
    if (filterRegion !== 'ALL') {
      list = list.filter((p) => p.region === filterRegion || p.id === activeTab?.proxyId);
    }
    if (filterCountry !== 'ALL') {
      list = list.filter((p) => p.countryCode === filterCountry || p.id === activeTab?.proxyId);
    }
    if (onlyQualityHttps) {
      const strong = list.filter(
        (p) => (p.supportsHttps && p.status === 'alive') || p.id === activeTab?.proxyId,
      );
      if (strong.length > 0) {
        list = strong;
      }
    }
    return list;
  }, [mergedProxies, filterRegion, filterCountry, onlyQualityHttps, activeTab?.proxyId]);

  const secondaryTab = useMemo(() => {
    if (!splitMode || !activeTab) return null;
    if (secondaryTabId && secondaryTabId !== activeTab.id) {
      const found = tabs.find((t) => t.id === secondaryTabId);
      if (found) return found;
    }
    return tabs.find((t) => t.id !== activeTab.id) ?? null;
  }, [splitMode, activeTab, secondaryTabId, tabs]);

  useEffect(() => {
    onTabsCountChange(tabs.length);
    if (onTabProxyIdsChange) {
      const ids = Array.from(
        new Set(tabs.map((t) => t.proxyId).filter((id): id is string => Boolean(id))),
      );
      onTabProxyIdsChange(ids);
    }
  }, [tabs, onTabsCountChange, onTabProxyIdsChange]);

  useEffect(() => {
    if (activeTab) {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  const loadWorkspaces = useCallback(async () => {
    try {
      const res = await api.listWorkspaces();
      setWorkspaces(res.workspaces);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  // Desktop mode: sync tabs from Electron Main via IPC
  useEffect(() => {
    if (!desktop || !window.pcgxDesktop) return;
    let mounted = true;

    window.pcgxDesktop.tabs.list().then((state) => {
      if (!mounted) return;
      setTabs(state.tabs);
      setActiveTabId(state.activeTabId);
      if (state.tabs.length === 0) {
        void window.pcgxDesktop!.tabs.create({
          url: defaultHomeUrl,
          proxyId: null,
          geoSync: true,
          autoFailover: true,
          webrtcBlock: true,
          userAgent: USER_AGENT_PRESETS[0].value,
        });
      }
    });

    const unsub = window.pcgxDesktop.tabs.onStateChanged((state) => {
      if (!mounted) return;
      setTabs(state.tabs);
      setActiveTabId(state.activeTabId);
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [desktop, defaultHomeUrl]);

  // Desktop mode: sync single or Split-View WebContentsView bounds pixel-perfectly
  useEffect(() => {
    if (!desktop || !window.pcgxDesktop) return;

    const pushBounds = () => {
      const visible =
        isActiveView && !isModalOpen && !showWorkspaceMenu && !showCookieModal;

      if (!visible) {
        void window.pcgxDesktop!.tabs.setViewportBounds({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        });
        return;
      }

      if (splitMode && leftSplitRef.current && rightSplitRef.current) {
        const lRect = leftSplitRef.current.getBoundingClientRect();
        const rRect = rightSplitRef.current.getBoundingClientRect();
        void window.pcgxDesktop!.tabs.setSplitViewportBounds({
          visible: lRect.width > 20 && lRect.height > 20,
          primaryTabId: activeTab?.id ?? null,
          secondaryTabId: secondaryTab?.id ?? null,
          left: {
            x: Math.round(lRect.left),
            y: Math.round(lRect.top),
            width: Math.max(0, Math.round(lRect.width)),
            height: Math.max(0, Math.round(lRect.height)),
          },
          right: secondaryTab
            ? {
                x: Math.round(rRect.left),
                y: Math.round(rRect.top),
                width: Math.max(0, Math.round(rRect.width)),
                height: Math.max(0, Math.round(rRect.height)),
              }
            : null,
        });
        return;
      }

      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      void window.pcgxDesktop!.tabs.setViewportBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
        visible: rect.width > 20 && rect.height > 20,
      });
    };

    pushBounds();
    const ro = new ResizeObserver(pushBounds);
    if (viewportRef.current) ro.observe(viewportRef.current);
    if (leftSplitRef.current) ro.observe(leftSplitRef.current);
    if (rightSplitRef.current) ro.observe(rightSplitRef.current);
    window.addEventListener('resize', pushBounds);

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', pushBounds);
      void window.pcgxDesktop!.tabs.setViewportBounds({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
      });
    };
  }, [
    desktop,
    isActiveView,
    isModalOpen,
    showWorkspaceMenu,
    showCookieModal,
    splitMode,
    activeTab?.id,
    activeTab?.lastError,
    secondaryTab?.id,
  ]);

  const proxyById = useCallback(
    (id: string | null) => (id ? mergedProxies.find((p) => p.id === id) ?? null : null),
    [mergedProxies],
  );

  const handleNewTab = useCallback(
    async (incognito = false, keepActive = false): Promise<string | null> => {
      const usedIds = new Set(tabs.map((t) => t.proxyId).filter(Boolean));
      const pool = selectorProxies.length > 0 ? selectorProxies : mergedProxies;
      const unused = pool.find((p) => p.status === 'alive' && !usedIds.has(p.id));
      const pick =
        unused ??
        pool.find((p) => p.status === 'alive') ??
        (pool.length > 0 ? pool[tabs.length % pool.length] : null);

      let createdId: string | null = null;
      if (desktop && window.pcgxDesktop) {
        const created = await window.pcgxDesktop.tabs.create({
          url: defaultHomeUrl,
          proxyId: pick?.id ?? null,
          incognito,
          geoSync: true,
          autoFailover: true,
          webrtcBlock: true,
          userAgent: USER_AGENT_PRESETS[0].value,
        });
        createdId = created.id;
        if (keepActive && activeTab) {
          await window.pcgxDesktop.tabs.activate(activeTab.id);
        }
      } else {
        const seq = webTabSeqRef.current++;
        const id = `web-tab-${seq}`;
        createdId = id;
        const partition = incognito ? `pcgx-incognito-${seq}` : `persist:pcgx-${id}`;
        const fp = pick ? getGeoFingerprint(pick.countryCode) : null;
        setTabs((prev) => [
          ...prev,
          {
            id,
            partition,
            incognito,
            geoSync: true,
            autoFailover: true,
            syncedTimezone: fp?.timezone ?? null,
            syncedLocale: fp?.locale ?? null,
            title: incognito
              ? `Ẩn danh #${prev.length + 1}`
              : pick
                ? `${pick.countryName} — Tab ${prev.length + 1}`
                : `Tab #${prev.length + 1}`,
            url: defaultHomeUrl,
            proxyId: pick?.id ?? null,
            webrtcBlock: true,
            userAgent: USER_AGENT_PRESETS[0].value,
            autoRotateMinutes: 0,
            rotateSameRegion: true,
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
            lastError: null,
            verifiedIp: null,
            verifiedCountry: null,
          },
        ]);
        if (!keepActive) {
          setActiveTabId(id);
        }
      }
      if (incognito) {
        onToast('Đã mở Tab Ẩn danh (RAM-only, không lưu Cookie/Cache ra đĩa)', 'info');
      }
      return createdId;
    },
    [tabs, selectorProxies, mergedProxies, desktop, defaultHomeUrl, activeTab, onToast],
  );

  const handleToggleSplitMode = useCallback(async () => {
    if (splitMode) {
      setSplitMode(false);
      onToast('Đã chuyển về chế độ 1 Tab toàn màn hình.', 'info');
      return;
    }
    if (tabs.length < 2) {
      const newId = await handleNewTab(false, true);
      if (newId) setSecondaryTabId(newId);
    } else if (!secondaryTabId || secondaryTabId === activeTab?.id) {
      const other = tabs.find((t) => t.id !== activeTab?.id);
      if (other) setSecondaryTabId(other.id);
    }
    setSplitMode(true);
    onToast('Đã bật Split-View (2 Tab chạy song song với 2 IP & Session độc lập).', 'success');
  }, [splitMode, tabs, handleNewTab, secondaryTabId, activeTab?.id, onToast]);

  // Respond to Command Palette shortcuts sent from App.tsx
  useEffect(() => {
    if (!commandSignal) return;
    if (commandSignal.action === 'split') {
      void handleToggleSplitMode();
    } else if (commandSignal.action === 'new-incognito') {
      void handleNewTab(true);
    } else if (commandSignal.action === 'new-tab') {
      void handleNewTab(false);
    }
  }, [commandSignal?.seq]);

  // Browser keyboard shortcuts when active
  useEffect(() => {
    if (!isActiveView || isModalOpen || showWorkspaceMenu || showCookieModal) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        urlInputRef.current?.focus();
        urlInputRef.current?.select();
      } else if (e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        void handleNewTab(false);
      } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void handleNewTab(true);
      } else if (e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleToggleSplitMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActiveView, isModalOpen, showWorkspaceMenu, showCookieModal, handleNewTab, handleToggleSplitMode]);

  // Handle "Mở Tab mới với Proxy này" triggered from Directory or Favorites
  useEffect(() => {
    if (!pendingOpenProxy) return;
    const p = pendingOpenProxy;
    setPinnedProxies((prev) => ({ ...prev, [p.id]: p }));
    onPendingOpenHandled();

    if (desktop && window.pcgxDesktop) {
      void window.pcgxDesktop.tabs
        .create({
          url: defaultHomeUrl,
          proxyId: p.id,
          geoSync: true,
          autoFailover: true,
          webrtcBlock: true,
          userAgent: USER_AGENT_PRESETS[0].value,
        })
        .then(() => {
          onToast(
            `Đã mở Tab mới gán riêng ${p.protocol.toUpperCase()}://${p.host}:${p.port} (${p.countryName})`,
            'success',
          );
        });
    } else {
      const id = `web-tab-${webTabSeqRef.current++}`;
      const fp = getGeoFingerprint(p.countryCode);
      const newTab: BrowserTabState = {
        id,
        partition: `persist:pcgx-${id}`,
        geoSync: true,
        autoFailover: true,
        syncedTimezone: fp.timezone,
        syncedLocale: fp.locale,
        title: `${p.countryName} — ${p.host}`,
        url: defaultHomeUrl,
        proxyId: p.id,
        webrtcBlock: true,
        userAgent: USER_AGENT_PRESETS[0].value,
        autoRotateMinutes: 0,
        rotateSameRegion: true,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        lastError: null,
        verifiedIp: null,
        verifiedCountry: null,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(id);
      void api.markProxyUsed(p.id).catch(() => {});
      onToast(
        `Đã tạo Tab cô lập riêng cho ${p.protocol.toUpperCase()}://${p.host}:${p.port}`,
        'success',
      );
    }
  }, [pendingOpenProxy, onPendingOpenHandled, desktop, defaultHomeUrl, onToast]);

  // Web Mode auto-rotate timer
  useEffect(() => {
    if (desktop) return;
    const timers: number[] = [];
    for (const tab of tabs) {
      if (tab.autoRotateMinutes > 0 && tab.proxyId) {
        const timer = window.setInterval(async () => {
          const currentProxy = mergedProxies.find((p) => p.id === tab.proxyId);
          try {
            const res = await api.pickFailoverProxy({
              excludeProxyId: tab.proxyId,
              countryCode: currentProxy?.countryCode,
              region: currentProxy?.region,
              sameRegionOnly: tab.rotateSameRegion,
              requireHttps: true,
              verifyLive: true,
            });
            const fp = getGeoFingerprint(res.proxy.countryCode);
            setTabs((prev) =>
              prev.map((t) =>
                t.id === tab.id
                  ? {
                      ...t,
                      proxyId: res.proxy.id,
                      verifiedIp: null,
                      syncedTimezone: t.geoSync !== false ? fp.timezone : null,
                      syncedLocale: t.geoSync !== false ? fp.locale : null,
                    }
                  : t,
              ),
            );
            onToast(
              `[Auto-Rotate] Tab ${tab.title} đã xoay sang ${res.proxy.host}:${res.proxy.port}`,
              'info',
            );
          } catch {
            // no alternate proxy
          }
        }, tab.autoRotateMinutes * 60_000);
        timers.push(timer);
      }
    }
    return () => {
      for (const t of timers) window.clearInterval(t);
    };
  }, [desktop, tabs, mergedProxies, onToast]);

  const handleSelectTab = async (tabId: string) => {
    setActiveTabId(tabId);
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.activate(tabId);
    }
  };

  const handleCloseTab = async (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tabs.length <= 1) return;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.close(tabId);
    } else {
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId && next.length > 0) {
          setActiveTabId(next[0].id);
        }
        return next;
      });
    }
    if (secondaryTabId === tabId) {
      setSecondaryTabId(null);
    }
  };

  const navigateToUrl = async (rawTarget: string, targetTabId?: string) => {
    const tab = targetTabId ? tabs.find((t) => t.id === targetTabId) : activeTab;
    if (!tab) return;
    let target = rawTarget.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    if (tab.id === activeTab?.id) setUrlInput(target);

    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.navigate(tab.id, target);
    } else {
      let hostTitle = target;
      try {
        hostTitle = new URL(target).hostname;
      } catch {}
      setTabs((prev) =>
        prev.map((t) => (t.id === tab.id ? { ...t, url: target, title: hostTitle } : t)),
      );
    }
  };

  const handleNavigate = async (e: React.FormEvent) => {
    e.preventDefault();
    await navigateToUrl(urlInput);
  };

  const handleSwitchProxyForTab = async (tabId: string, newProxyId: string) => {
    const pid = newProxyId === 'DIRECT' ? null : newProxyId;
    const p = proxyById(pid);
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.setProxy(tabId, pid);
    } else {
      const fp = p ? getGeoFingerprint(p.countryCode) : null;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                proxyId: pid,
                verifiedIp: null,
                lastError: null,
                syncedTimezone: t.geoSync !== false && fp ? fp.timezone : null,
                syncedLocale: t.geoSync !== false && fp ? fp.locale : null,
              }
            : t,
        ),
      );
      if (pid) void api.markProxyUsed(pid).catch(() => {});
    }
    onToast(
      p
        ? `Đổi Proxy thành công: ${p.protocol.toUpperCase()}://${p.host}:${p.port} (${p.countryName})`
        : 'Tab đã chuyển về Kết nối Trực tiếp (Không Proxy)',
      'success',
    );
  };

  const handleUpdateTabOptions = async (patch: {
    geoSync?: boolean;
    autoFailover?: boolean;
    webrtcBlock?: boolean;
    userAgent?: string;
    autoRotateMinutes?: number;
    rotateSameRegion?: boolean;
  }) => {
    if (!activeTab) return;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.updateOptions(activeTab.id, patch);
    } else {
      const p = proxyById(activeTab.proxyId);
      const nextGeoSync = patch.geoSync !== undefined ? patch.geoSync : activeTab.geoSync !== false;
      const fp = p && nextGeoSync ? getGeoFingerprint(p.countryCode) : null;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? {
                ...t,
                ...patch,
                syncedTimezone: fp?.timezone ?? null,
                syncedLocale: fp?.locale ?? null,
              }
            : t,
        ),
      );
    }
  };

  const handleCheckTabIp = async (targetTab?: BrowserTabState) => {
    const tab = targetTab ?? activeTab;
    if (!tab) return;
    setCheckingIp(true);
    try {
      if (desktop && window.pcgxDesktop) {
        const res = await window.pcgxDesktop.tabs.checkIp(tab.id);
        if (res.ip) {
          onToast(`IP thực tế của Tab này: ${res.ip}${res.country ? ` (${res.country})` : ''}`, 'success');
        } else {
          onToast(res.error || 'Không lấy được IP qua proxy hiện tại', 'warning');
        }
      } else if (tab.proxyId) {
        const res = await api.testSingleProxy(tab.proxyId);
        if (res.result.newStatus === 'alive') {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tab.id
                ? {
                    ...t,
                    verifiedIp: res.proxy.host,
                    verifiedCountry: `${res.proxy.countryCode} ${res.proxy.countryName}`,
                    lastError: null,
                  }
                : t,
            ),
          );
          onToast(
            `Xác thực Proxy OK: ${res.proxy.host} (${res.proxy.countryName} • ${res.result.newLatencyMs ?? '?'}ms)`,
            'success',
          );
        } else {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tab.id
                ? { ...t, lastError: res.result.error || 'Proxy không phản hồi' }
                : t,
            ),
          );
          onToast('Proxy của Tab này hiện không phản hồi — hãy bấm Đổi nhanh Proxy!', 'danger');
        }
      } else {
        const stats = await api.refreshRealIp();
        onToast(`Tab đang kết nối trực tiếp — IP gốc: ${stats.realIp || 'Không rõ'}`, 'info');
      }
    } finally {
      setCheckingIp(false);
    }
  };

  const handleFailover = async () => {
    if (!activeTab || failoverLoading) return;
    setFailoverLoading(true);
    try {
      const failoverOpts = {
        region: filterRegion !== 'ALL' ? filterRegion : undefined,
        countryCode: filterCountry !== 'ALL' ? filterCountry : undefined,
        sameRegionOnly: filterRegion !== 'ALL' || filterCountry !== 'ALL',
      };

      if (desktop && window.pcgxDesktop) {
        const updated = await window.pcgxDesktop.tabs.failover(activeTab.id, failoverOpts);
        if (updated?.proxyId) {
          const picked = proxyById(updated.proxyId);
          onToast(
            picked
              ? `Đã kiểm thử sống & chuyển sang ${picked.protocol.toUpperCase()}://${picked.host}:${picked.port} (${picked.countryName})`
              : 'Đã chuyển sang proxy HTTPS sống chất lượng cao!',
            'success',
          );
        } else {
          onToast('Không tìm thấy proxy HTTPS sống khác trong khu vực đang lọc.', 'warning');
        }
      } else {
        const curr = proxyById(activeTab.proxyId);
        const failedList = webFailedIdsRef.current[activeTab.id] ?? [];
        if (activeTab.proxyId && !failedList.includes(activeTab.proxyId)) {
          failedList.push(activeTab.proxyId);
          webFailedIdsRef.current[activeTab.id] = failedList;
        }
        try {
          const res = await api.pickFailoverProxy({
            excludeProxyIds: failedList,
            countryCode: failoverOpts.countryCode ?? curr?.countryCode,
            region: failoverOpts.region ?? curr?.region,
            sameRegionOnly: failoverOpts.sameRegionOnly,
            requireHttps: true,
            verifyLive: true,
          });
          setPinnedProxies((prev) => ({ ...prev, [res.proxy.id]: res.proxy }));
          await handleSwitchProxyForTab(activeTab.id, res.proxy.id);
        } catch {
          onToast('Không tìm thấy proxy HTTPS sống thay thế trong khu vực đang chọn.', 'warning');
        }
      }
    } finally {
      setFailoverLoading(false);
    }
  };

  const handleClearCookies = async () => {
    if (!activeTab) return;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.clearStorage(activeTab.id);
    }
    onToast(`Đã xóa sạch Cookie, Cache & LocalStorage của riêng ${activeTab.partition}`, 'info');
  };

  const handleLaunchIsolatedWebWindow = async (tab: BrowserTabState) => {
    setLaunchingWebId(tab.id);
    try {
      const res = await api.launchWebBrowserProfile({
        proxyId: tab.proxyId,
        url: tab.url,
        profileKey: tab.partition,
        userAgent: tab.userAgent,
        incognito: tab.incognito,
      });
      if (res.launched) {
        onToast(`Đã mở cửa sổ trình duyệt cô lập riêng cho Tab này (${tab.partition})`, 'success');
      } else {
        onToast(res.error || 'Không thể tự mở trình duyệt từ server', 'warning');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi khởi chạy trình duyệt cô lập', 'danger');
    } finally {
      setLaunchingWebId(null);
    }
  };

  const handleAddBookmark = async () => {
    if (!activeTab) return;
    let defaultLabel = activeTab.title || activeTab.url;
    try {
      defaultLabel = new URL(activeTab.url).hostname.replace(/^www\./, '');
    } catch {}
    const label = window.prompt('Tên Bookmark hiển thị:', defaultLabel);
    if (!label?.trim()) return;
    const item: BookmarkItem = {
      id: `bm-${Date.now()}`,
      label: label.trim(),
      url: activeTab.url,
    };
    const nextBookmarks = [...(settings.bookmarks ?? []), item];
    const updated = await api.updateSettings({ bookmarks: nextBookmarks });
    onSettingsUpdated(updated);
    onToast(`Đã lưu Bookmark "${item.label}".`, 'success');
  };

  const handleDeleteBookmark = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextBookmarks = (settings.bookmarks ?? []).filter((b) => b.id !== id);
    const updated = await api.updateSettings({ bookmarks: nextBookmarks });
    onSettingsUpdated(updated);
  };

  const handleSaveWorkspace = async () => {
    const name = window.prompt('Đặt tên cho Bộ phiên Tab (Workspace):', `Workspace ${tabs.length} Tab`);
    if (!name?.trim()) return;
    const saved = await api.saveWorkspace({
      name: name.trim(),
      tabs: tabs.map((t) => ({
        url: t.url,
        proxyId: t.proxyId,
        incognito: Boolean(t.incognito),
        geoSync: t.geoSync !== false,
        autoFailover: t.autoFailover !== false,
        webrtcBlock: t.webrtcBlock,
        userAgent: t.userAgent,
        autoRotateMinutes: t.autoRotateMinutes,
        rotateSameRegion: t.rotateSameRegion,
      })),
    });
    await loadWorkspaces();
    onToast(`Đã lưu Workspace "${saved.workspace.name}" (${saved.workspace.tabs.length} tab)`, 'success');
  };

  const handleLoadWorkspace = async (ws: BrowserWorkspace) => {
    setShowWorkspaceMenu(false);
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.loadWorkspace(ws.tabs);
    } else {
      const built: BrowserTabState[] = ws.tabs.map((t, idx) => ({
        id: `web-tab-ws-${Date.now()}-${idx}`,
        partition: t.incognito ? `pcgx-incognito-ws-${idx + 1}` : `persist:pcgx-ws-${idx + 1}`,
        incognito: Boolean(t.incognito),
        geoSync: t.geoSync !== false,
        autoFailover: t.autoFailover !== false,
        syncedTimezone: null,
        syncedLocale: null,
        title: `${ws.name} #${idx + 1}`,
        url: t.url,
        proxyId: t.proxyId,
        webrtcBlock: t.webrtcBlock,
        userAgent: t.userAgent,
        autoRotateMinutes: t.autoRotateMinutes,
        rotateSameRegion: t.rotateSameRegion,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        lastError: null,
        verifiedIp: null,
        verifiedCountry: null,
      }));
      if (built.length > 0) {
        setTabs(built);
        setActiveTabId(built[0].id);
      }
    }
    onToast(`Đã khôi phục Workspace "${ws.name}"`, 'success');
  };

  const activeProxy = activeTab ? proxyById(activeTab.proxyId) : null;
  const activeGeoFp =
    activeTab && activeTab.geoSync !== false && activeProxy
      ? getGeoFingerprint(activeProxy.countryCode)
      : null;

  const renderWebTabPanel = (tab: BrowserTabState, compact = false) => {
    const tabProxy = proxyById(tab.proxyId);
    const geoFp = tab.geoSync !== false && tabProxy ? getGeoFingerprint(tabProxy.countryCode) : null;
    return (
      <div className="web-browser-card" style={compact ? { margin: 12, padding: 14, gap: 11 } : undefined}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: '0 0 3px', fontSize: compact ? 14 : 16 }}>
              {tab.title}
            </h2>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {tab.url} • {tab.partition}
            </div>
          </div>
          <span className={`badge ${tabProxy ? 'badge-success' : 'badge-warning'}`}>
            {tabProxy
              ? `${tabProxy.protocol.toUpperCase()}://${tabProxy.host}:${tabProxy.port}`
              : 'Direct IP'}
          </span>
        </div>

        <div className={compact ? 'field-group' : 'grid-2'}>
          <div className="stat-tile">
            <div className="stat-tile-label">Proxy &amp; Khu vực cô lập</div>
            {tabProxy ? (
              <div style={{ marginTop: 5 }}>
                <div className="mono" style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="iso-code-pill">{tabProxy.countryCode}</span>
                  <span>{tabProxy.host}:{tabProxy.port}</span>
                  <span className={`grade-badge grade-${tabProxy.qualityGrade}`}>
                    {tabProxy.qualityGrade} {tabProxy.qualityScore}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                  {tabProxy.countryName}
                  {tabProxy.city ? ` — ${tabProxy.city}` : ''} • {REGION_LABELS[tabProxy.region]}
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 5, fontSize: 12, color: 'var(--text-muted)' }}>
                Chọn khu vực và proxy chất lượng ở thanh phía trên để định tuyến riêng cho Tab này.
              </div>
            )}
          </div>

          <div className="stat-tile">
            <div className="stat-tile-label">Geo-Fingerprint &amp; Bảo vệ rò rỉ</div>
            <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5 }}>
              <div>
                Geo-Sync:{' '}
                <strong className="mono" style={{ color: geoFp ? 'var(--success)' : 'var(--text-muted)' }}>
                  {geoFp ? `${geoFp.timezone} • ${geoFp.locale}` : 'Tắt / Direct IP'}
                </strong>
              </div>
              <div>
                WebRTC:{' '}
                <strong style={{ color: tab.webrtcBlock ? 'var(--success)' : 'var(--warning)' }}>
                  {tab.webrtcBlock ? 'Chặn rò rỉ UDP' : 'Mặc định'}
                </strong>
                {' • '}
                IP xác thực: <strong className="mono">{tab.verifiedIp || 'Chưa test'}</strong>
              </div>
            </div>
          </div>
        </div>

        {!compact && (
          <div
            className="card"
            style={{
              padding: 11,
              background: 'var(--bg-input)',
              fontSize: 12,
              color: 'var(--text-secondary)',
              lineHeight: 1.5,
            }}
          >
            <strong style={{ color: 'var(--text-primary)' }}>
              Chế độ Web Mode (Trình duyệt tách hồ sơ):
            </strong>{' '}
            Trên bản <strong>Windows Desktop (.exe)</strong>, từng Tab (kể cả chế độ <strong>Split-View 2 màn hình</strong>) hiển thị trực tiếp Chromium gốc với CDP Timezone/Locale Sync, Tự động đổi proxy khi lỗi và Cookie Manager. Trên bản Web, bấm nút dưới để mở Chrome/Edge cô lập với cờ <code>--proxy-server</code> hoặc tải <code>.pac</code>.
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void handleLaunchIsolatedWebWindow(tab)}
            disabled={launchingWebId === tab.id}
          >
            <ExternalLink size={13} />
            <span>
              {launchingWebId === tab.id ? 'Đang mở...' : compact ? 'Mở Chrome cô lập' : 'Mở cửa sổ Chrome/Edge cô lập'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleCheckTabIp(tab)}
            disabled={checkingIp}
          >
            <Globe size={13} />
            <span>Check IP</span>
          </button>

          {tabProxy && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => window.open(api.pacUrl(tabProxy.id), '_blank')}
            >
              <Download size={13} />
              <span>.PAC</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section id="view-browser" className="browser-view">
      {/* Tab Strip */}
      <div className="browser-tab-bar">
        {tabs.map((t) => {
          const p = proxyById(t.proxyId);
          const isCurrent = t.id === activeTab?.id;
          const isSecondary = splitMode && t.id === secondaryTab?.id;
          const chipLabel = p
            ? `${p.countryCode}${p.latencyMs != null ? ` ${p.latencyMs}ms` : ''}${t.verifiedIp ? ' ✓' : ''}`
            : `Direct${t.verifiedIp ? ' ✓' : ''}`;
          return (
            <div
              key={t.id}
              className={`browser-tab ${isCurrent ? 'active' : ''}`}
              style={isSecondary ? { borderColor: 'var(--accent)', opacity: 0.95 } : undefined}
              onClick={() => void handleSelectTab(t.id)}
              title={
                [
                  p ? `${p.protocol.toUpperCase()}://${p.host}:${p.port} (${p.countryName})` : 'Kết nối trực tiếp',
                  t.incognito ? 'Chế độ Ẩn danh (RAM-only)' : `Session: ${t.partition}`,
                  isSecondary ? 'Đang hiển thị ở khung Split bên phải' : null,
                ]
                  .filter(Boolean)
                  .join(' • ')
              }
            >
              {t.incognito && <EyeOff size={12} style={{ color: 'var(--warning)', flexShrink: 0 }} />}
              <span
                className="browser-tab-proxy-chip mono"
                style={t.verifiedIp ? { borderColor: 'var(--success)', color: 'var(--success)' } : undefined}
              >
                {chipLabel}
              </span>
              <span className="browser-tab-title">{t.title || t.url}</span>
              {isSecondary && (
                <span className="badge badge-accent" style={{ fontSize: 9.5, padding: '0 4px' }}>
                  R
                </span>
              )}
              {tabs.length > 1 && (
                <button
                  type="button"
                  className="browser-tab-close"
                  onClick={(e) => void handleCloseTab(t.id, e)}
                  aria-label="Đóng tab"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}

        <button
          id="btn-new-browser-tab"
          type="button"
          className="btn btn-sm"
          style={{ marginBottom: 5 }}
          onClick={() => void handleNewTab(false)}
          title="Mở Tab mới với Proxy và kho Cookie độc lập (Alt+T)"
        >
          <Plus size={13} />
          <span>Tab mới</span>
        </button>

        <button
          id="btn-new-incognito-tab"
          type="button"
          className="btn btn-sm"
          style={{ marginBottom: 5 }}
          onClick={() => void handleNewTab(true)}
          title="Mở Tab Ẩn danh RAM-only (Alt+Shift+N)"
        >
          <EyeOff size={13} />
          <span>Ẩn danh</span>
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, marginBottom: 5 }}>
          <button
            id="btn-split-view"
            type="button"
            className={`btn btn-sm ${splitMode ? 'btn-primary' : ''}`}
            onClick={() => void handleToggleSplitMode()}
            title="Chia đôi màn hình duyệt 2 Tab cùng lúc với 2 IP khác nhau (Alt+S)"
          >
            <Columns2 size={13} />
            <span>{splitMode ? 'Split-View: BẬT' : 'Split-View'}</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowWorkspaceMenu((v) => !v)}
          >
            <FolderOpen size={13} />
            <span>Workspaces ({workspaces.length})</span>
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleSaveWorkspace()}>
            <Save size={13} />
            <span>Lưu bộ Tab</span>
          </button>
        </div>
      </div>

      {/* Navigation + URL Bar */}
      <div className="browser-nav-bar">
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!desktop || !activeTab?.canGoBack}
            onClick={() => activeTab && window.pcgxDesktop?.tabs.back(activeTab.id)}
            title="Quay lại"
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!desktop || !activeTab?.canGoForward}
            onClick={() => activeTab && window.pcgxDesktop?.tabs.forward(activeTab.id)}
            title="Tiến tới"
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => activeTab && desktop && window.pcgxDesktop?.tabs.reload(activeTab.id)}
            title="Tải lại"
          >
            <RefreshCw size={14} className={activeTab?.isLoading ? 'pulse-live' : ''} />
          </button>
        </div>

        <form className="browser-url-form" onSubmit={handleNavigate}>
          <input
            ref={urlInputRef}
            id="browser-url-bar"
            className="input mono"
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Nhập địa chỉ website (Ctrl+L)..."
          />
        </form>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void handleCheckTabIp()}
          disabled={checkingIp}
        >
          <Globe size={13} />
          <span>{checkingIp ? 'Đang kiểm tra...' : 'Kiểm tra IP'}</span>
        </button>

        <button
          id="btn-browser-failover"
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => void handleFailover()}
          disabled={failoverLoading}
          title="Kiểm thử sống song song và đổi nhanh sang Proxy HTTPS chất lượng cao nhất trong khu vực đang lọc"
        >
          <RotateCw size={13} className={failoverLoading ? 'pulse-live' : ''} />
          <span>{failoverLoading ? 'Đang tìm proxy sống...' : 'Đổi Proxy nhanh'}</span>
        </button>
      </div>

      {/* Dedicated Region / Country + High-Quality SSL Proxy Picker Strip */}
      <div className="browser-proxy-filter-bar">
        <select
          id="browser-region-filter"
          className="select"
          style={{ padding: '4px 8px', fontSize: 12, maxWidth: 185 }}
          value={filterRegion}
          onChange={(e) => {
            setFilterRegion(e.target.value as RegionCode | 'ALL');
            setFilterCountry('ALL');
          }}
          title="Lọc danh sách Proxy của trình duyệt theo Khu vực"
        >
          <option value="ALL">
            Khu vực: Tất cả ({mergedProxies.filter((p) => p.status !== 'dead').length})
          </option>
          {REGIONS.map((r) => {
            const cnt = regionCounts[r.code] ?? 0;
            if (cnt === 0 && r.code === 'OTHER') return null;
            return (
              <option key={r.code} value={r.code}>
                {r.label} ({cnt})
              </option>
            );
          })}
        </select>

        <select
          id="browser-country-filter"
          className="select"
          style={{ padding: '4px 8px', fontSize: 12, maxWidth: 175 }}
          value={filterCountry}
          onChange={(e) => setFilterCountry(e.target.value)}
          title="Lọc danh sách Proxy theo Quốc gia"
        >
          <option value="ALL">Quốc gia: Tất cả ({availableCountries.length})</option>
          {availableCountries.map((c) => (
            <option key={c.code} value={c.code}>
              [{c.code}] {c.name} ({c.count})
            </option>
          ))}
        </select>

        <select
          id="browser-proxy-selector"
          className="select mono"
          style={{ flex: 1, minWidth: 260, padding: '4px 8px', fontSize: 12 }}
          value={activeTab?.proxyId ?? 'DIRECT'}
          onChange={(e) => activeTab && void handleSwitchProxyForTab(activeTab.id, e.target.value)}
          title="Chọn hoặc đổi nóng Proxy riêng cho Tab hiện tại (ưu tiên Sống + SSL + Hạng S/A + Tốc độ cao)"
        >
          <option value="DIRECT">Direct IP (Không dùng Proxy)</option>
          {selectorProxies.map((p) => (
            <option key={p.id} value={p.id}>
              [{p.countryCode}] {p.countryName} • [{p.qualityGrade} {p.qualityScore}] • {p.protocol.toUpperCase()}{' '}
              {p.host}:{p.port}
              {p.latencyMs != null ? ` • ${p.latencyMs}ms` : ''}
              {p.speedKbps ? ` • ${formatSpeed(p.speedKbps)}` : ''}
              {p.supportsHttps ? ' • SSL' : ''}
            </option>
          ))}
        </select>

        <label
          className="checkbox-label"
          style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}
          title="Chỉ hiển thị proxy sống hỗ trợ SSL/HTTPS và xếp hạng cao lên đầu"
        >
          <input
            id="browser-ssl-only"
            type="checkbox"
            checked={onlyQualityHttps}
            onChange={(e) => setOnlyQualityHttps(e.target.checked)}
          />
          <span>Ưu tiên SSL &amp; Nhanh ({selectorProxies.length})</span>
        </label>
      </div>

      {/* Quick Bookmarks Bar */}
      <div className="browser-bookmarks-bar">
        <Bookmark size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        {(settings.bookmarks ?? []).map((bm) => (
          <div
            key={bm.id}
            className="bookmark-chip"
            onClick={() => void navigateToUrl(bm.url)}
            title={bm.url}
          >
            <span>{bm.label}</span>
            <button
              type="button"
              className="bookmark-del"
              onClick={(e) => void handleDeleteBookmark(bm.id, e)}
              title="Xóa bookmark"
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          style={{ padding: '1px 6px', fontSize: 11, flexShrink: 0 }}
          onClick={() => void handleAddBookmark()}
        >
          <Plus size={11} /> Lưu trang
        </button>
      </div>

      {/* Isolation, Geo-Fingerprint Sync, Auto-Failover, WebRTC Guard, UA, Auto-Rotate & Cookie Manager Strip */}
      {activeTab && (
        <div className="browser-isolation-bar" style={{ fontSize: 11.5, gap: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <ShieldCheck size={14} style={{ color: 'var(--success)' }} />
              <strong className="mono">{activeTab.partition}</strong>
            </span>

            <label
              className="checkbox-label"
              style={{ fontSize: 11.5 }}
              title="Tự động kiểm thử và chuyển sang proxy HTTPS sống tốt hơn nếu tab gặp ERR_CONNECTION_CLOSED"
            >
              <input
                type="checkbox"
                checked={activeTab.autoFailover !== false}
                onChange={(e) => void handleUpdateTabOptions({ autoFailover: e.target.checked })}
              />
              <span>Tự đổi khi lỗi</span>
            </label>

            <label
              className="checkbox-label"
              style={{ fontSize: 11.5 }}
              title="Đồng bộ Timezone, Locale và Accept-Language theo quốc gia của Proxy"
            >
              <input
                type="checkbox"
                checked={activeTab.geoSync !== false}
                onChange={(e) => void handleUpdateTabOptions({ geoSync: e.target.checked })}
              />
              <span>Geo-Sync</span>
            </label>

            {activeGeoFp && (
              <span className="badge badge-success mono" style={{ fontSize: 10.5 }}>
                {activeTab.syncedTimezone || activeGeoFp.timezone} • {activeTab.syncedLocale || activeGeoFp.locale}
              </span>
            )}

            <label className="checkbox-label" style={{ fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={activeTab.webrtcBlock}
                onChange={(e) => void handleUpdateTabOptions({ webrtcBlock: e.target.checked })}
              />
              <span>Chặn WebRTC</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>UA:</span>
              <select
                className="select"
                style={{ padding: '2px 5px', fontSize: 11, maxWidth: 160 }}
                value={activeTab.userAgent}
                onChange={(e) => void handleUpdateTabOptions({ userAgent: e.target.value })}
              >
                {USER_AGENT_PRESETS.map((ua) => (
                  <option key={ua.id} value={ua.value}>
                    {ua.label}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>Xoay IP:</span>
              <select
                className="select"
                style={{ padding: '2px 5px', fontSize: 11 }}
                value={activeTab.autoRotateMinutes}
                onChange={(e) =>
                  void handleUpdateTabOptions({ autoRotateMinutes: Number(e.target.value) })
                }
              >
                <option value={0}>Tắt</option>
                <option value={5}>5p</option>
                <option value={15}>15p</option>
                <option value={30}>30p</option>
                <option value={60}>60p</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ fontSize: 11.5, padding: '2px 7px' }}
              onClick={() => setShowCookieModal(true)}
            >
              <Cookie size={12} />
              <span>Cookies</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ fontSize: 11.5, padding: '2px 6px' }}
              onClick={() => void handleClearCookies()}
            >
              Xóa Data
            </button>
          </div>
        </div>
      )}

      {/* Smart Failover Error Banner */}
      {activeTab?.lastError && (
        <div className="browser-failover-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} />
            <span>
              Lỗi kết nối qua Proxy trên Tab này: <strong className="mono">{activeTab.lastError}</strong>
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void handleFailover()}
            disabled={failoverLoading}
          >
            {failoverLoading
              ? 'Đang kiểm thử proxy thay thế...'
              : 'Đổi nhanh sang Proxy HTTPS sống tốc độ cao'}
          </button>
        </div>
      )}

      {/* Workspace Picker Modal Overlay */}
      {showWorkspaceMenu && (
        <div className="modal-backdrop" onClick={() => setShowWorkspaceMenu(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Bộ phiên Tab đã lưu (Workspaces)</h2>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setShowWorkspaceMenu(false)}
              >
                <X size={16} />
              </button>
            </div>
            {workspaces.length === 0 ? (
              <div className="empty-state" style={{ padding: 24 }}>
                Chưa có Workspace nào. Bấm <strong>Lưu bộ Tab</strong> để lưu nhanh nhiều tab kèm proxy.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {workspaces.map((ws) => (
                  <div key={ws.id} className="source-item" style={{ padding: '10px 12px' }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{ws.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {ws.tabs.length} tab • Cập nhật{' '}
                        {new Date(ws.updatedAt).toLocaleString('vi-VN')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void handleLoadWorkspace(ws)}
                      >
                        Mở Workspace
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-icon btn-ghost"
                        onClick={async () => {
                          await api.deleteWorkspace(ws.id);
                          await loadWorkspaces();
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Per-Tab Cookie Manager Modal */}
      <CookieManagerModal
        open={showCookieModal}
        tabId={activeTab?.id ?? null}
        tabTitle={activeTab?.title || activeTab?.partition || 'Tab'}
        onClose={() => setShowCookieModal(false)}
        onNotify={onToast}
      />

      {/* Main Viewport Area (Single Tab or Split-View Dual Pane) */}
      {splitMode ? (
        <div className="browser-split-host">
          {/* Left Pane (Active Tab) */}
          <div className="browser-split-pane active-pane">
            <div className="browser-split-pane-header">
              <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Khung Trái (Đang chọn): {activeTab?.title || '—'}
              </span>
              <span className="badge badge-accent mono" style={{ fontSize: 10.5 }}>
                {activeProxy ? `[${activeProxy.countryCode}] ${activeProxy.host}` : 'Direct'}
              </span>
            </div>
            <div ref={leftSplitRef} className="browser-split-canvas">
              {desktop ? (
                <div className="empty-state" style={{ paddingTop: 48 }}>
                  <Globe size={24} />
                  <div>Chromium WebContentsView Trái ({activeTab?.partition})</div>
                </div>
              ) : (
                activeTab && renderWebTabPanel(activeTab, true)
              )}
            </div>
          </div>

          {/* Right Pane (Secondary Tab) */}
          <div className="browser-split-pane">
            <div className="browser-split-pane-header">
              <span style={{ fontWeight: 600 }}>Khung Phải:</span>
              <select
                className="select"
                style={{ padding: '2px 6px', fontSize: 11.5, maxWidth: 210 }}
                value={secondaryTab?.id ?? ''}
                onChange={(e) => setSecondaryTabId(e.target.value)}
              >
                {tabs
                  .filter((t) => t.id !== activeTab?.id)
                  .map((t) => {
                    const p = proxyById(t.proxyId);
                    return (
                      <option key={t.id} value={t.id}>
                        {t.title} ({p ? p.countryCode : 'Direct'})
                      </option>
                    );
                  })}
              </select>
              {secondaryTab && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '2px 6px', fontSize: 11 }}
                  onClick={() => void handleSelectTab(secondaryTab.id)}
                >
                  Đưa sang Trái
                </button>
              )}
            </div>
            <div ref={rightSplitRef} className="browser-split-canvas">
              {desktop ? (
                <div className="empty-state" style={{ paddingTop: 48 }}>
                  <Globe size={24} />
                  <div>
                    {secondaryTab
                      ? `Chromium WebContentsView Phải (${secondaryTab.partition})`
                      : 'Hãy mở thêm 1 tab để hiển thị song song.'}
                  </div>
                </div>
              ) : secondaryTab ? (
                renderWebTabPanel(secondaryTab, true)
              ) : (
                <div className="empty-state" style={{ paddingTop: 48 }}>
                  <span>Chưa có Tab thứ 2.</span>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleNewTab(false, true)}>
                    <Plus size={13} /> Tạo Tab thứ 2
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div ref={viewportRef} className="browser-viewport-host">
          {desktop ? (
            <div className="empty-state" style={{ paddingTop: 64 }}>
              <Globe size={28} />
              <div>Chromium WebContentsView đang hiển thị cho Tab cô lập ({activeTab?.partition})</div>
            </div>
          ) : (
            activeTab && renderWebTabPanel(activeTab, false)
          )}
        </div>
      )}
    </section>
  );
};
