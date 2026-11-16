# BÒN BON AUTOMATION — PRODUCT REQUIREMENTS DOCUMENT (PRD)

**Mã tài liệu:** `DOC-PRD-001`  
**Phiên bản:** `1.0.0` (Đóng băng scope MVP)  
**Ngày phê duyệt:** 2026-11-16  
**Trạng thái:** `FROZEN` — Đã đóng băng theo nhiệm vụ `P00-T01`  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Tham chiếu gốc:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`AFFINEX_AUDIT.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/AFFINEX_AUDIT.md)

---

## 1. TỔNG QUAN VÀ ĐỊNH VỊ SẢN PHẨM (EXECUTIVE SUMMARY & POSITIONING)

### 1.1 Định vị sản phẩm
**Bòn Bon Automation** là ứng dụng desktop cục bộ (**Local-first Desktop Application**) được xây dựng trên nền tảng **Tauri v2 + Rust + React (TypeScript/Vite) + shadcn/ui preset b0**. Ứng dụng được thiết kế chuyên biệt cho **một người dùng quản trị duy nhất (Single-user Admin)** chạy trực tiếp trên máy trạm cá nhân, giải quyết bài toán tự động hóa tiếp thị liên kết (Affiliate Marketing) trên các kênh cộng đồng chat.

### 1.2 Triết lý thiết kế cốt lõi
1. **Local-first & Single DB Ownership:** Toàn bộ dữ liệu cấu hình, quy tắc (routes), lịch sử tin nhắn và nhật ký kiểm toán (audit logs) được lưu trữ trong cơ sở dữ liệu SQLite cục bộ do **Rust sở hữu độc quyền (`sqlx`)**. Giao diện React chỉ tương tác thông qua Tauri IPC định kiểu chặt chẽ (typed IPC); Node.js sidecar chỉ đóng vai trò adapter kết nối và tuyệt đối không truy cập DB.
2. **Review-by-Default (Duyệt trước khi đăng):** Mọi tin nhắn phát hiện có link sản phẩm và đủ điều kiện chuyển đổi bắt buộc phải được xếp vào hàng đợi chờ duyệt (`NEEDS_REVIEW`). Không tự động bắn tin ra ngoài cộng đồng khi người dùng chưa xác nhận, trừ khi có cấu hình tự động rõ ràng kèm các cổng bảo vệ an toàn.
3. **Explicit Consent & Authorized Groups Only:** Tuyệt đối không hỗ trợ hoặc thiết kế tính năng "quét lén toàn bộ nhóm tham gia". Chỉ các nhóm do admin sở hữu hoặc có thỏa thuận/sự đồng ý bằng văn bản rõ ràng (explicit allowlist) mới được đưa vào danh sách nguồn/đích.
4. **Không phải nền tảng Web SaaS đa người dùng:** Không xây dựng hệ thống tài khoản đám mây (cloud auth), không có thanh toán gói cước (billing/pricing tiers), không chia sẻ tài nguyên nhiều người thuê (multi-tenancy) trong phạm vi MVP.

---

## 2. PHẠM VI MVP ĐÓNG BĂNG (FROZEN MVP SCOPE)

Phạm vi phiên bản MVP tối thiểu được đóng băng với 5 ràng buộc bất biến sau:

| Ràng buộc MVP | Chi tiết quy định | Lý do & Ranh giới kỹ thuật |
|---|---|---|
| **Người dùng** | Duy nhất **1 tài khoản quản trị cục bộ** (Single-user Local) | Không có đăng ký/đăng nhập cloud, không có phân quyền nhóm cộng tác viên ở MVP. |
| **Kênh Zalo** | Tối đa **1 tài khoản Zalo thử nghiệm** (Test Account Only) | Kết nối Zalo cá nhân qua thư viện `zca-js` là **phi chính thức (unofficial)** và **tiềm ẩn rủi ro khóa tài khoản (risk-bearing)**. Không dùng tài khoản chính. |
| **Sàn thương mại điện tử** | **Shopee là ưu tiên duy nhất** (Shopee-First) | Tập trung hoàn thiện parser URL, trích xuất `shop_id`/`item_id`/`display_model_id`, giải mã shortlink an toàn và chuyển đổi affiliate. Các sàn khác (TikTok, Lazada, BHX) hoãn về P3. |
| **Quy trình xuất bản** | **Mặc định phê duyệt thủ công** (`review-by-default`) | Mọi deal sau khi xử lý thành công được đưa vào trạng thái `NEEDS_REVIEW`. Người dùng xem trước diff nội dung, cảnh báo biến thể sản phẩm rồi mới bấm duyệt gửi. |
| **Kiểm soát nhóm** | **Chỉ nhóm được cấp phép cụ thể** (`explicit authorized groups`) | Nhóm phải qua bước opt-in và gán vai trò (`SOURCE`, `DESTINATION`). Nhóm chưa được cấp phép bị loại bỏ ngay từ khâu ingestion. |

---

## 3. PHÂN BIỆT 4 CHẾ ĐỘ VẬN HÀNH (OPERATING MODES)

Ứng dụng phân định rạch ròi 4 chế độ vận hành độc lập về mặt kiến trúc dữ liệu và máy trạng thái. **Tuyệt đối không gộp chung các chế độ thành một luồng xử lý tùy tiện:**

```
+---------------------------------------------------------------------------------------------------+
|                                      BÒN BON OPERATING MODES                                      |
+---------------------------------+---------------------------------+-------------------------------+
| 1. MANUAL_CONVERT               | 2. IN_GROUP_REPLY (Auto Reply)  | 3. CROSS_GROUP_REPUBLISH      |
| Input: Dán link thủ công        | Trigger: Thành viên gửi link    | Trigger: Tin từ nhóm nguồn    |
| Output: Clipboard / Preview     | Dest: Chính nhóm đó             | Dest: Nhóm đích (Khác nguồn)  |
| Dest: KHÔNG gửi ra chat         | Default: TẮT (OFF)              | Default: TẮT (OFF)            |
| Review: N/A                     | Review: Tuân thủ rule an toàn   | Review: MẶC ĐỊNH BẮT BUỘC     |
+---------------------------------+---------------------------------+-------------------------------+
                                  | 4. MANUAL_BROADCAST (Broadcast)                                 |
                                  | Trigger: Admin chủ động soạn chiến dịch / chọn nhiều nhóm đích  |
                                  | Dest: Danh sách nhóm đích được chọn lọc và cho phép             |
                                  | Default: TẮT ở MVP (P1 feature)                                 |
                                  | Review: Xác nhận số lượng đích + Rate limit + Preview từng nhóm |
                                  +-----------------------------------------------------------------+
