# Affinex UI/UX Audit → Bòn Bon Automation (Tauri v2)

**Ngày khảo sát:** 16/11/2026  
**Mục tiêu:** kiểm kê Affinex và viết đặc tả UI/UX có thể giao cho nhóm lập trình ứng dụng Tauri local-first.  
**Quan trọng:** Đây **không phải** bản sao từng pixel và **không phải** xác nhận đã truy cập tất cả trang đã đăng nhập.

## 0. Phương pháp, mức bằng chứng và phạm vi

- **O — Observed:** đọc trực tiếp nội dung của tab đăng nhập Affinex `/overview` từ trình duyệt kết nối; menu và văn bản trang được quan sát. Không có ảnh/snapshot giao diện chi tiết từ các route khác.
- **P — Published:** website công khai `/`, `/how-it-works`, `/dieu-khoan`, `/chinh-sach-bao-mat` có mô tả khả năng sản phẩm.
- **D — Designed:** đề xuất bố cục, interaction và thông số cho Bòn Bon, **không được diễn đạt là UI thực tế của Affinex**.
- **U — Unverified:** menu có đường dẫn nhưng không xem được form, modal, table, tooltip hay states cụ thể trong trang đó.

**Khả năng truy cập:** tab `/overview` đã được đọc qua tiện ích Browser. Các route yêu cầu xác thực khác không mở được qua web công khai. Không đọc mã nguồn riêng, không dùng cookie/token để vượt đăng nhập, không dò quét endpoint nội bộ.

**Nguồn:**
- https://affinex.vn/
- https://affinex.vn/how-it-works
- https://affinex.vn/dieu-khoan
- https://affinex.vn/chinh-sach-bao-mat
- https://v2.tauri.app/develop/sidecar/
- https://v2.tauri.app/learn/sidecar-nodejs/
- https://v2.tauri.app/plugin/sql/
- https://docs.zaloplatforms.com/docs/OA/nhom-chat-gmf/tin-nhan/text_message

## 1. Information architecture được xác nhận từ menu Affinex

**18 mục màn hình/tác vụ chính, bao gồm Overview; 6 nhóm menu.** Danh sách route được quan sát trực tiếp, còn nội dung bên trong route (trừ Overview) chưa được xác nhận.

| Nhóm | Label | Route | Cấp bằng chứng | Ưu tiên Bòn Bon |
|---|---|---|---|---|
| Dashboard | Tổng quan | `/overview` | O: nội dung trang | P0 |
| Dashboard | Doanh thu | `/doanh-thu` | O: menu; U: nội dung | P2 |
| Dashboard | Lịch sử chuyển đổi | `/report` | O: menu; U: nội dung | P0 |
| Vận hành | Bot & Nhóm | `/bots` | O: menu; P: mô tả | P0 |
| Vận hành | IP riêng | `/ip-rieng` | O: menu; U: nội dung | Không MVP |
| Kết nối sàn | Kết nối Shopee | `/connect-shopee` | O: menu; P: mô tả | P0 |
| Kết nối sàn | Kết nối TikTok | `/connect-tiktok` | O: menu; U: nội dung | P3 |
| Kết nối sàn | Kết nối Lazada | `/connect-lazada` | O: menu; U: nội dung | P3 |
| Kết nối sàn | Kết nối Bách Hóa Xanh | `/connect-bhx` | O: menu; U: nội dung | P3 |
| Kết nối sàn | Tra mã sub | `/tra-ma-sub` | O: menu; U: nội dung | P2 |
| Đơn & Hoa hồng | Đơn hàng | `/orders` | O: menu; U: nội dung | P2 |
| Đơn & Hoa hồng | Đối soát hoa hồng | `/commission` | O: menu; U: nội dung | P2 |
| Đơn & Hoa hồng | Khách hàng | `/khach-hang` | O: menu; U: nội dung | P3 |
| Đơn & Hoa hồng | Yêu cầu của khách | `/yeu-cau` | O: menu; U: nội dung | P3 |
| Mở rộng | Đổi link trong tin | `/convert-message` | O: menu; U: nội dung | P1 |
| Mở rộng | Tên miền / URL | `/domain` | O: menu; P: tên miền phụ | P2 |
| Mở rộng | Gửi hàng loạt | `/broadcast` | O: menu; P: tính năng | P1 |
| Tài khoản | Thông tin gói | `/billing` | O: menu và trạng thái Overview | Không cần bản cá nhân |

