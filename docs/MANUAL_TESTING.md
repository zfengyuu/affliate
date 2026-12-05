# Hướng dẫn kiểm thử thủ công Bòn Bon Automation

Tài liệu này hướng dẫn kiểm tra ứng dụng desktop local trên nhánh agents/p08-t04-multi-account. Đây là quy trình manual QA cho build phát triển, không phải signoff phát hành. Phạm vi đã kiểm tra trước đây là macOS ARM64/web nội bộ; Windows và Intel runtime chưa được xác minh.

## 1. Chuẩn bị môi trường an toàn

Yêu cầu theo repo:

- macOS; phạm vi QA desktop hiện có là Apple Silicon.
- Node.js 22.23.0, Corepack với pnpm 11.1.2, Rust 1.90 trở lên và các prerequisite của Tauri v2.
- Dùng một macOS user riêng hoặc máy test riêng để tạo cơ sở dữ liệu thử mới. Không xóa database, backup hoặc credential store của tài khoản đang dùng.

Build này đang phát triển. Chỉ dùng dữ liệu giả và connector MOCK. Không nhập mật khẩu, token, QR đăng nhập hoặc nội dung riêng tư. Không dùng Zalo cá nhân; adapter đó đang tắt. Telegram sandbox chưa có bot với quyền gửi, nên không gửi tin thật. Chỉ thử gửi trong connector MOCK nếu giao diện ghi rõ đích là MOCK.

## 2. Lấy nhánh và khởi chạy desktop app

Nếu repo chưa có trên máy:

    git clone https://github.com/zfengyuu/affliate.git bonbon-openbot
    cd bonbon-openbot
    git fetch origin
    git switch --track origin/agents/p08-t04-multi-account

Trong repo đã clone, chuyển sang nhánh agents/p08-t04-multi-account. Sau đó cài dependency và chạy Tauri desktop:

    corepack pnpm@11.1.2 install --frozen-lockfile
    corepack pnpm exec tauri dev

Chờ cửa sổ desktop xuất hiện. Lệnh pnpm dev chỉ chạy giao diện web và không kiểm tra được native Tauri bridge hoặc sidecar. Nếu Tauri không khởi động, ghi lại thông báo lỗi và dừng; không xóa dữ liệu để thử lại.

## 3. Checklist smoke test toàn ứng dụng

### A. Khởi động, điều hướng và giao diện

1. Khởi động lại app hai lần; xác nhận không xuất hiện crash dialog.
2. Mở lần lượt các mục: Thiết lập, Tổng quan, Kết nối, Nhóm, Chuyển đổi liên kết, Quy tắc, Hàng đợi, Lịch sử, Báo cáo, Cài đặt, Chuyển đổi tin nhắn, Gửi theo nhóm.
3. Xác nhận mỗi trang có tiêu đề đúng, nội dung không bị cắt và không có trang trắng.
4. Dùng Tab/Shift+Tab để đi qua menu, nút và trường nhập. Xác nhận focus nhìn thấy được, nhãn trường đọc được và Escape đóng được dialog.
5. Đổi kích thước cửa sổ; kiểm tra bảng/cuộn ngang không che mất nút thao tác. Thử cả giao diện sáng và tối.

Kết quả mong đợi: chuyển trang không làm app văng; trạng thái loading, lỗi hoặc danh sách rỗng có thông báo thay vì màn hình trắng.

### B. Thiết lập ban đầu

Wizard có sáu bước. Chỉ dùng giá trị giả:

1. Thiết lập cục bộ: đọc thông tin an toàn; xác nhận chỉ tiếp tục sau khi đánh dấu đã đọc.
2. Hồ sơ affiliate: thử Affiliate ID rỗng hoặc chữ để kiểm tra lỗi; sau đó dùng ví dụ 123456 và Sub ID manual_test.
3. Kết nối thử nghiệm: chọn MOCK hoặc bỏ qua. Không chọn đăng nhập dịch vụ thật.
4. Quyền nhóm: chọn nhóm mẫu khác nhau cho nguồn và đích; chọn vai trò rõ ràng, nhập lý do đồng ý nguồn và đặt thời hạn trong tương lai.
5. Quy tắc chuyển tiếp: tạo quy tắc với nguồn khác đích; để tắt và bật yêu cầu duyệt.
6. Chạy thử: dùng link mẫu Shopee, xem đầu vào, kết quả và cảnh báo. Xác nhận đây là preview/dry-run và không có tin nào được gửi.

Thử quay lại một bước, sửa lựa chọn và tải lại trang để kiểm tra tiến độ wizard được khôi phục. Không coi link được tạo là bằng chứng có click, đơn hàng hay hoa hồng được ghi nhận.

### C. Tổng quan

