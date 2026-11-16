# MÔ HÌNH ĐE DỌA AN NINH VÀ KIỂM SOÁT BẢO MẬT (THREAT MODEL & SECURITY SPECIFICATION)

**Mã tài liệu:** `SEC-THREAT-001`  
**Phiên bản:** `1.0.0`  
**Ngày:** 2026-11-16  
**Trạng thái:** `APPROVED`  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T04` — ADR kiến trúc & threat model  
**Tham chiếu kỹ thuật:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md), [`docs/GLOSSARY.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/GLOSSARY.md), [`docs/architecture/ADR-002-architecture.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md)

---

## 1. MỤC TIÊU VÀ PHƯƠNG PHÁP LUẬN ĐÁNH GIÁ (SECURITY GOALS & METHODOLOGY)

### 1.1 Mục tiêu an ninh hệ thống
**Bòn Bon Automation** là ứng dụng desktop xử lý các luồng tự động hóa tiếp thị liên kết (affiliate) trên các nền tảng chat. Kiến trúc bảo mật của ứng dụng được xây dựng nhằm bảo vệ 5 tài sản cốt lõi (**Core Assets**):
1. **Thông tin xác thực & Phiên làm việc (Credentials & Session Secrets):** Cookie Zalo cá nhân, mã phiên WebSocket, Telegram Bot Token, Shopee API Secret.
2. **Quyền riêng tư cộng đồng (Community Privacy):** Nội dung tin nhắn của các thành viên trong các nhóm chat nguồn/đích.
3. **Toàn vẹn luồng tiếp thị (Affiliate Integrity):** Đường dẫn affiliate Shopee chính xác, chống chèn mã độc, chống chiếm đoạt hoa hồng (commission hijacking).
4. **An toàn tài khoản chat (Account Standing & Anti-Ban):** Ngăn chặn việc tài khoản bị khóa do gửi tin tần suất cao, spam hàng loạt hoặc vi phạm điều khoản nền tảng.
5. **Toàn vẹn máy trạm (Host System Integrity):** Ngăn chặn việc thực thi mã từ xa, tấn công mạng nội bộ (SSRF) hoặc phá hoại hệ thống tệp cục bộ.

### 1.2 Phương pháp luận
Tài liệu áp dụng mô hình phân loại đe dọa **STRIDE** (Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege) kết hợp với phân tích cây tấn công (Attack Tree) trên từng ranh giới tin cậy (Trust Boundaries) đã xác lập trong [`ADR-002-architecture.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md).

---

## 2. PHÂN VÙNG TIN CẬY VÀ BỀ MẶT TẤN CÔNG (TRUST ZONES & ATTACK SURFACE)

Hệ thống được phân định thành 4 vùng tin cậy với mức độ đặc quyền giảm dần:

```
+-----------------------------------------------------------------------------------------+
| [Trust Zone 0: Môi trường mạng ngoại vi & Nền tảng bên ngoài]                           |
| - Shopee CDN/Redirect, Zalo Chat Servers, Telegram API                                  |
| - Mức độ tin cậy: ZERO TRUST (Không tin cậy)                                            |
+-----------------------------------------------------------------------------------------+
                                            │
                                            ▼ (Boundary B3 / B4: Internet)
+-----------------------------------------------------------------------------------------+
| [Trust Zone 1: Nội dung từ cộng đồng chat & Tin nhắn đầu vào]                           |
| - Tin nhắn của thành viên, đường link rút gọn, file đính kèm                            |
| - Mức độ tin cậy: UNTRUSTED USER INPUT                                                  |
+-----------------------------------------------------------------------------------------+
                                            │
                                            ▼ (Boundary B2: Stdin/Stdout NDJSON Pipe)
+-----------------------------------------------------------------------------------------+
| [Trust Zone 2: Vùng cô lập Adapter (Node.js Sidecar)]                                   |
| - Thư viện không chính thức (zca-js), xử lý kết nối mạng chat                           |
| - Mức độ tin cậy: RISK-BEARING / SANDBOXED (Tuyệt đối không truy cập DB)                |
+-----------------------------------------------------------------------------------------+
                                            │
                                            ▼ (Boundary B1: Typed Tauri IPC Invoke)
+-----------------------------------------------------------------------------------------+
| [Trust Zone 3: Máy trạm & Lõi ứng dụng (Rust Core + Tauri WebView)]                     |
| - SQLite Database (sqlx), Secure Vault (OS Keychain / Stronghold), Quy tắc định tuyến   |
| - Mức độ tin cậy: TRUSTED CORE (Đặc quyền cao nhất)                                     |
+-----------------------------------------------------------------------------------------+
```