```

### 3.1 Bảng so sánh ma trận 4 chế độ

| Thuộc tính | 1. `MANUAL_CONVERT` | 2. `IN_GROUP_REPLY` (Auto Reply) | 3. `CROSS_GROUP_REPUBLISH` | 4. `MANUAL_BROADCAST` (Broadcast) |
|---|---|---|---|---|
| **Mục đích** | Dán link Shopee bất kỳ để làm sạch, trích xuất ID và tạo link affiliate nhanh | Phản hồi tự động cho thành viên trong nhóm khi họ hỏi link sản phẩm | Thu thập deal từ nhóm nguồn uy tín và đăng lại sang kênh/nhóm của mình | Bắn tin thông báo, chiến dịch deal sale hàng loạt tới nhiều nhóm quản lý |
| **Tác nhân kích hoạt (Trigger)** | Người dùng paste văn bản/URL vào UI màn hình `/converter` | Tin nhắn có chứa link Shopee từ thành viên trong nhóm được ủy quyền | Tin nhắn hợp lệ từ nhóm nguồn (`SOURCE`) nằm trong allowlist | Admin trực tiếp bấm nút gửi/lên lịch phát tin tại `/broadcast` |
| **Nguồn tin (Source)** | Clipboard / Input Form | Một nhóm đích được ủy quyền tiếp nhận tin hỏi đáp | Nhóm nguồn có quyền khai thác tin (Source Group) | Soạn thảo thủ công từ Admin |
| **Đích xuất bản (Destination)** | Hiển thị màn hình, Copy Clipboard, hoặc đẩy vào Queue nháp | **Chính nhóm nơi tin nhắn gửi đến** (In-group) | **Một hoặc nhiều nhóm đích riêng biệt** (Destination Groups) | **Danh sách nhóm đích được chọn lọc** (Explicit selection) |
| **Trạng thái mặc định (Default)** | BẬT (ON) trong giao diện | **TẮT (OFF)** cho mọi nhóm mới tạo | **TẮT (OFF)** cho mọi route mới tạo | **TẮT (OFF)** ở MVP (Triển khai ở P1) |
| **Cơ chế duyệt (Approval)** | Không áp dụng (chưa gửi ra chat) | Cấu hình theo Rule, giới hạn tần suất, chặn vòng lặp bot | **Bắt buộc duyệt thủ công (`approval_required=true`)** | Bắt buộc xác nhận trước khi phát (Confirm modal) |
| **Chống lặp tin (Loop Prevention)** | Không áp dụng | Bỏ qua tin nhắn từ chính bot (`sender_is_self`), giới hạn 1 phản hồi/tin | Chặn chu trình nguồn $\leftrightarrow$ đích ($A \to B \to A$), dedupe 24h | Quản lý tiến độ từng nhóm, cho phép dừng các job chưa chạy |

---

## 4. PHÂN KỲ PHẠM VI TÍNH NĂNG (P0 / P1 / P2 / P3)

Phạm vi sản phẩm được phân cấp nghiêm ngặt theo 4 giai đoạn ưu tiên:

```
[ P0: MVP NỀN TẢNG ] ─────────────────┐
  - Desktop Shell (Tauri v2 + b0)      │
  - Local DB (SQLite + sqlx)          │
  - Onboarding 6 bước                  │
  - Mock Connector & Channels          │
  - Quản lý nhóm & Allowlist           │
  - Shopee Parser & Canonicalizer      │
  - Draft an_redir Converter           │
  - Route Engine & Review Queue        │
  - Global Kill Switch (Pause All)     │
  - Bộ kiểm thử tự động (Unit/E2E)     ▼
                                     [ P1: GATED EXPANSION ] ──────────────┐
                                       - Zalo Personal Connector (gated)    │
                                       - UI Broadcast thủ công              │
                                       - Message Content Rewriter           │
                                       - Scheduler cơ bản (hẹn giờ gửi)     │
                                       - Shopee Open API (khi có secret)    ▼
                                                                          [ P2: DATA & EXPAND ] ───────┐
                                                                            - Telegram Bot API Adapter  │
                                                                            - Zalo OA GMF Adapter       │
                                                                            - Nhập báo cáo Shopee Excel │
                                                                            - Đối soát Sub ID thực tế   │
                                                                            - Domain hosting deal web   ▼
                                                                                                      [ P3: FUTURE ]
                                                                                                        - TikTok / Lazada / BHX
                                                                                                        - Multi-account / CRM
                                                                                                        - Phân chia hoa hồng CTV
