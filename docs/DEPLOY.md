# Triển khai Cloudflare

Chưa triển khai hay thay đổi tài nguyên production trong lần làm việc này.

## Bindings và secrets

Giữ DB (D1), FILES (R2), ASSETS. Đặt database_id thật thay placeholder trong wrangler.toml sau khi xác nhận đích. Cấu hình ENVIRONMENT=production là mặc định; assets chạy Worker trước để fail-closed khi cấu hình secret thiếu.

Đặt secret bằng prompt, không truyền bản rõ trên command-line:

```powershell
npx wrangler secret put PAIR_CODE_SECRET
```

Giá trị CSPRNG ít nhất 32 ký tự. Không ghi vào Git/log. PAIR_CODE_TTL_MS=600000 là cấu hình không nhạy cảm. ADMIN_EMAILS là danh sách email phân cách dấu phẩy; CF_ACCESS_TEAM_DOMAIN là team origin HTTPS; CF_ACCESS_AUD là Application Audience từ Access.

Cơ chế mã quản trị/PIN tĩnh cũ không còn được dùng. Sau chuyển đổi thành công, chủ môi trường xóa secret mã quản trị cũ khỏi bindings; không cần cung cấp giá trị cũ cho agent.

Worker không có vòng đời startup kiểu tiến trình Node; fetch từ chối 503 và scheduled từ chối chạy nếu PAIR_CODE_SECRET thiếu hoặc dưới 32 ký tự. Kiểm tra /api/health trước nhận lưu lượng.

## Cloudflare Access

Bảo vệ toàn bộ hostname (assets và /api/*), yêu cầu đăng nhập phù hợp. Cho phép nhóm người gửi và nhóm admin theo Access policy, nhưng chỉ email trong ADMIN_EMAILS có quyền quản trị tại Worker.

Worker xác minh Cf-Access-Jwt-Assertion: chữ ký RS256 qua /cdn-cgi/access/certs của team đã cấu hình, issuer, audience, exp/nbf và email. Header Cf-Access-Authenticated-User-Email hoặc X-Dev-Admin-Email ở production không cấp quyền.

Không để origin khác bỏ qua Access; xem lại workers.dev route/policy trước công khai. Kiểm thử JWT tổng hợp local đã có; Access live vẫn NOT VERIFIED.

## Phát hành

```powershell
npm run typecheck
npm test
npm run build
```

Sau khi người vận hành xác nhận tài khoản, database, bucket, Access và thời gian phát hành:

```powershell
npm run db:migrate:remote
npm run deploy
```

Đây là hướng dẫn, chưa chạy hai lệnh trên trong phiên này.

## Nâng cấp schema và khôi phục

0004_devices_pairing.sql thêm bảng devices/pair_codes/rate_limits và cột bổ sung; giữ migrations 0001–0003 bất biến. Backup D1 trước thực thi; làm staging trước production.

Dừng gửi mới, xử lý dứt điểm hoặc đợi 20 phút để hết các job cũ; phát hành migration và Worker+assets cùng bản. API tên máy/phiên cũ bị thay thế; các browser cũ khởi tạo identity mới và máy in cần ghép lại.

Rollback ứng dụng: dùng Worker+assets trước đó cùng nhau; cột/bảng bổ sung có thể để nguyên, không drop/reset DB. Rollback sẽ phục hồi cơ chế cũ, nên cần kế hoạch của chủ hệ thống; không xóa metadata thiết bị mới một cách ngầm định.

## Gate sau deploy

/api/health, init/me cookie production đủ cờ, admin Access được phép, người thường bị 403, tạo/revoke/pair dùng một lần, Busy giữa hai tab, gửi/claim/status/file TTL, cron và in Epson. Xem COMPATIBILITY.md; build thành công chưa phải production-ready.
