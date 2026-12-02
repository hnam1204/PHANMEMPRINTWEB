# Tiến độ Epson Temp Print

## Đầu vào

- Đã đọc `goal-objective.md` ở thư mục attachment.
- Đã xác nhận `PRINT WEB` trống; `BUILD_SPEC.md` và HTML thiết kế được nêu trong mục tiêu không có mặt. Ba ảnh được dùng làm tham chiếu bố cục.
- Các giai đoạn dưới đây là phân chia tạm theo yêu cầu đã cung cấp, không phải nội dung đã xác minh của mục 14 trong tệp thiếu.

## Giai đoạn

1. Nền tảng, cấu hình Cloudflare, schema D1 và state machine.
2. API, upload, quyền truy cập, TTL và hàng đợi.
3. Giao diện chọn vai trò, gửi tài liệu, hàng đợi, lịch sử và cài đặt.
4. Màn hình máy in, claim/lease, vòng lặp in, backoff và trạng thái UNCERTAIN. Cần kiểm tra trên máy in thật.
5. Tích hợp local, tài liệu vận hành, checklist nghiệm thu và rà soát cuối.

## Giai đoạn 1 — PASS

- Đã chọn stack dựa trên các công nghệ nêu trong mục tiêu; phiên bản package được tra từ npm registry.
- Đã tạo cấu hình ban đầu, migration D1 và state machine có test.
- `npm install --no-audit --no-fund`: PASS; dependency lockfile được tạo.
- `npm run typecheck`: PASS.
- `npm test`: PASS, 1 file / 4 test state machine.
- `npm run build`: PASS với Vite 8.4.1.
- `npm run db:migrate:local`: PASS, migration `0001_initial.sql` áp dụng lên D1 local.
- Chưa xác minh Worker/API end-to-end; phần đó thuộc giai đoạn 2 và 5.

## Giai đoạn 2 — PASS

- Đã triển khai phiên gửi, xác thực token hash, upload R2 có giới hạn 20 MB, kiểm tra magic bytes, idempotency, liệt kê/hủy lệnh, endpoint máy in, khóa một máy in, claim atomic, rate limit mã quản trị và Cron TTL/lease.
- Test D1/R2 local bao phủ API, quyền truy cập, magic bytes, tranh chấp claim, TTL 410, xóa R2, lockout mã quản trị và khôi phục lease.
- Bổ sung kiểm tra regression cho phạm vi cookie phiên và xác nhận trạng thái in.

## Giai đoạn 3 — CONDITIONALLY READY

- Đã triển khai chọn vai trò, gửi tệp, hàng đợi, lịch sử, cài đặt và layout responsive; dữ liệu trang lấy từ API, không dùng fixture giả trong giao diện.
- `npm run typecheck`, `npm test` và `npm run build` đều PASS sau đợt sửa cuối; Vitest hiện có 21 test.
- Kiểm tra DOM, console và responsive trong Chrome DevTools bị chặn do profile browser đang bận và kênh điều khiển desktop không khởi động được; chưa xác nhận trực quan giao diện.
- HTML thiết kế gốc không có trong checkout nên giao diện hiện tại được giữ theo tham chiếu ảnh và quyết định trong `DECISIONS.md`.

## Giai đoạn 4 — CONDITIONALLY READY

- Màn hình máy in dùng trình xem tài liệu và hộp thoại in của hệ điều hành; người vận hành xác nhận kết quả vật lý.
- Lease, heartbeat, claim, backoff theo số lần claim và `UNCERTAIN` được kiểm tra tự động. Lệnh mơ hồ có thao tác xác nhận hoàn tất hoặc thất bại.
- Không có máy Epson trong môi trường build; cần làm checklist phần cứng tại `docs/OPERATIONS.md` trước khi khẳng định máy in thực tế hoạt động.

## Giai đoạn 5 — LOCAL BUILD COMPLETE; REMOTE/HARDWARE NOT VERIFIED

