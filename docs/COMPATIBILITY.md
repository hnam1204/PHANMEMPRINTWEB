# Ma trận tương thích — 2026-12-02

Kết quả thật của lần kiểm tra này: Chrome 158 trên Windows (UA báo Windows NT 10.0), Cloudflare Worker/D1/R2 local tách biệt tại 127.0.0.1:8790. Admin dùng header development trên loopback, không phải Access live. Không có Epson hoặc macOS/iOS/Android thật trong phiên kiểm tra.

PASS của UA/unit không đồng nghĩa PASS runtime browser đó. Giả lập viewport/UA trong Chrome vẫn dùng engine Chrome.

## Bước kiểm tra chung

- S (sender): vào web mới → label tự cấp → chọn Máy con → chọn PDF/JPEG/PNG → gửi → kiểm tra job/label/TTL, lỗi mạng và retry không trùng.
- A (admin): đăng nhập Access bằng email admin → /devices → đổi nhãn Enter/Esc → tạo/copy/revoke mã → xác nhận hủy/xóa; người thường không có quyền.
- P (printer): Chrome/Edge desktop → mở link fragment do admin tạo → fragment biến mất → pair/register → claim/file/status; tab thứ hai Busy và nêu đúng label.
- U (unsupported): mở /in trên mobile/Firefox/Safari → thông báo cần Chrome/Edge desktop, không có ô nhập mã.
- E (Epson): theo checklist phần cứng cuối tài liệu.

## Browser và thiết bị thật

| Môi trường | Nhận diện tự động | Gửi/Admin | Máy in | Kết quả / bước còn lại |
| --- | --- | --- | --- | --- |
| Windows / Chrome 158 | PASS init 201, me 200, label | PARTIAL: role, /gui, admin rename và modal PASS; upload từ đĩa qua browser BLOCKED bởi tool | PASS pair 200, register 201, poll/claim rỗng 200; tab khác 409; revoke mất quyền | S còn picker/upload UI và E; Access live chưa thử |
| Windows / Edge | Unit UA PASS | 🔌 chưa thử | 🔌 chưa thử | Chạy S+A+P+E trên Edge thật |
| Windows / Firefox | Unit UA PASS | 🔌 chưa thử | Chỉ hỗ trợ U, chưa thử thật | Chạy S+A+U |
| macOS / Chrome | Unit UA PASS | 🔌 chưa thử | 🔌 chưa thử | Chạy S+A+P+E, dùng executable shortcut macOS phù hợp |
| macOS / Edge | Unit UA PASS | 🔌 chưa thử | 🔌 chưa thử | Chạy S+A+P+E |
| macOS / Firefox | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U |
| macOS / Safari 14+ | Unit UA PASS; build target safari14 PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U, clipboard fallback và modal keyboard |
| Android / Chrome | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U, chọn file và touch thật |
| Android / Samsung Internet | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U |
| Android / Firefox | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U |
| iPhone / Safari 14+ | Unit UA PASS; build target ios14 PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U, HEIC→JPEG từ picker, safe area |
| iPhone / Chrome (CriOS) | Unit UA PASS, chromium=false | 🔌 chưa thử | Chỉ U | Chạy S+A+U |
| iPhone / Firefox (FxiOS) | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U |
| iPad / Safari UA iPad | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U và tablet layout |
| iPad / Safari UA Macintosh + touch | Unit UA PASS | 🔌 chưa thử | Chỉ U | Chạy S+A+U, xác nhận device_type=tablet |
| Desktop / Opera | Unit UA PASS | 🔌 chưa thử | Không cho register theo policy Chrome/Edge | Chạy S+A+U |
| Zalo in-app | Unit UA PASS | 🔌 chưa thử | Không hỗ trợ | Kiểm tra banner, copy link, mở browser hệ thống rồi S |
| Facebook in-app | Unit UA PASS | 🔌 chưa thử | Không hỗ trợ | Banner, copy link, picker và browser hệ thống |
| UA rỗng/lạ | Unit PASS: unknown/generic label | 🔌 chưa thử runtime thực | Không hỗ trợ | Gửi request UA rỗng/lạ và xác nhận label generic; không crash |
| Chrome87 / Edge88 / Firefox78 / Safari14 / iOS14 tối thiểu | Compile target PASS | 🔌 chưa thử runtime phiên bản tối thiểu | Theo policy desktop Chrome/Edge | Chạy S+A và P/U trên chính các phiên bản đó |
| Windows Safari | Không phải browser Windows phổ biến còn được hỗ trợ | Không đặt gate Safari Windows lỗi thời | Không hỗ trợ | Dùng Safari trên macOS/iOS để nghiệm thu |