```

### 4.1 Chi tiết tính năng P0 (Bắt buộc cho MVP)
1. **Desktop Shell & Foundation:** Ứng dụng Tauri v2 chạy trên hệ điều hành mục tiêu (Windows x64 / macOS), giao diện chuẩn theo shadcn b0 preset. Hỗ trợ System Tray, thu nhỏ khi đóng, Single Instance lock.
2. **Local Database & Security:** Khởi tạo SQLite migration tự động; lưu trữ an toàn cấu hình và tài khoản; mã hóa secrets cục bộ; che giấu (redact) thông tin nhạy cảm trong log; kiểm soát dừng khẩn cấp toàn cục (`Pause All`).
3. **Onboarding Stepper (6 bước):** Hướng dẫn tuần tự: (1) Local DB $\to$ (2) Hồ sơ Affiliate $\to$ (3) Kết nối Channel $\to$ (4) Chọn nhóm cho phép $\to$ (5) Thiết lập Route $\to$ (6) Chạy thử nghiệm (Dry run).
4. **Channel Connectors (Mock First):** Triển khai giao diện chuẩn kết nối channel qua Node sidecar; adapter Mock hỗ trợ đầy đủ kiểm thử mô phỏng toàn bộ luồng mà không cần tài khoản thật.
5. **Quản lý nhóm & Quyền hạn (Groups & Permissions):** Đồng bộ danh sách nhóm; phân định rõ vai trò `SOURCE` (nhóm nguồn) và `DESTINATION` (nhóm đích); cơ chế cấp quyền thủ công (explicit opt-in); chặn hoàn toàn các nhóm chưa được cấp phép.
6. **Bộ phân giải & Chuẩn hóa Shopee (Shopee Core Engine):**
   - Phân tích cú pháp URL chuẩn xác (link dài, link chứa slug, link mã hóa, link rút gọn `s.shopee.vn`, `shp.ee`).
   - Trích xuất định danh cốt lõi `shop_id` và `item_id`.
   - Lưu trữ biến thể sản phẩm `display_model_id` và đưa ra cảnh báo biến thể có thể mất khi redirect.
   - Cơ chế bảo vệ SSRF khi resolve shortlink (chặn dải IP nội bộ, chặn localhost, giới hạn số lần redirect).
7. **Affiliate Link Generator (`DRAFT_AN_REDIR`):**
   - Tạo đường dẫn affiliate chuyển hướng dạng draft thông qua tham số `origin_link`, `affiliate_id`, và `sub_id`.
   - Gắn nhãn trạng thái kỹ thuật bắt buộc: `attribution = UNVERIFIED_ATTRIBUTION`.
8. **Routing Engine & Durable Queue:**
   - Cấu hình route theo nguồn $\to$ đích; kiểm tra vòng lặp ($A \to B \to A$); bộ lọc từ khóa/giá/ngành hàng.
   - Hàng đợi bền vững (Durable Inbox & Outbox) với máy trạng thái công việc chi tiết; hỗ trợ phục hồi sau sự cố crash ứng dụng.
9. **Review Queue UI (`/queue`):** Giao diện duyệt tin trực quan; hiển thị link gốc, link chuẩn hóa, link affiliate, nội dung bài viết và cảnh báo; cho phép chỉnh sửa nội dung trước khi bấm duyệt gửi.
10. **Lịch sử & Báo cáo nội bộ (`/history`, `/dashboard`):** Thống kê số lượng tin nhận, link xử lý, deal duyệt, tin gửi thành công và lỗi cục bộ.

### 4.2 Chi tiết tính năng P1 (Điều kiện kiểm soát - Gated Features)
1. **Zalo Personal Connector (`zca-js`):** Chỉ kích hoạt sau khi vượt qua cổng kiểm thử nghiệm thu `P07-T05` và người dùng xác nhận rủi ro tài khoản; chỉ dùng 1 tài khoản test; giao diện đăng nhập quét mã QR cục bộ an toàn.
2. **Broadcast UI (`/broadcast`):** Giao diện gửi tin hàng loạt thủ công tới danh sách nhóm đích được chọn; bắt buộc hiển thị modal xác nhận số lượng nhóm; giới hạn tốc độ gửi (rate limiting); cho phép hủy các lượt gửi đang chờ.
3. **Trình viết lại nội dung (Message Content Rewriter):** Cho phép người dùng chỉnh sửa mẫu câu, định dạng lại lời dẫn tin nhắn, thay thế từ khóa deal.
4. **Hẹn giờ gửi tin (Basic Scheduler):** Lên lịch phát tin vào các khung giờ vàng mua sắm được cài đặt trước.
5. **Shopee Open API Converter:** Tích hợp API chính thức của Shopee khi người dùng cung cấp được `App ID` và `App Secret` hợp lệ từ Shopee Affiliate Console.

### 4.3 Chi tiết tính năng P2 (Mở rộng nền tảng & Dữ liệu)
1. **Telegram Bot API Adapter:** Kết nối gửi/nhận tin nhắn qua Bot API chính thức của Telegram (thuộc kế hoạch P2, tuân thủ tài liệu đặc tả và rate limit của Telegram Bot API).
2. **Zalo OA Group Message Function (GMF):** Thử nghiệm kết nối qua tài khoản Zalo Official Account chính thức dành cho nhóm doanh nghiệp theo tài liệu của Zalo Platform.
3. **Nhập báo cáo đối soát Shopee (Report Importer):** Tính năng nhập tệp CSV/Excel xuất từ Shopee Affiliate Platform để đối soát đơn hàng, số click thực tế và hoa hồng thực tế; gán nguồn dữ liệu rõ ràng (`Imported Shopee Report`).
4. **Phân tích hiệu quả theo Sub ID (`/analytics/sub-ids`):** Báo cáo đối soát doanh thu và đơn hàng gắn với từng mã chiến dịch/nhóm cụ thể.
5. **Domain Hosting Deal Web (Tùy chọn):** Trang web tĩnh hiển thị tổng hợp deal rút gọn sử dụng hạ tầng web bên ngoài (nếu có backend riêng).

### 4.4 Chi tiết tính năng P3 (Kế hoạch tương lai ngoài phạm vi MVP)
1. **Kết nối các sàn khác:** TikTok Shop, Lazada, Bách Hóa Xanh (khi có nhu cầu và tài liệu API khả thi).
2. **Hệ thống Quản lý Khách hàng & Cộng tác viên (CRM & Multi-account):** Hỗ trợ nhiều tài khoản mạng xã hội đồng thời, phân chia tỷ lệ hoa hồng cho cộng tác viên.

---

## 5. MỤC TIÊU NGOÀI PHẠM VI (NON-GOALS)

Các mục sau đây nằm **HOÀN TOÀN NGOÀI PHẠM VI** của dự án Bòn Bon Automation, không được phép nghiên cứu hoặc triển khai:

1. **KHÔNG sao chép mã nguồn, giao diện pixel-by-pixel hoặc tài nguyên của Affinex:** Sản phẩm chỉ tham khảo danh mục tính năng tổng thể (menu/overview) từ dữ liệu công khai/khảo sát để xây dựng giải pháp mới phù hợp với mô hình desktop local-first.
2. **KHÔNG vượt mặt (bypass) cơ chế bảo vệ của Zalo hay Shopee:** Không lập trình các kỹ thuật lách CAPTCHA, chống anti-bot ngầm, lách hạn chế tài khoản hoặc các kỹ thuật đảo ngược giao thức gây hại cho hệ thống.
3. **KHÔNG cam kết tỷ lệ chuyển đổi hoặc hoa hồng tiếp thị:** Ứng dụng là công cụ hỗ trợ thao tác kỹ thuật, không có thuật toán hay cam kết đảm bảo tạo ra doanh thu hay đơn hàng cho người dùng.
4. **KHÔNG quét tin nhắn lén lút trong các nhóm riêng tư:** Tuyệt đối không xây dựng chế độ "nghe lén tất cả nhóm tài khoản đang tham gia". Ingestion chỉ hoạt động trên các nhóm đã được admin bật quyền rõ ràng.
5. **KHÔNG xây dựng dịch vụ rút gọn link công khai phụ thuộc máy tính cá nhân:** Không biến máy tính desktop của người dùng thành server chuyển hướng link công khai cho hàng triệu người dùng Internet.
6. **KHÔNG tạo click ảo, đơn hàng ảo hoặc traffic gian lận:** Mọi hoạt động phải tuân thủ điều khoản dịch vụ của Shopee Affiliate Program; không hỗ trợ bất kỳ hành vi spam hay gian lận traffic nào.
7. **KHÔNG xây dựng cổng thanh toán trực tuyến hoặc quản lý gói dịch vụ SaaS:** Không có các màn hình checkout, thẻ tín dụng, nạp tiền hay gói thuê bao (như mục Billing của Affinex).

---

## 6. NGUYÊN TẮC AN TOÀN, PHÁP LÝ VÀ QUẢN TRỊ RỦI RO

### 6.1 Nguyên tắc bất biến: CLICK KHÔNG ĐỒNG NGHĨA VỚI HOA HỒNG (`CLICK != COMMISSION`)
- **Bản chất kỹ thuật của liên kết `an_redir`:**
  * Phương thức dựng link `an_redir` (`https://s.shopee.vn/an_redir?...`) là định dạng dự thảo kỹ thuật (draft), chưa có văn bản xác nhận chính thức từ Shopee Việt Nam.
  * Theo nguyên tắc kiến trúc đã quy định, một lượt bấm (click) vào link chuyển hướng tiếp thị **không đồng nghĩa** với việc phát sinh đơn hàng hay ghi nhận hoa hồng (commission).
  * Cơ chế ghi nhận hoa hồng và đối soát chuyển đổi phụ thuộc hoàn toàn vào hệ thống máy chủ và báo cáo chính thức của Shopee (chỉ được nhập ở P2 hoặc qua API chính thức). Mọi chi tiết về thời gian lưu cookie hay quy tắc ghi nhận đều mang tính phụ thuộc nguồn và chưa xác minh khi không có báo cáo chính thức.
