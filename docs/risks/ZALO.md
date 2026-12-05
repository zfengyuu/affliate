# P04-T08 · Zalo cá nhân

Phạm vi triển khai được duyệt là mô phỏng offline. Adapter dùng chung hợp đồng của sidecar và chỉ tiêu thụ dữ liệu mẫu trong bộ nhớ. Điểm vào của sidecar đóng gói chưa đăng ký adapter này. Cờ `EXPERIMENTAL_ZALO_PERSONAL` vẫn mặc định tắt và biến môi trường không kích hoạt kết nối. Kiểm thử đặt `experimentalEnabled: true` trực tiếp trên adapter mô phỏng.

## Kiểm soát trong mô phỏng

- Mỗi adapter gắn với một tài khoản. Dữ liệu mẫu của tài khoản khác và hội thoại trực tiếp bị loại bỏ. Liệt kê chỉ trả các nhóm có quyền nguồn hoặc đích. Listener chỉ nhận sự kiện từ nhóm có quyền nguồn. Lệnh gửi chỉ tạo biên nhận mô phỏng cho nhóm có quyền đích và đúng luồng hội thoại. Danh sách quyền trống chặn cả hai.
- Một listener có thể hoạt động trên mỗi adapter. Lặp lại yêu cầu với cùng tập nhóm giữ nguyên listener. Dừng hoặc ngắt kết nối loại bỏ listener. Kết nối lại cần đăng ký mới. Công tắc ngắt hủy listener, đóng kết nối mô phỏng và chặn lệnh mới trên instance đó. Sự kiện đã giao cho hàm xử lý vẫn có thể xử lý xong.
- Adapter không nhận cookie, token hoặc mã QR. Kết quả chỉ chứa các trường đã chuẩn hóa. Mã triển khai không gọi mạng và không ghi log. Biên nhận gửi được giữ trong bộ nhớ để thử lại cùng mã yêu cầu mà không tạo biên nhận thứ hai.

## Điều khoản và rủi ro khi dùng thật

- Zalo Help liệt kê việc dùng công cụ của bên thứ ba là một lý do có thể khiến tài khoản bị vô hiệu hóa tạm thời. Đánh giá trước đây cũng ghi nhận các điều khoản về đảo ngược thiết kế và can thiệp trái phép. Việc nhóm đồng ý giới hạn phạm vi thử nghiệm nhưng chưa xác lập quyền dùng phương thức kết nối này. [Zalo Help về vô hiệu hóa tài khoản](https://help.zalo.me/huong-dan/chuyen-muc/quan-ly-tai-khoan-zalo/loi-thuong-gap/tai-khoan-zalo-bi-tam-thoi-vo-hieu-hoa/) · [Điều khoản Zalo](https://zalo.me/zalo/dieukhoan/)
- `zca-js` là thư viện không chính thức. Đánh giá tĩnh trước đây của phiên bản 2.3.0 ghi nhận log qua stdout, nhánh ghi `qr.png` ra đĩa và callback có thể nhận cookie phiên. Một tích hợp thật cần xác minh cách cô lập QR và phiên khỏi log, lỗi, bản sao lưu và giao thức JSONL. [README của zca-js](https://github.com/RFS-ADRENO/zca-js#readme)
- Chưa có kết quả cho đăng nhập QR, phiên thật, API Zalo, listener WebSocket hoặc gửi tới nhóm thật. Giữ kênh ngoài bản phát hành cho đến khi chốt được rủi ro điều khoản và bảo mật, cơ chế thử nghiệm được phép và điều kiện P07-T05. Một lượt gửi thật cần đúng tài khoản thử, đúng nhóm đã cấp quyền và xác nhận cho nội dung cụ thể.

[Điểm vào sidecar](../../scripts/build-sidecar.entry.ts) · [Adapter mô phỏng](../../sidecar/src/adapters/zalo-personal/mock-adapter.ts) · [Nghiên cứu Zalo GMF](../research/ZALO_GMF.md)
