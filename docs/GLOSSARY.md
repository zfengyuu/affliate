# BÒN BON AUTOMATION — BẢNG THUẬT NGỮ CHUẨN HÓA (GLOSSARY)

**Mã tài liệu:** `DOC-GLO-001`  
**Phiên bản:** `1.0.0` (Đóng băng thuật ngữ MVP)  
**Ngày phê duyệt:** 2026-11-16  
**Trạng thái:** `FROZEN` — Đã đóng băng theo nhiệm vụ `P00-T01`  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Tham chiếu gốc:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`AFFINEX_AUDIT.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/AFFINEX_AUDIT.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md)

---

## 1. MỤC ĐÍCH VÀ QUY TẮC SỬ DỤNG THUẬT NGỮ

Tài liệu này định nghĩa chính xác và thống nhất toàn bộ các khái niệm, thuật ngữ kỹ thuật, nghiệp vụ tiếp thị liên kết (affiliate marketing), giao thức kết nối chat và quy chuẩn an toàn trong dự án **Bòn Bon Automation**.

Mọi tài liệu kỹ thuật, mã nguồn (Rust, TypeScript), thông báo giao diện (UI copy) và nhật ký kiểm thử bắt buộc phải tuân thủ nghiêm ngặt các định nghĩa dưới đây. Tuyệt đối không sử dụng các thuật ngữ mập mờ hoặc đồng nhất các khái niệm mang bản chất kỹ thuật khác nhau.

### 1.1 Phân loại giai đoạn dự án (Phase Classifications: P0 / P1 / P2 / P3)
- **P0 (MVP Nền tảng cốt lõi):** Bộ khung desktop Tauri v2, local SQLite, onboarding, mock adapter, bóc tách link Shopee, converter `DRAFT_AN_REDIR`, quản lý nhóm cho phép, engine route và review queue.
- **P1 (Giai đoạn mở rộng có điều kiện - Gated):** Đầu nối Zalo cá nhân (sau khi qua gate kiểm thử an toàn), giao diện broadcast thủ công, viết lại nội dung tin, scheduler, Shopee Open API adapter.
- **P2 (Nền tảng & Đối soát dữ liệu):** Telegram Bot API, Zalo OA GMF, nhập báo cáo đối soát Shopee (click/orders/commission) và phân tích Sub ID.
- **P3 (Tương lai ngoài phạm vi MVP):** Kết nối các sàn khác (TikTok, Lazada, BHX), quản lý đa tài khoản, CRM khách hàng, chia hoa hồng CTV.

---

## 2. THUẬT NGỮ VẬN HÀNH & CÁC CHẾ ĐỘ XỬ LÝ (OPERATING MODES)

### 2.1 `MANUAL_CONVERT` (Chuyển đổi link thủ công)
- **Định nghĩa:** Chế độ người dùng tự dán một hoặc nhiều đường dẫn sản phẩm Shopee trực tiếp vào giao diện màn hình `/converter`.
- **Đặc điểm:** Hệ thống thực hiện bóc tách, chuẩn hóa link, tạo link affiliate và hiển thị kết quả trên màn hình để người dùng sao chép (copy) hoặc lưu vào hàng đợi nháp.
- **Ranh giới an toàn:** Chế độ này **tuyệt đối không gửi bất kỳ tin nhắn nào** ra các kênh chat bên ngoài. Mặc định luôn sẵn sàng (BẬT).

### 2.2 `IN_GROUP_REPLY` (Tự động trả lời trong nhóm / Auto Reply)
- **Định nghĩa:** Chế độ bot tự động phản hồi lại tin nhắn của thành viên ngay bên trong một nhóm chat cụ thể khi phát hiện tin nhắn có chứa link Shopee hợp lệ.
- **Trigger:** Tin nhắn đến từ thành viên khác trong nhóm được cấp phép.
- **Đích xuất bản:** **Chính nhóm nơi tin nhắn phát sinh** (In-group destination). Không chuyển tiếp tin sang nhóm khác.
- **Ranh giới an toàn:** Mặc định luôn **TẮT (OFF)** cho mọi nhóm mới. Chỉ hoạt động trên nhóm do admin quản trị và cho phép. Bắt buộc có cơ chế chặn vòng lặp bot (bỏ qua tin nhắn từ chính bot `sender_is_self`) và giới hạn tần suất (rate limit, tối đa 1 phản hồi/tin).

### 2.3 `CROSS_GROUP_REPUBLISH` (Đăng chéo giữa các nhóm / Cross-group Republish)
- **Định nghĩa:** Chế độ thu thập tin nhắn có chứa link Shopee từ một hoặc nhiều **nhóm nguồn (`SOURCE`)**, sau đó tự động xử lý, chuyển đổi link affiliate và đăng sang một hoặc nhiều **nhóm đích (`DESTINATION`)** khác biệt.
- **Trigger:** Tin nhắn mới từ nhóm nguồn hợp lệ có trong allowlist.
- **Đích xuất bản:** Nhóm đích được chỉ định trước trong cấu hình Route (khác với nhóm nguồn).
- **Ranh giới an toàn:** Mặc định luôn **TẮT (OFF)** cho mọi route mới tạo. Bắt buộc tuân thủ nguyên tắc **Duyệt trước khi đăng (`approval_required=true`)**, tin nhắn phải vào hàng đợi `NEEDS_REVIEW` trước khi được phát hành. Chặn hoàn toàn các cấu hình tạo chu trình vòng lặp nguồn $\leftrightarrow$ đích ($A \to B \to A$).

### 2.4 `MANUAL_BROADCAST` (Phát tin hàng loạt / Broadcast)
- **Định nghĩa:** Chế độ quản trị viên chủ động biên soạn một nội dung tin nhắn kèm link deal và phát đồng loạt tới danh sách nhiều nhóm đích được ủy quyền quản lý.
- **Trigger:** Thao tác chủ động của quản trị viên từ giao diện màn hình `/broadcast`.
- **Ranh giới an toàn:** Thuộc giai đoạn P1 (TẮT ở MVP P0). Chỉ cho phép gửi đến các nhóm có trong danh sách cho phép (explicit authorized groups). Bắt buộc hiển thị bảng xác nhận tổng số nhóm nhận trước khi gửi, áp dụng khoảng trễ ngẫu nhiên (rate pacing) giữa các nhóm và hỗ trợ hủy bỏ các lượt gửi còn đang chờ trong hàng đợi.

---

## 3. THUẬT NGỮ KIẾN TRÚC & NỀN TẢNG HỆ THỐNG

### 3.1 Local-first (Thiết kế ưu tiên cục bộ)
Mục tiêu thiết kế kiến trúc hướng tới việc lưu trữ cấu hình, quy tắc nghiệp vụ và hàng đợi trực tiếp trên máy trạm của người dùng thay vì phụ thuộc máy chủ đám mây trung gian. Lưu ý rằng các tác vụ tích hợp kênh bên ngoài (Zalo, Telegram, Shopee resolution) bắt buộc phải có kết nối Internet để hoạt động; kiến trúc local-first tập trung vào quyền kiểm soát dữ liệu tại máy trạm chứ không đưa ra cam kết tuyệt đối về tính sẵn sàng hoặc an toàn dữ liệu trước mọi sự cố phần cứng/hệ thống.

### 3.2 Single-user MVP (Sản phẩm tối thiểu cho một người dùng)
Mô hình vận hành của Bòn Bon Automation ở phiên bản đầu tiên: chỉ phục vụ một cá nhân quản trị duy nhất điều khiển ứng dụng trên máy cá nhân. Không có hệ thống phân quyền đa người dùng, không có tài khoản cloud, không có thanh toán gói cước.

### 3.3 Single DB Ownership (Rust sở hữu cơ sở dữ liệu độc quyền)
Nguyên tắc kiến trúc phân quyền dữ liệu nghiêm ngặt: Chỉ có tiến trình native của **Rust (`sqlx`)** được phép mở kết nối, tạo migration và thực thi truy vấn đọc/ghi cơ sở dữ liệu SQLite. Giao diện frontend React tuyệt đối không gọi plugin SQL trực tiếp; Node sidecar tuyệt đối không được cấp quyền truy cập file SQLite. Mọi tương tác dữ liệu phải thông qua các lệnh Tauri IPC có kiểm tra quyền và định kiểu mạnh.

### 3.4 Node Sidecar Binary (Tiến trình phụ trợ Node.js)
Một ứng dụng Node.js độc lập được biên dịch thành tệp thực thi nhị phân khép kín (self-contained binary) tương ứng với từng hệ điều hành/kiến trúc (target triple), được tiến trình Rust khởi chạy và giám sát vòng đời. Sidecar chỉ đóng vai trò adapter giao tiếp với mạng xã hội và chuyển tiếp sự kiện qua luồng IPC tiêu chuẩn (JSON qua stdout/stdin).

### 3.5 Typed Tauri IPC (Giao tiếp liên tiến trình định kiểu mạnh)
Cơ chế giao tiếp giữa giao diện người dùng React và lõi Rust backend thông qua các hàm invoke của Tauri v2, trong đó tất cả tham số đầu vào (arguments) và kết quả trả về (payloads/errors) đều được ràng buộc bởi các kiểu dữ liệu TypeScript và Rust DTOs có thể kiểm chứng kiểu tĩnh (typecheck) và test hợp đồng, ngăn ngừa sai lệch payload mà không đưa ra tuyên bố tuyệt đối chưa kiểm chứng.

### 3.6 Review-by-Default (Duyệt trước khi đăng)
Chính sách an toàn cốt lõi: Mọi nội dung bài đăng được tự động xử lý từ các nguồn tin đều phải dừng lại ở trạng thái chờ duyệt (`NEEDS_REVIEW`). Quản trị viên phải trực tiếp xem trước nội dung, kiểm tra link và bấm nút duyệt (Approve) thì tin nhắn mới được chuyển vào hàng đợi gửi (`QUEUED`).

### 3.7 Explicit Authorized Groups (Nhóm được cấp phép rõ ràng)
Chính sách quản lý quyền hạn: Một nhóm chat chỉ được xem là hợp lệ khi được quản trị viên chủ động thêm vào danh sách cho phép (allowlist) và chỉ định vai trò cụ thể (`SOURCE` hoặc `DESTINATION`). Việc bot phát hiện sự tồn tại của một nhóm (khi tham gia) tuyệt đối không tự động biến nhóm đó thành nhóm được phép gửi/nhận tin.

### 3.8 Global Pause / Kill Switch (Công tắc dừng khẩn cấp toàn cục)
Nút bấm khẩn cấp trên giao diện (`Pause All`) kết nối trực tiếp với backend Rust. Khi được kích hoạt, hệ thống ngăn chặn việc phát bất kỳ lượt gửi tin mới nào ra ngoài (`no new send while paused`) theo đúng ngữ nghĩa kiểm thử của bản đặc tả, cho đến khi quản trị viên chủ động mở lại.

### 3.9 Durable Inbox / Outbox (Hàng đợi tin bền vững)
Kiến trúc lưu trữ tin nhắn đến (`source_messages`) và công việc gửi tin đi (`publish_jobs`) trực tiếp vào các bảng cơ sở dữ liệu SQLite có hỗ trợ giao dịch (WAL mode). Giúp khôi phục trạng thái hàng đợi khi khởi động lại ứng dụng theo đúng quy chuẩn kiểm thử crash. Nếu ứng dụng gặp sự cố sau khi đã phát lệnh gửi (`SEND`) nhưng chưa nhận được ACK rõ ràng từ kênh chat, công việc được chuyển sang trạng thái `UNKNOWN_RESULT` để quản trị viên đối soát thủ công và **tuyệt đối không tự động gửi lại (never auto-retry)** nhằm ngăn chặn việc phát tin lặp.

### 3.10 Ma trận trạng thái kết nối & sức khỏe (Health State Machine)
Các trạng thái kỹ thuật minh bạch của hệ thống, không đánh đồng cấu hình với hoạt động thực tế:
- `DISCONNECTED`: Chưa kết nối kênh.
- `CONNECTING`: Đang khởi tạo kết nối.
- `QR_WAIT`: Đang chờ người dùng quét mã QR đăng nhập trên thiết bị di động.
- `CONNECTED`: Đã xác thực thành công nhưng chưa kích hoạt lắng nghe tin.
- `LISTENING`: Đang chủ động lắng nghe sự kiện tin nhắn từ các nhóm được phép.
- `DEGRADED`: Kết nối gặp sự cố tạm thời, đang thử kết nối lại tự động.
- `STOPPED`: Tiến trình kết nối đã dừng hẳn do lệnh người dùng hoặc lỗi nghiêm trọng.

---

## 4. THUẬT NGỮ TIẾP THỊ LIÊN KẾT & SHOPEE (AFFILIATE TERMS)

### 4.1 Click != Commission (Lượt bấm không đồng nghĩa với hoa hồng)
- **Định nghĩa:** Nguyên tắc kỹ thuật nền tảng: **Hành động người dùng bấm vào một đường link tiếp thị (Click) hoàn toàn tách biệt và không đồng nghĩa với việc phát sinh đơn hàng hay hoa hồng (Commission).**
- **Giải thích kỹ thuật:** 
  1. Một lượt click chỉ là sự kiện chuyển hướng kỹ thuật từ link tiếp thị tới trang sản phẩm đích.
  2. Việc ghi nhận đơn hàng và hoa hồng phụ thuộc hoàn toàn vào hệ thống máy chủ và báo cáo đối soát thực tế từ Shopee (chỉ được nhập ở P2 hoặc qua API chính thức). Mọi cơ chế tracking chi tiết khi không có báo cáo đối soát chính thức đều mang tính chưa xác minh.
  3. Bòn Bon Automation chỉ theo dõi và hiển thị các sự kiện kỹ thuật nội bộ của ứng dụng, **tuyệt đối không hiển thị số liệu click hay hoa hồng giả định**.

### 4.2 `an_redir` (Shopee Universal Affiliate Redirection URL - Định dạng đề xuất dự thảo)
- **Định nghĩa:** Cấu trúc URL chuyển hướng tiếp thị liên kết đề xuất dự thảo (`DRAFT_AN_REDIR`):  
  `https://s.shopee.vn/an_redir?origin_link={URL_GỐC_ENCODE}&affiliate_id={MÃ_AFFILIATE}&sub_id={MÃ_SUB}`
