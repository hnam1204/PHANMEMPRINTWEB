# Báo cáo đánh giá chất lượng PRINT WEB

Ngày đánh giá: 2026-12-03 (Asia/Bangkok)
Phạm vi: audit chỉ đọc/đo; không thay đổi source code trong repository. Thử lỗi/mutation chỉ thực hiện trên bản sao tạm và phải dọn sau khi kiểm tra.

## 1. Tóm tắt điều hành

Trạng thái ban đầu: typecheck, production build, ba lượt test, API local và ảnh responsive đã có bằng chứng lưu dưới `docs/quality/`. Các giai đoạn bảo mật, chaos, mutation, hiệu năng, Lighthouse và đối chiếu UX/tài liệu đang được đánh giá; chưa có kết luận cuối.

`CODEX_QUALITY_PROMPT.md` chưa được tìm thấy trong checkout này. 12 mục bên dưới bao phủ các hạng mục và thứ tự được yêu cầu trong phiên; cấu trúc này chưa thể đối chiếu nguyên văn với file prompt.

## 2. Phạm vi, nguồn và môi trường

Stack đọc từ `package.json`: React 19.3.1, Vite 8.4.1, TypeScript 7.0.2, Cloudflare Workers/Wrangler 4.170.0, D1, R2, Vitest 5.1.2. Cấu hình cron mỗi phút ở `wrangler.toml`.

Repo ở branch `main`; trước đánh giá có `docs/quality/` là untracked. Thư mục đó được giữ nguyên. Các xác minh runtime/deploy tùy thuộc môi trường local; không suy rộng kết quả local thành production.

## 3. Kiểm tra bằng chứng đã hoàn tất

**PASS – đủ artifact, không chạy lại:**

- Typecheck: `docs/quality/logs/typecheck.txt` (hai lệnh `tsc`, `exit_code=0`).
- Build: `docs/quality/logs/build.txt` (`vite build`, 33 modules, `exit_code=0`).
- Ba lượt test: `docs/quality/logs/tests-repeated.txt`; mỗi lượt chạy suite worker và app. Lượt lưu cuối: 8 file/69 test và 3 file/11 test, đều pass.
- API local: `docs/quality/scripts/local-api-audit.mjs` và `docs/quality/logs/api-smoke.txt` có mặt; số assertion và kết quả được đối chiếu trong giai đoạn này.
- Ảnh giao diện: `docs/quality/screenshots/gui-360.jpg`, `gui-768.jpg`, `gui-1280.jpg`, `gui-1920.jpg` đều có mặt.

## 4. Kết quả chức năng, typecheck, build và test hiện có

Typecheck **PASS** theo log. Production build **PASS** theo log. Ba lượt test đã được lưu; log lượt cuối thể hiện 80 test pass trên hai cấu hình (69 + 11). Không chạy lại các bước này nếu artifact xác nhận đầy đủ.

## 5. API local và hành vi bề mặt ứng dụng

**PASS – 33 assertions, 0 failures** trong `docs/quality/logs/api-smoke.txt` (SUMMARY) bằng `docs/quality/scripts/local-api-audit.mjs` (bộ đếm assertion ở dòng 50–57; summary ở dòng 92). Log lưu các request và kết quả; artifact không cần chạy lại.

Log API cũng có phép đo cục bộ trước đó: `getJobs` p50 16.45 ms/p95 20.25 ms (n=8), `post1MB` 60.53/83.62 ms (n=5), `post15MB` 613.27/704.92 ms (n=5), `claim` 17.50/21.67 ms (n=5), `status` 63.69/75.78 ms (n=5). Đây là số liệu baseline local, không đại diện latency production.

## 6. Bảo mật

**PARTIAL – mã và local evidence đã rà; cấu hình Access/edge production chưa xác minh.**

