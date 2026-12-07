# P04-T08 · Zalo cá nhân

**Trạng thái: IN_PROGRESS.** Adapter mặc định tắt. Linus đã duyệt bản sửa tạm dừng P2, Vera đã nghiệm thu offline P2 tại `3b3a16cf663877497b45462a74b597c5b57e0eda`. Nghiệm thu thủ công vẫn đang chờ.

## Trạng thái và phạm vi kiểm tra

Connector mặc định tắt. Khi không đặt cờ, app truyền `BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL=0` cho sidecar; lệnh kết nối bị từ chối trước khi gọi SDK. Lượt triển khai này không bật cờ, không quét QR, không đăng nhập, không gọi API Zalo và không gửi tin.

Ứng dụng chỉ cho tạo tài khoản Zalo được đánh dấu thử nghiệm. Hướng dẫn [kiểm tra thủ công P04-T08](../test-reports/P04-T08-MANUAL.md) chỉ xác minh mặc định tắt và công tắc gửi; không hướng dẫn bật connector hay dùng phiên Zalo thật.

## Hàng rào dữ liệu

- `zca-js@2.3.0` chỉ được khởi tạo kết nối sau lệnh CONNECT tường minh và khi cờ bật. Sidecar dùng `logging: false` và luôn cung cấp callback QR; nhánh tự ghi `qr.png` của thư viện chỉ chạy khi không có callback.
- Ảnh QR chỉ giữ trong bộ nhớ. Khi hết hạn, ngắt kết nối hoặc tạm dừng, lần ghép nối bị vô hiệu hóa trước khi yêu cầu SDK hủy. Phản hồi đến muộn không gắn được phiên. Mã QR và cookie phiên không lưu vào DB, browser storage hoặc event JSONL.
- Hồ sơ thử nghiệm lưu mã người dùng Zalo dự kiến từ lúc tạo. Sidecar chỉ gắn phiên khi mã người dùng do SDK trả về khớp chính xác. Hồ sơ cũ thiếu mã phải được tạo mới và cấp quyền nhóm riêng. Mã người dùng không được đưa vào lỗi hoặc sự kiện.
- Lệnh liệt kê nhóm chỉ lưu dữ liệu chuẩn hóa. Nhóm mới mặc định `UNAUTHORIZED`; đồng bộ không thay quyền đã cấp.
- Sidecar nhận danh sách quyền nguồn có số phiên bản khi mở listener và khi quyền thay đổi. Danh sách cũ không thể ghi đè lần thu hồi mới. Danh sách chuẩn bị cho tiến trình phụ cũ không được gửi sang tiến trình mới. Rust kiểm lại quyền theo tài khoản, kênh và nhóm trước khi xử lý sự kiện và trong giao dịch ghi dữ liệu.
- Khi không xác nhận được phiên bản quyền đã cập nhật, ứng dụng yêu cầu bộ giám sát dừng tiến trình phụ qua tín hiệu riêng. Tín hiệu này không dùng hàng đợi yêu cầu đang đầy. Ứng dụng chờ xác nhận tiến trình cũ đã thoát, bỏ các sự kiện còn đệm của tiến trình đó và không tự nối lại các phiên. Nếu không xác nhận được, ứng dụng báo quyền đã lưu nhưng đồng bộ chưa được xác nhận.
- Worker đối chiếu tuyến, tài khoản thử nghiệm và quyền nhóm đích. Thời điểm cấp quyền và thời điểm duyệt được so đến phần lẻ giây. Quyền cấp lại sau khi duyệt không dùng được cho công việc cũ.
- Worker giữ khóa ghi SQLite trong tối đa khoảng một giây để quyền không đổi trong lúc yêu cầu gửi đang chờ bắt đầu. Sidecar từ chối yêu cầu hết hạn hoặc sai danh tính ngay trước khi gọi SDK. Khi cửa sổ này hết hạn, người dùng có thể thu hồi quyền dù một lượt đã bắt đầu vẫn đang chờ phản hồi. Kết quả gửi không rõ được đánh dấu `UNKNOWN_OUTCOME` và không tự thử lại.
- Công tắc tạm dừng áp dụng toàn tiến trình, ngắt listener và chặn ghép nối kể cả với adapter chưa được tạo. Tiến trình sidecar khởi động lại với trạng thái tạm dừng hiện tại. Bỏ tạm dừng không tự mở kết nối.
- Tạm dừng thủ công và tạm dừng do cảnh báo nhà cung cấp đều yêu cầu sidecar xác nhận. Khi yêu cầu lỗi, hết hạn hoặc thiếu xác nhận, bộ giám sát dừng đúng tiến trình mà yêu cầu nhắm tới và loại sự kiện còn đệm của tiến trình đó. Nếu chưa xác nhận tiến trình đã thoát, Rust giữ trạng thái tạm dừng, trả lỗi cho thao tác thủ công hoặc ghi cảnh báo trong lịch sử công việc đối với worker.
- Ngắt kết nối dừng listener và xóa tham chiếu API/QR khỏi bộ nhớ. Không lưu thông tin phiên để khôi phục tự động.

## Giới hạn và rủi ro

**Bỏ tạm dừng (P3).** Nếu tiến trình cũ xác nhận bỏ tạm dừng và tiến trình mới khởi động trước khi SQLite lưu trạng thái mới và Rust hạ cờ, giao diện có thể báo đã tiếp tục trong khi tiến trình mới vẫn chặn Zalo. Linus phát hiện qua đọc mã trên đường chạy đã có từ `4a5f640`. Linus và Vera chưa tái hiện hiện tượng này. Phát hiện P3 không chặn nghiệm thu offline cho bản sửa P2.

`zca-js` là thư viện không chính thức, phụ thuộc vào giao thức riêng của Zalo và có thể khiến tài khoản bị hạn chế. Việc chạy thử theo lựa chọn của chủ dự án không tạo ra sự chấp thuận từ Zalo. Không tự động né CAPTCHA, hạn chế, chặn hoặc cơ chế bảo vệ. Nếu rủi ro không được chấp nhận, giữ cờ tắt và dùng hướng API OA chính thức đã khảo sát tại [ZALO_GMF.md](../research/ZALO_GMF.md).

Chưa xác minh QR, phiên, API, listener và gửi tin với Zalo thật. Windows, Intel, gói phát hành và nghiệm thu thủ công vẫn chưa được kiểm tra trong lượt này. [Kết quả kiểm thử offline](../../.openbot/reports/P04-T08.md)

[Sidecar entry](../../scripts/build-sidecar.entry.ts) · [Live adapter](../../sidecar/src/adapters/zalo-personal/live-adapter.ts) · [Mock adapter](../../sidecar/src/adapters/zalo-personal/mock-adapter.ts) · [Manual test](../test-reports/P04-T08-MANUAL.md)
