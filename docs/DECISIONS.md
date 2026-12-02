# Quyết định kỹ thuật

## Phạm vi nguồn đầu vào

Thư mục `PRINT WEB` không có `BUILD_SPEC.md`, `design/role.html`, `design/gui.html` hoặc `design/in.html`. Chỉ có ba ảnh giao diện và mục tiêu xây dựng. Vì vậy các yêu cầu có trong mục tiêu được giữ nguyên; những chi tiết chỉ được mô tả trong tài liệu bị thiếu được đánh dấu là giả định, không coi là đặc tả đã xác minh.

## Stack được suy ra

- React + TypeScript + Vite cho giao diện: mục tiêu yêu cầu các màn hình `Role.tsx`, `Send.tsx`, `Printer.tsx`.
- Cloudflare Worker + D1 + R2, Wrangler và Vitest: được nêu trực tiếp trong mục tiêu.
- Dùng plugin Vitest chính thức của Cloudflare để kiểm thử trong Workers runtime và bindings D1/R2; phiên bản được khóa theo tương thích peer dependency hiện tại.
- Không thêm thư viện PDF; trình duyệt và hệ điều hành xử lý hộp thoại in gốc.

Tham khảo tài liệu chính thức: [React với TypeScript](https://react.dev/learn/typescript), [Vite](https://vite.dev/guide/), [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [D1 local development](https://developers.cloudflare.com/d1/best-practices/local-development/), [R2 development](https://developers.cloudflare.com/r2/buckets/development-environment/), [Workers Vitest integration](https://developers.cloudflare.com/workers/testing/vitest-integration/).

## Quyết định còn tạm thời

- Năm giai đoạn trong mục 14 của `BUILD_SPEC.md` không thể đọc vì tệp không có; tiến độ sẽ dùng năm lát cắt theo phạm vi thực tế và ghi rõ đây là cách chia tạm.
- Mẫu giao diện có email, tên file và số liệu minh họa nhưng không có nhà cung cấp xác thực hay API nguồn. Không đưa các giá trị này vào dữ liệu chạy thật; danh tính hiển thị dùng tên máy do người dùng nhập.
- Web Worker không thể gọi Windows Spooler trực tiếp. Màn hình máy in sẽ dùng hộp thoại in của trình duyệt; việc đóng hộp thoại không chứng minh đã có giấy in, do đó kết quả phải được người vận hành xác nhận và trạng thái mơ hồ dùng `UNCERTAIN`.
- Chỉ tạo cấu hình local; không tạo tài nguyên Cloudflare, đặt secret thật hoặc deploy từ phiên làm việc này.

## Bổ sung triển khai và vận hành

- Cookie phiên có `Path=/api` để phiên máy con dùng được cả endpoint `/api/settings/host`; API tiếp tục phân biệt quyền bằng tên cookie và token hash lưu trong D1.
- Trạng thái do máy in cập nhật được kiểm tra lại trong câu lệnh chuyển trạng thái cùng với token lease còn hiệu lực. Cron chỉ tự chuyển lệnh thất bại khi một claim đã hết lease; thao tác thủ công phải có phiên máy in hợp lệ.
- `completed_at` là thời điểm chuyển sang `COMPLETED`; số liệu “hôm nay” dùng ngày Việt Nam UTC+7 thay vì thời điểm tạo lệnh hoặc timezone của host.
- Lệnh `UNCERTAIN` cần người vận hành xác nhận `COMPLETED` hoặc `FAILED`; không tự claim lại vì có nguy cơ in trùng.