Các nhãn trong menu như `Nâng cao`, `Trả phí` là trạng thái gói hiển thị; không đồng nghĩa trang đã được xem bên trong.

## 2. Khảo sát thực tế trang Overview (O)

### 2.1 App shell được quan sát

- Sidebar trái, nhóm menu theo danh mục; có nút thu gọn sidebar.
- Header/các điều khiển có nút đổi chủ đề nền sáng/tối.
- Menu tài khoản đặt trong vùng điều hướng.
- Nội dung trung tâm có tiêu đề `Tổng quan` và mô tả theo dõi thiết lập/hoạt động bot.

### 2.2 Các section được quan sát

1. **Setup progress 4/4** với bốn bước: đặt tên miền truy cập; kết nối bot; chọn nhóm tự động; kết nối Shopee. Mỗi bước có trạng thái hoàn thành.
2. **Các thống kê nhanh:** bot đang chạy; nhóm tự động; lượt chuyển đổi 30 ngày; hoa hồng ước tính tháng này.
3. **Thông tin gói:** nhãn dùng thử; lượt sử dụng / hạn mức; số bot; số nhóm tự động; hành động gia hạn và quản lý gói.
4. **Lối tắt:** Bot & Nhóm; Lịch sử chuyển đổi; Thông tin gói.
5. **Hỗ trợ:** liên kết chat hỗ trợ.

### 2.3 Nhận xét UX dựa trên cấu trúc nội dung

- **Điểm tốt:** onboarding thành checklist, liên kết trực tiếp từ KPI đến module quản lý, thông tin usage dễ quan sát.
- **Điểm còn thiếu trong phần nội dung thấy được:** không có diễn giải chẩn đoán vì sao bot đã cấu hình 4/4 nhưng chưa xử lý tin; chưa thấy last heartbeat/last message, log lỗi gần nhất hoặc test action.
- **Đề xuất cho Bòn Bon:** thay `setup complete` bằng trạng thái riêng biệt `Configured / Connected / Listening / Processing / Publishing` và hiển thị test sự kiện cuối cùng. Đây là **cải tiến đề xuất**, không phải khẳng định Affinex không có ở màn khác.

## 3. Thông tin Affinex công bố, không đồng nghĩa quan sát UI (P)

- Bật bot Zalo/Telegram trong nhóm mua sắm.
- Nhận link Shopee đầy đủ hoặc rút gọn, đổi sang affiliate, trả về nhóm.
- Có tùy chỉnh lời phản hồi bot và tên miền phụ/trang săn deal riêng.
- Có tính năng gửi link/tin cho nhiều nhóm đã chọn.
- Có báo cáo chuyển link, lượt nhấp và hoa hồng ước tính; các phân hệ đồng bộ đơn/đối soát ở cấp dịch vụ cao hơn.
- Có quyền chia sẻ hoa hồng do chủ cộng đồng thỏa thuận, nhưng Affinex không phải bên thanh toán và không bảo đảm thu nhập.
- Website công khai ghi Shopee là trọng tâm, TikTok Shop và Lazada có trạng thái đang triển khai/sắp có theo thông tin giới thiệu; đánh giá hỗ trợ thực tế cần xem tài khoản/gói cụ thể.

## 4. Bòn Bon — sitemap UI/UX đề xuất (D)

**Sidebar:**

- Tổng quan (`/dashboard`)
- Kết nối (`/connections`)
- Nhóm (`/groups`)
- Tuyến tự động (`/routes`)
- Chuyển link (`/converter`)
- Hàng chờ (`/queue`)
- Gửi bài (`/broadcast`)
- Lịch sử (`/history`)
- Báo cáo (`/analytics`)
- Cài đặt (`/settings`)

**Nguyên tắc:** Tách `bot trả link trong cùng nhóm` khỏi `nguồn A → nhóm đích B`; không coi việc xem được nhóm là có quyền lấy lại nội dung; mặc định duyệt trước khi đăng.

### 4.1 Tổng quan `/dashboard` — P0

**Mục tiêu:** phát hiện ngay lỗi hoạt động thay vì chỉ thấy “4/4”.

