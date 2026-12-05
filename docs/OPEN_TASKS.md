# Task chưa hoàn thành

Cập nhật: 05-12-2026 (giờ Việt Nam). Sổ vận hành gần nhất ghi 67/71 task DONE và 4 task còn mở: 2 BLOCKED, 1 TODO, 1 IN_PROGRESS. P08-T04 có hai commit triển khai trên nhánh riêng, nhưng vẫn IN_PROGRESS cho đến khi hoàn tất review độc lập và cập nhật tích hợp.

## BLOCKED

### P04-T08 — Adapter Zalo tài khoản cá nhân

- Trạng thái: BLOCKED; giữ adapter cá nhân ở chế độ tắt.
- Lý do: chưa có văn bản của Zalo cho phép đúng luồng dùng tài khoản cá nhân để đọc và gửi tin nhóm. Người dùng đã chọn không gửi email xin xác nhận; chưa có chấp thuận bằng văn bản.
- Điều kiện tiếp tục: có văn bản cho phép chính xác luồng này, hoặc chủ dự án duyệt đổi phạm vi sang API OA chính thức.
- Không thử bằng tài khoản Zalo thật hay tìm cách bật adapter bị tắt.

### P04-T10 — Telegram Bot API

- Trạng thái: BLOCKED; phần adapter và QA offline đã có bằng chứng, nhưng chưa thể xác minh nhóm sandbox.
- Lý do: bot @testbonbon_bot hiện có trạng thái left trong nhóm @bonbondeall và chưa có quyền gửi.
- Cần làm: quản trị viên thêm bot với quyền gửi; sau đó kiểm tra lại trạng thái. Trước mọi lần gửi cần duyệt riêng nội dung preview và đích cụ thể.
- Chưa có tin nào được gửi.

## TODO

### P07-T05 — Quyết định GO/NO-GO cho sandbox thật

- Trạng thái: TODO.
- Phụ thuộc: P04-T08, P07-T03 và P07-T04; P07-T03/T04 đã hoàn tất, P04-T08 vẫn chặn.
- Điều kiện đóng: đạt gate phụ thuộc và người dùng duyệt rõ preview, nhóm đích và một lần gửi thử cụ thể. Không gửi tự động trong quá trình kiểm thử.

## IN_PROGRESS

### P08-T04 — Tách phiên và vòng đời listener theo tài khoản

- Trạng thái: IN_PROGRESS; mã đã commit trên nhánh agents/p08-t04-multi-account.
- Commit triển khai: 46fc618 và acdaa4a. Nhánh được đẩy riêng để review; chưa merge vào main.
- Còn lại: review Linus → Alan → Vera, xử lý finding nếu có, rồi đồng bộ bằng chứng và trạng thái tích hợp.
- Phạm vi hiện tại: adapter giả lập và kiểm thử offline; không dùng tài khoản, API hoặc credential thật. Adapter Zalo cá nhân vẫn tắt.

## Ngoài gate hiện tại

P07-T06/T07/T08 đã DONE cho QA nội bộ macOS ARM64/web theo phạm vi người dùng duyệt. Windows, Intel runtime, ký/công chứng bản gốc và phân phối vẫn chưa được xác minh hoặc không thuộc gate này; không xem signoff nội bộ là phê duyệt phát hành.