1. Mở Tổng quan sau khi hoàn tất wizard.
2. Kiểm tra thẻ sức khỏe, số liệu cục bộ, trạng thái cần chú ý và lối tắt.
3. Bấm từng lối tắt; xác nhận đi tới đúng trang.
4. Làm mới dữ liệu và kiểm tra lỗi/loading nếu kho dữ liệu thử không khả dụng.

Kết quả mong đợi: màn hình phân biệt rõ dữ liệu cục bộ, dữ liệu mẫu và trạng thái chưa xác minh.

### D. Kết nối và nhiều tài khoản

1. Mở Kết nối; kiểm tra tên tài khoản, kênh và trạng thái.
2. Nếu có tài khoản MOCK, bắt đầu kết nối thử, bắt đầu/dừng lắng nghe, làm mới và ngắt kết nối. Xác nhận nhật ký trạng thái thuộc đúng tài khoản.
3. Bấm thao tác liên tiếp để kiểm tra nút bận không tạo hai lần bắt đầu listener.
4. Nếu có sẵn hai tài khoản MOCK, bắt đầu listener cho A và B; dừng hoặc đăng xuất A; xác nhận B vẫn giữ nguyên trạng thái. Thử làm mới và khởi động lại app.

Giới hạn: trang Kết nối hiện liệt kê tài khoản và điều khiển phiên, nhưng không có luồng giao diện rõ ràng để tạo nhiều tài khoản thử. Nếu không có cách tạo tài khoản thứ hai qua giao diện được hỗ trợ, đánh dấu phần nhiều tài khoản là “không thể kiểm tra thủ công qua UI”; không sửa SQLite trực tiếp và không thay MOCK bằng tài khoản thật. P08-T04 vẫn cần review và kiểm thử offline chuyên biệt.

Nếu app hiện QR hoặc yêu cầu đăng nhập thật, đóng hộp thoại. Không chụp, lưu hoặc gửi QR.

### E. Nhóm và quyền

1. Mở Nhóm; xác nhận nhóm hiển thị cùng tài khoản/kênh đúng.
2. Mở chi tiết nhóm, thử các vai trò Chưa cấp quyền, Nguồn, Đích và Nguồn/đích.
3. Với quyền nguồn, thử thiếu lý do, thiếu hạn dùng, hạn dùng quá khứ rồi hạn dùng tương lai.
4. Tắt quyền, lưu, tải lại và xác nhận nhóm không còn được dùng cho vai trò đã tắt.
5. Kiểm tra nhóm Chưa cấp quyền không tự được xem là đã có consent.

Kết quả mong đợi: nhóm không có quyền rõ ràng, sai account/channel hoặc hết hạn bị chặn.

### F. Chuyển đổi liên kết Shopee

1. Dán link trực tiếp mẫu: https://shopee.vn/product/123/456.
2. Thử nhiều dòng, một dòng trống và một URL không phải Shopee như https://example.com/.
3. Chạy chuyển đổi, xem cảnh báo từng dòng; sửa dòng lỗi rồi chạy lại.
4. Xác nhận đầu ra giữ trạng thái UNVERIFIED cho tới khi đối chiếu bằng báo cáo Shopee chính thức.

Kết quả mong đợi: URL lỗi không bị báo thành chuyển đổi hợp lệ; không có tuyên bố chắc chắn về attribution/commission.

### G. Chuyển đổi tin nhắn

1. Mở Chuyển đổi tin nhắn và nhập một câu có link Shopee ở giữa câu.
2. Thử hai link trong cùng tin, ký tự tiếng Việt, dấu câu và URL lỗi.
3. Chạy preview; so sánh nội dung gốc và bản nháp, xác nhận phần chữ ngoài link được giữ nguyên.
4. Thử Sao chép bản nháp; dán vào một ô soạn thảo cục bộ để đối chiếu.

Không dán nội dung chat thật hoặc thông tin riêng tư.

### H. Quy tắc và chạy thử

1. Tạo quy tắc từ nhóm MOCK nguồn sang nhóm MOCK đích khác nhau.
2. Bật lọc từ khóa, đặt giới hạn gửi và yêu cầu duyệt; lưu khi quy tắc còn tắt.
3. Thử chọn cùng một nhóm làm nguồn/đích; xác nhận app từ chối hoặc giải thích xung đột.
4. Thử nguồn không có quyền, quyền đã tắt, hết hạn hoặc sai tài khoản; xác nhận bị chặn.
5. Chạy thử với một tin tổng hợp; kiểm tra phần nội dung giữ lại, link được chuyển đổi và bản preview.
6. Xác nhận chạy thử không thay đổi trạng thái thành đã gửi và không gửi ra ngoài.