- **Bản chất kỹ thuật:** Đây là phương thức tạo link affiliate dự thảo (draft) được khảo sát từ cấu trúc link thị trường, chưa có văn bản xác nhận chính thức từ Shopee Việt Nam. Hiệu lực ghi nhận hoa hồng là chưa xác minh và bắt buộc gắn nhãn trạng thái `UNVERIFIED_ATTRIBUTION`.

### 4.3 `UNVERIFIED_ATTRIBUTION` (Ghi nhận chuyển đổi chưa xác minh)
- **Định nghĩa:** Nhãn trạng thái kỹ thuật bắt buộc phải gán cho mọi liên kết affiliate sinh ra theo phương thức `an_redir` tự dựng.
- **Ý nghĩa:** Cảnh báo cho người dùng biết rằng đường dẫn này được tạo theo cấu trúc chuẩn nhưng chưa có xác nhận đối soát từ hệ thống Shopee rằng đơn hàng phát sinh từ link này sẽ chắc chắn được tính hoa hồng.

### 4.4 Canonical URL (Đường dẫn sản phẩm chuẩn hóa)
- **Định nghĩa:** Định dạng URL tiêu chuẩn duy nhất của một sản phẩm Shopee sau khi đã loại bỏ toàn bộ các tham số rác, tham số theo dõi chiến dịch (tracking params) và mã giới thiệu của người khác.
- **Cấu trúc chuẩn:** `https://shopee.vn/product-i.{shop_id}.{item_id}` hoặc `https://shopee.vn/product/{shop_id}/{item_id}`.