- Toolbar: tiêu đề, `Tạm dừng tất cả`, `Thử xử lý một link`, trạng thái máy đang chạy.
- Row KPI: Bot connection, Nhóm nguồn đang theo dõi, Nhóm đích, Tin nhận hôm nay, Link chuyển thành công, Đã đăng, Lỗi.
- Setup checklist: Khởi tạo app → kết nối nguồn hợp lệ → cấu hình Shopee → nhóm đích → test end-to-end.
- Last activity: 10 sự kiện gần nhất, `view details`, `retry`, `copy error`.
- Runtime health: last heartbeat, last incoming event, last successful send.
- Empty state: chỉ dẫn setup khi chưa có tài khoản; error state: bot ngắt kết nối; loading/skeleton state.

### 4.2 Kết nối `/connections` — P0

**Mục tiêu:** xem/điều khiển connector và cảnh báo rủi ro.

- Card từng connector: loại, trạng thái, tài khoản, thời điểm nhận tin gần nhất.
- Actions: Connect (nếu có phương thức phù hợp), Test connection, Reconnect, Disconnect, Remove.
- QR dialog: countdown/expired/scan confirmed/missing permission; không hiển thị hoặc lưu token trong frontend.
- Warning riêng cho connector Zalo cá nhân không chính thức: nguy cơ mất phiên hoặc bị hạn chế tài khoản.
- Adapter state machine: `DISCONNECTED → CONNECTING → CONNECTED → DEGRADED → RECONNECTING → DISCONNECTED`.
- Đối với OA GMF: màn cấp quyền chính thức và hướng dẫn điều kiện API.

### 4.3 Nhóm `/groups` — P0

- Search, platform filter, source/destination/all, connected account selector.
- Table: tên nhóm, loại, ID nội bộ, tài khoản, số sự kiện gần đây, permission status, actions.
- Row actions: Mark source, Mark destination, View details, Test destination.
- Group detail drawer: source permission, consent/usage policy, routing, last activity.
- Không tự chọn mọi nhóm chỉ vì tài khoản tham gia.

### 4.4 Tuyến tự động `/routes` — P0

- Rule list: Source group → Destination group(s), trạng thái, matching rule, mode, last run.
- Rule editor gồm: source, destinations, lọc Shopee, deduplicate window, retry, frequency cap, require approval.
- `Test with sample message` và preview trước khi Save.
- Guardrails: không cho source = destination trong mode republish nếu gây vòng lặp; loại bỏ tin từ chính bot; chỉ chạy với nguồn và đích được phép; hiển thị cảnh báo khi nội dung không có quyền đăng lại.

### 4.5 Shopee Converter `/converter` — P0

- Input textarea: dán một hoặc nhiều URL.
- Source URL details: host, redirect chain, Shop ID, Item ID, selected variant (nếu đọc được).
- Affiliate profile selector: ID, sub-ID, converter mode.
- Output: clean URL, proposed affiliate URL, quick copy, `Open product`, `Test redirect`, `Save to queue`.
- Validation panel: nguồn link được phép, sản phẩm đích, giữ variant, API/tracking verification status.
- **Important:** dựng URL `an_redir` không chứng minh hoa hồng. Hiển thị `Redirect tested`, `Click attribution unverified`, `Payout unverified` tách biệt.

### 4.6 Hàng chờ `/queue` — P0

- Tabs: New, Needs review, Approved, Scheduled, Published, Failed, Skipped.
- Two-panel layout: list deal bên trái, preview nội dung bên phải.
- Editable caption, URL, danh sách đích, thời gian gửi; lịch sử nguồn.
- Actions: Approve, Edit, Skip, Send test, Publish, Retry.
- Prevent duplicate job + thông báo rõ lỗi; mỗi job có trạng thái có thể kiểm tra lại.

### 4.7 Gửi bài `/broadcast` — P1

- Composer text, link, preview; nhóm được phép chọn bằng multi-select.
- Recipient summary, send now/schedule, rate control, review confirmation.
- Progress theo nhóm: queued, sending, sent, failed, retrying; cancel chưa gửi.
- Không hỗ trợ gửi tin hàng loạt không được đồng ý nhận.

### 4.8 Lịch sử `/history` — P0

- Filters: date, source, destination, result, platform, sub-ID.
- Table: time, source message, product ID, original URL, converted URL, destination, status, error.
- Details drawer: full timeline Received → Parsed → Converted → Approved → Sent; redacted raw error, retry reason.
- Export CSV không kèm session/cookie.

