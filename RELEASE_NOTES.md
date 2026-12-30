## PCGX Proxy Manager v2.0.1 — Bản vá Ổn định & Nâng cấp Trải nghiệm

### Các lỗi đã khắc phục & Cải tiến trong v2.0.1

1. **Khắc phục triệt để lỗi `ERR_CONNECTION_CLOSED (-100)` trên Đa Tab Proxy**
   - Siết chặt kiểm định nguồn kiểm thử (chỉ chấp nhận phản hồi `2xx` có IP thật, loại bỏ trang chặn HTML / chuyển hướng `302`) và bắt buộc xác thực chứng chỉ TLS thật (`strictTls`) khi gắn nhãn `SSL`.
   - Bổ sung cơ chế **Tự đổi khi lỗi (Auto-Failover)** và **Kiểm thử sống song song (`pickLiveVerifiedProxy`)**: khi đổi proxy hoặc gặp lỗi kết nối `ERR_CONNECTION_CLOSED` / `ERR_TUNNEL_CONNECTION_FAILED`, hệ thống ghi nhớ proxy/dải mạng lỗi và test song song top proxy HTTPS chất lượng cao nhất để chuyển ngay sang proxy thực sự vào được web.

2. **Bộ lọc Khu vực / Quốc gia & Ưu tiên Proxy chất lượng cao trên Đa Tab Proxy**
   - Thêm thanh lọc riêng ngay trên trình duyệt: **Khu vực (`SEA / APAC / EU / NA / SA / MEA`)** → **Quốc gia** → **Ưu tiên SSL & Nhanh**, tự động xếp proxy sống hỗ trợ SSL + Hạng S/A + Tốc độ cao lên đầu danh sách và bỏ lỗi lặp mã quốc gia trên Windows (`JP JP`).

3. **Bấm trực tiếp đầu cột để Sắp xếp trên Kho Proxy Pro**
   - Hỗ trợ bấm vào tiêu đề cột **`PROXY`**, **`HẠNG / LOẠI`**, **`VỊ TRÍ`**, **`PING`** và **`TỐC ĐỘ`** để đảo chiều tăng/giảm (`▲ / ▼`) ngay lập tức, đẩy giá trị trống (`—`) xuống cuối bảng và chống nhấp nháy `"Đang tải..."` trong lúc đang quét.
   - Bổ sung nút **Dừng đo** khi đang chạy *Đo Tốc độ & Ma trận*.

4. **Hoàn thiện nút Tạm dừng / Dừng hẳn tức thì cho Quét & Kiểm tra lại**
   - Hiển thị nút **`Tạm dừng / Tiếp tục`** và **`Dừng hẳn`** cố định trên **thanh tiêu đề toàn cục** (bấm được từ mọi màn hình) lẫn ngay trong **khung tiến độ trực tiếp** của *Dò tìm & Test* và *Kiểm tra lại*.
   - Truyền `AbortSignal` trực tiếp xuống socket TCP/HTTP/TLS/SOCKS giúp bấm **Dừng hẳn** ngắt tiến trình tức thì thay vì chờ timeout.
   - Cải thiện tab **Kiểm tra lại**: thêm ngưỡng ngắn (`5 phút`, `15 phút`), đồng bộ đếm proxy sống với thanh bên trái và thêm nút 1 chạm chuyển sang kiểm tra toàn bộ kho khi không có proxy quá hạn.

---

### Tải xuống cho Windows (x64)
- **Bản cài đặt chuẩn (`Setup.exe`):** `PCGX.Proxy.Manager-2.0.1-x64-Setup.exe`
- **Bản chạy ngay không cần cài (`Portable.exe`):** `PCGX.Proxy.Manager-2.0.1-x64-Portable.exe`