### 4.5 `shop_id` và `item_id` (Định danh Cửa hàng & Sản phẩm)
- **`shop_id`:** Chuỗi số định danh duy nhất của người bán/cửa hàng trên Shopee.
- **`item_id`:** Chuỗi số định danh duy nhất của sản phẩm đăng bán trên Shopee.
- **Ý nghĩa:** Đây là cặp khóa chính duy nhất để xác định một sản phẩm cụ thể trên sàn Shopee, độc lập với tiêu đề hay tên miền hiển thị.

### 4.6 `display_model_id` & Cảnh báo biến thể (Variant Risk Warning)
- **Định nghĩa:** Mã định danh của một mẫu/biến thể cụ thể của sản phẩm (ví dụ: Màu sắc Xanh, Size L, Bộ nhớ 256GB) thường nằm trong tham số `extraParams.display_model_id`.
- **Cảnh báo biến thể:** Khi người dùng chuyển đổi link Shopee có chứa biến thể sang link `an_redir` hoặc canonical URL, liên kết đích có thể chuyển hướng về trang sản phẩm chung và **không giữ lại tùy chọn biến thể ban đầu**. Hệ thống bắt buộc phải hiển thị cảnh báo này trên giao diện duyệt deal.

### 4.7 `sub_id` (Mã chiến dịch phụ trợ)
- **Định nghĩa:** Chuỗi ký tự tùy chỉnh gắn vào tham số `sub_id` của link affiliate để hỗ trợ phân loại nguồn hoặc route khi đối soát dữ liệu.
- **Ứng dụng trong Bòn Bon:** Tự động gắn mã định danh nhóm hoặc mã route vào `sub_id` để sau này đối soát hiệu quả chuyển đổi theo từng nhóm chat cụ thể.

