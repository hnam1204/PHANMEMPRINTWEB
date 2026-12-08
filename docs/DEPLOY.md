# Triển khai Cloudflare

Neon Object Storage private bucket `print-files` đã được tạo trên production branch. Worker chưa được deploy.

## Bindings và secrets

Bindings gồm `HYPERDRIVE` tới Neon Postgres, `DB` D1 được giữ làm rollback, Neon Object Storage private bucket `print-files`, và `ASSETS`. `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `NEON_STORAGE_BUCKET` được cấu hình trong `wrangler.toml`; đặt `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` và `PAIR_CODE_SECRET` dưới dạng Cloudflare Worker secrets. Production chỉ dùng Hyperdrive; không cấu hình `DATABASE_URL` ở production. `ENVIRONMENT=production` là mặc định; requests fail-closed nếu `PAIR_CODE_SECRET` thiếu.

Đặt secret bằng prompt, không truyền bản rõ trên command-line:

```powershell
npx neon credentials create --project-id billowing-grass-44023829 --branch br-damp-mud-billc5mb --scope storage:read --scope storage:write --name epson-print-worker
npx wrangler secret put PAIR_CODE_SECRET
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
npx wrangler secret put ADMIN_EMAILS
npx wrangler secret put CF_ACCESS_TEAM_DOMAIN
npx wrangler secret put CF_ACCESS_AUD
```

Lệnh Neon in credential đúng một lần; lưu `token_id` vào `AWS_ACCESS_KEY_ID` và `s3_secret_access_key` vào `AWS_SECRET_ACCESS_KEY` tại prompt Wrangler, không ghi vào Git/log. `PAIR_CODE_SECRET` phải là giá trị CSPRNG ít nhất 32 ký tự. `ADMIN_EMAILS` là danh sách email admin thật, phân cách dấu phẩy. `CF_ACCESS_TEAM_DOMAIN` là Cloudflare Access team origin HTTPS; `CF_ACCESS_AUD` là Application Audience từ Access. `PAIR_CODE_TTL_MS=600000`, endpoint, region và bucket là cấu hình không nhạy cảm đã khai báo.

Cơ chế mã quản trị/PIN tĩnh cũ không còn được dùng. Sau chuyển đổi thành công, chủ môi trường xóa secret mã quản trị cũ khỏi bindings; không cần cung cấp giá trị cũ cho agent.

Worker từ chối requests với 503 nếu PAIR_CODE_SECRET thiếu hoặc dưới 32 ký tự và scheduled từ chối chạy trong trường hợp này. Kiểm tra `/api/health` (liveness) và `/api/ready` hoặc `/api/health?ready=1` (kiểm tra Postgres + cấu hình kho lưu trữ) trước nhận lưu lượng.

## File tạm trong Neon Object Storage

`print-files` phải là private bucket trong đúng Neon branch; credential của Worker chỉ cần scopes `storage:read` và `storage:write`. `.dev.vars` cần endpoint, region, bucket và access-key credentials của riêng branch development; không trỏ môi trường local vào bucket production. Không commit hay in giá trị credentials ra log. Tệp được upload giới hạn 20 MiB, API chặn đọc ngay khi TTL `5 phút` kết thúc, và cron mỗi phút xóa tối đa 50 object hết hạn/orphan; object keys có thứ tự theo TTL để cron tiếp tục quét tồn đọng. Neon Free hiện gồm 5 GB Object Storage/project; phần vượt mức có giá $0.023/GB-month. Neon không thực thi S3 lifecycle expiration; tài liệu mô tả DeleteObject là soft-delete trên branch, nên ứng dụng gửi lệnh xóa và chặn truy cập đúng TTL, còn thời điểm purge vật lý do Neon quản lý.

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

Schema Postgres nằm ở `migrations/postgres/0001_initial.sql`. `npm run db:migrate:neon` tạo schema và chép snapshot D1 remote vào Neon trong một transaction, bằng `DATABASE_URL_UNPOOLED`; script dừng nếu bảng đích đã có trạng thái schema không đầy đủ hoặc số hàng không khớp. Lệnh đã chạy và counts đã khớp. D1 không bị thay đổi.

Role `flash_print_worker` chỉ có quyền đọc/ghi bảng ứng dụng và identity sequence. `.dev.vars` dùng URL pooled cho local; production lấy URL qua Hyperdrive.

Sau khi kiểm tra Neon schema/data và cấu hình secrets Access:

```powershell
npm run deploy
```

Worker chưa được deploy; D1 vẫn còn để rollback.

## Nâng cấp schema và khôi phục

Schema Neon hiện được quản lý ở `migrations/postgres/0001_initial.sql`. Giữ các migration D1 `0001–0004` bất biến khi còn cần rollback. File `.tmp/d1-before-neon.sql` là snapshot sao lưu trước chuyển đổi.

Dừng gửi mới và đợi tối đa 20 phút để hết job/file đang ở R2 trước khi phát hành: migration D1→Neon chỉ chép metadata, không chép byte object từ R2. Phát hành migration và Worker+assets cùng bản. API tên máy/phiên cũ bị thay thế; các browser cũ khởi tạo identity mới và máy in cần ghép lại.

Rollback ứng dụng: dùng Worker+assets trước đó cùng nhau; cột/bảng bổ sung có thể để nguyên, không drop/reset DB. Rollback sẽ phục hồi cơ chế cũ, nên cần kế hoạch của chủ hệ thống; không xóa metadata thiết bị mới một cách ngầm định.

## Gate sau deploy

/api/health, init/me cookie production đủ cờ, admin Access được phép, người thường bị 403, tạo/revoke/pair dùng một lần, Busy giữa hai tab, gửi/claim/status/file TTL, cron và in Epson. Xem COMPATIBILITY.md; build thành công chưa phải production-ready.
