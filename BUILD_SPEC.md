# Epson Temp Print — đặc tả source hiện tại

## 0. Nguồn và phạm vi

Bản gốc BUILD_SPEC.md và UI_UX_UPGRADE.md được attachment nhắc tới không tồn tại trong checkout trước lần nâng cấp 2026-12-02. Tài liệu này được dựng từ yêu cầu attachment và source đã kiểm tra, không phải bản phục hồi của đặc tả gốc. Đường dẫn thực tế là src/app và src/worker, không phải web/ và worker/.

Mục tiêu: tự nhận diện thiết bị bằng cookie; quản trị viên đặt nhãn; máy in ghép một lần qua liên kết hoặc shortcut. Không nhập tên máy hay mã ở giao diện người dùng. Chỉ trang quản trị được sửa nhãn.

## 1. Stack

React 19, TypeScript, Vite; Cloudflare Worker, D1, R2; Wrangler; Vitest. Tệp tạm hỗ trợ PDF/JPEG/PNG tối đa 20 MiB, TTL cố định 1.200 giây.

## 2. Dependency

Không thêm dependency cho nâng cấp này. Tiếp tục dùng react, react-dom và devDependencies đã có trong package.json/package-lock.json: TypeScript, Vite, plugin React, Wrangler, Cloudflare Workers types, Vitest, Cloudflare Vitest plugin, React types. Vì không có danh sách cho phép gốc, đây là danh sách hiện hữu được giữ nguyên, không phải suy diễn quyền thêm thư viện.

## 3. Trust boundary

Cloudflare Access phải bảo vệ toàn bộ origin production, gồm assets và /api. Quyền admin dựa vào JWT RS256 đã xác minh issuer, audience, exp/nbf và email trong ADMIN_EMAILS. Không tin header email đơn lẻ. X-Dev-Admin-Email chỉ dùng khi ENVIRONMENT=development và URL loopback; cấu hình deploy mặc định production.

## 4. Identity thiết bị

- POST /api/device/init nhận touch_points hợp lệ 0–64.
- 32 byte CSPRNG mã hex; chỉ lưu SHA-256 trong devices.token_hash.
- Production: __Host-etp_dev, Path=/, Secure, HttpOnly, SameSite=Lax, Max-Age=34560000 (400 ngày).
- Development HTTP 127.0.0.1: etp_dev, bỏ Secure và tiền tố __Host-. Các origin khác không được hạ bảo mật.
- GET /api/me trả device, isAdmin, inApp và printerSupported; không trả token/hash.
- Cookie còn dưới 300 ngày được gia hạn đầy đủ, tối đa một lần/ngày, có điều kiện atomic trong SQL.
- Chặn cookie: sau init, me trả NO_DEVICE; frontend hiển thị COOKIES_BLOCKED.
- seq dùng INTEGER PRIMARY KEY AUTOINCREMENT; id UUID vẫn UNIQUE. Nhãn mặc định được trigger gán trong cùng transaction insert: Máy N · OS · Browser, hoặc Máy N · Thiết bị khác.
- Label quản trị 1–40 Unicode code points, bỏ ký tự điều khiển, trim. Metadata UA có thể cập nhật nhưng không tự sửa nhãn đang dùng.
- Không dùng canvas/font/GPU fingerprint hoặc lưu IP thô.

## 5. Nhận diện trình duyệt

Ưu tiên Client Hints, rồi UA; touch_points nhận iPad ở chế độ Macintosh. Phân loại desktop/mobile/tablet/unknown; theo dõi in-app và nền Chromium. iOS Chrome/Edge không được coi là Chromium desktop. Chỉ Chrome/Edge desktop được đăng ký máy in. Các dữ liệu này phục vụ tương thích, không thay thế xác thực bằng cookie.

## 6. Upload

Input accept đúng application/pdf,image/jpeg,image/png. POST /api/jobs dùng JSON gồm fileName, fileBase64, copies, paperSize, orientation, colorMode và Idempotency-Key trong header. Không gửi nhãn thiết bị. Giới hạn body trước parse và kiểm tra kích thước bytes/magic bytes sau decode. Base64 tăng kích thước truyền khoảng 33%; không tăng giới hạn tệp 20 MiB.

## 7. API

| Endpoint | Hành vi |
| --- | --- |
| POST /api/device/init | Tạo/nhận lại cookie thiết bị |
| GET /api/me | Thông tin thiết bị hiện tại và quyền admin |
| GET /api/status | active, printer_host lấy từ nhãn thiết bị giữ khóa |
| POST /api/jobs | Gửi tệp; thiếu cookie trả 401 NO_DEVICE |
| GET /api/jobs, GET /api/jobs/:id | Chỉ lệnh thuộc thiết bị hiện tại |
| POST /api/jobs/:id/cancel | Hủy theo state machine hiện hữu |
| POST /api/printer/pair | Ghép bằng mã, không yêu cầu nhập UI |
| POST /api/printer/register | Kiểm tra paired + Chrome/Edge desktop + khóa độc quyền |
| POST /api/printer/heartbeat, /claim | Gia hạn/claim, kiểm tra lại thiết bị và tab |
| GET /api/printer/queue, /session | Chỉ máy in giữ khóa hợp lệ |
| GET /api/printer/jobs/:id/file | Cookie + session_id của iframe; TTL và trạng thái hợp lệ |
| POST /api/printer/jobs/:id/status | Chuyển trạng thái khi phiên giữ khóa hợp lệ |
| GET /api/admin/devices | Danh sách an toàn, chỉ thời hạn mã đang hiệu lực |
| PATCH /api/admin/devices/:id | Đổi label |
| POST /api/admin/devices/:id/unpair | Bỏ ghép, nhả khóa |
| DELETE /api/admin/devices/:id | Xóa thiết bị, cookie mất hiệu lực |
| POST /api/admin/pair-codes | Tạo mã, trả bản rõ đúng một lần |
| DELETE /api/admin/pair-codes | Thu hồi mã chưa dùng |