### 4.9 Báo cáo `/analytics` — P2

- Tách dữ liệu **do app ghi nhận** (`conversion attempts`, `sent`, `failed`) khỏi **dữ liệu do Shopee cung cấp** (`clicks`, `orders`, `commission`) nếu có kết nối hợp lệ.
- Biểu đồ theo ngày, phân tích theo route, sub-ID, tỉ lệ job thành công.
- Không hiển thị số hoa hồng ước tính giả nếu không có nguồn dữ liệu.

### 4.10 Cài đặt `/settings` — P0

- Affiliate ID/sub-ID, connector & endpoint config, dedupe, rate limit, notification, data retention, backup/export.
- Secrets cất ở secure store, không in ra console/log; nút Disconnect + Delete connection data.
- Theme: Light/Dark/System; local startup preference; auto-update channel sau khi xác minh trust chain.

## 5. Design system đề xuất cho desktop (D)

- App shell: sidebar rộng 232px (expanded), 64px (collapsed); topbar 56px; content max 1440px.
- Spacing scale: 4/8/12/16/24/32px; rounded: 8/12/16px; typography Inter/Arial fallback.
- Màu: nền gần trắng `#F8FAFC`, text `#0F172A`, muted `#64748B`, border `#E2E8F0`, primary `#D97706` (điểm nhấn Bòn Bon); trạng thái semantic success/warning/error.
- Không sử dụng quá nhiều badge màu; dùng chữ và icon trung tính cho trạng thái thông thường.
- Components: AppShell, SidebarItem, PageHeader, StatusPill, KPI, SetupChecklist, DataTable, FilterBar, EmptyState, ErrorBanner, ConnectionCard, QRDialog, GroupPicker, RouteBuilder, DealPreview, ActivityTimeline, ConfirmDialog, Toast.
- Accessibility: focus visible, toàn bộ chức năng dùng keyboard được, không chỉ dựa vào màu, tooltip cho action icon, hỗ trợ text zoom 125–150%.
- Table: sticky header, phân trang hoặc virtualization, search debounced; actions luôn có phản hồi trạng thái.
- Desktop 1280–1600px: thích hợp layout 2 pane; 900–1279px: sidebar thu gọn; dưới 900px: tối ưu tối thiểu thay vì coi app là mobile native.

## 6. Flow và acceptance tests (D)

### F1 Onboarding
1. Mở app lần đầu; chọn local database.
2. Tạo Affiliate Profile; test URL parser bằng fixture.
3. Kết nối nguồn thử hợp lệ hoặc Mock Connector.
4. Chỉ định nhóm được phép, thiết lập route, chọn manual approval.
5. `Send test` → xem Timeline cho từng bước và kết quả.

**Pass:** cấu hình tồn tại sau restart; test không phát hành ra kênh thật ngoài ý muốn.

### F2 Auto reply (in-group)
Nhận link trong nhóm của bạn → parse → convert → validate → (duyệt nếu bật) → trả nội dung có disclosure → log.

**Pass:** bỏ qua tin do bot gửi, không tự trả lời lặp lại, mỗi sự kiện xử lý một lần.

### F3 Cross-group (được phép)
Nhận tin nguồn A có quyền sử dụng → trích sản phẩm → dựng caption mới → kiểm tra biến thể/tracking → review → đăng nhóm B → log.

**Pass:** nguồn A và nhóm B phải được đăng ký quyền rõ ràng; không copy nội dung có bản quyền từ bên thứ ba; dedupe và rate cap hoạt động.

### F4 Affiliate test
Input URL dài chứa query variant → parse IDs → so sánh URL clean với URL gốc → kiểm tra mở đúng sản phẩm → lưu trạng thái `tracking unverified` cho tới khi có dữ liệu Shopee.

**Pass:** app không tuyên bố `commission tracked` chỉ vì HTTP 200/302 hoặc query `utm_source`.

### F5 Fault handling
Ngắt kết nối, DNS failure, timeout, captcha/login required, expired QR, publish error, app reboot.

**Pass:** không làm mất job, không phát hành lặp lại sau retry, log có thời điểm và nguyên nhân.

## 7. Mapping kiến trúc và dữ liệu (D)

