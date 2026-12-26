import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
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
  BrowserTabState,
  BrowserWorkspace,
  ProxyRecord,
  USER_AGENT_PRESETS,
} from '../../shared/types';
import { REGION_LABELS, countryCodeToFlag } from '../../shared/regions';
import { api, isDesktopMode } from '../lib/api';

interface BrowserViewProps {
  isActiveView: boolean;
  isModalOpen: boolean;
  aliveProxies: ProxyRecord[];
  pendingOpenProxy: ProxyRecord | null;
  onPendingOpenHandled: () => void;
  onTabsCountChange: (count: number) => void;
  onTabProxyIdsChange?: (proxyIds: string[]) => void;
  onToast: (msg: string, tone?: 'success' | 'warning' | 'danger') => void;
}

const DEFAULT_URL = 'https://whoer.net';

export const BrowserView: React.FC<BrowserViewProps> = ({
  isActiveView,
  isModalOpen,
  aliveProxies,
  pendingOpenProxy,
  onPendingOpenHandled,
  onTabsCountChange,
  onTabProxyIdsChange,
  onToast,
}) => {
  const desktop = isDesktopMode();
  const viewportRef = useRef<HTMLDivElement | null>(null);

  // Unified tab state (driven by Electron IPC in Desktop Mode, or local state in Web Mode)
  const [tabs, setTabs] = useState<BrowserTabState[]>(() =>
    desktop
      ? []
      : [
          {
            id: 'web-tab-1',
            partition: 'persist:pcgx-tab-1',
            incognito: false,
            title: 'Phiên Tab #1',
            url: DEFAULT_URL,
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
  const [urlInput, setUrlInput] = useState(DEFAULT_URL);
  const [workspaces, setWorkspaces] = useState<BrowserWorkspace[]>([]);
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const [checkingIp, setCheckingIp] = useState(false);
  const [launchingWeb, setLaunchingWeb] = useState(false);
  const [pinnedProxies, setPinnedProxies] = useState<Record<string, ProxyRecord>>({});
  const webTabSeqRef = useRef(2);

  const mergedProxies = React.useMemo(() => {
    const map = new Map<string, ProxyRecord>();
    for (const p of aliveProxies) map.set(p.id, p);
    for (const p of Object.values(pinnedProxies)) {
      if (!map.has(p.id)) map.set(p.id, p);
    }
    return Array.from(map.values());
  }, [aliveProxies, pinnedProxies]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;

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

  // Load saved workspaces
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
          url: DEFAULT_URL,
          proxyId: null,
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
  }, [desktop]);

  // Desktop mode: sync WebContentsView bounds pixel-perfectly with viewportRef!
  // Hide native WebContentsView whenever another view or modal/menu overlays the screen.
  useEffect(() => {
    if (!desktop || !window.pcgxDesktop) return;

    const pushBounds = () => {
      const el = viewportRef.current;
      const visible = isActiveView && !isModalOpen && !showWorkspaceMenu && Boolean(el);
      if (!el || !visible) {
        void window.pcgxDesktop!.tabs.setViewportBounds({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        });
        return;
      }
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
  }, [desktop, isActiveView, isModalOpen, showWorkspaceMenu, activeTab?.lastError]);

  // Handle "Mở Tab mới với Proxy này" triggered from Directory or Favorites
  useEffect(() => {
    if (!pendingOpenProxy) return;
    const p = pendingOpenProxy;
    setPinnedProxies((prev) => ({ ...prev, [p.id]: p }));
    onPendingOpenHandled();

    if (desktop && window.pcgxDesktop) {
      void window.pcgxDesktop.tabs
        .create({
          url: DEFAULT_URL,
          proxyId: p.id,
          webrtcBlock: true,
          userAgent: USER_AGENT_PRESETS[0].value,
        })
        .then(() => {
          onToast(
            `Đã mở Tab trình duyệt mới gán riêng ${p.protocol.toUpperCase()}://${p.host}:${p.port} (${countryCodeToFlag(p.countryCode)} ${p.countryName})`,
          );
        });
    } else {
      const id = `web-tab-${webTabSeqRef.current++}`;
      const newTab: BrowserTabState = {
        id,
        partition: `persist:pcgx-${id}`,
        title: `${p.countryName} — ${p.host}`,
        url: DEFAULT_URL,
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
      onToast(`Đã tạo Tab cấu hình riêng cho ${p.protocol.toUpperCase()}://${p.host}:${p.port}`);
    }
  }, [pendingOpenProxy, onPendingOpenHandled, desktop, onToast]);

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
            });
            setTabs((prev) =>
              prev.map((t) =>
                t.id === tab.id ? { ...t, proxyId: res.proxy.id, verifiedIp: null } : t,
              ),
            );
            onToast(
              `[Auto-Rotate] Tab ${tab.title} đã xoay sang ${res.proxy.host}:${res.proxy.port}`,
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

  const proxyById = (id: string | null) =>
    id ? mergedProxies.find((p) => p.id === id) ?? null : null;

  const handleNewTab = async (incognito = false) => {
    const pick = mergedProxies.length > 0 ? mergedProxies[tabs.length % mergedProxies.length] : null;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.create({
        url: DEFAULT_URL,
        proxyId: pick?.id ?? null,
        incognito,
        webrtcBlock: true,
        userAgent: USER_AGENT_PRESETS[0].value,
      });
    } else {
      const seq = webTabSeqRef.current++;
      const id = `web-tab-${seq}`;
      const partition = incognito ? `pcgx-incognito-${seq}` : `persist:pcgx-${id}`;
      setTabs((prev) => [
        ...prev,
        {
          id,
          partition,
          incognito,
          title: incognito
            ? `Ẩn danh #${tabs.length + 1}`
            : pick
              ? `${pick.countryName} — Tab ${tabs.length + 1}`
              : `Tab #${tabs.length + 1}`,
          url: DEFAULT_URL,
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
      setActiveTabId(id);
    }
    if (incognito) {
      onToast('Đã mở Tab Ẩn danh (RAM-only, không lưu Cookie/Cache ra đĩa)');
    }
  };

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
  };

  const handleNavigate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTab) return;
    let target = urlInput.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    setUrlInput(target);

    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.navigate(activeTab.id, target);
    } else {
      let hostTitle = target;
      try {
        hostTitle = new URL(target).hostname;
      } catch {}
      setTabs((prev) =>
        prev.map((t) => (t.id === activeTab.id ? { ...t, url: target, title: hostTitle } : t)),
      );
    }
  };

  const handleSwitchProxy = async (newProxyId: string) => {
    if (!activeTab) return;
    const pid = newProxyId === 'DIRECT' ? null : newProxyId;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.setProxy(activeTab.id, pid);
    } else {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id ? { ...t, proxyId: pid, verifiedIp: null, lastError: null } : t,
        ),
      );
      if (pid) void api.markProxyUsed(pid).catch(() => {});
    }
    const p = proxyById(pid);
    onToast(
      p
        ? `Đổi Proxy nóng thành công: ${p.protocol.toUpperCase()}://${p.host}:${p.port} (${countryCodeToFlag(p.countryCode)} ${p.countryName})`
        : 'Tab đã chuyển về Kết nối Trực tiếp (Không Proxy)',
    );
  };

  const handleUpdateTabOptions = async (patch: {
    webrtcBlock?: boolean;
    userAgent?: string;
    autoRotateMinutes?: number;
    rotateSameRegion?: boolean;
  }) => {
    if (!activeTab) return;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.updateOptions(activeTab.id, patch);
    } else {
      setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, ...patch } : t)));
    }
  };

  const handleCheckTabIp = async () => {
    if (!activeTab) return;
    setCheckingIp(true);
    try {
      if (desktop && window.pcgxDesktop) {
        const res = await window.pcgxDesktop.tabs.checkIp(activeTab.id);
        if (res.ip) {
          onToast(`IP thực tế của Tab này: ${res.ip}${res.country ? ` (${res.country})` : ''}`);
        } else {
          onToast(res.error || 'Không lấy được IP qua proxy hiện tại', 'warning');
        }
      } else if (activeTab.proxyId) {
        const res = await api.testSingleProxy(activeTab.proxyId);
        if (res.result.newStatus === 'alive') {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === activeTab.id
                ? {
                    ...t,
                    verifiedIp: res.proxy.host,
                    verifiedCountry: `${countryCodeToFlag(res.proxy.countryCode)} ${res.proxy.countryName}`,
                    lastError: null,
                  }
                : t,
            ),
          );
          onToast(
            `Xác thực Proxy OK: ${res.proxy.host} (${res.proxy.countryName} • ${res.result.newLatencyMs ?? '?'}ms)`,
          );
        } else {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === activeTab.id
                ? { ...t, lastError: res.result.error || 'Proxy không phản hồi' }
                : t,
            ),
          );
          onToast('Proxy của Tab này hiện không phản hồi — hãy bấm Đổi nhanh Proxy!', 'danger');
        }
      } else {
        const stats = await api.refreshRealIp();
        onToast(`Tab đang kết nối trực tiếp — IP gốc: ${stats.realIp || 'Không rõ'}`);
      }
    } finally {
      setCheckingIp(false);
    }
  };

  const handleFailover = async () => {
    if (!activeTab) return;
    if (desktop && window.pcgxDesktop) {
      const updated = await window.pcgxDesktop.tabs.failover(activeTab.id);
      if (updated) {
        onToast('Đã đổi nhanh sang proxy sống tốt nhất cùng khu vực!');
      } else {
        onToast('Không tìm thấy proxy sống thay thế trong Kho', 'warning');
      }
    } else {
      const curr = proxyById(activeTab.proxyId);
      try {
        const res = await api.pickFailoverProxy({
          excludeProxyId: activeTab.proxyId,
          countryCode: curr?.countryCode,
          region: curr?.region,
        });
        await handleSwitchProxy(res.proxy.id);
      } catch {
        onToast('Không tìm thấy proxy sống thay thế trong Kho', 'warning');
      }
    }
  };

  const handleClearCookies = async () => {
    if (!activeTab) return;
    if (desktop && window.pcgxDesktop) {
      await window.pcgxDesktop.tabs.clearStorage(activeTab.id);
    }
    onToast(`Đã xóa sạch Cookie, Cache & LocalStorage của riêng ${activeTab.partition}`);
  };

  const handleLaunchIsolatedWebWindow = async () => {
    if (!activeTab) return;
    setLaunchingWeb(true);
    try {
      const res = await api.launchWebBrowserProfile({
        proxyId: activeTab.proxyId,
        url: activeTab.url,
        profileKey: activeTab.partition,
        userAgent: activeTab.userAgent,
        incognito: activeTab.incognito,
      });
      if (res.launched) {
        onToast(`Đã mở cửa sổ trình duyệt cô lập riêng cho Tab này (${activeTab.partition})`);
      } else {
        onToast(res.error || 'Không thể tự mở trình duyệt từ server', 'warning');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi khởi chạy trình duyệt cô lập', 'danger');
    } finally {
      setLaunchingWeb(false);
    }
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
        webrtcBlock: t.webrtcBlock,
        userAgent: t.userAgent,
        autoRotateMinutes: t.autoRotateMinutes,
        rotateSameRegion: t.rotateSameRegion,
      })),
    });
    await loadWorkspaces();
    onToast(`Đã lưu Workspace "${saved.workspace.name}" (${saved.workspace.tabs.length} tab)`);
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
    onToast(`Đã khôi phục Workspace "${ws.name}"`);
  };

  const activeProxy = activeTab ? proxyById(activeTab.proxyId) : null;

  return (
    <section id="view-browser" className="browser-view">
      {/* Tab Strip */}
      <div className="browser-tab-bar">
        {tabs.map((t) => {
          const p = proxyById(t.proxyId);
          const isCurrent = t.id === activeTab?.id;
          const chipLabel = p
            ? `${countryCodeToFlag(p.countryCode)} ${p.countryCode}${p.latencyMs != null ? ` ${p.latencyMs}ms` : ''}${t.verifiedIp ? ' ✓' : ''}`
            : `🌐 Direct${t.verifiedIp ? ' ✓' : ''}`;
          return (
            <div
              key={t.id}
              className={`browser-tab ${isCurrent ? 'active' : ''}`}
              onClick={() => void handleSelectTab(t.id)}
              title={
                [
                  p ? `${p.protocol.toUpperCase()}://${p.host}:${p.port}` : 'Kết nối trực tiếp',
                  t.incognito ? 'Chế độ Ẩn danh (RAM-only)' : `Session: ${t.partition}`,
                  t.verifiedIp ? `IP xác thực: ${t.verifiedIp}` : null,
                ]
                  .filter(Boolean)
                  .join(' • ')
              }
            >
              {t.incognito && (
                <EyeOff size={12} style={{ color: 'var(--warning)', flexShrink: 0 }} />
              )}
              <span
                className="browser-tab-proxy-chip mono"
                style={t.verifiedIp ? { borderColor: 'var(--success)', color: 'var(--success)' } : undefined}
              >
                {chipLabel}
              </span>
              <span className="browser-tab-title">{t.title || t.url}</span>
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
          title="Mở Tab mới với Proxy và kho Cookie độc lập"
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
          title="Mở Tab Ẩn danh (Incognito) — không lưu Cookie/Cache ra đĩa"
        >
          <EyeOff size={13} />
          <span>Ẩn danh</span>
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, marginBottom: 5 }}>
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

      {/* Navigation + Hot-Swap Proxy Bar */}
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
            id="browser-url-bar"
            className="input mono"
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Nhập địa chỉ website (VD: https://whoer.net)..."
          />
        </form>

        {/* Per-tab Proxy Hot-Swap Selector */}
        <select
          id="browser-proxy-selector"
          className="select mono"
          style={{ maxWidth: 270 }}
          value={activeTab?.proxyId ?? 'DIRECT'}
          onChange={(e) => void handleSwitchProxy(e.target.value)}
          title="Chọn hoặc đổi nóng Proxy riêng cho Tab hiện tại"
        >
          <option value="DIRECT">🌐 Không dùng Proxy (Direct IP)</option>
          {mergedProxies.map((p) => (
            <option key={p.id} value={p.id}>
              {countryCodeToFlag(p.countryCode)} {p.countryCode} | {p.protocol.toUpperCase()} {p.host}:
              {p.port}
              {p.latencyMs != null
                ? ` (${p.latencyMs}ms)`
                : p.status === 'dead'
                  ? ' [Offline]'
                  : ' [Chưa test]'}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void handleCheckTabIp()}
          disabled={checkingIp}
        >
          <Globe size={13} />
          <span>{checkingIp ? 'Đang kiểm tra...' : 'Kiểm tra IP Tab'}</span>
        </button>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void handleFailover()}
          title="Đổi nhanh sang proxy sống khác cùng quốc gia/khu vực"
        >
          <RotateCw size={13} />
          <span>Đổi nhanh Proxy</span>
        </button>
      </div>

      {/* Isolation, WebRTC Guard, User-Agent & Auto-Rotate Strip */}
      {activeTab && (
        <div className="browser-isolation-bar" style={{ fontSize: 11.5, gap: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <ShieldCheck size={14} style={{ color: 'var(--success)' }} />
              <span>
                Session: <strong className="mono">{activeTab.partition}</strong>
              </span>
            </span>

            <label className="checkbox-label" style={{ fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={activeTab.webrtcBlock}
                onChange={(e) => void handleUpdateTabOptions({ webrtcBlock: e.target.checked })}
              />
              <span>Chặn WebRTC</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span>UA:</span>
              <select
                className="select"
                style={{ padding: '2px 6px', fontSize: 11.5 }}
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

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span>Xoay IP:</span>
              <select
                className="select"
                style={{ padding: '2px 6px', fontSize: 11.5 }}
                value={activeTab.autoRotateMinutes}
                onChange={(e) =>
                  void handleUpdateTabOptions({ autoRotateMinutes: Number(e.target.value) })
                }
              >
                <option value={0}>Tắt</option>
                <option value={5}>5 phút</option>
                <option value={15}>15 phút</option>
                <option value={30}>30 phút</option>
                <option value={60}>60 phút</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ fontSize: 11.5, padding: '2px 6px' }}
            onClick={() => void handleClearCookies()}
          >
            Xóa Cookie
          </button>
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
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleFailover()}>
            Đổi nhanh sang Proxy sống cùng khu vực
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
                  <div
                    key={ws.id}
                    className="source-item"
                    style={{ padding: '10px 12px' }}
                  >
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

      {/* Main Viewport Area */}
      <div ref={viewportRef} className="browser-viewport-host">
        {desktop ? (
          <div className="empty-state" style={{ paddingTop: 64 }}>
            <Globe size={28} />
            <div>Chromium WebContentsView đang hiển thị cho Tab cô lập ({activeTab?.partition})</div>
          </div>
        ) : (
          activeTab && (
            <div className="web-browser-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: '0 0 4px', fontSize: 16 }}>
                    Phiên duyệt cô lập — {activeTab.title}
                  </h2>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Đích: {activeTab.url} • Partition: {activeTab.partition}
                  </div>
                </div>
                <span className={`badge ${activeProxy ? 'badge-success' : 'badge-warning'}`}>
                  {activeProxy
                    ? `Đang gán ${activeProxy.protocol.toUpperCase()}://${activeProxy.host}:${activeProxy.port}`
                    : 'Đang dùng Direct IP (chưa chọn Proxy)'}
                </span>
              </div>

              <div className="grid-2">
                <div className="stat-tile">
                  <div className="stat-tile-label">Proxy & Khu vực gán cho Tab này</div>
                  {activeProxy ? (
                    <div style={{ marginTop: 6 }}>
                      <div className="mono" style={{ fontWeight: 600, fontSize: 14 }}>
                        {activeProxy.host}:{activeProxy.port}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {countryCodeToFlag(activeProxy.countryCode)} {activeProxy.countryName}
                        {activeProxy.city ? ` — ${activeProxy.city}` : ''} •{' '}
                        {REGION_LABELS[activeProxy.region]}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                        Ping: <span className="mono">{activeProxy.latencyMs ?? '?'} ms</span> • Ẩn danh:{' '}
                        {activeProxy.anonymity}
                      </div>
                    </div>
                  ) : (
                    <div style={{ marginTop: 6, color: 'var(--text-muted)' }}>
                      Hãy chọn 1 proxy sống ở thanh công cụ phía trên để định tuyến riêng cho Tab này.
                    </div>
                  )}
                </div>

                <div className="stat-tile">
                  <div className="stat-tile-label">Trạng thái cô lập & Xác thực</div>
                  <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                    <div>
                      IP xác thực gần nhất:{' '}
                      <strong className="mono">
                        {activeTab.verifiedIp
                          ? `${activeTab.verifiedIp} (${activeTab.verifiedCountry || ''})`
                          : 'Bấm "Kiểm tra IP Tab" để xác minh'}
                      </strong>
                    </div>
                    <div>
                      Chặn rò rỉ WebRTC:{' '}
                      <strong style={{ color: activeTab.webrtcBlock ? 'var(--success)' : 'var(--warning)' }}>
                        {activeTab.webrtcBlock ? 'Đang bật (disable_non_proxied_udp)' : 'Đã tắt'}
                      </strong>
                    </div>
                    <div>
                      Xoay IP tự động:{' '}
                      <strong>
                        {activeTab.autoRotateMinutes > 0
                          ? `Mỗi ${activeTab.autoRotateMinutes} phút`
                          : 'Tắt'}
                      </strong>
                    </div>
                  </div>
                </div>
              </div>

              <div
                className="card"
                style={{
                  padding: 12,
                  background: 'var(--bg-input)',
                  fontSize: 12.5,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.55,
                }}
              >
                <strong style={{ color: 'var(--text-primary)' }}>
                  Chế độ Web Mode (Trình duyệt tách hồ sơ):
                </strong>{' '}
                Trên bản cài đặt <strong>Windows Desktop (.exe)</strong>, trang web hiển thị trực tiếp ngay bên trong khung tab này bằng Chromium gốc (mỗi tab 1 session + 1 proxy). Khi chạy bằng <strong>bản Web</strong>, bạn có thể bấm nút bên dưới để tự động mở một cửa sổ Chrome/Edge có thư mục hồ sơ Cookie và cờ <code>--proxy-server</code> cô lập hoàn toàn cho từng Tab, hoặc tải file <code>.pac</code>.
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleLaunchIsolatedWebWindow()}
                  disabled={launchingWeb}
                >
                  <ExternalLink size={14} />
                  <span>
                    {launchingWeb
                      ? 'Đang mở hồ sơ trình duyệt...'
                      : 'Mở cửa sổ Chrome/Edge cô lập cho Tab này'}
                  </span>
                </button>

                {activeProxy && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => window.open(api.pacUrl(activeProxy.id), '_blank')}
                  >
                    <Download size={14} />
                    <span>Tải file cấu hình .PAC</span>
                  </button>
                )}
              </div>
            </div>
          )
        )}
      </div>
    </section>
  );
};