- Đã thêm hướng dẫn setup, deploy và vận hành. `BUILD_SPEC.md` và `design/*.html` không có trong checkout, vì vậy các phần chỉ được mô tả ở đó không thể đối chiếu; tiến trình dựa trên mục tiêu đã cung cấp và ghi quyết định tạm tại `DECISIONS.md`.
- Không tạo tài nguyên Cloudflare, chạy migration từ xa, đặt production secret hoặc deploy.
- Trạng thái lệnh, file R2 và lease được kiểm thử cục bộ; nghiệm thu máy Epson thật còn chờ checklist phần cứng.

## Nâng cấp thiết bị — 2026-12-02

- Đã đọc đầy đủ attachment `9ebf612a-1eeb-4107-b7bc-0e8d8f1ae773/pasted-text-1.txt`.
- Tiếp tục phần backend đang sửa trong working tree; không reset hoặc ghi đè công việc ngoài phạm vi.
- Không tìm thấy BUILD_SPEC.md / UI_UX_UPGRADE.md. Không thêm dependency; sẽ tạo tài liệu phản ánh source hiện tại, không giả định danh sách thư viện chưa được cung cấp.
- Baseline: typecheck FAIL (5 lỗi); test FAIL (14/58). Các test cũ vẫn gọi API tên máy/mã quản trị đã được thay thế.

### Bước 1 — nền tảng thiết bị và bảo mật
- Migration mới 0004 thay vì sửa 0002 đã tồn tại; seq dùng SQLite AUTOINCREMENT và trigger cùng transaction chèn.
- UA/Client Hints, cookie HttpOnly, SHA-256, HMAC, rejection sampling và ràng buộc cấu hình.
- Gate tích hợp sau khi sửa các consumer backend: typecheck PASS; 56/56 test PASS; build PASS (75.53 kB gzip). UI cũ còn cần thay ở bước 3.

### Bước 2 — API và thu hồi quyền
- API thiết bị/admin/ghép một lần; pairing consume và cấp quyền trong D1 batch transactional.
- Chống CSRF Origin chính xác + application/json cho mọi write; tệp gửi JSON/base64 có chặn 20 MB (giữ magic bytes và idempotency).
- Máy in kiểm tra thiết bị + cookie phiên + session ID từng request; thu hồi nhả khóa; nhãn lệnh cũ bất biến; cron dọn metadata.
- Bỏ API và source tên máy/mã quản trị cũ; dev admin header chỉ chấp nhận loopback, cấu hình mặc định production.
- typecheck PASS; 68/68 test PASS (bao gồm 9 integration lifecycle); build PASS 77.68 kB gzip. Chưa in thiết bị thật.

### Bước 3 — bootstrap và vai trò; tích hợp trang quản trị
- Khởi tạo cookie trước route, Skeleton, retry và COOKIES_BLOCKED; /api/me là nguồn thông tin thiết bị.
- Role RadioCards: supported/paired, chuyển vai trò cũ sau một giây; cài đặt chỉ đọc tên.
- Xóa fragment trước init và pair; trạng thái ghép/đếm khóa; đăng ký tự động không nhập mã.
- Đưa consumer /devices vào cùng commit để App có route chạy được; phần quản trị/accessibility được hoàn thiện trong bước 4.
- Gate: typecheck PASS; 68/68 test PASS; build PASS khoảng 79.6 kB gzip.
- Browser Chrome local: init 201, me 200, pair 200, register 201; tab thứ hai 409 PRINTER_BUSY; không có console lỗi trên luồng bình thường.

