# Epson Temp Print

Ứng dụng gửi tạm thời PDF/JPG/PNG đến một máy in đang giữ vai trò nhận lệnh. Worker điều phối phiên và trạng thái; file nằm trong R2, metadata trong D1, file hết hạn sau 20 phút.

## Bắt đầu

Yêu cầu Node.js 24 trở lên và npm. Xem [hướng dẫn thiết lập](docs/SETUP.md), [triển khai](docs/DEPLOY.md) và [vận hành](docs/OPERATIONS.md).

```powershell
npm install
npm run db:migrate:local
npm run build
npm run dev
```

Giao diện phát triển nóng có thể chạy song song bằng `npm run dev:web`; cần Worker ở cổng 8787.

## Kiểm tra

```powershell
npm run typecheck
npm test
npm run build
```

## Lưu ý in

Trình duyệt chuyển tài liệu qua hộp thoại in của hệ điều hành. Trạng thái giấy in không thể suy ra chỉ từ việc hộp thoại đóng; cần người vận hành xác nhận kết quả. Kiểm thử thật phải theo checklist trong `docs/PROGRESS.md`.
