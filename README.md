# Epson Temp Print

Ứng dụng gửi tạm thời PDF/JPG/PNG đến một máy in đang giữ vai trò nhận lệnh. Worker điều phối phiên và trạng thái; metadata nằm trong Neon Postgres qua Cloudflare Hyperdrive, file nằm trong private Neon Object Storage bucket `print-files`. API từ chối truy cập khi đủ TTL 20 phút; cron mỗi phút gửi lệnh xóa object. D1 remote còn nguyên làm nguồn rollback.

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

Trình duyệt chuyển tài liệu qua hộp thoại in của hệ điều hành. Trạng thái giấy in không thể suy ra chỉ từ việc hộp thoại đóng; cần người vận hành xác nhận kết quả. Kiểm thử thật phải theo checklist trong `docs/PROGRESS.md`.
