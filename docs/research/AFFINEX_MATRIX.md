# Affinex evidence matrix — P00-T02

**Ngày lập:** 16/11/2026  
**Nguồn nội dung:** AFFINEX_AUDIT.md; không mở hoặc đăng nhập Affinex trong task này.

## Quy ước bằng chứng

- **O — Observed:** Audit ghi nhận đã quan sát trực tiếp nhãn menu và route của cả 18 mục. Chỉ nội dung trang **/overview** được audit mô tả trực tiếp; trong ma trận này, “high” nghĩa là bằng chứng được ghi rõ trong audit, không phải đã tái quan sát độc lập ở task hiện tại.
- **P — Published:** Tuyên bố về khả năng sản phẩm được audit tổng hợp từ các trang công khai. Đây là bằng chứng cấp sản phẩm; không xác nhận một route cụ thể có form, bảng hay hành vi tương ứng.
- **U — Unknown / unverified:** Nội dung giao diện và hành vi bên trong route chưa được audit quan sát trực tiếp. Form, bảng, modal, tooltip, trạng thái và tương tác chỉ được đánh dấu O khi audit nêu bằng chứng trực tiếp.
- **D — Designed:** Đề xuất thiết kế cho Bòn Bon trong AFFINEX_AUDIT.md §§4–7. D không phải bằng chứng về Affinex và không được dùng để lấp chỗ trống U.

**Giới hạn chính:** Theo AFFINEX_AUDIT.md §1, danh sách menu/route được quan sát; theo §§1–2, chỉ nội dung Overview được mô tả. Các route còn lại giữ nội dung bên trong ở U. P bên dưới chỉ ghi lại tuyên bố công khai ở mức sản phẩm, không suy ra UI hoặc ánh xạ chắc chắn vào route. Ma trận này chép lại bằng chứng từ audit, không xác nhận lại các trang nguồn.

## Ma trận 18 mục