## Browser local và unit đã thực thi

| Hạng mục | Kết quả và bằng chứng |
| --- | --- |
| Bootstrap trước route | PASS: init 201 rồi me 200; label tự cấp, không có ô tên/mã |
| Role three states | PASS render unit: available/unpaired/unsupported; browser kiểm tra unpaired và unsupported |
| Pair fragment | PASS unit thứ tự replaceState trước network; browser URL /in sạch, pair200/register201 |
| Invalid pairing | PASS browser PAIR_CODE_INVALID, link hướng dẫn tạo mới; không ô nhập |
| Lock countdown | PASS API 429/Retry-After và hết khóa; countdown UI có source, 🔌 chưa chạy browser đến 15 phút |
| Admin rename | PASS browser Enter lưu và snapshot label mới; unit/API validation |
| Modal | PASS browser focus ban đầu, Shift+Tab bị giữ trong modal, Esc đóng; không HTML dialog |
| Admin revoke | PASS dialog xác nhận, thiết bị về Máy con, printer poll mất quyền |
| Admin delete | PASS integration cookie cũ vô hiệu; 🔌 chưa bấm xác nhận xóa trong browser |
| /devices người thường | PASS browser Không có quyền; admin endpoints integration 403 |
| Copy fallback | PASS unit khi thiếu Clipboard API hoặc bị từ chối; 🔌 chưa nghiệm thu clipboard hệ điều hành |
| 320px và 390px | PASS Chrome viewport: screenshot đã xem, không overflow; sender touch label ẩn kéo thả; admin row→card |
| 768px và 1024px | PASS Chrome viewport: document scrollWidth bằng innerWidth; dùng mobile viewport emulation để giữ CSS px chính xác |
| Desktop 1440px | PASS snapshot admin/printer; screenshot role desktop và sender/admin mobile đã xem; 🔌 không phải mọi hardware desktop |
| Vùng nút | PASS đo browser buttons >=44 CSS px trong sender/admin |
| In-app | Unit phát hiện PASS; 🔌 chưa chạy trong Zalo/Facebook thật |
| Cookie flags, renewal, concurrency, cap500 | PASS Worker integration; cookie JS không đọc được |
| Cookie bị chặn | PASS API NO_DEVICE và frontend không retry me; 🔌 chưa tắt cookies trong browser thật |
| Incognito/xóa cookie | PASS delete invalidation integration; 🔌 kiểm tra cửa sổ ẩn danh mới tạo identity mới |
| Gửi/claim/state machine/TTL/R2 | PASS integration bằng fixture, không phải UI picker hoặc giấy thật |
| Secret/JWT/CSRF/log | PASS integration: fail503, chữ ký/issuer/audience/hạn/email, Origin/JSON và không log secrets |
| Bundle | PASS build: main JS khoảng 79.83 kB gzip (<120 KB); đo lại khi source đổi |

DevTools từ chối path workspace cho upload_file và đường dẫn lưu screenshot. Screenshot đã được xem trực tiếp trong kết quả công cụ; không có file ảnh đã lưu để bàn giao. Không dùng điều này để báo PASS upload UI.

## 🔌 Luồng Epson thật — chưa thử

1. Ghi model Epson, driver, Windows/macOS, browser version và printer mặc định.
2. Admin thật qua Access tạo mã; copy Chrome/Edge command, sửa Executable Path nếu cần.
3. Trên máy cắm Epson mở shortcut --kiosk-printing --app=…/in#pair=…; xác nhận hash mất trước API, pair/register thành công.
4. Thiết bị khác gửi PDF, JPEG, PNG lần lượt; kiểm tra nhãn, tùy chọn, claim độc quyền và preview.
5. Bấm in; kiểm tra spooler, giấy, số bản, khổ/hướng/màu thực tế. Chỉ sau đó xác nhận COMPLETED.
6. Kiểm tra tab thứ hai, mất mạng, lease hết hạn/UNCERTAIN và không in trùng.
7. Hủy ghép/xóa cookie, xác nhận mất quyền và ghép lại bằng link mới.
8. Kiểm tra tệp quá 20 phút bị chặn và cron xóa R2.

Kết luận: source/local integration có evidence; runtime mọi browser, Cloudflare Access live và kiosk→Epson chưa được chứng minh. Không gán production READY.
