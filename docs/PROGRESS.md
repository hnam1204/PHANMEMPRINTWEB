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
