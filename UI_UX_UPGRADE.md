# UX thiết bị và ghép nối

Tài liệu mới từ attachment ngày 2026-12-02; không có bản UI_UX_UPGRADE.md gốc trong checkout để so sánh. Dùng design tokens và CSS hiện có, không thêm thư viện UI/Tailwind.

## 1. Nguyên tắc

Người gửi không nhập tên máy hoặc mã. Chỉ quản trị viên được sửa tên trong trang Thiết bị. Cookie là identity; localStorage chỉ lưu vai trò tùy chọn. Không dùng fingerprint hay phát hiện ẩn danh.

## 2. Khởi tạo

Trước mọi route: device/init rồi me. Skeleton có trạng thái live; lỗi có Thử lại. COOKIES_BLOCKED hướng dẫn bật cookie. Xóa fragment ghép trước khởi tạo mạng.

## 3. Layout

Giữ màu xanh hiện có, tokens --brand/--surface/--border/--muted. Sidebar chỉ hiển thị Thiết bị khi isAdmin. Người thường vào /devices thấy Không có quyền và không gọi danh sách admin.

## 4. Trạng thái và accessibility

Dùng semantic input radio/button/table/time, focus nhìn thấy, tên nút icon rõ. Vùng nút >=44px. Không dùng hover làm lối duy nhất. Modal div có role=dialog, aria-modal, focus ban đầu, trap Tab/Shift+Tab, Esc và trả focus khi đóng.

## 5. Các trang

### 5.1. Chọn vai trò

Hiện Máy này: label cùng biểu tượng desktop/tablet/mobile và dòng Quản trị viên có thể đổi tên máy này.

Hai RadioCards Máy con/Máy in. Máy con luôn chọn được. Máy in:
- Unsupported: khóa, Máy in cần Chrome hoặc Edge trên máy tính.
- Chưa ghép: khóa và hướng dẫn nhờ admin tạo mã trong Thiết bị.
- Đã ghép và supported: chọn được.

Chưa chọn: khóa hành động chính, giải thích bên dưới. Đã chọn trước còn hợp lệ: chuyển sau 1 giây, có Đổi vai trò để hủy. Ghi rõ cookie/ẩn danh tạo thiết bị mới.

### 5.2. Gửi tài liệu

Chọn file nổi bật. Cảm ứng bỏ gợi ý kéo thả. Chỉ PDF/JPEG/PNG <=20 MiB, lỗi hiển thị rõ; loading và chống gửi đôi. Khi chưa nhận được phản hồi, retry cùng nội dung giữ idempotency key. Nhãn máy lấy từ me, không đưa vào upload payload.

### 5.3. Máy in

/in#pair=… xóa fragment trước mạng. Hiện đang ghép, thành công 2 giây, lỗi mã invalid hoặc khóa với đếm ngược. Không có mã và chưa ghép: chỉ hướng dẫn, không có ô nhập. Unsupported có thông báo rõ.

Paired desktop Chrome/Edge tự register. Busy hiển thị nhãn đang giữ khóa, có thử lại. Không xác nhận giấy in tự động. Đã chuyển PRINTING thì không cho bấm in lại cùng lệnh.

### 5.4. Hàng đợi và lịch sử

Giữ luồng TTL, cancel và xác nhận UNCERTAIN hiện có. Cần phân biệt server chấp nhận trạng thái với kết quả vật lý.

### 5.5. Cài đặt

Tên thiết bị chỉ đọc, vai trò hiện tại và nút Đổi vai trò. Admin có liên kết /devices.

### 5.6. Thiết bị

Bảng: tên (bút sửa; Enter lưu/Esc hủy), loại OS/browser cùng icon, badge vai trò, lần cuối thấy tương đối, hành động hủy ghép/xóa với xác nhận. Gắn Máy này cho current device. Dưới 640px chuyển hàng thành thẻ.

Tạo mã hiển thị một lần trong dialog: monospace nhóm 3+3, countdown giây, copy code/link/Chrome/Edge command, revoke, expired và tạo mã mới. Đóng không xem lại code. Danh sách chỉ cho biết còn mã đang hiệu lực và cho thu hồi.

## 6. Tương thích

Chrome87/Edge88/Firefox78/Safari14/iOS14 là compile target. Clipboard feature detection + textarea/execCommand fallback; focus và 100vh fallback; safe-area mobile. Không dựa optional browser APIs không có fallback. In-app banner trên mọi route hợp lệ, copy liên kết sạch không chứa mã.

Kết quả thực tế, giới hạn tool và bước kiểm tra browser/phần cứng: docs/COMPATIBILITY.md.
