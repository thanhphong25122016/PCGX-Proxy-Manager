## PCGX Proxy Manager v2.0.0 — Bản nâng cấp Chuyên nghiệp Toàn diện

### 5 Trụ cột tính năng mới trong v2.0.0

1. **Chấm điểm Chất lượng Thông minh (Pro Proxy Intelligence)**
   - Xếp hạng tự động **Hạng S / A / B / C** (`0–100` điểm) kết hợp Ping, Băng thông tải thực (`KB/s – MB/s`), Uptime, độ ẩn danh (`Elite`), hỗ trợ SSL và khả năng mở khóa website đích.
   - Phân loại **IP Dân cư / Nhà mạng (`ISP`)** vs **Datacenter (`DC`)**.
   - **Ma trận Website Đích (Site Matrix):** Kiểm tra khả năng truy cập thực tế tới **Google**, **Cloudflare**, **YouTube** và các tên miền tùy chỉnh.
   - Chip lọc nhanh 1 chạm: *Chỉ Hạng S & A*, *IP Dân cư / ISP*, *Mở khóa Google / CF / YouTube*.

2. **Local Proxy Gateway & Windows System Proxy**
   - Tích hợp sẵn bộ chuyển tiếp cục bộ **HTTP/HTTPS (`127.0.0.1:10808`)** và **SOCKS5 (`127.0.0.1:10809`)** cho mọi phần mềm ngoài (Chrome, Telegram, Python, cURL, Antidetect...).
   - 3 chế độ định tuyến: **Sticky + Auto-Failover**, **Xoay định kỳ theo phút**, **Xoay sau mỗi N request**; lọc pool theo Hạng S/A, Yêu thích hoặc Khu vực; hỗ trợ **Ghim proxy cố định** từ Kho Proxy / Yêu thích.
   - Công tắc **Windows System Proxy** 1 chạm (tự động tắt an toàn khi thoát phần mềm để không bao giờ bị mất mạng Windows).

3. **Trình duyệt Đa Tab Nâng cao (Multi-Tab Browser Pro)**
   - **Split-View 2 màn hình song song:** Chạy đồng thời 2 tab độc lập với 2 IP, 2 kho Cookie và 2 dấu vân tay hoàn toàn tách biệt.
   - **Geo-Fingerprint Sync:** Tự động đồng bộ **Timezone**, **Locale** và header **`Accept-Language`** khớp với quốc gia của Proxy đang gắn trên từng Tab (CDP + Session WebRequest).
   - **Per-Tab Cookie Manager:** Xem, tìm kiếm, xóa lẻ, xuất và nạp Cookie JSON riêng cho từng Tab.
   - **Thanh Bookmark nhanh** & bộ phím tắt (`Alt+T`, `Alt+Shift+N`, `Alt+S`, `Ctrl+L`).

4. **Trung tâm Điều hành & Thống kê (Command Dashboard)**
   - 4 thẻ KPI tổng quan (*Proxy Sống / Tổng*, *Hạng S & A*, *Ping & Băng thông TB*, *Local Gateway*).
   - Biểu đồ phân bổ khu vực bấm vào lọc trực tiếp, Histogram phân bố độ trễ Ping, thanh tỉ trọng Hạng S/A/B/C và Bảng xếp hạng hiệu suất Nguồn quét (*Top Yield*).

5. **Tự động hóa, Khay hệ thống Windows & Command Palette (`Ctrl+K`)**
   - Lịch chạy ngầm: **Tự động quét proxy định kỳ**, **Tự kiểm tra lại Yêu thích**, **Tự dọn proxy chết sau N lần lỗi**.
   - **Sao lưu & Khôi phục Toàn bộ Hệ thống (`.json`)** 1 click (Proxy, Yêu thích, Nguồn, Workspaces, Bookmarks, Cấu hình Gateway).
   - **Windows System Tray:** Thu nhỏ xuống khay hệ thống giữ Gateway chạy nền, xoay IP / bật tắt System Proxy trực tiếp từ menu chuột phải.
   - **Command Palette (`Ctrl+K`):** Tìm nhanh và thực thi tức thì mọi lệnh quản trị trong toàn bộ ứng dụng.

---

### Tải xuống cho Windows (x64)
- **Bản cài đặt chuẩn (`Setup.exe`):** `PCGX Proxy Manager-2.0.0-x64-Setup.exe`
- **Bản chạy ngay không cần cài (`Portable.exe`):** `PCGX Proxy Manager-2.0.0-x64-Portable.exe`
