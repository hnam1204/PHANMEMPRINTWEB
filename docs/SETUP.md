# Thiết lập cục bộ

## Yêu cầu

- Node.js 24 trở lên và npm.
- Cloudflare account chỉ cần khi tạo tài nguyên từ xa hoặc deploy.

## Cài đặt

Chạy từ thư mục gốc:

```powershell
npm install
```

Tạo `.dev.vars` nếu chưa có, rồi đặt mã máy in dùng riêng cho môi trường local:

```dotenv
PRINTER_ADMIN_CODE=replace-with-a-private-local-code
```

`.dev.vars` đã được Git bỏ qua. Không dùng mã local làm secret production và không đưa mã vào source hoặc log.

Áp dụng schema cho D1 local và tạo bản giao diện:

```powershell
npm run db:migrate:local
npm run build
```

Khởi chạy Worker cùng tài nguyên D1/R2 local:

```powershell
npm run dev
```

Mở `http://127.0.0.1:8787`. Vite HMR có thể chạy riêng bằng `npm run dev:web` ở cổng 5173; proxy `/api` chuyển tiếp đến Worker ở cổng 8787.

Cron không tự chạy theo lịch trong `wrangler dev`. Để kích hoạt cleanup local thủ công từ cửa sổ terminal khác, chạy:

```powershell
curl.exe "http://127.0.0.1:8787/cdn-cgi/local/scheduled"
```

## Kiểm tra tự động

```powershell
npm run typecheck
npm test
npm run build
```

Vitest chạy Worker trong môi trường tương thích Cloudflare với D1 và R2 giả lập cục bộ. Nó kiểm tra logic API; không mô phỏng máy Epson hoặc xác nhận giấy đã in.

## Luồng thử local

1. Mở ứng dụng và chọn **Máy con** với tên thiết bị.
2. Mở một cửa sổ trình duyệt riêng, chọn **Máy in**, nhập cùng mã trong `.dev.vars`.
3. Tải một PDF/JPG/PNG không nhạy cảm từ máy con.
4. Xác nhận lệnh xuất hiện ở màn hình máy in, mở tài liệu, rồi chọn kết quả phù hợp.
5. Kiểm tra hàng đợi, lịch sử và trạng thái hết hạn.

Phiên D1/R2 local nằm trong `.wrangler/`; xóa thư mục đó chỉ khi chủ dự án chủ động muốn bỏ dữ liệu local.