---

## 3. PHÂN TÍCH 12 KỊCH BẢN ĐE DỌA CỤ THỂ VÀ BIỆN PHÁP KIỂM SOÁT (DETAILED THREAT SCENARIOS)

Theo yêu cầu kiểm thử nghiệm thu kiến trúc (`P00-T04`), tài liệu phân tích chi tiết **12 tình huống đe dọa an ninh thực tế**, xác lập đầy đủ: Phân loại STRIDE, Bề mặt tấn công, Hậu quả, Biện pháp kiểm soát kiến trúc và Bằng chứng kiểm thử.

---

### Kịch bản T-01: Tấn công SSRF thông qua giải mã đường link rút gọn Shopee (Server-Side Request Forgery)
- **Phân loại STRIDE:** Tampering / Elevation of Privilege
- **Bề mặt tấn công:** Module giải mã URL (`packages/affiliate-core/src/resolver`) chạy tại tầng Rust Core.
- **Kịch bản:** Kẻ tấn công gửi một link rút gọn (hoặc link lừa đảo) trỏ về các địa chỉ IP nội bộ nhạy cảm trên máy trạm hoặc trong mạng LAN (`http://127.0.0.1:8080/`, `http://192.168.1.1/admin`, hoặc `http://169.254.169.254/` endpoint metadata cloud). Khi hệ thống tự động gửi yêu cầu HTTP GET để tìm URL đích cuối cùng, kẻ tấn công có thể thăm dò cổng dịch vụ nội bộ, đánh cắp metadata hoặc kích hoạt các API quản trị nội bộ không có mật khẩu.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Strict Domain Allowlist:** Chỉ cho phép thực hiện HTTP Redirect tới các tên miền thuộc danh sách Shopee được phê duyệt: `shopee.vn`, `shope.ee`, `s.shopee.vn`, `vn.shp.ee`. Bất kỳ chuyển hướng nào tới tên miền khác đều bị từ chối ngay.
  2. **IP & DNS Revalidation Guard:** Phân giải DNS trên mỗi bước chuyển hướng (hop). Nghiêm cấm hoàn toàn việc kết nối tới:
     - Dải loopback: `127.0.0.0/8`, `::1`.
     - Dải mạng riêng tư (RFC 1918): `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`.
     - Dải link-local / cloud metadata: `169.254.0.0/16`.
     - Dải multicast / broadcast.
  3. **Giới hạn số bước và tài nguyên:** Tối đa không quá **3 bước chuyển hướng (hops)**; thời gian chờ tối đa **5 giây**; giới hạn kích thước gói phản hồi không quá **1MB** (`response-size cap`). Không tải nội dung body, chỉ đọc header `Location`.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:P03-T02`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:127`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md); mã lỗi `BLOCKED_PRIVATE_IP` và `MAX_HOPS_EXCEEDED` trong `check_p00_t04.py`.

---

