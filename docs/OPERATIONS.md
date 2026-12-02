# Vận hành

## Phiên và quyền truy cập

- Phiên máy con hết hạn sau 12 giờ. Cookie chỉ được gửi đến API, có `HttpOnly`, `SameSite=Strict` và được đánh dấu `Secure` trên HTTPS.
- Máy in giữ khóa độc quyền bằng lease 90 giây; trình duyệt gia hạn mỗi 20 giây khi trang đang hoạt động.
- Mã quản trị sai bị chặn sau 5 lần trong cửa sổ 15 phút. Không ghi mã hoặc nội dung yêu cầu nhạy cảm vào log.
- Nếu trình duyệt máy in đóng hoặc mất kết nối, chờ lease hết hạn trước khi bật máy in thay thế.

## Tuổi thọ tệp và xử lý lỗi

- Mỗi lệnh hết hạn sau 20 phút. API từ chối truy cập sau TTL; Cron mỗi phút đánh dấu `EXPIRED` và xóa object R2.
- Object được xóa ngay khi lệnh chuyển sang `COMPLETED` hoặc `CANCELLED`. Nếu xóa R2 lỗi, Cron thử lại.
- Lệnh `CLAIMED` bị bỏ dở được đưa về hàng đợi tối đa ba lần; sau đó chuyển `FAILED`.
- Lease hết hạn khi lệnh đang `PRINTING` chuyển sang `UNCERTAIN`, không tự gửi in lần nữa để tránh in trùng.
- Máy in có thể xử lý `UNCERTAIN` bằng một trong hai xác nhận: đã in xong (`COMPLETED`) hoặc xác nhận chưa in (`FAILED`). Chỉ xác nhận dựa trên việc kiểm tra bản in thực tế.

## Theo dõi

```powershell
npx wrangler tail
npx wrangler d1 migrations list epson-temp-print --remote
```

Log chỉ chứa mã sự kiện tổng quát và số lượng dọn dẹp. Không bật ghi nội dung PDF, tên tệp chưa lọc, cookie, secret hoặc token.

## Nghiệm thu trên máy Epson thật

Các kiểm tra tự động không thay thế xác minh phần cứng. Trên máy trạm và máy in đích:

1. Bật máy in Epson, kiểm tra driver, giấy và kết nối máy trạm.
2. Mở màn hình **Máy in**, giữ trang hoạt động và xác nhận trạng thái lease.
3. Gửi một PDF/JPG/PNG thử từ thiết bị khác, kiểm tra xem trước và tùy chọn bản sao/khổ/hướng/màu.
4. Mở hộp thoại in của hệ điều hành, chọn đúng Epson và in tài liệu thử.
5. Kiểm tra bản giấy, sau đó mới xác nhận `COMPLETED`; nếu kết quả không chắc chắn, xử lý qua `UNCERTAIN` và không tự động in lại.
6. Gửi một lệnh thử khác rồi xác nhận lease hết hạn, trạng thái và việc xóa tệp theo TTL.

Ghi nhận model máy in, driver và kết quả từng bước tại lần nghiệm thu phần cứng. Không coi việc hộp thoại đóng hoặc Worker trả HTTP 200 là bằng chứng máy đã in.