### 4.8 Shopee Open API
- **Định nghĩa:** Hệ thống giao diện lập trình ứng dụng chính thức do Shopee cung cấp cho đối tác tiếp thị liên kết (Shopee Affiliate Open API), cho phép tạo shortlink chính thức (`generateShortLink`) và truy vấn báo cáo đơn hàng/hoa hồng tự động thông qua `App ID` và `App Secret`. (Thuộc giai đoạn P1).

### 4.9 SSRF Protection (Bảo vệ chống tấn công giả mạo yêu cầu từ máy chủ)
- **Định nghĩa:** Lớp kiểm soát an toàn khi hệ thống thực hiện mở rộng các đường link rút gọn (shortlink resolution).
- **Quy tắc:** Chỉ cho phép chuyển hướng tới các tên miền thuộc danh sách trắng của Shopee (`shopee.vn`, `s.shopee.vn`, `shp.ee...`); chặn tuyệt đối việc giải mã link trỏ về địa chỉ IP nội bộ máy tính (`localhost`, `127.0.0.1`, `192.168.x.x`), chặn dải mạng riêng tư, giới hạn tối đa 3 bước chuyển hướng (3 hops), thời gian chờ tối đa 5 giây (timeout 5s) và giới hạn kích thước phản hồi (response-size cap) theo đúng đặc tả P03-T02.