### Kịch bản T-02: Leo thang đặc quyền từ WebView thông qua IPC tùy ý hoặc Shell Execution
- **Phân loại STRIDE:** Elevation of Privilege
- **Bề mặt tấn công:** Ranh giới B1 (Tauri IPC giữa React UI và Rust Core).
- **Kịch bản:** Kẻ tấn công khai thác lỗ hổng XSS trong giao diện React hoặc một thư viện NPM độc hại trên frontend để gọi câu lệnh shell tùy ý (`shell:allow-execute`) hoặc gửi truy vấn SQL thô để chiếm quyền điều khiển toàn bộ máy tính của người dùng.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Vô hiệu hóa hoàn toàn API Shell:** Trong cấu hình Tauri (`tauri.conf.json` / capabilities), cấm hoàn toàn quyền thực thi shell tùy ý (`shell:allow-execute args=true` bị vô hiệu hóa 100%). Lệnh khởi chạy Sidecar được hardcode và kiểm soát duy nhất bởi Rust Core.
  2. **Typed IPC & Schema Validation:** Mọi command từ UI bắt buộc phải có DTO tương ứng. Rust kiểm tra tính hợp lệ bằng thư viện `serde` và từ chối mọi trường dữ liệu lạ.
  3. **Không có API SQL từ xa:** Rust không cung cấp bất kỳ command nào cho phép truyền chuỗi SQL thô từ frontend. Mọi truy vấn cơ sở dữ liệu đều sử dụng các hàm repository dựng sẵn với truy vấn tham số hóa (parameterized queries) của `sqlx`.
  4. **Strict CSP:** Cấu hình Content Security Policy của Tauri WebView chặn toàn bộ script inline và cấm nạp script từ bên ngoài (`default-src 'self'`).
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:351`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`ADR-002-architecture.md:2.3`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md).

---

### Kịch bản T-03: Chiếm quyền Node.js Sidecar và tấn công cơ sở dữ liệu cục bộ (Lateral Movement)
- **Phân loại STRIDE:** Tampering / Information Disclosure
- **Bề mặt tấn công:** Ranh giới B2 (Node.js Sidecar chạy thư viện mạng bên ngoài).
- **Kịch bản:** Thư viện `zca-js` hoặc một package phụ thuộc (transitive dependency) trong Node.js bị cài cắm mã độc (supply chain attack) hoặc dính lỗi tràn bộ nhớ, cố gắng đọc lén dữ liệu trong cơ sở dữ liệu `bonbon.db` hoặc sửa đổi cấu hình định tuyến.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Zero Database Drivers:** Tiến trình Node.js Sidecar **hoàn toàn không được cài đặt driver cơ sở dữ liệu** (không SQLite, không Prisma, không PostgreSQL). Sidecar không có khả năng kỹ thuật để mở tệp `.db`.
  2. **Isolated Stdin/Stdout Pipe:** Sidecar chỉ giao tiếp với Rust qua ống dẫn NDJSON cục bộ điểm-nối-điểm. Rust đóng vai trò Gateway kiểm duyệt; Rust không bao giờ chấp nhận bất kỳ yêu cầu đọc ghi dữ liệu nào gửi ngược từ Sidecar.
  3. **Sandboxed Privileges:** Sidecar chạy dưới quyền người dùng thông thường, không có cổng mạng lắng nghe mở (không HTTP/TCP listen port).
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:76`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`ADR-002-architecture.md:2.2`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md).

---

### Kịch bản T-04: Đánh cắp thông tin xác thực và Rò rỉ Secrets trong Log (Credential Exfiltration)
- **Phân loại STRIDE:** Information Disclosure
- **Bề mặt tấn công:** Hệ thống tệp cục bộ, log kiểm toán (`activity_events`), crash dumps, màn hình UI.
- **Kịch bản:** Cookie đăng nhập Zalo, mã phiên WebSocket, Telegram Bot Token hoặc mã QR đăng nhập bị ghi dưới dạng bản rõ (plaintext) vào tệp log trên đĩa, xuất hiện trên giao diện người dùng, hoặc bị đẩy vào file xuất báo cáo hỗ trợ, dẫn đến việc lộ phiên đăng nhập và mất tài khoản.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Lưu trữ Secrets trong Secure Vault:** Secrets không bao giờ được lưu trong bảng SQLite dạng bản rõ. Sử dụng OS Credential Vault (Windows Credential Manager / macOS Keychain) hoặc kho khóa mã hóa Tauri Stronghold.
  2. **Redaction Pipeline bắt buộc:** Mọi dữ liệu trước khi ghi vào bảng `activity_events`, in ra stdout/stderr hoặc ghi vào file đều phải đi qua bộ lọc khử nhạy cảm (`redact_sensitive_keys`). Tự động che giấu (mask) các trường: `cookie`, `token`, `secret`, `qr`, `session_key`, `authorization` thành `[REDACTED]`.
  3. **Truyền Secret trong RAM:** Khi cần kết nối, Rust Core truyền credential trực tiếp vào bộ nhớ của Sidecar qua ống dẫn IPC; Sidecar chỉ giữ trong RAM của phiên làm việc hiện tại, tuyệt đối không tạo tệp lưu token trên ổ cứng.
  4. **Cấu hình Git:** `.gitignore` loại trừ hoàn toàn các tệp `.env`, `*.session`, `*.key`.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:539`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:148`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md).