- **Tauri v2 + React/TypeScript:** UI + app shell.
- **Rust commands:** state & job orchestration, SQLite migrations, validation, secret management.
- **Node sidecar:** channel connector interface, tùy chọn/khả năng tương thích cho nền tảng chat; đóng gói binary theo tài liệu Tauri.
- **Adapter interface:** `connect`, `disconnect`, `listGroups`, `subscribeMessages`, `sendMessage`, `healthCheck`; có `MockAdapter` để test hoàn toàn offline.
- **Affiliate interface:** `parse`, `canonicalize`, `convert`, `validateRedirect`, `verifyAttributionStatus`.
- **SQLite:** accounts, groups, consents, affiliate_profiles, routes, source_messages, deals, publish_jobs, events, settings.
- **Idempotency:** `source_account + source_group + source_message_id` unique; `publish_job` unique per destination + deal + route + dispatch window.
- **Queue:** durable status `RECEIVED`, `PARSED`, `PENDING_REVIEW`, `APPROVED`, `SENDING`, `SENT`, `RETRYABLE_ERROR`, `PERMANENT_ERROR`, `SKIPPED`.

## 8. Chi tiết UI/UX Affinex còn cần quan sát trực tiếp (U)

Không thể gọi đây là pixel-level audit đầy đủ cho tới khi có quyền xem các trang sau trong phiên đăng nhập:

- `/bots`: QR dialog, trạng thái session, danh sách nhóm, controls, modal lỗi.
- `/connect-shopee`: form field, kết nối/kiểm tra affiliate, các cảnh báo.
- `/report`: filter, table headers, detail, export.
- `/convert-message`: input, preview, output.
- `/broadcast`: composer, group picker, send confirmation, trạng thái hàng loạt.
- `/domain`: quy tắc slug, preview shortlink, link list.
- `/billing`: hạn mức/gói, thao tác gia hạn.
- `/doanh-thu`, `/orders`, `/commission`: bảng/biểu đồ và nguồn dữ liệu.
- `/khach-hang`, `/yeu-cau`, `/tra-ma-sub`, `/ip-rieng`, kết nối sàn khác: fields & interactions.

**Cách hoàn tất:** Mở các trang trong trình duyệt đã kết nối hoặc dùng Cloud Browser ở Work mode; lưu ảnh và flow trạng thái theo từng trang. Bản audit này chủ động không tưởng tượng các layout chưa nhìn thấy.

## 9. Thứ tự triển khai hợp lý

| Sprint | Hạng mục | Definition of Done |
|---|---|---|
| S0 | Foundation Tauri + UI shell + SQLite | App mở lại còn dữ liệu; dark/light hoạt động |
| S1 | Converter + fixtures + affiliate configuration | 20 URL tests; không redirect lồng nhau; có disclosure trạng thái tracking |
| S2 | Mock Channel + Group Manager + Rule Builder | End-to-end offline và test chống vòng lặp |
| S3 | Review Queue + Activity Timeline | Approve/Skip/Retry có audit; crash-safe jobs |
| S4 | Connector Zalo thử nghiệm trên nhóm được phép | QR/session states và gửi test qua adapter; quyết định go/no-go theo rủi ro |
| S5 | Broadcast/Reports/Backups | Stable exports, runtime health, restore |

## 10. Giới hạn chính sách và quyền riêng tư

- Affinex tự công bố các connector chat có thể dùng phương thức không chính thức và có rủi ro khóa tài khoản; tự xây không loại bỏ rủi ro.
- Zalo OA GMF có API gửi tin nhóm chính thức, có điều kiện và phạm vi quyền riêng.
- Không tự động thu thập, sao chép hoặc đăng lại nội dung từ nhóm chưa được phép sử dụng.
- Chưa xác minh link `an_redir` dựng từ Affiliate ID có đủ điều kiện hoa hồng Shopee Việt Nam; không dùng riêng HTTP status làm bằng chứng.
- Tách tính năng affiliate với nghiệp vụ thu mua để bán lại khi quy định sàn hạn chế.
- Phiên Zalo, cookie Shopee và API keys không bao giờ ghi vào log hoặc export.

---

**Kết luận:** Đã khảo sát hết **danh mục điều hướng xác nhận được (18 trang)** và quy trình công khai; **chỉ Overview được quan sát chi tiết sau đăng nhập**. Phần thiết kế Bòn Bon cho các trang còn lại là đặc tả đề xuất, không phải bản chép giao diện Affinex đã xác minh.