---

## 5. THUẬT NGỮ KÊNH CHAT & ĐẦU NỐI KẾT NỐI (CHANNELS & CONNECTORS)

### 5.1 Zalo Personal Connector (`zca-js`)
- **Định nghĩa:** Đầu nối trung gian giúp ứng dụng tương tác với nền tảng Zalo cá nhân thông qua thư viện nguồn mở `zca-js` chạy bên trong Node sidecar.
- **Phương thức xác thực:** Quét mã QR trực tiếp từ ứng dụng Zalo trên điện thoại cá nhân của quản trị viên; phiên đăng nhập được lưu cục bộ trong vùng bảo mật.

### 5.2 Unofficial Connector (Đầu nối phi chính thức)
- **Định nghĩa:** Thuật ngữ khẳng định bản chất kỹ thuật của `zca-js`: Đây là thư viện mô phỏng giao thức truyền thông của ứng dụng Zalo Web/Desktop, **hoàn toàn không phải là API mở chính thức do tập đoàn VNG/Zalo công bố hay bảo trợ**.

### 5.3 Risk-bearing (Tiềm ẩn rủi ro hạn chế tài khoản)
- **Định nghĩa:** Cảnh báo an toàn bắt buộc: Do sử dụng kết nối phi chính thức (`unofficial`), tài khoản Zalo kết nối đối mặt với nguy cơ bị nền tảng phát hiện hoạt động tự động hóa và áp dụng các biện pháp kiểm soát/hạn chế tài khoản hoặc thu hồi phiên đăng nhập.
- **Nguyên tắc giảm thiểu:** Chỉ dùng 1 tài khoản phụ (test account) để vận hành; không dùng tài khoản chính; giới hạn tần suất gửi tin; tính năng đặt sau feature flag và tắt mặc định cho đến khi qua cổng kiểm thử an toàn.