---

### Kịch bản T-05: Tấn công phát lại và Vòng lặp tin nhắn vô tận (Message Replay & Infinite Loop)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Bộ tiếp nhận tin nhắn đầu vào (`packages/contracts`) và Dispatcher hàng đợi.
- **Kịch bản:** Tin nhắn chứa link Shopee từ nhóm $A$ được bot đăng sang nhóm $B$. Nếu bot hoặc thành viên khác tiếp tục copy tin từ nhóm $B$ gửi lại nhóm $A$, hệ thống bị rơi vào vòng xoáy gửi tin nhắn tuần hoàn ($A \to B \to A \to B$), dẫn đến việc spam hàng nghìn tin nhắn và tài khoản bị nhà mạng khóa ngay lập tức.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Compound Deduplication Key:** Bảng `source_messages` áp dụng ràng buộc duy nhất cấp cơ sở dữ liệu: `UNIQUE(account_id, group_id, external_message_id)`. Mọi tin nhắn trùng ID từ một nhóm đều bị từ chối ở tầng database.
  2. **Bỏ qua tin nhắn từ chính mình (`sender_is_self`):** Khi Sidecar nhận được sự kiện tin nhắn từ tài khoản của chính bot, cờ `sender_is_self` được đặt thành `true`. Rust Core lập tức bỏ qua tin nhắn này mà không kích hoạt bất kỳ route nào.
  3. **Content Hash Window:** Lưu mã băm nội dung `content_hash` (SHA-256 của chuỗi văn bản đã chuẩn hóa). Nếu một tin nhắn có nội dung trùng lặp xuất hiện trong vòng 60 phút, hệ thống tự động gán nhãn `DUPLICATE_DEAL` và dừng xử lý.
  4. **Anti-Loop Route Validation:** Trình quản lý tuyến nghiêm cấm tạo các cấu hình định tuyến có chu trình vòng lặp nguồn $\leftrightarrow$ đích.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:326`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:205`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md).

---

