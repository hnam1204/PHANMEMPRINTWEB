# Thiết lập và ghép nối

## Local

Node.js 24+ và npm. Từ root:

```powershell
npm install
```

Tạo hoặc cập nhật thủ công .dev.vars (không ghi đè giá trị đang dùng), tham khảo .env.example:

```dotenv
PAIR_CODE_SECRET=<ít nhất 32 ký tự ngẫu nhiên riêng cho local>
PAIR_CODE_TTL_MS=600000
ADMIN_EMAILS=admin@example.test
```

Worker local dùng `DATABASE_URL` pooled trong `.dev.vars` để mô phỏng Hyperdrive tới Neon. Dùng role ứng dụng `flash_print_worker`; không đặt URL của owner trong `.dev.vars`. Để gửi/in file local, thêm `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `NEON_STORAGE_BUCKET=print-files`, `AWS_ACCESS_KEY_ID` và `AWS_SECRET_ACCESS_KEY` cho Neon Object Storage branch đang test; giữ bucket private.

Không dùng secret local cho production. Không đưa secret vào source/log/command-line. Sau đó:

```powershell
npm run build
npm run dev
```

Vitest dùng D1 và file storage giả lập cho test nghiệp vụ; Worker local dùng Neon Postgres/Object Storage thật.

Mở http://127.0.0.1:8787 (dùng đúng 127.0.0.1 để có cookie dev không Secure). npm run dev tự đặt ENVIRONMENT=development và bind loopback. Cấu hình deploy vẫn production.

npm run dev:web chạy Vite 5173 proxy API đến 8787. Proxy phải giữ Host và Origin của frontend; không sửa Worker để bỏ kiểm tra Origin. Nếu đổi proxy, kiểm tra lại request origin bằng chính origin trên thanh địa chỉ.

## Quyền quản trị local

Worker local hỗ trợ X-Dev-Admin-Email bằng một email trong ADMIN_EMAILS. Chỉ cấu hình header này trong profile/công cụ QA local hoặc gọi API loopback; không có form đăng nhập giả hay lưu email quản trị trong frontend. Ở production, dùng Cloudflare Access theo DEPLOY.md. Ngoài loopback, header dev không cấp quyền.

Để dùng trang /devices local trong browser, thêm header trên bằng công cụ QA cho đúng origin loopback. Đây là kiểm thử development, không chứng minh Access live.

## Ghép máy in — không nhập mã

1. Admin đăng nhập bằng email nằm trong ADMIN_EMAILS, mở Thiết bị.
2. Tìm thiết bị, bấm bút nếu muốn đổi tên dễ hiểu. Enter lưu, Esc hủy.
3. Bấm Tạo mã ghép máy in. Mã có hiệu lực mặc định 10 phút, chỉ hiển thị một lần. Tạo lại sẽ thu hồi mã trước đó.
4. Chọn Sao chép liên kết ghép nối hoặc Sao chép lệnh Chrome/Edge.
5. Trên máy tính cắm Epson, mở liên kết bằng Chrome/Edge hoặc shortcut chứa lệnh vừa sao chép. Không gõ mã vào web.
6. /in xóa fragment trước API, ghép rồi tự đăng ký nhận lệnh. Lần sau mở /in bằng cùng profile chỉ cần cookie.
7. Tab khác không được giành khóa. Nếu reload/đổi tab và gặp Busy, đóng tab cũ, chờ lease tối đa 90 giây rồi Thử lại kết nối.
8. Gửi PDF/JPEG/PNG từ thiết bị khác, xem trước và in thử; chỉ xác nhận hoàn thành sau kiểm tra giấy.

Các lệnh gợi ý có dạng:

```text
"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=https://<domain>/in#pair=<CODE>
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk-printing --app=https://<domain>/in#pair=<CODE>
```

Mã là vật ghép nối dùng một lần; không gửi ảnh chụp, log hoặc shortcut chứa mã còn hiệu lực vào nơi công khai.

## Tìm đúng executable và tạo shortcut

Mở chrome://version hoặc edge://version, xem Executable Path. Chrome theo user thường nằm dưới %LOCALAPPDATA%\Google\Chrome\Application\chrome.exe; Edge có thể nằm Program Files hoặc Program Files (x86). Dùng đường dẫn thực tế, giữ dấu ngoặc kép quanh đường dẫn có khoảng trắng.

Desktop Windows: tạo Shortcut, dán executable + --kiosk-printing + --app=… vào Target. Lệnh sinh sẵn là gợi ý có thể chỉnh. Sau ghép có thể thay URL shortcut thành /in không còn fragment.

--kiosk-printing phụ thuộc browser/profile và Epson mặc định. Không coi flag là bằng chứng in giấy thành công. Chọn đúng máy Epson mặc định và theo COMPATIBILITY.md.

## Kiểm tra

```powershell
npm run typecheck
npm test
npm run build
```

npm test gồm Worker/shared trong workerd với D1 và file storage giả lập, cùng frontend trong Node. Không giả lập được Epson. Dữ liệu local thường ở .wrangler/state; không xóa nếu chưa muốn mất dữ liệu. Lần QA này dùng .tmp/device-qa/state tách biệt.

Cron production chạy mỗi phút. Để kiểm tra local, dùng chế độ wrangler dev --test-scheduled và endpoint /__scheduled, hoặc gọi runCleanup trong test; không coi wrangler dev mặc định là bằng chứng cron đã chạy.
