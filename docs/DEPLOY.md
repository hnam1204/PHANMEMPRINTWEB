# Triển khai Cloudflare

Tài liệu này chỉ mô tả các bước phát hành. Không tài nguyên Cloudflare hoặc cấu hình production nào được tạo từ phiên build cục bộ này.

## Tạo và cấu hình tài nguyên một lần

Đăng nhập Wrangler bằng tài khoản Cloudflare có quyền phù hợp:

```powershell
npx wrangler login
npx wrangler d1 create epson-temp-print
npx wrangler r2 bucket create epson-temp-print-files
```

Lấy `database_id` từ kết quả lệnh D1 và thay ID placeholder trong `wrangler.toml`. Giữ nguyên binding `DB`, bucket binding `FILES`, tên bucket và đường dẫn thư mục migration. Không đưa token hoặc mã quản trị vào `wrangler.toml`.

Đặt mã quản trị như secret Worker:

```powershell
npx wrangler secret put PRINTER_ADMIN_CODE
```

Nhập secret trực tiếp tại dấu nhắc Wrangler; không truyền nó làm tham số command-line.

## Phát hành

Kiểm tra source và schema trước khi deploy:

```powershell
npm run typecheck
npm test
npm run build
npm run db:migrate:remote
npm run deploy
```

`db:migrate:remote` thay đổi schema từ xa. Chạy nó khi đã xác nhận tài khoản, database ID và môi trường đích. Sau deploy, kiểm tra `GET /api/health`, chọn máy con, bật đúng một máy in, rồi gửi tài liệu thử theo checklist trong [OPERATIONS.md](OPERATIONS.md).

## Phát hành thay đổi schema

Các migration đã áp dụng là bất biến. Tạo migration mới cho thay đổi tiếp theo; migration `0003_job_completion_time.sql` chỉ thêm cột nullable nên tương thích với các bản Worker cũ và các hàng hiện hữu. Khôi phục ứng dụng bằng bản Worker trước đó không cần xóa cột này.
