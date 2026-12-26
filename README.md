# PCGX Proxy Manager

Ứng dụng quản lý, dò tìm, kiểm thử proxy miễn phí theo **quốc gia / khu vực** và tích hợp **Trình duyệt đa Tab gán proxy độc lập cho từng tab**, hỗ trợ chạy dưới cả 2 hình thức:

- **Bản cài đặt Windows Desktop (`.exe` NSIS Installer & Portable):** Tích hợp trình duyệt Chromium đa tab thực thụ (`WebContentsView` + `session.fromPartition`), mỗi tab dùng 1 proxy riêng (HTTP / HTTPS / SOCKS4 / SOCKS5, kể cả proxy riêng có `user:pass`), hỗ trợ **Tab Ẩn danh (RAM-only)**, cô lập tuyệt đối Cookie/LocalStorage, chặn rò rỉ WebRTC, đổi proxy nóng và xoay IP tự động.
- **Bản Web (`Web Mode` / Docker):** Chạy ngay trên trình duyệt tại `http://127.0.0.1:3845` hoặc triển khai qua Docker, dùng chung toàn bộ lõi thu thập, kiểm thử, quản lý yêu thích, kiểm tra lại proxy cũ và hỗ trợ mở cửa sổ Chrome/Edge cô lập theo hồ sơ + tải file `.pac`.

## Tính năng chính

1. **Kho Proxy phân cấp Khu vực & Quốc gia:** Tự động phân loại IP bằng GeoIP Offline tức thì (0ms) vào 6 khu vực (*Đông Nam Á, Đông Á & TBD, Châu Âu, Bắc Mỹ, Nam Mỹ, Trung Đông & Châu Phi*), lọc đa chiều theo Protocol, mức Ẩn danh (`Elite / Anonymous / Transparent`), độ trễ, hỗ trợ HTTPS, **chọn nhiều dòng thao tác hàng loạt** (Test hàng loạt, ★ Yêu thích, Xóa) và **Import/Export `TXT / CSV / JSON`** (khôi phục trọn vẹn backup JSON kèm tên gợi nhớ, nhãn, ghi chú).
2. **Dò tìm & Kiểm thử Đa tầng Chủ động:** Thu thập song song từ 16 nguồn công khai (API, GitHub Raw, HTML Table) + thêm nguồn tùy chỉnh + chọn lọc giao thức quét (`HTTP/HTTPS/SOCKS4/SOCKS5`); khử trùng lặp, chấm điểm tỷ lệ sống của từng nguồn và test trực tiếp qua đường ống 3 tầng (*Tầng 0: TCP Pre-check → Tầng 1: Protocol Handshake & SSL → Tầng 2: Judge Echo, Ping & Anonymity → Tầng 3: GeoIP*).
3. **Proxy Yêu thích (Favorites):** Gắn tên gợi nhớ (Alias), nhãn (Tags), ghi chú (Notes), xem lịch sử kiểm thử, đặt lịch tự động kiểm tra lại và bảo vệ khỏi bị xóa khi dọn proxy chết.
4. **Tab Kiểm tra lại (Health Check & Stale Re-check):** Tự động theo dõi độ "tươi" của từng proxy, lọc theo nhóm: *Proxy lâu chưa dùng* (`> 30 phút`, `> 2 giờ`, `> 6 giờ`, `> 24 giờ`, `> 7 ngày`), *Proxy Yêu thích*, **Proxy đang gắn trên các Tab trình duyệt**, *Toàn bộ kho* hoặc *Test nhanh danh sách dán vào*; test thực tế theo URL mục tiêu tùy chọn, xem bảng so sánh Ping Trước/Sau (`+/- ms`) và dọn proxy chết chỉ với 1 click.
5. **Trình duyệt Đa Tab cô lập Proxy:** Mỗi tab sở hữu riêng proxy, cookie (hoặc chế độ **Ẩn danh RAM-only**), User-Agent, WebRTC Shield, nút Kiểm tra IP Tab (hiển thị badge xác thực `✓` trên tab), Đổi proxy nóng (Hot-swap), Tự động xoay Proxy theo phút, Smart Failover khi proxy lỗi và lưu/tải **Workspace** nhiều tab.

## Cài đặt & Chạy nhanh

Yêu cầu: **Node.js >= 20** (khuyến nghị Node 22).

```bash
npm install
```

### 1. Chạy Bản Web (`Web Mode`)

```bash
npm run start:web
```
Sau đó mở trình duyệt tại `http://127.0.0.1:3845`.

### 2. Chạy Bản Web bằng Docker

```bash
docker compose up -d --build
```
Dữ liệu SQLite được lưu bền vững trong thư mục `./data/`.

### 3. Chạy Bản Desktop (Electron — có Trình duyệt Đa Tab tích hợp)

```bash
npm run desktop
```

### 4. Đóng gói file cài đặt Windows (`.exe` NSIS Installer & Portable)

Trên máy Windows:
```bash
npm run build:win
```
File cài đặt sẽ được xuất ra thư mục `release/`. Ngoài ra, workflow GitHub Actions tại `.github/workflows/build-windows.yml` sẽ tự động build sẵn bộ cài Windows `.exe` mỗi khi push lên nhánh `main` hoặc chạy thủ công trong tab **Actions**.

### 5. Kiểm thử & Kiểm tra kiểu (Typecheck & Tests)

```bash
npm run typecheck
npm test
```