| # | Nhóm | Nhãn | Route | O — điều được quan sát | P — tuyên bố công khai | U — nội dung chưa xác minh | Nguồn và độ tin cậy |
|---:|---|---|---|---|---|---|---|
| 01 | Dashboard | Tổng quan | /overview | Nhãn, route và nội dung Overview được audit mô tả ở §§1–2: app shell, setup progress, thống kê nhanh, thông tin gói, lối tắt và hỗ trợ. | — Không gán tuyên bố công khai riêng cho route này. | Chi tiết ngoài các nội dung audit liệt kê, gồm mọi modal, tooltip và trạng thái không được mô tả, vẫn U. | AFFINEX_AUDIT.md §§1–2 (O, high theo audit); §2 (U cho phần không được mô tả). |
| 02 | Dashboard | Doanh thu | /doanh-thu | Chỉ nhãn menu và route; nội dung trang không được ghi nhận là đã xem. | Audit §3 nêu báo cáo lượt nhấp và hoa hồng ước tính ở cấp sản phẩm; không xác nhận nội dung route này. | Form, biểu đồ, bảng, bộ lọc, số liệu và hành vi route đều U. | §1 (O, high cho menu/route); §3 và nguồn P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 03 | Dashboard | Lịch sử chuyển đổi | /report | Chỉ nhãn menu và route. | Audit §3 nêu báo cáo chuyển đổi link, lượt nhấp và hoa hồng ước tính; liên hệ cụ thể với route chưa xác nhận. | Cột bảng, bộ lọc, chi tiết, export và trạng thái đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 04 | Vận hành | Bot & Nhóm | /bots | Chỉ nhãn menu và route. | Audit §3 ghi website công khai giới thiệu bot Zalo/Telegram trong nhóm mua sắm; không xác nhận control trên route. | Danh sách nhóm, QR, session, nút điều khiển, modal và trạng thái đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, mô tả rộng); §§1,8 (U, unknown). |
| 05 | Vận hành | IP riêng | /ip-rieng | Chỉ nhãn menu và route. | — Audit không gán tuyên bố công khai cụ thể cho mục này. | Nội dung trang, điều kiện, giá, bảng và thao tác đều U. | §1 (O, high cho menu/route); §8 (U, unknown); không gán P. |
| 06 | Kết nối sàn | Kết nối Shopee | /connect-shopee | Chỉ nhãn menu và route. | Audit §3 ghi nhận khả năng đổi link Shopee sang affiliate; đây là mô tả sản phẩm, không phải bằng chứng form kết nối tại route. | Trường nhập, xác thực, cảnh báo, kết quả và trạng thái kết nối đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 07 | Kết nối sàn | Kết nối TikTok | /connect-tiktok | Chỉ nhãn menu và route. | Audit §3 ghi website mô tả TikTok Shop là đang triển khai/sắp có; tình trạng hiện tại và chức năng route không được xác minh lại. | Form, khả năng kết nối thực tế, trạng thái và thao tác đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, trạng thái được audit tổng hợp); §§1,8 (U, unknown). |
| 08 | Kết nối sàn | Kết nối Lazada | /connect-lazada | Chỉ nhãn menu và route. | Audit §3 ghi website mô tả Lazada là đang triển khai/sắp có; tình trạng hiện tại và chức năng route không được xác minh lại. | Form, khả năng kết nối thực tế, trạng thái và thao tác đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, trạng thái được audit tổng hợp); §§1,8 (U, unknown). |
| 09 | Kết nối sàn | Kết nối Bách Hóa Xanh | /connect-bhx | Chỉ nhãn menu và route. | — Audit không gán tuyên bố công khai cụ thể cho mục này. | Form, khả năng kết nối, trạng thái và thao tác đều U. | §1 (O, high cho menu/route); §8 (U, unknown); không gán P. |
| 10 | Kết nối sàn | Tra mã sub | /tra-ma-sub | Chỉ nhãn menu và route. | — Audit không gán tuyên bố công khai cụ thể cho mục này. | Trường tìm kiếm, nguồn dữ liệu, kết quả và trạng thái đều U. | §1 (O, high cho menu/route); §8 (U, unknown); không gán P. |
| 11 | Đơn & Hoa hồng | Đơn hàng | /orders | Chỉ nhãn menu và route. | Audit §3 đề cập đồng bộ đơn ở cấp dịch vụ; không xác nhận route hoặc UI cụ thể. | Cột bảng, nguồn dữ liệu, bộ lọc, trạng thái đồng bộ và hành vi đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp dịch vụ); §§1,8 (U, unknown). |
| 12 | Đơn & Hoa hồng | Đối soát hoa hồng | /commission | Chỉ nhãn menu và route. | Audit §3 đề cập đối soát ở cấp dịch vụ cao hơn; không xác nhận route hoặc UI cụ thể. | Bảng, công thức, nguồn số liệu, bộ lọc và thao tác đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp dịch vụ); §§1,8 (U, unknown). |
| 13 | Đơn & Hoa hồng | Khách hàng | /khach-hang | Chỉ nhãn menu và route. | — Audit không gán tuyên bố công khai cụ thể cho mục này. | Dữ liệu hiển thị, bảng, bộ lọc, chi tiết và thao tác đều U. | §1 (O, high cho menu/route); §8 (U, unknown); không gán P. |
| 14 | Đơn & Hoa hồng | Yêu cầu của khách | /yeu-cau | Chỉ nhãn menu và route. | — Audit không gán tuyên bố công khai cụ thể cho mục này. | Loại yêu cầu, bảng, trạng thái, modal và thao tác đều U. | §1 (O, high cho menu/route); §8 (U, unknown); không gán P. |
| 15 | Mở rộng | Đổi link trong tin | /convert-message | Chỉ nhãn menu và route. | Audit §3 mô tả đổi link Shopee thành affiliate và tùy chỉnh lời bot ở cấp sản phẩm; không xác nhận giao diện route này. | Input, preview, output, quy tắc xử lý và trạng thái đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 16 | Mở rộng | Tên miền / URL | /domain | Chỉ nhãn menu và route. | Audit §3 đề cập tên miền phụ/trang deal riêng; không xác nhận cấu hình hoặc quy tắc trên route. | Form, quy tắc slug, preview, danh sách link và trạng thái đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 17 | Mở rộng | Gửi hàng loạt | /broadcast | Chỉ nhãn menu và route. | Audit §3 đề cập gửi link/tin tới nhiều nhóm đã chọn; không xác nhận composer hay cách gửi trên route. | Composer, nhóm nhận, xác nhận gửi, tiến độ, giới hạn và trạng thái đều U. | §1 (O, high cho menu/route); §3 và P1–P4 (P, medium, cấp sản phẩm); §§1,8 (U, unknown). |
| 18 | Tài khoản | Thông tin gói | /billing | Chỉ nhãn menu và route được quan sát tại /billing; trạng thái gói và một số thông tin usage được thấy trên Overview, không phải nội dung route này. | — Không gán tuyên bố công khai riêng cho route này. | Hạn mức, bảng gói, gia hạn và quản lý gói bên trong /billing đều U; nội dung Overview không chứng minh nội dung route. | §§1–2 (O, high cho menu và chi tiết được nêu trên Overview); §§1,8 (U, unknown cho /billing). |

## Nguồn công khai được liệt kê trong audit

- **P1:** https://affinex.vn/
- **P2:** https://affinex.vn/how-it-works
- **P3:** https://affinex.vn/dieu-khoan
- **P4:** https://affinex.vn/chinh-sach-bao-mat

Các URL trên được giữ nguyên từ danh sách nguồn của AFFINEX_AUDIT.md. Task này không tải lại hay xác minh phiên bản hiện tại; P được dẫn qua phần tổng hợp §3 của audit.

## Phân tách D — thiết kế Bòn Bon

AFFINEX_AUDIT.md §§4–7 là thiết kế đề xuất cho Bòn Bon. Không có hàng nào trong ma trận dùng D để mô tả Affinex. Việc một mục thiết kế Bòn Bon có tên hoặc mục đích tương tự không chứng minh Affinex có cùng form, bảng hay hành vi.

