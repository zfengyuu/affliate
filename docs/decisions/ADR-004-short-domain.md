# ADR-004 — Tên miền và liên kết rút gọn

**Quyết định đề xuất** · Hoãn dịch vụ chuyển hướng công khai.

## Luồng hiện tại

Desktop tạo link Shopee nháp từ URL sản phẩm trực tiếp bằng `DRAFT_AN_REDIR`. Link trỏ đến Shopee và giữ trạng thái `UNVERIFIED`. Khi nhập shortlink, bộ phân giải có thể cần mạng để lấy URL sản phẩm. Hai luồng này dùng được khi dịch vụ chuyển hướng riêng chưa tồn tại. [PRD](../PRD.md) · [Bộ chuyển đổi P03-T04](../../packages/affiliate-core/src/converters/index.ts)

Desktop chỉ hiển thị hoặc sao chép URL đích hoặc URL do nhà cung cấp trả về qua luồng đã được cấp quyền. Địa chỉ loopback, IP mạng riêng và mã cục bộ không được hiển thị dưới dạng link công khai để chia sẻ. [IANA IPv4 Special-Purpose Address Space](https://www.iana.org/assignments/iana-ipv4-special-registry)

Nếu chỉ cần link ngắn, ưu tiên link do Shopee cấp khi tài khoản có quyền dùng API. Nếu cần tên miền thương hiệu hoặc thu hồi link sau khi chia sẻ, đánh giá phương án host riêng dưới đây. Việc dùng API hoặc bọc link Shopee qua một tên miền khác cần xác nhận quyền và quy định chương trình trước khi triển khai. [Bộ nối Shopee hiện có](../../packages/affiliate-core/src/shopee-api/index.ts) · [Shopee Affiliate Open API Explorer](https://open-api.affiliate.shopee.vn/explorer/v2)

## Kiến trúc tùy chọn

1. Desktop giữ URL đích và trạng thái đối soát trong dữ liệu cục bộ. Người dùng chọn xuất bản từng link qua HTTPS. Dịch vụ cấp link công khai sau khi đã ghi thành công bản ánh xạ mã ngẫu nhiên → URL đích, chủ sở hữu, hạn và trạng thái thu hồi. Khi dịch vụ tắt hoặc lỗi, người dùng vẫn có thể sao chép URL đích từ desktop với nhãn hiện có.
2. Tên miền và TLS nằm trên hạ tầng vận hành riêng. Endpoint công khai chỉ nhận `GET` và `HEAD` để tra mã, rồi trả `307` với `Location` từ bản ghi đang hoạt động. Đọc trạng thái thu hồi từ kho ánh xạ nhất quán. Dùng `Cache-Control: no-store` và xác minh CDN cũng bỏ qua cache cho các phản hồi này. Dùng `Referrer-Policy: no-referrer` nếu tương thích với quy tắc đối soát của nhà cung cấp. Trả `404` cho mã lạ, đã thu hồi hoặc hết hạn. [RFC 9110 §15.4.8](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.8) · [RFC 9111 §5.2.2.5](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5) · [W3C Referrer Policy](https://www.w3.org/TR/referrer-policy/#referrer-policy-no-referrer)
3. Mặt quản trị tách quyền với endpoint công khai. Chủ sở hữu đăng nhập để tạo hoặc thu hồi link của mình. Toàn bộ thao tác quản trị được giới hạn theo tài khoản và có nhật ký. Desktop chỉ nhận URL công khai từ phản hồi xuất bản thành công.

## Rủi ro và kiểm soát

| Rủi ro | Kiểm soát đề xuất |
| --- | --- |
| Lợi dụng tên miền để chuyển hướng tới trang giả | Ánh xạ mã sang URL do máy chủ đã duyệt. Kiểm tra HTTPS, hostname chính xác, đường dẫn, tham số được phép và đích lồng nhau của mọi URL được chấp nhận. Giữ nguyên tham số affiliate được duyệt. Endpoint công khai bỏ qua đích từ query và không tự gọi URL đích. [OWASP Unvalidated Redirects and Forwards](https://cheatsheetseries.owasp.org/cheatsheets/Unvalidated_Redirects_and_Forwards_Cheat_Sheet.html) |
| Dò mã, chiếm quyền quản trị, sửa đích hoặc lạm dụng lượt tạo | Mã khó đoán, hạn mức truy cập và cấp link, cách ly dữ liệu theo chủ sở hữu, MFA cho quản trị viên và quyền tối thiểu. Mã công khai có thể được chuyển tiếp. Dùng link mới khi đổi đích và có đường thu hồi khi bị lạm dụng. |
| Rò dữ liệu qua CDN, log, sao lưu hoặc analytics | Tắt analytics mặc định. Kiểm tra log của CDN, host và hệ thống sao lưu. Loại khỏi log IP thô, user agent, referrer, query đầy đủ, cookie và token. Giới hạn quyền đọc log và áp thời hạn xóa cho log, dữ liệu ánh xạ và bản sao. Nếu có nhu cầu đo lường, chỉ thu bộ đếm tổng hợp với mục đích và thời hạn đã thống nhất. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude) |
| Nhầm lưu lượng redirect với hiệu quả affiliate | Gọi số liệu tùy chọn là lượt yêu cầu chuyển hướng. Bot và bản xem trước có thể tạo yêu cầu. Đơn hàng và hoa hồng chỉ dựa trên bằng chứng đối soát từ nhà cung cấp. [Trạng thái đối soát](../../packages/contracts/src/affiliate.ts) |
| Hết hạn tên miền, lỗi TLS hoặc dịch vụ dừng | Chỉ mở tính năng khi có chủ sở hữu vận hành, gia hạn tên miền, theo dõi chứng chỉ và phương án xử lý lạm dụng. Link ngắn đã chia sẻ phụ thuộc vào dịch vụ. Desktop giữ link đích để người dùng có thể sao chép lại. |

## Điều kiện xem xét lại

Cần xác nhận nhu cầu tên miền thương hiệu hoặc thu hồi link, có quyền chuyển hướng URL đích và có người vận hành tên miền, TLS, nhật ký cùng quy trình gỡ link lạm dụng. Kiểm tra riêng trên tài khoản được phép xem redirect có giữ đúng tham số và đáp ứng quy tắc đối soát trước khi xuất bản. Quyết định ở ADR này chỉ dựa trên review thiết kế.
