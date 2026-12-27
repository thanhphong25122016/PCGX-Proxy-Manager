import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WIN_INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

export interface SystemProxyResult {
  supported: boolean;
  enabled: boolean;
  proxyServer: string | null;
  error?: string;
}

export function isSystemProxySupported(): boolean {
  return process.platform === 'win32';
}

/**
 * Enable or disable Windows System Proxy safely via HKCU Internet Settings registry.
 * Automatically notifies WinInet via PowerShell refresh when available.
 */
export async function setWindowsSystemProxy(
  enable: boolean,
  host = '127.0.0.1',
  port = 10808,
): Promise<SystemProxyResult> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      enabled: false,
      proxyServer: null,
      error: 'Windows System Proxy chỉ khả dụng khi chạy trên Windows.',
    };
  }

  const serverStr = `${host}:${port}`;
  try {
    if (enable) {
      await execFileAsync('reg', ['add', WIN_INET_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f']);
      await execFileAsync('reg', ['add', WIN_INET_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', serverStr, '/f']);
      await execFileAsync('reg', [
        'add',
        WIN_INET_KEY,
        '/v',
        'ProxyOverride',
        '/t',
        'REG_SZ',
        '/d',
        'localhost;127.*;10.*;172.16.*;192.168.*;<local>',
        '/f',
      ]);
    } else {
      await execFileAsync('reg', ['add', WIN_INET_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f']);
    }

    // Best-effort WinInet refresh so running Chrome/Edge picks up the registry change immediately
    await execFileAsync('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class WinInet { [DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'; [WinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [WinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null`,
    ]).catch(() => {});

    return {
      supported: true,
      enabled: enable,
      proxyServer: enable ? serverStr : null,
    };
  } catch (err) {
    return {
      supported: true,
      enabled: false,
      proxyServer: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
