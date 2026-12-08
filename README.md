# Epson Temp Print

Ứng dụng gửi tạm thời mọi định dạng tệp (PDF, ảnh, Word, Excel, TXT, ZIP… tối đa `20 MB`) đến một máy chủ nhận lệnh để in (hiện tại phục vụ mô hình 1 công ty tối đa `10` thiết bị gồm `1` máy chủ + `9` máy con). Worker điều phối phiên và trạng thái; metadata nằm trong Neon Postgres qua Cloudflare Hyperdrive, file nằm trong private Neon Object Storage bucket `print-files`. API từ chối truy cập khi đủ TTL `5 phút`; cron mỗi phút gửi lệnh xóa object và tự đổi mã máy chủ sau `10 phút` chờ trống. D1 remote còn nguyên làm nguồn rollback.

## Bắt đầu

Yêu cầu Node.js 24 trở lên và npm. Xem [hướng dẫn thiết lập](docs/SETUP.md), [triển khai](docs/DEPLOY.md) và [vận hành](docs/OPERATIONS.md).

```powershell
npm install
# Cấu hình DATABASE_URL, PAIR_CODE_SECRET và ADMIN_EMAILS trong .dev.vars theo docs/SETUP.md.
npm run build
npm run dev
```

Thiết bị tự nhận diện bằng cookie. Admin quản lý tại `/devices`, tạo liên kết/shortcut ghép máy in một lần; không nhập tên máy hoặc mã ở giao diện gửi/in. Xem [ma trận tương thích](docs/COMPATIBILITY.md) và [đặc tả hiện tại](BUILD_SPEC.md).

Giao diện phát triển nóng có thể chạy song song bằng `npm run dev:web`; cần Worker ở cổng 8787.

## Kiểm tra

```powershell
npm run typecheck
npm test
npm run build
```

## Lưu ý in

Trình duyệt chuyển tài liệu in được (`PDF`, ảnh, `TXT`, `CSV`) qua hộp thoại in hoặc Kiosk, và tải xuống cho định dạng văn phòng (`Word`, `Excel`, `ZIP`). Trạng thái giấy in không thể suy ra chỉ từ việc hộp thoại đóng hay timer Kiosk (`autoAdvance` đưa về `Chưa xác nhận`); chỉ chuyển `Hoàn thành` sau khi người vận hành xác nhận bản giấy. Kiểm thử thật phải theo checklist trong `docs/OPERATIONS.md`.