### 5.4 Zalo OA GMF (Group Message Function)
- **Định nghĩa:** Tính năng gửi tin nhắn vào nhóm của tài khoản Zalo Doanh nghiệp (Official Account - OA) được cấp phép chính thức theo tài liệu của Zalo Platform. (Thuộc phạm vi nghiên cứu P2).

### 5.5 Telegram Bot API Adapter
- **Định nghĩa:** Đầu nối kết nối với nền tảng Telegram thông qua giao thức Bot API chính thức do Telegram cung cấp, sử dụng `Bot Token` hợp lệ. (Thuộc phạm vi mở rộng P2; không áp dụng cho MVP P0; tuân thủ điều khoản và rate limit của Telegram Bot API).

### 5.6 Mock Adapter (Đầu nối mô phỏng)
- **Định nghĩa:** Bộ chuyển đổi giả lập được tích hợp sẵn trong Node sidecar và backend Rust, cho phép mô phỏng việc phát hiện tin nhắn, gửi tin, quét mã QR và phản hồi sự kiện mà không cần kết nối tới bất kỳ nền tảng chat thực tế nào. Dùng cho toàn bộ bộ kiểm thử tự động và kiểm tra nghiệm thu P0.

### 5.7 Channel ACK vs Delivery / Read vs Attribution
Phân định 3 tầng xác nhận kỹ thuật hoàn toàn độc lập:
1. **Channel ACK (Xác nhận từ kênh chat):** Kênh chat (Zalo/Telegram/Mock) phản hồi mã xác nhận đã tiếp nhận gói tin gửi đi (`channel_ack_id`). Trạng thái này xác nhận tin đã được chuyển giao cho máy chủ chat, tương ứng trạng thái công việc `SENT`.
2. **Delivery / Read (Phát tới máy / Đã đọc):** Thành viên trong nhóm nhận được tin và mở xem trên ứng dụng điện thoại. Hệ thống **không tuyên bố và không theo dõi** trạng thái này nếu nền tảng không hỗ trợ API chính thức.
3. **Attribution (Ghi nhận chuyển đổi mua hàng):** Người nhận tin click vào link và tạo ra đơn hàng trên Shopee. Hoàn toàn độc lập với việc tin nhắn có gửi thành công vào nhóm hay không.

