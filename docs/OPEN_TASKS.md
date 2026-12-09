# Task chưa hoàn thành

Cập nhật ngày 09-12-2026 (giờ Việt Nam). Trang này theo dõi bốn gate trong đợt bàn giao hiện tại: 1 BLOCKED, 1 TODO và 2 IN_PROGRESS; đây không phải toàn bộ backlog. Tổng theo [STATUS.json](../STATUS.json) và [TASK_BOARD.md](../TASK_BOARD.md) là 58 DONE, 9 TODO và 4 IN_PROGRESS; các task mở khác nằm trong bảng công việc.

## BLOCKED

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

### P04-T08 — Adapter Zalo tài khoản cá nhân

- Trạng thái vẫn IN_PROGRESS theo nhánh nguồn `agents/p04-t08-personal-adapter` tại `5be93e80775d219f44b0169c71d14b9a8fd3fd05`. Adapter mặc định tắt. Ba lỗi tích hợp về ACK Telegram, khóa gửi khi resume và đồng bộ quyền Zalo đã được sửa; Linus và Alan PASS review tại code HEAD `d832e80`. Người dùng đã nghiệm thu phạm vi offline trên candidate tích hợp tại `9deb013` ngày 2026-12-09.
- Vera PASS kiểm thử offline và smoke gói ARM64 tại `c606d97`; Vera chấp nhận ảnh kiểm tra trang Kết nối của cùng gói: Zalo mặc định tắt, không có tài khoản cục bộ, nút thêm tài khoản bị vô hiệu, xác nhận quyền chưa chọn. Công tắc dừng chưa được kiểm tra trực quan. Tài khoản thật, QR, API và gửi tin vẫn ngoài phạm vi; x64/runtime và Developer ID chưa kiểm tra.
- Người dùng đã duyệt triển khai trong phạm vi offline khi chưa có văn bản của Zalo. Tài khoản thật, QR, API và gửi tin thật chưa được cấp phép. [Checklist trên nhánh P04](https://github.com/zfengyuu/affliate/blob/5be93e80775d219f44b0169c71d14b9a8fd3fd05/docs/test-reports/P04-T08-MANUAL.md)

### P08-T04 — Tách phiên và vòng đời listener theo tài khoản

- Trạng thái: IN_PROGRESS. Nhánh nguồn P08 giữ nguyên; candidate tích hợp riêng `agents/p08-p04-integration-candidate` lấy P08 base `b5ef57e` và P04 source `5be93e8`. Linus đã nêu ba phát hiện trên commit ban đầu `d65f5cc`; các bản sửa và kiểm thử hồi quy đã được Linus PASS review tại `d832e80`, Alan PASS review bảo mật tại cùng HEAD.
- Hai bản sửa trước nằm ở `46fc618` và `acdaa4a`. Linus đã duyệt bản sửa quá tải P2 ở `a21ff6d`. Bản sửa P3 ở `54e1572` báo lỗi hết hạn cho phép thử lại ngay khi yêu cầu chờ khung xác thực quá lâu. [Kết quả kiểm thử](../.openbot/reports/P08-T04.md)
- Linus/Alan/Vera đã duyệt trước đó nhánh nguồn P08 tại `4b9e529`; Vera xác nhận đồng bộ metadata tại `b5ef57e`. Candidate đạt offline suites: Rust 202/202, sidecar 77/77, UI 324/324, E2E 26/26, security 11/11. Vera PASS recheck độc lập và smoke ARM64 tại `c606d97`; lượt thử trước từng bị chặn bởi lỗi workspace 402 nhưng đã được chạy lại.
- Người dùng đã nghiệm thu phạm vi offline tại candidate HEAD `9deb013` ngày 2026-12-09; Vera chấp nhận ảnh UI của cùng gói ARM64 xác nhận Zalo mặc định tắt và không có tài khoản cục bộ. `--smoke` trả `status: ok`, `qr_generated: false`; `HEALTH` trả `ok: true`. Công tắc dừng chưa được kiểm tra trực quan. x64 runtime và Developer ID signing/distribution chưa kiểm tra; tài khoản thật, QR, API và gửi tin vẫn ngoài phạm vi.
- Phạm vi hiện tại là fake/mock và kiểm thử offline; không dùng tài khoản, credential, QR, API/SDK hay gửi tin thật. Adapter Zalo cá nhân vẫn tắt. [Báo cáo candidate tích hợp](../.openbot/reports/P08-P04-integration-candidate.md)

## Ngoài gate hiện tại

P07-T06/T07/T08 đã DONE cho QA nội bộ macOS ARM64/web theo phạm vi người dùng duyệt. Windows, Intel runtime, ký/công chứng bản gốc và phân phối vẫn chưa được xác minh hoặc không thuộc gate này; không xem signoff nội bộ là phê duyệt phát hành.
