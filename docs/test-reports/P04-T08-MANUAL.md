# P04-T08 · Kiểm tra thủ công an toàn

Phạm vi lượt này chỉ kiểm tra ứng dụng giữ adapter Zalo cá nhân ở trạng thái tắt. Không quét QR, đăng nhập Zalo, mở phiên, gọi API Zalo hoặc gửi tin.

## Kiểm tra mặc định tắt

1. Đóng hoàn toàn ứng dụng.
2. Mở terminal tại thư mục repo và chạy app không đặt `BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL`:

   ```sh
   env -u BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL corepack pnpm exec tauri dev
   ```

3. Mở **Kết nối** và tạo hồ sơ thử nghiệm cục bộ với mã mẫu `123456789`. Giữ tính năng tắt và không dùng thông tin tài khoản thật.
4. Nhấn **Connect**.
5. Đạt khi ứng dụng báo connector thử nghiệm đã tắt, không hiện QR và không tạo phiên Zalo.
6. Đóng ứng dụng, mở lại không có biến môi trường đó và lặp lại. Trạng thái mặc định vẫn phải tắt.

## Kiểm tra công tắc gửi của ứng dụng

1. Dùng luồng **MOCK** hiện có để tạo một công việc gửi thử; không chọn tài khoản hoặc nhóm Zalo.
2. Bật công tắc dừng gửi trước khi duyệt công việc.
3. Đạt khi công việc không được gửi trong lúc công tắc đang bật.
4. Tắt công tắc. Đạt khi ứng dụng không tự kết nối tài khoản Zalo; kết nối chỉ được thực hiện bởi thao tác riêng của người dùng.

## Chưa thử trong phạm vi này

QR, phiên đăng nhập, liệt kê nhóm, listener, gửi tin, disconnect/restart Zalo và khả năng hoạt động của dịch vụ Zalo chưa được thử. Không bật adapter hoặc dùng tài khoản thật để chạy các bước này trong lượt hiện tại. Ghi nhận OS, kiến trúc, commit, pass/fail và ghi chú đã khử dữ liệu nhạy cảm; không lưu QR, cookie, session, nội dung chat riêng hoặc log thô.