- **IDOR – PASS trong test:** sender job list/read/cancel truyuy vấn theo `sender_session_id` (`src/worker/jobs.ts:208-247`); integration test kiểm tra thiết bị khác nhận 404 khi đọc/hủy (`src/worker/devices.integration.test.ts:55-65`). File máy in yêu cầu phiên printer hợp lệ và job ở trạng thái CLAIMED/PRINTING (`src/worker/printer.ts:178-212`); test kiểm tra thiếu phiên bị 401 (`src/worker/devices.integration.test.ts:67-80`).
- **Access/dev bypass – PASS trong mã/test; live policy NOT VERIFIED:** chỉ dùng `X-Dev-Admin-Email` khi `ENVIRONMENT=development` và host loopback (`src/worker/access.ts:75-80`); production xác minh RS256, issuer, audience, exp/nbf và email allowlist (`src/worker/access.ts:88-123`). Forged dev/identity headers trong production bị từ chối (`src/worker/devices.integration.test.ts:115-122`, `src/worker/access.test.ts:13-30`). Wrangler mặc định `ENVIRONMENT=production` (`wrangler.toml:8-10`). Cloudflare Access policies, hostname/origin bypass và production secrets cần xác minh tại Cloudflare.
- **Upload/file – PASS theo static/test:** body giới hạn 20 MiB, allowlist PDF/JPEG/PNG bằng magic bytes, tên tệp làm sạch; R2 object được ghi trước khi tạo D1 row (`src/worker/jobs.ts:8-10, 116-200`). File không được trả qua endpoint công khai; route cần printer auth, trạng thái và TTL hợp lệ, response `no-store`, CSP/CORP (`src/worker/printer.ts:178-212`).
- **CSRF/Origin – PASS trong mã/test:** mọi POST/PUT/PATCH/DELETE yêu cầu Origin khớp origin request và JSON (`src/worker/api.ts:20-28`); test kiểm tra origin thiếu/sai (`src/worker/devices.integration.test.ts:115-118`, `src/worker/api.test.ts:419-429`).
- **XSS – PASS theo static scan giới hạn:** không có `innerHTML`, `dangerouslySetInnerHTML`, `document.write` hoặc `eval` trong `src/`; UI render qua React. Nội dung tệp được giữ dưới PDF/JPEG/PNG và response dùng `nosniff`/CSP (`src/shared/magic.ts:1-16`, `src/worker/printer.ts:202-212`). Không chạy payload XSS tương tác.
- **Headers – PASS local, HSTS NOT VERIFIED:** `curl -I` cho `/`, `/gui`, `/in` tại loopback trả 200, gồm CSP, Permissions-Policy, Referrer-Policy, X-Content-Type-Options, X-Frame-Options; chi tiết ở `docs/quality/logs/curl-head-security.txt`. HSTS không có trong response local; proxy production có thể bổ sung nhưng chưa kiểm tra. `curl -I /api/health` trả 404 vì route chỉ xử lý GET; response lỗi vẫn có các header bảo mật.
- **Secrets – không có hit theo pattern đã quét:** 0 match trong text/config hiện có và 0 path match trong git history local (`docs/quality/logs/secret-scan-summary.txt`). Đây là scan heuristic, không chứng minh secrets ngoài repo hay giá trị bị mã hóa/obfuscate không tồn tại.
- **Rate limit – một phần:** tạo device giới hạn 20/giờ theo HMAC IP (`src/worker/devices.ts:11-12, 142-160`; test `src/worker/api.test.ts:179-190`); ghép sai giới hạn 5 lần và lock 15 phút (`src/worker/pairing.ts:8-76`; test `src/worker/devices.integration.test.ts:96-102`). Không thấy limiter chung cho API/job upload; tạo nhiều job 20 MiB vẫn là rủi ro tải/chi phí cần xử lý.
- **Logs – PASS theo mã/test:** lỗi runtime chỉ ghi `INTERNAL_ERROR`; cleanup ghi counter; test kiểm tra không log code/cookie/hash (`src/worker/index.ts:12-17`, `src/worker/cron.ts:103-108`, `src/worker/devices.integration.test.ts:123-130`). Script API lược mã ghép/cookie khỏi log (`docs/quality/scripts/local-api-audit.mjs:10-48`); artifact smoke không chứa byte nội dung tệp.
- **Dependencies – FAIL audit hiện tại:** `npm audit --json` ghi nhận 4 High, 0 Critical: `@cloudflare/vitest-plugin`, `wrangler`, `miniflare`, `ws` (`docs/quality/logs/npm-audit-security.txt`). Chưa thay dependency trong phạm vi audit chỉ đọc; chưa xác nhận exploitability theo build/runtime path.