### Kịch bản T-06: Sập tiến trình trong khi gửi tin và Nguy cơ gửi lặp do mất ACK (Crash & Double-Send)
- **Phân loại STRIDE:** Reliability / Spam Integrity
- **Bề mặt tấn công:** Dispatcher hàng đợi xuất bản (`src-tauri/src/queue`).
- **Kịch bản:** Rust gửi lệnh đăng tin sang Sidecar. Sidecar đã gửi bản tin lên máy chủ Zalo/Telegram, nhưng trước khi nhận được phản hồi ACK thì mất kết nối mạng hoặc ứng dụng bị crash. Nếu hệ thống tự động thử lại (auto-retry), tin nhắn sẽ bị gửi lần thứ 2, gây lặp tin và tăng nguy cơ tài khoản bị cấm.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Phân định 3 trạng thái kết thúc:** `SENT` (Có ACK thành công), `RETRYABLE_FAILED` (Lỗi mạng xác định rõ ràng là tin CHƯA ra khỏi máy), và **`UNKNOWN_RESULT`** (Mất kết nối hoặc crash trong khi đang chờ ACK).
  2. **NGHIÊM CẤM TỰ ĐỘNG THỬ LẠI KHI CÓ `UNKNOWN_RESULT`:** Hệ thống tuyệt đối không kích hoạt cơ chế auto-retry khi job ở trạng thái bất định.
  3. **Giao diện Đối soát bắt buộc (Reconciliation UI):** Job rơi vào `UNKNOWN_RESULT` được hiển thị rõ ràng trên màn hình `/queue`. Người dùng mở ứng dụng chat kiểm tra thực tế, sau đó tự tay bấm "Đã gửi" hoặc "Gửi lại".
  4. **Khóa đơn lượt (Lease-based Outbox):** Khi một worker nhận xử lý job, worker đặt hạn thuê `lease_until = NOW() + 30s` bằng câu lệnh `UPDATE ... WHERE lease_until IS NULL OR lease_until < NOW()`, đảm bảo không bao giờ có 2 luồng cùng gửi một job tại một thời điểm.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:255`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`ADR-002-architecture.md:6.2`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md).

---

### Kịch bản T-07: Thu thập trái phép dữ liệu nhóm chat không được cấp phép (Unsolicited Monitoring)
- **Phân loại STRIDE:** Information Disclosure / Privacy Breach
- **Bề mặt tấn công:** Bộ lọc tiếp nhận sự kiện chat đầu vào (`src-tauri/src/channels`).
- **Kịch bản:** Tài khoản Zalo cá nhân tham gia nhiều nhóm gia đình, nhóm bạn bè, nhóm nội bộ công ty. Bot tự động lắng nghe và đọc trộm toàn bộ tin nhắn chat cá nhân của người dùng khác mà không có sự đồng ý của họ, vi phạm luật an ninh mạng và quyền riêng tư cá nhân.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Mô hình Opt-In tường minh (Explicit Allowlist):** Mọi nhóm mới được bot nhìn thấy đều mặc định ở trạng thái `UNAUTHORIZED`.
  2. **Authoritative Gate:** Bảng `group_permissions` do người dùng tự tay cấu hình là căn cứ xác thực duy nhất.
  3. **Ingestion Gate Discard:** Ngay khi sự kiện tin nhắn đi từ Sidecar vào Rust Core, Rust đối chiếu ID nhóm với `group_permissions`. Nếu nhóm chưa có quyền `SOURCE`, Rust hủy bỏ gói tin ngay lập tức trong bộ nhớ tạm thời; không bóc tách link, không lưu vào DB, không ghi log nội dung chat.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`docs/PRD.md:46`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) và [`ADR-002-architecture.md:5.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md).

---