- **Trạng thái ghi nhận trong hệ thống:**
  * Mọi link affiliate sinh ra trong Bòn Bon Automation bắt buộc phải hiển thị trạng thái `attribution = UNVERIFIED_ATTRIBUTION` trong toàn bộ giao diện cho đến khi có dữ liệu đối soát thực tế từ báo cáo chính thức của Shopee.
  * Trên Dashboard và các màn hình thống kê: Các con số thống kê chỉ phản ánh **sự kiện ứng dụng nội bộ** (Số tin nhận được, Số link đã bóc tách, Số deal đã duyệt, Số tin đã gửi qua connector). **TUYỆT ĐỐI KHÔNG** tự sinh ra hoặc hiển thị các con số giả định về lượt click hay hoa hồng ước tính mà không có nguồn dữ liệu đối soát hợp lệ.

### 6.2 Cảnh báo rủi ro về Zalo Personal Connector (`zca-js`)
- **Tính chất phi chính thức (Unofficial):**
  * Zalo không cung cấp API chính thức mở cho các tài khoản cá nhân thông thường kết nối và gửi tin tự động theo kịch bản tùy biến vào nhóm.
  * Thư viện `zca-js` là giải pháp cộng đồng mô phỏng giao thức kết nối web client/mobile client.
- **Rủi ro tiềm ẩn (Risk-bearing):**
  * Nguy cơ tài khoản bị nền tảng phát hiện hoạt động tự động hóa và áp dụng các biện pháp kiểm soát/hạn chế tài khoản hoặc thu hồi phiên đăng nhập.
  * Nguy cơ phiên đăng nhập bị hết hạn hoặc bị thu hồi khi có thay đổi trạng thái từ nền tảng.