### I. Hàng đợi duyệt

1. Mở Hàng đợi; thử tìm kiếm, lọc trạng thái và mở chi tiết một mục mẫu.
2. Kiểm tra tài khoản, nhóm đích, nội dung và trạng thái trước thao tác.
3. Chỉ duyệt/từ chối/lên lịch nếu đích ghi rõ MOCK. Nếu đích là dịch vụ thật, đóng dialog và bỏ qua thao tác.
4. Thử lịch trong tương lai và giờ yên lặng; kiểm tra giờ hiển thị theo múi giờ đã chọn.
5. Nếu kết quả là UNKNOWN hoặc UNKNOWN_RESULT, không gửi lại và không giả định job thất bại. Kiểm tra trạng thái trong app chính thức khi có quyền, giữ kết quả chưa xác định.

### J. Gửi theo nhóm

1. Mở Gửi theo nhóm; chọn các nhóm MOCK được cấp vai trò đích.
2. Soạn nội dung giả, xem lại toàn bộ nhóm đích và preview.
3. Hủy dialog xác nhận để kiểm tra thao tác hủy.
4. Chỉ hoàn tất gửi nếu mọi đích đều là MOCK. Nếu không thể xác nhận connector/đích là MOCK, không bấm nút gửi cuối.

Không gửi thử Telegram/Zalo trong đợt kiểm tra này.

### K. Lịch sử và xuất CSV

1. Mở Lịch sử; lọc theo tài khoản, kênh, nhóm, trạng thái, Sub ID và khoảng ngày.
2. Thử ngày bắt đầu sau ngày kết thúc; xác nhận báo lỗi phạm vi.
3. Mở chi tiết một sự kiện, kiểm tra timeline và thông tin nguồn/đích.
4. Xuất CSV từ dữ liệu thử; mở bằng trình soạn thảo văn bản và kiểm tra cột, dấu phẩy, dòng mới, Unicode.
5. Xác nhận file không có token, QR hoặc nội dung cá nhân.

### L. Báo cáo

1. Mở Báo cáo; thử khoảng ngày hợp lệ, ngày thiếu và khoảng bắt đầu sau kết thúc.
2. Xem số liệu hoạt động cục bộ và đối soát từ CSV giả/anonymized nếu có.
3. Xuất báo cáo CSV rồi đối chiếu ngày, số dòng và tổng hợp hiển thị.
4. Có thể chạy lại import cùng một fixture thử để kiểm tra dữ liệu không bị nhân đôi nếu thao tác import đang khả dụng.
5. Bỏ qua “Báo cáo qua API Shopee” trong manual QA offline: thao tác này cần thông tin xác thực và gọi API thật. Không nhập App Secret hoặc cấp quyền thật trong môi trường này.

### M. Cài đặt và dữ liệu cục bộ

1. Đổi sáng/tối, tạm dừng tự động, lựa chọn đóng vào khay và các tuỳ chọn không phá huỷ.
2. Nếu có hồ sơ affiliate giả, sửa tên, ID và Sub ID; lưu, tải lại trang và kiểm tra giá trị.
3. Kiểm tra các tuỳ chọn retention, xuất lịch sử và backup nhưng không xác nhận lệnh xóa/purge trên dữ liệu đang dùng.
4. Đóng rồi mở app; xác nhận các cài đặt an toàn còn lưu. Không giả định phiên provider tự khôi phục.
5. Gỡ cài đặt/chạy kiểm tra giữ dữ liệu chỉ trên máy hoặc user thử riêng sau khi đã sao lưu. Cách giữ database/credential trên Windows, Intel và bản gốc chưa được xác minh.

## 4. Ghi nhận kết quả

Ghi cho từng bước: PASS, FAIL, SKIP hoặc BLOCKED; thêm hệ điều hành/CPU, branch và commit, thời gian, bước tái hiện, kết quả mong đợi/thực tế. Chụp ảnh chỉ sau khi làm mờ tên tài khoản, nhóm riêng tư, mã QR và thông tin cá nhân.

Mẫu:

| Kịch bản | Kết quả | Ghi chú |
| --- | --- | --- |
| A. Khởi động và điều hướng |  |  |
| B. Wizard |  |  |
| C–M. Các trang/chức năng |  |  |

## 5. Giới hạn cần giữ khi báo cáo

- Connector MOCK chỉ chứng minh luồng cục bộ; không chứng minh tin được dịch vụ thật nhận.
- Không phát hành hay phân phối artifact từ build này.
- Signoff hiện có chỉ cho QA nội bộ macOS ARM64/web. Windows, Intel runtime và chữ ký/công chứng bản gốc chưa được xác nhận; manual QA không thay thế kết quả GitHub Actions của nhánh được đẩy.