### 5.8 Quarantine / Poison Job (Cô lập công việc lỗi độc hại)
Một công việc gửi tin bị lỗi liên tục nhiều lần vượt quá số lần thử lại tối đa (max attempts) hoặc gặp lỗi từ chối dứt khoát từ máy chủ chat. Công việc này sẽ được chuyển sang trạng thái cô lập (`PERMANENT_FAILED`), không tự động gửi lại để tránh làm tê liệt hàng đợi hoặc gây khóa tài khoản.

---

## 6. PHÂN LOẠI MỨC ĐỘ BẰNG CHỨNG (EVIDENCE CLASSIFICATION LABELS)

Mọi nhận định, tính năng, và dữ liệu nghiên cứu đối soát với ứng dụng Affinex và các hệ thống bên ngoài trong toàn bộ tài liệu dự án phải được gắn nhãn minh bạch theo 4 mức bằng chứng sau:

| Nhãn | Tên đầy đủ | Định nghĩa và Ranh giới kiểm chứng |
|---|---|---|
| **`O`** | **Observed** (Đã quan sát thực tế) | Thông tin được kiểm chứng trực tiếp bằng mắt hoặc công cụ đọc cấu trúc từ tab đăng nhập thực tế của Affinex (chỉ giới hạn ở trang `/overview` và các nhãn menu sidebar). |
| **`P`** | **Published** (Đã công bố công khai) | Thông tin được trích xuất từ các tài liệu tiếp thị, điều khoản sử dụng, chính sách bảo mật hoặc trang giới thiệu tính năng công khai trên website chính thức của Affinex hoặc các đối tác. |
| **`U`** | **Unverified / Unknown** (Chưa được xác minh) | Các mục màn hình hoặc tính năng chỉ mới nhìn thấy nhãn tên trên menu điều hướng nhưng **hoàn toàn chưa quan sát được nội dung form, bảng dữ liệu, logic xử lý hay modal bên trong**. Tuyệt đối không mô tả các mục này như thể đã biết rõ thiết kế. |
| **`D`** | **Designed** (Giải pháp đề xuất xây mới) | Kiến trúc, giao diện và luồng xử lý đề xuất cho Bòn Bon; trạng thái hiện tại là đặc tả thiết kế, mã nguồn chưa triển khai/chưa kiểm chứng (implementation not yet verified). |

---

## 7. BẢNG TỔNG HỢP VIẾT TẮT (ACRONYMS)

| Viết tắt | Thuật ngữ tiếng Anh đầy đủ | Ý nghĩa tiếng Việt |
|---|---|---|
| **ADR** | Architecture Decision Record | Bản ghi Quyết định Kiến trúc hệ thống |
| **AFF** | Affiliate Marketing | Tiếp thị liên kết |
| **API** | Application Programming Interface | Giao diện Lập trình Ứng dụng |
| **BGM** | Background Music | Nhạc nền |
| **CSP** | Content Security Policy | Chính sách Bảo mật Nội dung trình duyệt |
| **DTO** | Data Transfer Object | Đối tượng Truyền tải Dữ liệu định kiểu |
| **GMF** | Group Message Function | Tính năng gửi tin nhóm của Zalo OA |
| **IPC** | Inter-Process Communication | Cơ chế Giao tiếp Liên tiến trình |
| **KPI** | Key Performance Indicator | Chỉ số Hiệu suất Trọng yếu |
| **MVP** | Minimum Viable Product | Sản phẩm Khả dụng Tối thiểu |
| **OA** | Official Account | Tài khoản Doanh nghiệp chính thức trên Zalo |
| **PRD** | Product Requirements Document | Tài liệu Yêu cầu Sản phẩm |
| **SSRF** | Server-Side Request Forgery | Lỗ hổng Giả mạo Yêu cầu từ phía Máy chủ |
| **TTS** | Text-To-Speech | Công nghệ Tổng hợp Giọng nói từ Văn bản |
| **WAL** | Write-Ahead Logging | Cơ chế ghi nhật ký trước khi ghi dữ liệu của SQLite |
| **ZCA** | Zalo Community API (zca-js) | Thư viện cộng đồng giao tiếp với Zalo cá nhân |
