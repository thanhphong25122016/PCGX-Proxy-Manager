import path from 'node:path';
import { ProxyManagerEngine } from '../core/engine';
import { startApiServer } from './app';

async function main() {
  const port = Number(process.env.PORT || 3845);
  const host = process.env.HOST || '127.0.0.1';
  const dbPath = process.env.PCGX_DB_PATH || path.join(process.cwd(), 'data', 'pcgx-proxies.sqlite');

  const engine = await ProxyManagerEngine.create(dbPath);
  const server = await startApiServer({
    engine,
    port,
    host,
    runtimeMode: 'web',
  });

  console.log(`[PCGX Proxy Manager] Web Server đang chạy tại: ${server.url}`);
  console.log(`[PCGX Proxy Manager] SQLite Database: ${dbPath}`);

  const shutdown = async () => {
    console.log('\n[PCGX Proxy Manager] Đang lưu dữ liệu và tắt máy chủ...');
    await server.close();
    await engine.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[PCGX Proxy Manager] Lỗi khởi động:', err);
  process.exit(1);
});