### Kịch bản T-08: Đầu độc tham số Affiliate và Đánh tráo Link sản phẩm (Affiliate Parameter Poisoning)
- **Phân loại STRIDE:** Tampering / Financial Spoofing
- **Bề mặt tấn công:** Bộ phân tích cú pháp URL (`packages/affiliate-core/src/parser`).
- **Kịch bản:** Kẻ tấn công gửi link sản phẩm có chèn sẵn các tham số hoa hồng lạ, mã theo dõi độc hại hoặc tham số redirect ngầm nhằm chiếm đoạt hoa hồng của admin hoặc chuyển hướng người mua sang trang lừa đảo.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Trích xuất định danh hạt nhân (Core Extraction Only):** Parser chỉ trích xuất duy nhất 2 thông tin cốt lõi: `shop_id` (mã người bán) và `item_id` (mã sản phẩm). Toàn bộ các tham số query do người gửi cung cấp (`utm_*`, `aff_*`, `tracking_*`) đều bị loại bỏ hoàn toàn.
  2. **Chuẩn hóa URL đích (Canonical URL Reconstruction):** Hệ thống tự tái tạo URL chuẩn tắc theo định dạng: `https://shopee.vn/product-i.<shop_id>.<item_id>`.
  3. **Chuyển đổi Affiliate an toàn (`DRAFT_AN_REDIR`):** Khi tạo link affiliate, chỉ áp dụng `affiliate_id` và `sub_id` từ hồ sơ cấu hình nội bộ của admin; tham số đích được mã hóa an toàn qua `encodeURIComponent` một lần duy nhất, ngăn chặn việc chèn thêm tham số URL tùy tiện.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:F1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:230`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md).

---

### Kịch bản T-09: Khóa tài khoản do vi phạm chính sách Zalo và Bắn tin quá nhanh (Platform Anti-Bot Enforcement)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Tiến trình gửi tin Zalo cá nhân (`sidecar/src/adapters/zalo-personal`).
- **Kịch bản:** Việc sử dụng kết nối phi chính thức (`zca-js`) với tần suất gửi tin dày đặc (hàng chục tin nhắn/phút) kích hoạt hệ thống phát hiện hành vi tự động của Zalo, dẫn đến việc tài khoản bị ngắt phiên WebSocket, thu hồi session hoặc khóa tài khoản vĩnh viễn.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Tính năng gắn cờ rủi ro (Gated Feature):** Adapter Zalo cá nhân bắt buộc phải được kích hoạt thông qua biến cấu hình `EXPERIMENTAL_ZALO_PERSONAL=true` kèm cảnh báo rủi ro rõ ràng cho người dùng. Khuyến cáo chỉ dùng tài khoản phụ (test account).
  2. **Send Pacing & Jitter:** Áp dụng khoảng cách tối thiểu từ **3 đến 5 giây** giữa hai lượt gửi tin nhắn trên cùng một tài khoản. Thêm thời gian ngẫu nhiên (jitter 1-3 giây) để mô phỏng nhịp điệu tương tác người dùng.
  3. **Hạn ngạch gửi tin nghiêm ngặt:** Giới hạn tối đa không quá 20 tin/giờ/nhóm và không quá 100 tin/ngày/tài khoản.
  4. **Nút Dừng Khẩn Cấp (Global Kill-Switch):** Nút `PAUSED` trên thanh Topbar cho phép quản trị viên dừng ngay lập tức mọi hoạt động phát tin trong tích tắc mà không cần tắt ứng dụng.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`docs/GLOSSARY.md:145`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/GLOSSARY.md) và [`MASTER_PLAN.md:74`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md).

---

### Kịch bản T-10: Làm tràn ổ đĩa và Làm sập hệ thống bằng tin nhắn rác (Storage Flooding DoS)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Tệp cơ sở dữ liệu SQLite (`bonbon.db`) và bộ nhớ đệm ứng dụng.
- **Kịch bản:** Một nhóm chat nguồn có lượng tin nhắn cực lớn (hàng chục nghìn tin/ngày) làm phình to tệp SQLite, chiếm dụng hết dung lượng ổ cứng của máy trạm và làm suy giảm tốc độ đọc ghi dữ liệu.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Lưu trữ tối thiểu (Minimal Excerpt):** `source_messages` chỉ lưu đoạn trích ngắn chứa URL và mã hash; không lưu ảnh, video hay tệp đính kèm vào database.
  2. **Giới hạn tốc độ tiếp nhận (Ingestion Influx Rate Limit):** Tối đa 60 tin nhắn/phút từ một nhóm nguồn. Nếu vượt ngưỡng, các tin nhắn tiếp theo bị loại bỏ với mã cảnh báo `SOURCE_FLOOD_DETECTED`.
  3. **Lịch dọn dẹp tự động (Automated Daily Retention Cleaner):** Tiến trình dọn dẹp chạy nền mỗi ngày, tự động xóa các tin nhắn cũ hơn thời hạn cấu hình (mặc định 7 ngày đối với tin nguồn, 14 ngày đối với job đã hoàn tất) và thực hiện `PRAGMA incremental_vacuum`.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`ADR-002-architecture.md:4.2`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md) và [`MASTER_PLAN.md:5.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md).

---

