# Vận hành thiết bị và in tạm

## Cookie và identity

Cookie thiết bị tối đa 400 ngày, HttpOnly, SameSite=Lax; production Secure + __Host-. Gia hạn khi còn dưới 300 ngày, không quá một lần/ngày.

- Xóa cookie/site data hoặc mở phiên ẩn danh mới tạo identity mới. Không phát hiện ẩn danh bằng fingerprint.
- Máy in mất cookie phải ghép lại qua admin; không phục hồi quyền chỉ bằng tên máy.
- Chrome: Settings → Privacy and security → Site settings → View permissions and data stored across sites → tìm đúng domain → xóa dữ liệu đúng site. Thao tác này làm mất identity máy in.
- Các profile/browser trên cùng máy được xem là các thiết bị riêng. Nhãn có thể trùng vì admin đặt giống nhau; đối chiếu seq/OS/browser/lần cuối thấy rồi đổi nhãn rõ ràng. Không tự gộp theo nhãn hoặc IP.
- Thiết bị chưa ghép không xuất hiện hơn 7 ngày được cron xóa; khi chạm trần `10` thiết bị (`1` máy chủ + `9` máy con), hệ thống có thể thu hồi 1 thiết bị chưa ghép đã ngưng hoạt động quá `30 phút` (không giữ khóa máy chủ hay lệnh chưa hết hạn). Thiết bị đã ghép được giữ.
- Nếu cookie bị chặn: bật cookie cho site và Cloudflare Access, bấm Thử lại. Không có token trong localStorage để thay cookie.

## Quản trị

ADMIN_EMAILS đối chiếu với email JWT Access đã xác minh ở mỗi endpoint admin. Người thường không được liệt kê/sửa/xóa/ghép bằng quyền admin.

Hủy ghép = printer_paired=0 + nhả khóa ngay. Xóa = cookie hiện tại mất hiệu lực, lần sau là thiết bị mới. Lệnh cũ giữ snapshot nhãn; xóa thiết bị không xóa lịch sử tài chính/nghiệp vụ của lệnh.

Mã ghép mặc định 10 phút, một lần; tạo mã mới thu hồi mã cũ. Đóng dialog mất khả năng xem lại. Có thể thu hồi mã đang hiệu lực từ trang Thiết bị mà không cần biết mã.

5 lần sai trong 10 phút theo cả device và HMAC IP: khóa 15 phút. Giữ Retry-After; không lặp request tự động để né giới hạn. Tạo device tối đa 20/giờ/IP-HMAC và tối đa 10 thiết bị (`1` máy chủ + `9` máy con).

## Khóa máy in

Lease 90 giây, heartbeat 20 giây. Khóa gắn cookie thiết bị, cookie phiên in và session_id của page/tab. Tab thứ hai không thể dùng cookie chia sẻ để chiếm lease của tab đầu. Reload tạo session_id mới; chờ lease cũ hết hạn nếu Busy.

Máy in chỉ Chrome/Edge desktop. Trình duyệt gửi/admin có thể là mobile, Firefox/Safari; xem matrix thực nghiệm.

## TTL và lỗi

- Tệp hết hạn sau `5 phút` theo server. API chặn sau TTL dù cron chưa chạy.
- API chặn file sau TTL `5 phút`. Cron mỗi phút xóa Neon Object Storage và chuyển trạng thái; `COMPLETED`/`CANCELLED` xóa file ngay, nếu xóa object thất bại thì giữ bản ghi ở trạng thái `EXPIRED` / gia hạn tác vụ `PrintHub` để cron và alarm thử lại chứ không xóa mất metadata hoặc đếm nhầm `deletedFiles`. Object keys sắp theo thời điểm hết hạn để cron cũng quét được file orphan nếu insert metadata thất bại; storage cleanup giới hạn 50 file/lần.
- Mã máy chủ 6 ký tự tự động đổi sang mã mới sau `10 phút` chờ trống (`0` máy con kết nối và `0` lệnh đang xử lý).
- Claim bỏ dở được requeue tối đa ba lần. PRINTING mất lease chuyển UNCERTAIN, không tự in lại.
- Chỉ xác nhận COMPLETED sau kiểm tra giấy. Hộp thoại đóng, timer Kiosk hay HTTP 200 không chứng minh có bản giấy (`autoAdvance` chỉ đưa về `UNCERTAIN` để chờ người vận hành đối chiếu).
- Gửi lại cùng nội dung sau lỗi mạng dùng cùng idempotency key ở UI; đổi file/tùy chọn tạo lần gửi mới.

## Log và lưu trữ

Không log mã, cookie token, token_hash/code_hash, email kèm code, IP thô hoặc nội dung tệp. rate_limits chỉ lưu HMAC IP. created_by/first_email là metadata được phân quyền, không trả hash qua API.

Cron giữ pair_codes đã dùng/hết hạn đến 7 ngày để quản lý trạng thái rồi xóa; rate_limits được dọn khi khóa/cửa sổ hết hiệu lực. Lịch sử job giữ quy tắc hiện có.

## Nghiệm thu Epson — chưa thử

1. Ghi model Epson, OS, driver, browser/version và profile.
2. Admin tạo link mới, mở shortcut --kiosk-printing trên máy cắm Epson; xác nhận fragment biến mất và máy in active.
3. Thiết bị khác gửi PDF/JPEG/PNG; kiểm tra nhãn và TTL.
4. Chờ claim, xem trước; bấm Mở hộp thoại in Epson; xác nhận đúng Epson, copies, khổ, hướng và màu trong driver.
5. Kiểm tra giấy; sau đó xác nhận COMPLETED. Nếu chưa chắc, dùng UNCERTAIN và đối chiếu trước khi in lại.
6. Mở tab thứ hai, phải Busy; hủy ghép, mọi thao tác máy in phải bị từ chối; ghép lại bằng link mới.
7. Kiểm tra mất mạng/đóng tab/lease hết hạn; không in trùng; file quá TTL không truy cập được.

Ghi kết quả thật trong COMPATIBILITY.md. Không đánh dấu PASS từ source/build.