## 7. Chaos và khả năng phục hồi dữ liệu/job

**PARTIAL – 5 phép thử fault-injection chạy trên bản sao tạm, 5/5 pass.** Kết quả chi tiết: `docs/quality/logs/chaos-audit.txt`.

- R2 `put` lỗi: trả 503, không có D1 insert và không có object (PASS).
- D1 insert lỗi sau khi R2 ghi thành công: cleanup R2 thành công trong cùng request, không để orphan (PASS).
- D1 insert lỗi đồng thời R2 delete lỗi: object còn lại; cron không có D1 row để tìm và không thể retry cleanup (FAIL/đã tái hiện). Đây là rò object/storage nội bộ khi hai thao tác lỗi nối tiếp.
- D1 write bị treo sau R2 put: mô phỏng request bị ngắt khi chưa có row; chạy cleanup không xóa được orphan (PASS cho tái hiện giả lập). Hard termination của Cloudflare Worker và mất mạng vật lý không được tái hiện chính xác: `Chưa xác minh`.
- Hai `runCleanup` chồng nhau: chỉ một lần requeue CLAIMED; PRINTING thành UNCERTAIN đúng một lần, không bị đưa lại vào queue (PASS). `PROCESSING` không có trong enum; state hiện có là CLAIMED/PRINTING (`src/shared/domain.ts:1-20`, `src/worker/cron.ts:41-60`).
- Bản sao dùng 73 file tracked và một junction phụ thuộc node_modules. Kiểm tra xóa bản sao bị công cụ thực thi chặn; bản sao còn tại `C:\Users\HAI NAM\AppData\Local\Temp\print-web-chaos-audit-3d191fa9d9b447bb9025425884fcefd8`. Không có tracked source nào trong repo chính bị sửa; dọn bản sao vẫn là việc còn lại.

## 8. Mutation testing

**PASS: 9/9 mutation bị test phát hiện (test đỏ) trên bản sao; source đã khôi phục và SHA-256 của từng file trùng baseline.** Log: `docs/quality/logs/mutation-audit.txt`.

- Bỏ giới hạn DEV admin: `rejects unauthenticated admin requests...` đỏ (mong 403, nhận 200).
- Nới kiểm tra Origin: cùng test đỏ (mong 403, nhận 201).
- Bỏ scope owner trong query IDOR: `keeps upload idempotency and prevents another device reading the job` đỏ (mong 404, query mutant lỗi 500 do bind mismatch).
- Bỏ magic byte validation: `rejects invalid file magic bytes` đỏ (mong 415, nhận 201).
- Tăng ngưỡng tạo thiết bị: `limits new-device creation by a keyed IP hash` đỏ (mong 429, nhận 201).
- Bỏ chống replay mã ghép: `revokes older codes and consumes a code only once under concurrency` đỏ (nhận hai 200 thay vì 200/401).
- Bỏ binding session máy in: `requires pairing and desktop Chrome/Edge...` đỏ (mong 401, query mutant lỗi 500 do bind mismatch).
- Đưa PRINTING hết lease về QUEUED: `marks a timed-out spooler operation UNCERTAIN...` đỏ.
- Bỏ xóa R2 sau D1 lỗi: chaos test xác nhận object không bị xóa, đỏ.

## 9. Hiệu năng và vòng đời tài nguyên

**PARTIAL – baseline/API + browser idle sample local; không phải production load-test.** Số liệu, công thức D1 và line references ở `docs/quality/logs/performance-audit.txt`.