- **Quy tắc an toàn bắt buộc khi vận hành:**
  1. Chỉ sử dụng **1 tài khoản Zalo thử nghiệm (test account)** riêng biệt để vận hành trong môi trường sandbox; nghiêm cấm khuyến nghị người dùng dùng tài khoản chính/công việc.
  2. Chỉ gửi tin vào các nhóm do chính người dùng tạo lập để thử nghiệm hoặc các nhóm có sự đồng ý bằng văn bản của ban quản trị nhóm.
  3. Cài đặt giới hạn tốc độ gửi nghiêm ngặt (rate limits, random delay) để tránh hành vi bất thường.
  4. Tính năng Zalo Personal Connector phải được đặt sau Feature Flag `EXPERIMENTAL_ZALO_PERSONAL`, mặc định TẮT và chỉ được kích hoạt sau khi vượt qua bài kiểm tra an toàn `P07-T05`.

---

## 7. MA TRẬN ĐỐI SOÁT BẰNG CHỨNG AFFINEX (EVIDENCE MAPPING)

Tất cả các tính năng và màn hình trong Bòn Bon Automation được phân loại nguồn gốc bằng chứng minh bạch theo quy chuẩn của `AFFINEX_AUDIT.md`:

| Nhãn bằng chứng | Định nghĩa | Quy tắc triển khai trong Bòn Bon |
|---|---|---|
| **`O` (Observed)** | Tính năng được quan sát trực tiếp trên tab đăng nhập thực tế `/overview` của Affinex | Tái hiện tư duy UX tốt (checklist onboarding, KPI rõ ràng, điều hướng nhanh), nhưng nâng cấp trạng thái chẩn đoán kỹ thuật (`Configured / Connected / Listening / Processing / Publishing`). |
| **`P` (Published)** | Tính năng được nhà phát triển công bố trên trang web tiếp thị công khai của họ | Được xem là khả năng nghiệp vụ tham khảo; Bòn Bon thiết kế lại giải pháp kỹ thuật theo chuẩn local-first. |
| **`U` (Unverified / Unknown)** | Tính năng chỉ xuất hiện nhãn trên menu điều hướng, KHÔNG quan sát được nội dung form/table/modal bên trong | **Không suy đoán bừa bãi** hình dạng form hay logic nội bộ; Bòn Bon tự thiết kế giao diện từ đầu dựa trên nhu cầu thực tế của người dùng desktop. |
| **`D` (Designed)** | Giải pháp đề xuất xây mới cho Bòn Bon | Thiết kế đề xuất tuân thủ spec kiến trúc và preset `b0`; trạng thái hiện tại là đặc tả thiết kế, mã nguồn chưa triển khai/chưa kiểm chứng (implementation not yet verified). |

---

## 8. TIÊU CHÍ NGHIỆM THU TÀI LIỆU (PRD ACCEPTANCE CRITERIA)

Tài liệu PRD này hoàn thành đầy đủ các tiêu chuẩn nghiệm thu sau của nhiệm vụ `P00-T01`:
- [x] **AC 1:** Phân biệt rõ ràng 3 chế độ gửi tin tự động (`Auto Reply / IN_GROUP_REPLY`, `Cross-group Republish / CROSS_GROUP_REPUBLISH`, `Broadcast / MANUAL_BROADCAST`) và chế độ chuyển đổi thủ công (`MANUAL_CONVERT`).
- [x] **AC 2:** Liệt kê đầy đủ phạm vi theo từng giai đoạn P0, P1, P2, P3 và danh mục mục tiêu ngoài phạm vi (Non-goals).
- [x] **AC 3:** Nêu rõ nguyên tắc kỹ thuật cốt lõi `Click != Commission` và cảnh báo rủi ro về kết nối Zalo cá nhân phi chính thức (`Unofficial & Risk-bearing`).
- [x] **AC 4:** Đóng băng phạm vi MVP cục bộ: 1 tài khoản Zalo test, Shopee trước, review-by-default, tự đăng chỉ nhóm được cấp phép.