### Bước 4 — quản trị, hồi phục và kiểm thử giao diện
- Thêm test render ba trạng thái thẻ Máy in, settings chỉ đọc, route /devices không có quyền, retry NO_DEVICE đúng một lần cùng idempotency key.
- Test giới hạn 500 thiết bị dưới concurrent requests; JWT RS256 kiểm tra issuer/audience/hạn/chữ ký và ADMIN_EMAILS. Dev header bị từ chối ngoài loopback.
- Admin đổi tên Enter thành công, hộp thoại bẫy Shift+Tab, Esc đóng; xác nhận hủy ghép và mất quyền ở poll tiếp theo đã chạy trên Chrome local.
- Vitest frontend dùng config Node riêng vì module React CommonJS không tương thích bộ nạp Worker trên đường dẫn Windows; không thêm dependency.
- Gate: typecheck PASS; 67 Worker/shared + 10 frontend = 77 test PASS; build PASS, bundle chính 79.79 kB gzip.

### Bước 5 — tương thích và quyền riêng tư
- Build target Chrome87/Edge88/Firefox78/Safari14/iOS14; không API mới chưa có trên Safari14 trong frontend.
- Clipboard fallback khi thiếu hoặc bị từ chối; input file accept đúng ba MIME; nhãn cảm ứng không kéo thả; vùng nút >=44px; safe area và 100vh fallback; modal div có focus trap/Esc.
- Xóa cache tên máy legacy khi khởi động; cập nhật /api/me sau recovery NO_DEVICE.
- Browser Chrome local: screenshot desktop/mobile đã xem, 320px/390px không tràn ngang; bảng đổi thành card, vùng nút đo >=44px; thông báo unsupported/invalid code/403 đúng. Giả lập UA không được coi là Safari thật.
- Tool DevTools từ chối đường dẫn workspace khi upload file và lưu screenshot; screenshot đã xem trực tiếp, upload bằng picker từ đĩa còn BLOCKED trong công cụ.
- Gate: typecheck PASS; 68 Worker/shared + 11 frontend = 79 test PASS; build PASS, main 79.83 kB gzip (<120 KB).

### Bước 6 — tài liệu, rà soát và bàn giao
- Tạo BUILD_SPEC.md và UI_UX_UPGRADE.md từ source/attachment do bản gốc vắng mặt; đồng bộ SETUP/OPERATIONS/DEPLOY/DECISIONS/.env.example/README.
- COMPATIBILITY.md ghi Chrome158 Windows local và viewport 320/390/768/1024/1440 đã kiểm tra; mọi browser/thiết bị thật thiếu đều có chưa thử + bước cụ thể. Kiosk→Epson và Access live chưa thử.
- Cuối cùng: typecheck PASS; 69 Worker/shared + 11 frontend = 80 test PASS; build PASS, main 79.83 kB gzip. Independent Python gzip = 79075 bytes (<120 KiB); mức compression khác Vite nên số bytes hơi khác.
- Mutation review: bỏ điều kiện kiểm tra Origin làm integration test thất bại (201 thay vì 403); source đã được khôi phục, full suite lại PASS.
- Kiểm tra source: không còn mã quản trị/PIN tĩnh/INVALID_HOST; frontend không gửi sender_host, không API Safari14 bị cấm; nhãn snapshot server và giữ TTL/claim/state machine.
- git diff --check PASS sau chỉnh whitespace tài liệu. Không thêm dependency, không deploy hoặc migration remote. Database QA riêng đã áp dụng cả bốn migration.
- Browser kiểm tra lại /in chưa ghép chỉ hướng dẫn, role1440 chỉ có hai radio và không tràn ngang. Đóng các tab QA, dừng đúng cây tiến trình server QA ở cổng8790; giữ dữ liệu local hiện hữu.
- Các khác biệt đầy đủ được ghi trong DECISIONS.md; commit bước3 tích hợp consumer bước4, bước4 có test/quyền/admin riêng. Không coi các commit trung gian là bản có thể phát hành độc lập.

## Verdict nâng cấp

Source/local: CONDITIONALLY READY, đã hoàn thành sáu phần triển khai và tài liệu. Production/hardware: NOT VERIFIED; cần cấu hình Access/secret thật, nghiệm thu browser đích, upload UI thật và Epson theo COMPATIBILITY.md. Không có tuyên bố đã in giấy hoặc đã chạy production.
