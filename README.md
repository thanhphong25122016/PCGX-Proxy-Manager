# PCGX Proxy Manager v2.0

Ứng dụng chuyên nghiệp giúp **dò tìm, chấm điểm chất lượng, kiểm thử băng thông & ma trận website, định tuyến qua Local Proxy Gateway** và tích hợp **Trình duyệt Đa Tab Split-View cô lập proxy**, hỗ trợ chạy trên cả **Windows Desktop (`.exe`)** lẫn **Web Mode / Docker**.

## Tính năng nổi bật (v2.0)

1. **Trung tâm Điều hành & Thống kê (Dashboard):** 4 thẻ KPI tổng quan, biểu đồ phân bổ Proxy theo 6 khu vực (click để lọc nhanh), biểu đồ độ trễ Ping, tỉ trọng Hạng S/A/B/C và bảng xếp hạng hiệu suất nguồn quét (*Top Yield*).
2. **Kho Proxy Pro & Chấm điểm Thông minh:**
   - Tự động chấm điểm **Hạng S / A / B / C** (`0–100`), phân loại **IP Dân cư (`ISP`) vs Datacenter (`DC`)**, đo **Băng thông tải thực (`KB/s – MB/s`)** và **Ma trận Website Đích (`Google / Cloudflare / YouTube / Custom`)**.
   - Cây địa lý Offline (0ms) 6 khu vực + chip lọc nhanh 1 chạm + chọn hàng loạt + Import/Export `TXT / CSV / JSON`.
3. **Local Proxy Gateway & Windows System Proxy:**
   - Mở sẵn 2 cổng cục bộ **HTTP/HTTPS (`127.0.0.1:10808`)** và **SOCKS5 (`127.0.0.1:10809`)** cho mọi ứng dụng ngoài (Chrome, Telegram, cURL, Python, Antidetect...).
   - Hỗ trợ **Sticky + Auto-Failover**, xoay IP định kỳ theo phút hoặc theo số request, ghim proxy cố định, theo dõi lưu lượng live và bật/tắt **Windows System Proxy** an toàn (tự động tắt khi thoát ứng dụng).
4. **Dò tìm & Kiểm thử Đa tầng + Kiểm tra lại Proxy cũ (Stale Re-check):**
   - Thu thập song song từ 16+ nguồn công khai + nguồn tùy chỉnh, test đa tầng TCP → Handshake/SSL → Rotating Judges → GeoIP.
   - Tab Kiểm tra lại lọc theo ngưỡng cũ (`> 30p`, `> 2h`, `> 6h`, `> 24h`), Yêu thích, Proxy đang gắn trên Tab trình duyệt, so sánh Ping Trước/Sau và dọn proxy chết 1 chạm (bảo vệ mục Yêu thích).
5. **Trình duyệt Đa Tab Pro (Electron Chromium + Web Mode):**
   - **Split-View 2 màn hình song song** chạy 2 Tab với 2 IP & 2 kho Cookie tách biệt hoàn toàn.
   - **Geo-Fingerprint Sync:** Đồng bộ Timezone, Locale và `Accept-Language` khớp quốc gia Proxy.
   - **Per-Tab Cookie Manager** (xem/xóa/xuất/nhập JSON), **Quick Bookmarks Bar**, Tab Ẩn danh (RAM-only), WebRTC Leak Guard, User-Agent, Auto-Rotate, Smart Failover và Workspaces.
6. **Tự động hóa, System Tray & Command Palette (`Ctrl+K`):**
   - Lịch chạy ngầm tự động quét proxy, tự kiểm tra Yêu thích, tự dọn proxy chết, sao lưu/khôi phục toàn bộ hệ thống (`.json`), Windows System Tray và bảng lệnh nhanh `Ctrl+K`.

## Cài đặt & Chạy nhanh

Yêu cầu: **Node.js >= 20** (khuyến nghị Node 22).

```bash
npm install
```

### 1. Chạy Bản Web (`Web Mode`)

```bash
npm run start:web
```
Mở trình duyệt tại `http://127.0.0.1:3845`.

### 2. Chạy Bản Web bằng Docker

```bash
docker compose up -d --build
```

### 3. Chạy Bản Desktop (Electron)

```bash
npm run desktop
```

### 4. Đóng gói file cài đặt Windows (`.exe` NSIS Installer & Portable)

```bash
npm run build:win
```
Workflow `.github/workflows/build-windows.yml` tự động kiểm thử, đóng gói `.exe` trên `windows-latest` và tự tạo **GitHub Release** khi push tag `v*`.

### 5. Kiểm tra kiểu & Kiểm thử tự động

```bash
npm run typecheck
npm test
```