Mọi POST/PUT/PATCH/DELETE yêu cầu Origin bằng request URL origin và Content-Type application/json. Không có exemption Origin production hoặc localhost tùy ý.

## 8. Ghép nối

Alphabet ABCDEFGHJKMNPQRSTUVWXYZ23456789 (31 ký tự). Sinh 6 ký tự bằng crypto.getRandomValues với rejection sampling, sinh lại toàn mã nếu thiếu chữ hoặc số. Lưu HMAC-SHA-256(PAIR_CODE_SECRET, code). Secret bắt buộc tối thiểu 32 ký tự; Worker từ chối phục vụ request với 503 nếu thiếu/sai cấu hình. Cloudflare không có hook khởi động tiến trình nhận bindings; fail-closed được thực hiện tại fetch/scheduled, assets chạy Worker trước.

PAIR_CODE_TTL_MS mặc định 600000. Tạo mã mới thu hồi mã chưa dùng trước đó trong D1 batch. Dùng một lần, cấp quyền và consume trong batch transactional. Chuẩn hóa whitespace, dấu gạch, chữ hoa. Sai/hết hạn/đã dùng cùng PAIR_CODE_INVALID. So sánh hash độ dài cố định.

5 lần sai/10 phút theo cả ip:HMAC và dev:id dẫn tới khóa 15 phút, 429 PAIR_LOCKED và Retry-After. Không ghi IP thô; khóa giới hạn tạo thiết bị cũng chỉ chứa HMAC.

## 9. Printer lease và trạng thái

Giữ lease máy in 90 giây, heartbeat mỗi 20 giây, job lease ban đầu 60 giây, tối đa ba claim. Khóa gắn holder_device_id, holder_host và session_id. Mỗi page instance có session ID riêng để tab thứ hai không chiếm khóa; reload cần chờ lease cũ hết hạn nếu vẫn còn.

Giữ claim atomic UPDATE RETURNING và state machine QUEUED, CLAIMED, PRINTING, UNCERTAIN, COMPLETED, FAILED, CANCELLED, EXPIRED. Không tự in lại UNCERTAIN. Không in trước khi server xác nhận PRINTING. Kết quả giấy phải do người vận hành xác nhận.

## 10. Lưu trữ và migration

Giữ migrations 0001–0003 bất biến, thêm 0004_devices_pairing.sql. Bảng hiện hữu là print_jobs; host_name là snapshot nhãn người gửi, sender_session_id dùng device ID cho lệnh mới, đồng thời ghi device_id. Không đổi tên cột hoặc sửa lệnh lịch sử chỉ để giống tên jobs.sender_host trong attachment.

Không tự chạy migration remote. Trước nâng cấp shared DB: backup D1, dừng nhận lệnh, hoàn tất hoặc để hết TTL các lệnh cũ, áp dụng migration rồi deploy Worker+assets cùng phiên bản. Thiết bị cũ phải khởi tạo lại và máy in phải ghép nối.

## 11. Frontend

Khởi tạo trước route; Skeleton, error/retry; Role có hai RadioCards và một hành động chính; cài đặt tên chỉ đọc. /in lấy #pair và history.replaceState trước mọi init/fetch. /devices dành cho admin, responsive cards dưới 640px. Hộp thoại div với focus trap/Esc, không HTML dialog; clipboard có fallback.

## 12. Cleanup và giới hạn

Cron giữ TTL R2 hiện hữu, dọn pair_codes đã dùng/hết hạn quá 7 ngày; rate_limits hết khóa/cửa sổ; thiết bị chưa ghép không thấy quá 90 ngày. Giữ thiết bị đã ghép. Tối đa 20 device mới/giờ/IP-HMAC và 500 device toàn hệ thống.

## 13. Tương thích

Build target chrome87, edge88, firefox78, safari14, ios14. Không dùng structuredClone, Array.at, crypto.randomUUID trong frontend. Fallback focus, 100vh, clipboard; vùng bấm >=44px, viewport-fit=cover và safe area. Xem docs/COMPATIBILITY.md: compile target không chứng minh runtime trên trình duyệt cũ.

## 14. Quy trình

Sáu bước theo attachment, commit và evidence tại docs/PROGRESS.md. Các consumer UI được tích hợp cùng bước 3 để route hoạt động; bước 4 bổ sung test/quyền quản trị.

## 15. Gate giao hàng

typecheck, Worker/shared tests, frontend tests, build; main JS <120 KB gzip. Không log code/token/hash. Browser local và phần cứng được ghi riêng. Chưa in Epson, chưa Access live hoặc runtime browser thật thì không đánh dấu production READY.
