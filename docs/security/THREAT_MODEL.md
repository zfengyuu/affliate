# MÔ HÌNH ĐE DỌA AN NINH VÀ KIỂM SOÁT BẢO MẬT (THREAT MODEL & SECURITY SPECIFICATION)

**Mã tài liệu:** `SEC-THREAT-001`  
**Phiên bản:** `1.0.1` (Bản chuẩn hóa trích dẫn nguồn & khuyến nghị thiết kế)  
**Ngày:** 2026-11-16  
**Trạng thái:** `APPROVED` (Đặc tả thiết kế an ninh và mô hình đe dọa mục tiêu)  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T04` — ADR kiến trúc & threat model  
**Tham chiếu kỹ thuật:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md), [`docs/GLOSSARY.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/GLOSSARY.md), [`docs/architecture/ADR-002-architecture.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md)

---

## 1. MỤC TIÊU VÀ PHƯƠNG PHÁP LUẬN ĐÁNH GIÁ (SECURITY GOALS & METHODOLOGY)

### 1.1 Mục tiêu an ninh hệ thống
**Bòn Bon Automation** là ứng dụng desktop xử lý các luồng tự động hóa tiếp thị liên kết (affiliate) trên các nền tảng chat. Kiến trúc bảo mật của ứng dụng được xây dựng nhằm bảo vệ 5 tài sản cốt lõi (**Core Assets**):
1. **Thông tin xác thực & Phiên làm việc (Credentials & Session Secrets):** Cookie Zalo cá nhân, mã phiên WebSocket, Telegram Bot Token, Shopee API Secret.
2. **Quyền riêng tư cộng đồng (Community Privacy):** Hạn chế lưu trữ và tránh rò rỉ nội dung tin nhắn của các thành viên trong các nhóm chat nguồn/đích.
3. **Toàn vẹn luồng tiếp thị (Affiliate Integrity):** Đường dẫn affiliate Shopee chính xác, chống chèn mã độc, chống chiếm đoạt hoa hồng (commission hijacking).
4. **An toàn tài khoản chat (Account Standing & Platform Compliance):** Giảm thiểu nguy cơ tài khoản bị hạn chế hoặc bị khóa do gửi tin tần suất cao, spam hàng loạt hoặc vi phạm điều khoản nền tảng.
5. **Toàn vẹn máy trạm (Host System Integrity):** Ngăn chặn việc thực thi mã từ xa, tấn công mạng nội bộ (SSRF) hoặc xâm phạm hệ thống tệp cục bộ.

> [!IMPORTANT]
> **Tuyên bố phạm vi kiểm soát an ninh (Security Status Declaration):**  
> Toàn bộ các cơ chế kiểm soát nêu trong tài liệu này phản ánh **Thiết kế kiến trúc mục tiêu (Target Architecture & Planned Mitigations)**. Các cơ chế này sẽ lần lượt được lập trình, cấu hình và kiểm chứng bằng bài đo/test cụ thể tại các nhiệm vụ tương ứng thuộc Phase P01 (UI/Tauri), P02 (Data/Security), P03 (Shopee Engine) và P04 (Channel Adapters). Tài liệu này không khẳng định các cơ chế đã được triển khai hay đã được kiểm chứng thực tế ở giai đoạn thiết kế P00.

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
| [Trust Zone 2: Vùng Adapter (Node.js Sidecar - Code-Isolated, No OS Sandbox)]          |
| - Thư viện không chính thức (zca-js), xử lý kết nối mạng chat                           |
| - Mức độ tin cậy: RISK-BEARING (Quy ước không truy cập DB; cùng OS user space với Core) |
+-----------------------------------------------------------------------------------------+
                                            │
                                            ▼ (Boundary B1: Typed Tauri IPC Invoke)
+-----------------------------------------------------------------------------------------+
| [Trust Zone 3: Máy trạm & Lõi ứng dụng (Rust Core + Tauri WebView)]                     |
| - SQLite Database (sqlx), Secure Vault (OS Keychain / Stronghold), Quy tắc định tuyến   |
| - Mức độ tin cậy: TRUSTED CORE (Đặc quyền cao nhất trong ứng dụng)                      |
+-----------------------------------------------------------------------------------------+
```

### 2.1 Làm rõ ranh giới phân tách Node.js Sidecar vs HĐH (Architectural vs OS Sandbox Boundary)
- **Quy ước kiến trúc (Architectural Boundary):** Node.js Sidecar được đóng gói binary riêng biệt, không cài đặt bất kỳ thư viện driver database nào (không SQLite, không Prisma, không PostgreSQL), không nhận đường dẫn tệp DB, và chỉ trao đổi với Rust qua Stdin/Stdout NDJSON envelopes nội bộ.
- **Thực tế hệ điều hành (OS Environment Reality):** Trong kiến trúc desktop MVP, tiến trình Node.js Sidecar chạy dưới quyền cùng một tài khoản người dùng hệ điều hành (same OS user space) với ứng dụng chính mà **không có Sandbox cấp HĐH (như chroot, Linux namespace, macOS sandbox-exec hay Windows AppContainer)**. Nếu tiến trình Node.js bị khai thác thực thi mã tùy ý (RCE), về mặt lý thuyết hệ điều hành vẫn cho phép tiến trình đó truy cập các tệp mà người dùng đó sở hữu. Việc triển khai sandbox cấp HĐH là điểm mở bảo mật sẽ được đánh giá ở các phiên bản sau nếu cần tăng cường phòng thủ theo chiều sâu.

---

## 3. PHÂN TÍCH 12 KỊCH BẢN ĐE DỌA CỤ THỂ VÀ BIỆN PHÁP KIỂM SOÁT (DETAILED THREAT SCENARIOS)

Theo yêu cầu kiểm thử nghiệm thu kiến trúc (`P00-T04`), tài liệu phân tích chi tiết **12 tình huống đe dọa an ninh thực tế**, xác lập đầy đủ: Phân loại STRIDE, Bề mặt tấn công, Hậu quả, Biện pháp kiểm soát thiết kế và Nhiệm vụ triển khai / Căn cứ tài liệu.

---

### Kịch bản T-01: Tấn công SSRF thông qua giải mã đường link rút gọn Shopee (Server-Side Request Forgery)
- **Phân loại STRIDE:** Tampering / Elevation of Privilege
- **Bề mặt tấn công:** Module giải mã URL (`packages/affiliate-core/src/resolver`) chạy tại tầng Rust Core.
- **Kịch bản:** Kẻ tấn công gửi một link rút gọn (hoặc link lừa đảo) trỏ về các địa chỉ IP nội bộ nhạy cảm trên máy trạm hoặc trong mạng LAN (`http://127.0.0.1:8080/`, `http://192.168.1.1/admin`, hoặc `http://169.254.169.254/` endpoint metadata cloud). Khi hệ thống tự động gửi yêu cầu HTTP GET để tìm URL đích cuối cùng, kẻ tấn công có thể thăm dò cổng dịch vụ nội bộ, đánh cắp metadata hoặc kích hoạt các API quản trị nội bộ không có mật khẩu.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Strict Domain Allowlist:** Giới hạn thực hiện HTTP Redirect tới các tên miền thuộc danh sách Shopee được phê duyệt: `shopee.vn`, `shope.ee`, `s.shopee.vn`, `vn.shp.ee`. Chuyển hướng tới tên miền khác bị từ chối.
  2. **IP & DNS Revalidation Guard:** Phân giải DNS trên mỗi bước chuyển hướng (hop). Chặn kết nối tới:
     - Dải loopback: `127.0.0.0/8`, `::1`.
     - Dải mạng riêng tư (RFC 1918): `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`.
     - Dải link-local / cloud metadata: `169.254.0.0/16`.
     - Dải multicast / broadcast.
  3. **Giới hạn số bước và tài nguyên:** Tối đa không quá **3 bước chuyển hướng (hops)**; thời gian chờ tối đa **5 giây**; giới hạn kích thước gói phản hồi không quá **1MB** (`response-size cap`). Không tải nội dung body, chỉ đọc header `Location`.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:P03-T02`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (line 496: short-link resolver an toàn, max 3 hops, 5s, response-size cap) và [`docs/PRD.md:127`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md); triển khai và kiểm chứng tại task `P03-T02`.

---

### Kịch bản T-02: Leo thang đặc quyền từ WebView thông qua IPC tùy ý hoặc Shell Execution
- **Phân loại STRIDE:** Elevation of Privilege
- **Bề mặt tấn công:** Ranh giới B1 (Tauri IPC giữa React UI và Rust Core).
- **Kịch bản:** Kẻ tấn công khai thác lỗ hổng XSS trong giao diện React hoặc một thư viện phụ thuộc trên frontend để gọi câu lệnh shell tùy ý (`shell:allow-execute`) hoặc gửi truy vấn SQL thô để chiếm quyền điều khiển máy tính của người dùng.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Vô hiệu hóa quyền Shell Execution tùy ý:** Trong cấu hình Tauri (`tauri.conf.json` / capabilities), vô hiệu hóa quyền thực thi shell tùy ý (`shell:allow-execute args=true` bị tắt). Lệnh khởi chạy Sidecar được cấu hình tĩnh và kiểm soát duy nhất bởi Rust Core.
  2. **Typed IPC & Schema Validation:** Mọi command từ UI bắt buộc phải có DTO tương ứng. Rust kiểm tra tính hợp lệ bằng thư viện `serde` và từ chối các trường dữ liệu lạ.
  3. **Không cung cấp API SQL thô:** Rust không cung cấp command nào cho phép truyền chuỗi SQL thô từ frontend. Mọi truy vấn cơ sở dữ liệu đều sử dụng các hàm repository dựng sẵn với truy vấn tham số hóa (parameterized queries) của `sqlx`.
  4. **Strict CSP:** Cấu hình Content Security Policy của Tauri WebView chặn toàn bộ script inline và cấm nạp script từ bên ngoài (`default-src 'self'`).
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:351`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (không có general shell execution, sidecar spawn cố định trong Rust); triển khai và kiểm chứng tại task `P01-T02` và `P02-T04`.

---

### Kịch bản T-03: Chiếm quyền Node.js Sidecar và tấn công cơ sở dữ liệu cục bộ (Lateral Movement)
- **Phân loại STRIDE:** Tampering / Information Disclosure
- **Bề mặt tấn công:** Ranh giới B2 (Node.js Sidecar chạy thư viện mạng bên ngoài).
- **Kịch bản:** Thư viện phụ thuộc trong Node.js bị cài cắm mã độc (supply chain attack) hoặc dính lỗi tràn bộ nhớ, cố gắng đọc lén dữ liệu trong cơ sở dữ liệu `bonbon.db` hoặc sửa đổi cấu hình định tuyến.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Quy ước ranh giới phụ thuộc (Dependency Boundary):** Thư mục mã nguồn `sidecar/` không cài đặt driver cơ sở dữ liệu (không SQLite, không Prisma). Sidecar không có mã nguồn hay thư viện kết nối cơ sở dữ liệu sẵn có trong bundle.
  2. **Giao tiếp Stdin/Stdout NDJSON cô lập:** Sidecar chỉ giao tiếp với Rust qua ống dẫn NDJSON cục bộ điểm-nối-điểm. Rust đóng vai trò Gateway kiểm duyệt; Rust không chấp nhận các lệnh truy cập dữ liệu trực tiếp từ Sidecar.
  3. **Không mở cổng mạng lắng nghe:** Sidecar không mở bất kỳ cổng HTTP hay TCP lắng nghe nào trên máy trạm.
  4. **Giới hạn đã biết:** Không có OS sandbox vật lý; nếu sidecar bị chiếm quyền thực thi mã tùy ý ở cấp hệ điều hành, nó vẫn có quyền truy cập tệp cùng cấp với tài khoản người dùng HĐH. Đây là rủi ro chấp nhận ở cấp MVP cần được theo dõi.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:76`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (Internal communication newline-delimited JSON, no open external HTTP port, sidecar must never touch app DB); triển khai và kiểm chứng tại task `P04-T03` và `P04-T04`.

---

### Kịch bản T-04: Đánh cắp thông tin xác thực và Rò rỉ Secrets trong Log (Credential Exfiltration)
- **Phân loại STRIDE:** Information Disclosure
- **Bề mặt tấn công:** Hệ thống tệp cục bộ, log kiểm toán (`activity_events`), crash dumps, màn hình UI.
- **Kịch bản:** Cookie đăng nhập Zalo, mã phiên WebSocket, Telegram Bot Token hoặc mã QR đăng nhập bị ghi dưới dạng bản rõ (plaintext) vào tệp log trên đĩa, xuất hiện trên giao diện người dùng, hoặc bị đẩy vào file xuất báo cáo hỗ trợ, dẫn đến việc lộ phiên đăng nhập và mất tài khoản.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Lưu trữ Secrets trong Secure Vault:** Secrets không lưu trong bảng SQLite dạng bản rõ. Dự kiến sử dụng OS Credential Vault (Windows Credential Manager / macOS Keychain) hoặc kho khóa mã hóa Tauri Stronghold.
  2. **Redaction Pipeline bắt buộc:** Dữ liệu trước khi ghi vào bảng `activity_events`, in ra stdout/stderr hoặc ghi vào file phải đi qua bộ lọc khử nhạy cảm (`redact_sensitive_keys`). Tự động che giấu (mask) các trường: `cookie`, `token`, `secret`, `qr`, `session_key`, `authorization` thành `[REDACTED]`.
  3. **Truyền Secret trong RAM:** Khi cần kết nối, Rust Core truyền credential trực tiếp vào bộ nhớ của Sidecar qua ống dẫn IPC; Sidecar chỉ giữ trong RAM của phiên làm việc hiện tại, không tạo tệp lưu token trên ổ cứng.
  4. **Cấu hình Git:** `.gitignore` loại trừ các tệp `.env`, `*.session`, `*.key`.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:349`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (Security gate: session secrets in secure vault, no plaintext tokens in logs) và [`docs/PRD.md:111`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) (Mục 4.1: mã hóa secrets cục bộ, che giấu thông tin nhạy cảm trong log); triển khai và kiểm chứng tại task `P02-T03`.

---

### Kịch bản T-05: Tấn công phát lại và Vòng lặp tin nhắn (Message Replay & Infinite Loop)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Bộ tiếp nhận tin nhắn đầu vào (`packages/contracts`) và Dispatcher hàng đợi.
- **Kịch bản:** Tin nhắn chứa link Shopee từ nhóm $A$ được bot đăng sang nhóm $B$. Nếu bot hoặc thành viên khác tiếp tục copy tin từ nhóm $B$ gửi lại nhóm $A$, hệ thống có thể bị rơi vào vòng lặp gửi tin nhắn tuần hoàn ($A \to B \to A \to B$), dẫn đến việc spam tin nhắn và tài khoản bị giới hạn.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Compound Deduplication Key:** Bảng `source_messages` áp dụng ràng buộc duy nhất cấp cơ sở dữ liệu: `UNIQUE(account_id, group_id, external_message_id)`. Tin nhắn trùng ID từ một nhóm bị từ chối ở tầng database.
  2. **Bỏ qua tin nhắn từ chính mình (`sender_is_self`):** Khi Sidecar nhận được sự kiện tin nhắn từ tài khoản của chính bot, cờ `sender_is_self` được đặt thành `true`. Rust Core bỏ qua tin nhắn này mà không kích hoạt route.
  3. **Content Hash Window (Đề xuất thiết kế):** Lưu mã băm nội dung `content_hash` (SHA-256 của chuỗi văn bản đã chuẩn hóa). Nếu một tin nhắn có nội dung trùng lặp xuất hiện trong khoảng thời gian cấu hình gần đây, hệ thống đánh dấu xem xét tránh xử lý lặp.
  4. **Anti-Loop Route Validation:** Trình quản lý tuyến cấm tạo các cấu hình định tuyến có chu trình vòng lặp nguồn $\leftrightarrow$ đích.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:326–327`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (F2 step 2–3: compound unique key, duplicate event ignored, bot self messages ignored; F2 step 4: no A-B-A cycles; cơ chế hash dedup là đề xuất thiết kế bổ trợ); triển khai và kiểm chứng tại task `P02-T02` và `P04-T01`.

---

### Kịch bản T-06: Sập tiến trình trong khi gửi tin và Nguy cơ gửi lặp do mất ACK (Crash & Ambiguous Send)
- **Phân loại STRIDE:** Reliability / Spam Mitigation
- **Bề mặt tấn công:** Dispatcher hàng đợi xuất bản (`src-tauri/src/queue`).
- **Kịch bản:** Rust gửi lệnh đăng tin sang Sidecar. Sidecar đã gửi bản tin lên máy chủ chat, nhưng trước khi nhận được phản hồi ACK thì mất kết nối mạng hoặc ứng dụng bị crash. Nếu hệ thống tự động thử lại (auto-retry), tin nhắn có nguy cơ bị gửi lần thứ 2, gây lặp tin.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Phân định 3 trạng thái kết thúc:** `SENT` (Có ACK thành công), `RETRYABLE_FAILED` (Lỗi mạng xác định rõ ràng là tin CHƯA ra khỏi máy), và **`UNKNOWN_RESULT`** (Mất kết nối hoặc crash trong khi đang chờ ACK).
  2. **KHÔNG TỰ ĐỘNG THỬ LẠI KHI CÓ `UNKNOWN_RESULT`:** Hệ thống không kích hoạt cơ chế auto-retry khi job ở trạng thái bất định.
  3. **Giao diện Đối soát bắt buộc (Reconciliation UI):** Job rơi vào `UNKNOWN_RESULT` được hiển thị trên màn hình `/queue`. Người dùng mở ứng dụng chat kiểm tra thực tế, sau đó tự tay bấm "Đã gửi" hoặc "Gửi lại".
  4. **Khóa đơn lượt (Lease-based Outbox):** Khi một worker nhận xử lý job, worker đặt hạn thuê `lease_until` bằng câu lệnh `UPDATE ... WHERE lease_until IS NULL OR lease_until < NOW()`, đảm bảo không có hai luồng cùng xử lý một job tại một thời điểm.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:255`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (UNKNOWN_RESULT happens if sidecar crashes after send initiation but before clear ACK: do not auto-retry, show reconciliation UI); triển khai và kiểm chứng tại task `P02-T04` và `P04-T05`.

---

### Kịch bản T-07: Thu thập dữ liệu nhóm chat không được cấp phép (Unsolicited Monitoring)
- **Phân loại STRIDE:** Information Disclosure / Privacy Breach
- **Bề mặt tấn công:** Bộ lọc tiếp nhận sự kiện chat đầu vào (`src-tauri/src/channels`).
- **Kịch bản:** Tài khoản chat tham gia nhiều nhóm cá nhân, gia đình hoặc nội bộ. Bot tự động lắng nghe và xử lý tin nhắn chat của các nhóm không liên quan mà không có sự chỉ định của quản trị viên.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Mô hình Opt-In tường minh (Explicit Allowlist):** Mọi nhóm mới được bot nhìn thấy đều mặc định ở trạng thái `UNAUTHORIZED`.
  2. **Authoritative Gate:** Bảng `group_permissions` do quản trị viên cấu hình là căn cứ xác thực duy nhất.
  3. **Ingestion Gate Discard:** Ngay khi sự kiện tin nhắn đi từ Sidecar vào Rust Core, Rust đối chiếu ID nhóm với `group_permissions`. Nếu nhóm chưa có quyền `SOURCE`, Rust hủy bỏ gói tin trong bộ nhớ tạm thời; không bóc tách link, không lưu vào DB, không ghi log nội dung chat.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`docs/PRD.md:35`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) (Kiểm soát nhóm: chỉ nhóm được cấp phép cụ thể explicit authorized groups, nhóm chưa cấp phép bị loại bỏ ngay từ khâu ingestion) và [`MASTER_PLAN.md:326`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (F2 step 2: If not permitted, discard content and log minimal authorization failure); triển khai và kiểm chứng tại task `P02-T02` và `P04-T01`.

---

### Kịch bản T-08: Đầu độc tham số Affiliate và Đánh tráo Link sản phẩm (Affiliate Parameter Poisoning)
- **Phân loại STRIDE:** Tampering / Financial Spoofing
- **Bề mặt tấn công:** Bộ phân tích cú pháp URL (`packages/affiliate-core/src/parser`).
- **Kịch bản:** Kẻ tấn công gửi link sản phẩm có chèn sẵn các tham số hoa hồng lạ, mã theo dõi hoặc tham số redirect ngầm nhằm chiếm đoạt hoa hồng của admin hoặc chuyển hướng người mua sang trang lừa đảo.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Trích xuất định danh hạt nhân (Core Extraction Only):** Parser chỉ trích xuất 2 thông tin cốt lõi: `shop_id` (mã người bán) và `item_id` (mã sản phẩm). Các tham số query do người gửi cung cấp (`utm_*`, `aff_*`, `tracking_*`) được đề xuất loại bỏ ở tầng parser để bảo vệ URL chuẩn.
  2. **Chuẩn hóa URL đích (Canonical URL Reconstruction):** Hệ thống tự tái tạo URL chuẩn tắc theo định dạng: `https://shopee.vn/product-i.<shop_id>.<item_id>`.
  3. **Chuyển đổi Affiliate an toàn (`DRAFT_AN_REDIR`):** Khi tạo link affiliate, chỉ áp dụng `affiliate_id` và `sub_id` từ hồ sơ cấu hình nội bộ của admin; tham số đích được mã hóa an toàn qua `encodeURIComponent` một lần duy nhất, ngăn chặn việc chèn thêm tham số URL tùy tiện.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`docs/PRD.md:120–128`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) (Mục 4.1: Bộ phân giải & Chuẩn hóa Shopee, trích xuất shop_id và item_id, DRAFT_AN_REDIR) và [`MASTER_PLAN.md:317–322`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (F1: User pastes Shopee link, extract shop_id, item_id, canonical URL, DRAFT_AN_REDIR; cơ chế loại bỏ query params độc hại là đề xuất thiết kế an toàn); triển khai và kiểm chứng tại task `P03-T01` và `P03-T04`.

---

### Kịch bản T-09: Khóa tài khoản do vi phạm chính sách Zalo và Gửi tin quá nhanh (Platform Anti-Bot Enforcement)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Tiến trình gửi tin Zalo cá nhân (`sidecar/src/adapters/zalo-personal`).
- **Kịch bản:** Việc sử dụng kết nối phi chính thức (`zca-js`) với tần suất gửi tin dày đặc có thể kích hoạt cơ chế bảo vệ của Zalo, dẫn đến việc tài khoản bị ngắt phiên WebSocket, thu hồi session hoặc hạn chế tài khoản.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Tính năng gắn cờ rủi ro (Gated Feature):** Adapter Zalo cá nhân bắt buộc phải được kích hoạt thông qua cờ `EXPERIMENTAL_ZALO_PERSONAL=true` kèm cảnh báo rủi ro cho người dùng. Khuyến cáo chỉ dùng tài khoản thử nghiệm (test account).
  2. **Send Pacing & Giới hạn tần suất:** Áp dụng khoảng cách tối thiểu giữa hai lượt gửi tin nhắn trên cùng một tài khoản (tham số đề xuất: 3 đến 5 giây) để tuân thủ giới hạn kỹ thuật và tránh nghẽn I/O.
  3. **Hạn ngạch gửi tin tham chiếu:** Mức trần cấu hình mặc định đề xuất (20 tin/giờ/nhóm, 100 tin/ngày/tài khoản thử nghiệm) để người dùng tham chiếu khi vận hành.
  4. **Nút Dừng Khẩn Cấp (Global Kill-Switch):** Nút `PAUSED` trên thanh Topbar cho phép quản trị viên tạm dừng ngay lập tức mọi hoạt động phát tin trong tích tắc.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`docs/PRD.md:32`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) (Kênh Zalo: tối đa 1 tài khoản thử nghiệm, kết nối unofficial tiềm ẩn rủi ro), [`docs/PRD.md:178–185`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md) (Mục 6.2: Cảnh báo rủi ro zca-js, nguy cơ hạn chế/thu hồi phiên, yêu cầu cờ EXPERIMENTAL_ZALO_PERSONAL), [`MASTER_PLAN.md:80`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (zca-js only behind EXPERIMENTAL_ZALO_PERSONAL gate), và [`MASTER_PLAN.md:697`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (P04-T06 Zalo personal adapter & risk doc); triển khai tại task `P04-T06`.

---

### Kịch bản T-10: Làm đầy ổ đĩa và Giảm hiệu năng bằng tin nhắn rác (Storage Flooding DoS)
- **Phân loại STRIDE:** Denial of Service
- **Bề mặt tấn công:** Tệp cơ sở dữ liệu SQLite (`bonbon.db`) và bộ nhớ đệm ứng dụng.
- **Kịch bản:** Một nhóm chat nguồn có lượng tin nhắn lớn làm tăng kích thước tệp SQLite, chiếm dụng dung lượng ổ cứng của máy trạm và làm suy giảm tốc độ đọc ghi dữ liệu.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Lưu trữ trích đoạn tối thiểu (Minimal Excerpt):** `source_messages` chỉ lưu đoạn trích ngắn chứa URL và mã hash; không lưu ảnh, video hay tệp đính kèm vào database.
  2. **Giới hạn tốc độ tiếp nhận (Ingestion Influx Rate Limit — Đề xuất):** Tham số tham chiếu đề xuất tối đa khoảng 60 tin nhắn/phút từ một nhóm nguồn nhằm phát hiện hiện tượng bất thường.
  3. **Lịch dọn dẹp định kỳ (Retention Cleaner):** Cơ chế dọn dẹp định kỳ xóa các tin nhắn cũ hơn thời hạn cấu hình (tham số đề xuất: 7 ngày đối với tin nguồn, 14 ngày đối với job đã hoàn tất) và thực hiện `PRAGMA incremental_vacuum`.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:5.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (line 245: limit metadata and required excerpt, configurable retention, allow immediate delete) và [`MASTER_PLAN.md:520`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (P02-T01 SQLite migrations, WAL, busy_timeout); triển khai tại task `P02-T01` và `P02-T06`.

---

### Kịch bản T-11: Tấn công XSS qua nội dung tin nhắn hiển thị trên Giao diện Duyệt (Cross-Site Scripting)
- **Phân loại STRIDE:** Tampering / Elevation of Privilege
- **Bề mặt tấn công:** Màn hình duyệt deal (`/converter`, `/queue`) trên React WebView.
- **Kịch bản:** Tin nhắn lấy từ nhóm chat chứa các đoạn mã HTML/JavaScript độc hại (ví dụ: `<img src=x onerror=...>` hoặc `javascript:void(0)`). Khi admin mở màn hình xem trước nội dung tin để duyệt, mã độc có nguy cơ được thực thi trong ngữ cảnh ứng dụng desktop nếu render HTML thô.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Tự động Escape trong React JSX:** React mặc định chuyển đổi toàn bộ chuỗi ký tự thành text thuần túy khi render trong thẻ JSX.
  2. **Không sử dụng `dangerouslySetInnerHTML`:** Toàn bộ component xem trước nội dung deal không sử dụng thuộc tính chèn HTML thô.
  3. **Khử mã độc bằng DOMPurify (nếu dùng định dạng Markdown):** Trong trường hợp hiển thị định dạng văn bản đậm/nghiêng, chuỗi văn bản bắt buộc phải được lọc qua `DOMPurify` với cấu hình chỉ cho phép các thẻ định dạng an toàn (`<b>`, `<i>`, `<code>`).
  4. **Strict CSP:** Cấm `unsafe-eval` và cấm thực thi script từ chuỗi văn bản ngoài domain cho phép.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Cơ chế kiểm soát XSS (React JSX escaping, cấm `dangerouslySetInnerHTML`, DOMPurify, CSP) là **Khuyến nghị thiết kế an ninh giao diện chuẩn cho desktop/web** (Standard UI security design recommendations); triển khai và kiểm chứng tại task `P01-T04` và `P01-T05`.

---

### Kịch bản T-12: Sự cố phát tin hàng loạt ngoài dự kiến (Mass Unsolicited Broadcasting)
- **Phân loại STRIDE:** Reputation Damage / Spam Flood
- **Bề mặt tấn công:** Giao diện tính năng phát tin hàng loạt (`/broadcast` - P1).
- **Kịch bản:** Thao tác nhầm kích hoạt chế độ broadcast gửi tới nhiều nhóm cùng lúc không có khoảng trễ, dẫn đến việc gây rối loạn các cộng đồng chat và khiến bot bị loại khỏi nhóm.
- **Biện pháp kiểm soát thiết kế (Planned Mitigation):**
  1. **Bắt buộc hộp thoại xác nhận số lượng (Explicit Confirm Dialog):** Hiển thị rõ ràng xác nhận số lượng nhóm đích kèm theo danh sách tên từng nhóm trước khi kích hoạt gửi.
  2. **Giới hạn số nhóm trong một đợt phát (Tham số đề xuất):** Mức trần cấu hình mặc định đề xuất (ví dụ không quá 10 nhóm/đợt phát tin) để giảm thiểu rủi ro nhầm lẫn.
  3. **Phát tin tuần tự có điều độ:** Gửi tuần tự từng nhóm một với khoảng nghỉ điều độ kỹ thuật, không gửi đồng thời hàng loạt.
  4. **Nút Hủy bỏ cho các lượt chưa gửi (Cancel Pending):** Cho phép admin bấm dừng chiến dịch broadcast, hủy các job còn đang nằm trong hàng đợi.
- **Căn cứ tài liệu & Nhiệm vụ triển khai:** Quy định tại [`MASTER_PLAN.md:211–212`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (Mục 4.2 `/broadcast` P1: groups multi-select only authorized, confirm count, rate limiter, cancel pending) và [`MASTER_PLAN.md:337–338`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md) (F4: Manual broadcast flow: select allowed targets, confirm count and preview, schedule/queue, cancel jobs); triển khai và kiểm chứng tại task `P03-T08` và `P04-T05`.

---

## 4. MA TRẬN TỔNG HỢP NGUY CƠ & BIỆN PHÁP KIỂM SOÁT (THREAT VERIFICATION MATRIX)

| Mã nguy cơ | Danh mục STRIDE | Thành phần mục tiêu | Mức độ nghiêm trọng | Biện pháp kiểm soát thiết kế cốt lõi | Trạng thái kỹ thuật & Căn cứ tài liệu |
|---|---|---|---|---|---|
| **T-01** | Tampering / EoP | URL Resolver (Rust) | **CRITICAL** | Domain allowlist Shopee, chặn IP nội bộ/loopback, tối đa 3 hops, timeout 5s, cap 1MB. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:P03-T02`, `docs/PRD.md:127`) — Chờ kiểm thử tại `P03-T02` |
| **T-02** | EoP | Tauri IPC Gateway | **CRITICAL** | Vô hiệu hóa shell tùy ý (`shell:allow-execute=false`), typed IPC với Zod & Serde, không có raw SQL. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:351`, `ADR-002-architecture.md:2.3`) — Chờ kiểm thử tại `P01-T02/P02-T04` |
| **T-03** | Tampering / Info | Node.js Sidecar | **HIGH** | Quy ước ranh giới: Sidecar không có DB driver, giao tiếp qua Stdin/Stdout NDJSON pipe, không cổng mạng mở. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:76`, `ADR-002-architecture.md:2.2`) — Chờ kiểm thử tại `P04-T03/T04` |
| **T-04** | Info Disclosure | File Logs & Storage | **HIGH** | Lưu secrets trong OS Vault / Stronghold; redaction pipeline khử nhạy cảm tự động; truyền trong RAM. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:349`, `docs/PRD.md:111`) — Chờ kiểm thử tại `P02-T03` |
| **T-05** | DoS | Ingestion & Queue | **HIGH** | Khóa duy nhất `(account, group, msg_id)`; bỏ qua `sender_is_self`; hash deduplication nội dung (đề xuất). | **Kế hoạch thiết kế** (`MASTER_PLAN.md:326–327`, F2 step 2–4) — Chờ kiểm thử tại `P02-T02/P04-T01` |
| **T-06** | Reliability | Outbox Dispatcher | **HIGH** | Chuyển `UNKNOWN_RESULT` khi mất ACK; không auto-retry; giao diện đối soát thủ công; lease concurrency. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:255`, `ADR-002-architecture.md:6.2`) — Chờ kiểm thử tại `P02-T04/P04-T05` |
| **T-07** | Info Disclosure | Channel Ingestion | **MEDIUM** | Explicit opt-in (`group_permissions`); loại bỏ ngay tin nhắn từ nhóm chưa có quyền `SOURCE`. | **Kế hoạch thiết kế** (`docs/PRD.md:35`, `MASTER_PLAN.md:326`) — Chờ kiểm thử tại `P02-T02/P04-T01` |
| **T-08** | Tampering | URL Canonicalizer | **MEDIUM** | Chỉ bóc tách `shop_id`/`item_id`; loại bỏ query params độc hại (đề xuất); `encodeURIComponent` một lần. | **Kế hoạch thiết kế** (`docs/PRD.md:120–128`, `MASTER_PLAN.md:317–322`) — Chờ kiểm thử tại `P03-T01/T04` |
| **T-09** | DoS | Zalo Adapter | **HIGH** | Gated under `EXPERIMENTAL_ZALO_PERSONAL`; send pacing đề xuất; nút Global Pause. | **Kế hoạch thiết kế** (`docs/PRD.md:32, 178–185`, `MASTER_PLAN.md:80, 697`) — Chờ kiểm thử tại `P04-T06` |
| **T-10** | DoS | SQLite Database | **MEDIUM** | Lưu trích đoạn tối thiểu; giới hạn tiếp nhận đề xuất; job dọn dẹp định kỳ theo retention đề xuất. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:5.1`, `MASTER_PLAN.md:520`) — Chờ kiểm thử tại `P02-T01/T06` |
| **T-11** | Tampering / EoP | React Review UI | **MEDIUM** | React JSX escaping tự động; cấm `dangerouslySetInnerHTML`; DOMPurify; strict CSP. | **Khuyến nghị thiết kế an ninh UI** — Chờ kiểm thử tại `P01-T04/T05` |
| **T-12** | Spam / Reputation| Broadcast Engine | **MEDIUM** | Xác nhận số lượng đích; giới hạn nhóm đề xuất; gửi tuần tự có điều độ; nút hủy khẩn cấp. | **Kế hoạch thiết kế** (`MASTER_PLAN.md:211–212`, `MASTER_PLAN.md:337–338`) — Chờ kiểm thử tại `P03-T08/P04-T05` |

---

## 5. TIÊU CHUẨN XÁC MINH VÀ CHECKLIST AN NINH TRONG CÁC PHASE TIẾP THEO

Khi triển khai các phase tiếp theo (`P01`, `P02`, `P03`, `P04`), mã nguồn và cấu hình tương ứng phải thỏa mãn danh mục kiểm tra:
- [ ] Không kích hoạt `shell:allow-execute args=true` trong cấu hình Tauri (`P01-T02`).
- [ ] Không đưa package kết nối database hoặc ORM vào `sidecar/package.json` (`P04-T03`).
- [ ] Module resolver kiểm tra tên miền trong allowlist và chặn dải IP riêng tư trước khi gửi HTTP request (`P03-T02`).
- [ ] Bảng `source_messages` có ràng buộc duy nhất `UNIQUE(account_id, group_id, external_message_id)` (`P02-T01`).
- [ ] Trạng thái job chuyển thành `UNKNOWN_RESULT` khi mất ACK và không có cơ chế tự động gửi lại (`P02-T04`, `P04-T05`).
- [ ] Bộ lọc `redact_sensitive_keys` hoạt động trước khi ghi dữ liệu ra log hoặc màn hình (`P02-T03`).
- [ ] Mọi nhóm chat mới nạp vào đều mặc định `UNAUTHORIZED` trong `group_permissions` (`P02-T02`).
