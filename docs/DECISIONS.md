# Quyết định kỹ thuật — nâng cấp 2026-12-02

## Nguồn

Đã đọc attachment 9ebf612a-1eeb-4107-b7bc-0e8d8f1ae773/pasted-text-1.txt. BUILD_SPEC.md và UI_UX_UPGRADE.md gốc vắng mặt; tạo lại tài liệu source hiện tại có ghi nguồn và giới hạn, không giả vờ đã đọc bản gốc.

## Giữ kiến trúc và dependency

Dùng src/app và src/worker sẵn có; không tạo cây web/worker song song, không thêm PDF library hoặc thư viện UI. React/Vite + Workers/Neon Postgres qua Hyperdrive và Neon Object Storage là runtime; D1 giữ làm nguồn rollback.

## Identity

Cookie ngẫu nhiên và SHA-256, không fingerprint; metadata OS/browser là nhãn và tương thích. Dùng seq AUTOINCREMENT làm primary key nội bộ, id UUID UNIQUE. Trigger gán label trong transaction insert để không cần MAX(seq)+1 dễ race. Hai cột expiry/refreshed hỗ trợ sliding renewal atomic.

Nhãn chỉ quản trị sửa; thay UA/metadata không tự đổi label đã hiển thị. first_email chỉ lưu email từ identity đã xác minh.

## Pairing và quyền admin

Mã 31 alphabet, rejection sampling và regenerate cả mã nếu thiếu class; HMAC secret riêng thay PIN tĩnh. Consumption/cấp quyền trong transaction Neon; tạo mã mới thu hồi mã cũ trong transaction. Danh sách admin không đọc lại mã/hash.

Access JWT xác minh bằng Web Crypto, không thêm package. Development-only header chỉ được chấp nhận ở loopback, mặc định deploy production. Email thường được xác thực không đồng nghĩa admin.

## Printer lease

Giữ lease và state machine; thêm device ID + per-page session ID. Cookie phiên chia sẻ giữa tab là chưa đủ. iframe không đặt custom header nên truyền session_id trong query; đây không phải bearer secret, vẫn cần cả hai cookie. Không đặt device token hoặc code trong query.

Mỗi reload là page mới nên có thể phải đợi lease 90 giây. Đây là đánh đổi bảo vệ tab duplicate không giành khóa.

## Upload và schema tương thích

Mọi write phải JSON nên thay upload multipart bằng JSON/base64; body được giới hạn theo encoded size và file được kiểm tra bytes/magic. Giữ 20 MiB nhưng payload tăng ~33%; cần nghiệm thu tài liệu lớn/máy cấu hình thấp.

Giữ tên print_jobs.host_name (snapshot tương đương sender_host) và printer_lock.holder_device_id (tương đương holder), tránh rename/mất dữ liệu. device_id được ghi cho job mới. Sender cũ không tiếp tục được sau phát hành, cần drain/expire job cũ trước nâng cấp.

## Frontend và kiểm thử

Cookie là identity, localStorage chỉ lưu role; không dùng localStorage để cấp quyền. init trước route; code fragment được xóa trước init/fetch. Modal div thay HTML dialog để hỗ trợ Safari14.

Vitest Worker dùng D1 và file storage giả lập cho domain flows, adapter Postgres có test transaction riêng, Vitest Node cho React render/helpers. Tách do loader CommonJS React lỗi trên Worker với path Windows. Build target là điều kiện compile, không phải bằng chứng runtime Safari/Firefox/Edge cũ.

## Những khác biệt so với attachment

- Migration 0004 thay vì 0002 đã tồn tại; giữ lịch sử.
- ua.ts ở src/worker theo conventions, không tạo lib/ua.ts trùng lặp.
- Giữ tên schema/source hiện hữu và thêm cột, không đổi tên theo pseudo-schema.
- Tạo lại hai tài liệu bị thiếu, không xác minh whitelist gốc; không thêm dependency.
- Tích hợp consumer trang Thiết bị trong commit bước 3 để App không tham chiếu module thiếu; bước 4 thêm kiểm thử admin, vẫn có commit riêng.
- Request-time fail-closed phù hợp Cloudflare bindings thay startup process.
- Không kiểm chứng máy in Epson, shortcut kiosk, Access live hay browser/OS không có; matrix ghi chưa thử.
- Công cụ DevTools không cho truy cập path workspace để upload/lưu ảnh; chỉ xem screenshot trực tiếp. Picker file từ đĩa chưa xác minh bằng browser. Bằng chứng upload D1/R2 là của phiên bản cũ, không thay thế kiểm thử upload Neon Object Storage hiện tại.