### Kịch bản T-11: Tấn công XSS qua nội dung tin nhắn hiển thị trên Giao diện Duyệt (Cross-Site Scripting)
- **Phân loại STRIDE:** Tampering / Elevation of Privilege
- **Bề mặt tấn công:** Màn hình duyệt deal (`/converter`, `/queue`) trên React WebView.
- **Kịch bản:** Tin nhắn lấy từ nhóm chat chứa các đoạn mã HTML/JavaScript độc hại (ví dụ: `<img src=x onerror=alert(document.cookie)>` hoặc `javascript:void(0)`). Khi admin mở màn hình xem trước nội dung tin để duyệt, mã độc được thực thi trong ngữ cảnh ứng dụng desktop.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Tự động Escape trong React JSX:** React mặc định chuyển đổi toàn bộ chuỗi ký tự thành text thuần túy khi render trong thẻ JSX.
  2. **Nghiêm cấm `dangerouslySetInnerHTML`:** Toàn bộ component xem trước nội dung deal tuyệt đối không sử dụng thuộc tính chèn HTML thô.
  3. **Khử mã độc bằng DOMPurify (nếu dùng Markdown):** Trong trường hợp hiển thị định dạng văn bản đậm/nghiêng, chuỗi văn bản bắt buộc phải được lọc qua `DOMPurify` với cấu hình chỉ cho phép các thẻ định dạng an toàn (`<b>`, `<i>`, `<code>`).
  4. **Strict CSP:** Cấm `unsafe-eval` và cấm thực thi script từ chuỗi văn bản.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:4.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:180`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md).

---

### Kịch bản T-12: Sự cố phát tin hàng loạt ngoài tầm kiểm soát (Mass Unsolicited Broadcasting)
- **Phân loại STRIDE:** Reputation Damage / Spam Flood
- **Bề mặt tấn công:** Giao diện tính năng phát tin hàng loạt (`/broadcast` - P1).
- **Kịch bản:** Admin thao tác nhầm hoặc một route tự động kích hoạt chế độ broadcast gửi tới 50 nhóm cùng lúc không có khoảng trễ, dẫn đến việc gây rối loạn các cộng đồng chat và khiến bot bị loại khỏi tất cả các nhóm.
- **Biện pháp kiểm soát (Mitigation):**
  1. **Bắt buộc hộp thoại xác nhận số lượng (Explicit Confirm Dialog):** Hiển thị rõ ràng: *"Bạn sắp gửi nội dung này tới X nhóm đã chọn. Vui lòng xác nhận."* kèm theo danh sách tên từng nhóm.
  2. **Giới hạn số nhóm tối đa trong một đợt phát:** Cấu hình trần không quá **10 nhóm/đợt phát tin**.
  3. **Phát tin tuần tự có giãn cách (Sequential Dispatch with Jitter):** Không bao giờ gửi đồng thời (no parallel blasting); gửi tuần tự từng nhóm một với khoảng nghỉ từ 5 đến 15 giây.
  4. **Nút Hủy bỏ khẩn cấp cho các lượt chưa gửi (Cancel Pending):** Cho phép admin bấm dừng chiến dịch broadcast bất cứ lúc nào, hủy ngay các job còn đang nằm trong hàng đợi.
- **Bằng chứng kiểm chứng (Evidence):** Quy định tại [`MASTER_PLAN.md:F4`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) và [`docs/PRD.md:4.2`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md).

---

## 4. MA TRẬN TỔNG HỢP NGUY CƠ & BIỆN PHÁP KIỂM SOÁT (THREAT VERIFICATION MATRIX)

| Mã nguy cơ | Danh mục STRIDE | Thành phần mục tiêu | Mức độ nghiêm trọng | Biện pháp kiểm soát cốt lõi | Bằng chứng tài liệu & Kiểm thử |
|---|---|---|---|---|---|
| **T-01** | Tampering / EoP | URL Resolver (Rust) | **CRITICAL** | Domain allowlist Shopee, chặn IP nội bộ/loopback, tối đa 3 hops, timeout 5s, cap 1MB. | `MASTER_PLAN.md:P03-T02`, `docs/PRD.md:127` |
| **T-02** | EoP | Tauri IPC Gateway | **CRITICAL** | Cấm shell execution (`shell:allow-execute=false`), typed IPC với Zod & Serde, không có raw SQL. | `MASTER_PLAN.md:351`, `ADR-002-architecture.md:2.3` |
| **T-03** | Tampering / Info | Node.js Sidecar | **HIGH** | Sidecar không có database driver, giao tiếp độc quyền qua Stdin/Stdout pipe, không cổng mạng nội bộ. | `MASTER_PLAN.md:76`, `ADR-002-architecture.md:2.2` |
| **T-04** | Info Disclosure | File Logs & Storage | **HIGH** | Lưu secrets trong OS Vault / Stronghold; redaction pipeline khử nhạy cảm tự động; truyền trong RAM. | `MASTER_PLAN.md:539`, `docs/PRD.md:148` |
| **T-05** | DoS | Ingestion & Queue | **HIGH** | Khóa duy nhất `(account, group, msg_id)`; bỏ qua `sender_is_self`; hash deduplication 60 phút. | `MASTER_PLAN.md:326`, `docs/PRD.md:205` |
| **T-06** | Reliability | Outbox Dispatcher | **HIGH** | Chuyển `UNKNOWN_RESULT` khi mất ACK; cấm auto-retry; giao diện đối soát thủ công; lease concurrency. | `MASTER_PLAN.md:255`, `ADR-002-architecture.md:6.2` |
| **T-07** | Info Disclosure | Channel Ingestion | **MEDIUM** | Explicit opt-in (`group_permissions`); loại bỏ ngay tin nhắn từ nhóm chưa có quyền `SOURCE`. | `docs/PRD.md:46`, `ADR-002-architecture.md:5.1` |
| **T-08** | Tampering | URL Canonicalizer | **MEDIUM** | Chỉ bóc tách `shop_id`/`item_id`; loại bỏ query params độc hại; `encodeURIComponent` một lần. | `MASTER_PLAN.md:F1`, `docs/PRD.md:230` |
| **T-09** | DoS | Zalo Adapter | **HIGH** | Gated under `EXPERIMENTAL_ZALO_PERSONAL`; send pacing 3-5s; hạn ngạch 20 tin/h; nút Global Pause. | `docs/GLOSSARY.md:145`, `MASTER_PLAN.md:74` |
| **T-10** | DoS | SQLite Database | **MEDIUM** | Chỉ lưu trích đoạn tối thiểu; giới hạn 60 tin/phút/nguồn; job dọn dẹp hàng ngày (retention 7 ngày). | `ADR-002-architecture.md:4.2`, `MASTER_PLAN.md:5.1` |
| **T-11** | Tampering / EoP | React Review UI | **MEDIUM** | React JSX escaping tự động; cấm `dangerouslySetInnerHTML`; DOMPurify; strict CSP. | `MASTER_PLAN.md:4.1`, `docs/PRD.md:180` |
| **T-12** | Spam / Reputation| Broadcast Engine | **MEDIUM** | Xác nhận số lượng đích; giới hạn tối đa 10 nhóm/đợt; gửi tuần tự có jitter; nút hủy khẩn cấp. | `MASTER_PLAN.md:F4`, `docs/PRD.md:4.2` |

---

## 5. TIÊU CHUẨN XÁC MINH VÀ CHECKLIST AN NINH (SECURITY VERIFICATION CHECKLIST)

Khi triển khai các phase tiếp theo (`P01`, `P02`, `P03`, `P04`), mọi pull request hoặc commit đều phải thỏa mãn danh mục kiểm tra:
- [x] Không có câu lệnh gọi shell tùy ý từ frontend.
- [x] Không có chuỗi kết nối database hoặc ORM trong thư mục `sidecar/`.
- [x] Resolver URL kiểm tra domain và chặn dải IP private trước khi gửi request.
- [x] Bảng `source_messages` có khóa duy nhất ngăn chặn lặp tin nhắn.
- [x] Trạng thái job hỗ trợ `UNKNOWN_RESULT` và không có vòng lặp auto-retry khi mất ACK.
- [x] Bộ lọc redaction được kích hoạt trước khi ghi log hoặc hiển thị lỗi ra ngoài giao diện.
- [x] Mọi nhóm chat mới nạp vào đều mặc định `UNAUTHORIZED` và cần người dùng bật quyền rõ ràng.