- API p50/p95: GET jobs 16.45/20.25 ms (n=8); upload 1 MiB 60.53/83.62 ms (n=5); upload 15 MiB 613.27/704.92 ms (n=5); claim 17.50/21.67 ms (n=5); status 63.69/75.78 ms (n=5). Nguồn `docs/quality/logs/api-smoke.txt`.
- `/in` rảnh: browser quan sát 82 API requests trong 113.49 s, quy đổi 2601.1 request/giờ: queue 38, claim 38, heartbeat 6. Local browser, thời gian mẫu ngắn và có thể chịu scheduler jitter.
- Query D1/request suy từ call sites: queue 5, claim 3, heartbeat 4, status tối thiểu 5, POST /api/jobs happy path 4. Từ mẫu /in: 328 D1 statements/113.49 s ≈ 10,403/giờ.
- Static resource lifecycle: không tìm thấy `createObjectURL`, `revokeObjectURL` hoặc canvas. Iframe chỉ render khi có currentJob và bị gỡ khi state clear (`src/app/pages/Printer.tsx:167-188`); không có object URL phải revoke.

## 10. Lighthouse

**PASS – Chrome Lighthouse navigation chạy cho đủ ba URL; score/audit lỗi được lưu ở `docs/quality/logs/lighthouse-audit.txt`.**

- `/`: Accessibility 100, Best Practices 100, SEO 91, Agentic Browsing 50; 45 pass / 3 fail.
- `/gui`: Accessibility 93, Best Practices 100, SEO 91, Agentic Browsing 25; 42 pass / 5 fail. Lighthouse phát hiện input file thiếu label accessible (`src/app/components/FileDrop.tsx:31-38`); navigation accessibility tree cũng báo lỗi tương ứng.
- `/in`: Accessibility 100, Best Practices 100, SEO 91, Agentic Browsing 50; 41 pass / 3 fail.
- Cả ba: robots.txt không hợp lệ (15 errors), llms.txt không theo định dạng đề xuất, ARD manifest sai/thiếu hợp lệ. Lighthouse tool này không cung cấp Performance category; trace hiệu năng Lighthouse riêng **Chưa xác minh**. Tool từ chối output directory trong workspace; summary được lưu, file report đầy đủ được để ở temp path tool.

## 11. UX, truy cập bàn phím, lỗi và tài liệu vận hành

**PARTIAL – design/screenshot review, keyboard paths, simulated error screen and operational docs verified.** Evidence: `docs/quality/logs/ux-ops-audit.txt`.

- So với đặc tả trong `UI_UX_UPGRADE.md` và bộ ảnh 360/768/1280/1920 px: form mobile xếp cột, không thấy clipping ngang trong ảnh 360 px. Không có Figma/original reference trong repo nên thiết kế gốc **Chưa xác minh**.
- Keyboard `/gui`: Tab đi theo navigation → trạng thái máy in → input file → nút chọn file → các trường cấu hình; Shift+Tab đi ngược. Native file input ẩn nhận focus riêng nhưng không có accessible name (`src/app/components/FileDrop.tsx:31-38`), đồng thời bị Lighthouse phát hiện; xác nhận đây là mục cần sửa.
- Modal xác nhận: Tab/Shift+Tab quay vòng đúng, Escape đóng, focus trở về nút mở dialog; nút Xác nhận không kích hoạt và số thiết bị không đổi. Nguồn triển khai `src/app/components/Modal.tsx:6-26`.
- Màn hình lỗi: khi mô phỏng 503 cho `/api/jobs`, `/gui` hiện thông báo trong assertive alert, các điều khiển form còn hiển thị. Đây là mô phỏng fetch tại browser, mất mạng thật **Chưa xác minh** (`src/app/pages/Send.tsx:90-91`).
- `docs/SETUP.md`, `docs/OPERATIONS.md`, `docs/DEPLOY.md`, `docs/COMPATIBILITY.md` có các bước chạy/thiết lập, policy, migration/rollback, retry/lease/TTL và phần cứng. Tài liệu ghi rõ Access live và in Epson thật chưa xác minh; nguồn gốc Figma và rehearsal disaster recovery **Chưa xác minh**.

## 12. Điểm, điều kiện chặn và kết luận

`Chưa xác minh` trọng số, điểm 0–5, 8 điều kiện chặn, hai tổng điểm (đã xác minh/tối đa), khả năng hệ thống và 10 ưu tiên. Chỉ chấm khi có bằng chứng gắn với file:dòng hoặc log; nội dung chưa xác minh không được tính điểm.

### Nhật ký cập nhật

- 2026-12-03: tạo báo cáo ban đầu trước các giai đoạn còn lại; xác nhận artifact nền hiện hữu.
