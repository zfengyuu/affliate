# P04-T08 · Zalo cá nhân

**Trạng thái: IN_PROGRESS.** Adapter `zca-js` đã được nối vào đường chạy app nhưng lượt này chưa chạy test hoặc đăng nhập Zalo. Không coi đây là xác nhận Zalo cho phép sử dụng, không phải quyết định phát hành và chưa đủ điều kiện đóng P04-T08.

## Trạng thái và phạm vi kiểm tra

Connector mặc định tắt. Khi không đặt cờ, app truyền `BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL=0` cho sidecar; lệnh kết nối bị từ chối trước khi gọi SDK. Lượt triển khai này không bật cờ, không quét QR, không đăng nhập, không gọi API Zalo và không gửi tin.

Ứng dụng chỉ cho tạo tài khoản Zalo được đánh dấu thử nghiệm. Hướng dẫn [kiểm tra thủ công P04-T08](../test-reports/P04-T08-MANUAL.md) chỉ xác minh mặc định tắt và công tắc gửi; không hướng dẫn bật connector hay dùng phiên Zalo thật.

## Hàng rào dữ liệu

- `zca-js@2.3.0` chỉ được khởi tạo kết nối sau lệnh CONNECT tường minh và khi cờ bật. Sidecar dùng `logging: false` và luôn cung cấp callback QR; nhánh tự ghi `qr.png` của thư viện chỉ chạy khi không có callback.
- Ảnh QR được giữ trong bộ nhớ sidecar, trả theo lệnh lấy QR tạm thời, hiển thị trong dialog, rồi xóa khi đóng hoặc hết hạn. Mã QR và cookie phiên không được lưu vào DB, browser storage hoặc event JSONL. Phiên API tồn tại trong bộ nhớ đến disconnect/đóng app; sau khởi động lại cần ghép nối lại.
- Lệnh liệt kê nhóm chỉ lưu dữ liệu chuẩn hóa. Nhóm mới mặc định `UNAUTHORIZED`; đồng bộ không thay quyền đã cấp.
- Trước khi mở listener, Rust gửi xuống sidecar danh sách nhóm nguồn có quyền hiện tại (account + channel + role + enabled + expiry). Adapter chỉ phát sự kiện từ các nhóm trong danh sách đó. Rust tiếp tục kiểm tra quyền trước xử lý/lưu và kiểm tra lại trong transaction.
- Gửi đi qua hàng đợi hiện có; kiểm tra quyền nhóm đích, duyệt thủ công và công tắc gửi của ứng dụng vẫn áp dụng. Adapter ánh xạ kết quả chưa rõ thành `UNKNOWN_OUTCOME` để không thử gửi lại tự động.
- Công tắc dừng gửi toàn ứng dụng ngắt listener Zalo, giữ connector bị khóa tới khi bỏ dừng, và không tự kết nối lại sau khi bỏ dừng. Trạng thái khóa được khởi tạo lại từ trạng thái pause đã lưu khi app mở lại.
- Ngắt kết nối dừng listener và xóa tham chiếu API/QR khỏi bộ nhớ. Không lưu thông tin phiên để khôi phục tự động.

## Giới hạn và rủi ro

`zca-js` là thư viện không chính thức, phụ thuộc vào giao thức riêng của Zalo và có thể khiến tài khoản bị hạn chế. Việc chạy thử theo lựa chọn của chủ dự án không tạo ra sự chấp thuận từ Zalo. Không tự động né CAPTCHA, hạn chế, chặn hoặc cơ chế bảo vệ. Nếu rủi ro không được chấp nhận, giữ cờ tắt và dùng hướng API OA chính thức đã khảo sát tại [ZALO_GMF.md](../research/ZALO_GMF.md).

Chưa xác minh QR, phiên, API, listener, gửi tin, hành vi dịch vụ thực, Windows/Intel hay gói phát hành. Các kiểm tra tĩnh và offline của implementation sẽ được ghi riêng; đây không phải nghiệm thu live hay phê duyệt phát hành.

[Sidecar entry](../../scripts/build-sidecar.entry.ts) · [Live adapter](../../sidecar/src/adapters/zalo-personal/live-adapter.ts) · [Mock adapter](../../sidecar/src/adapters/zalo-personal/mock-adapter.ts) · [Manual test](../test-reports/P04-T08-MANUAL.md)
