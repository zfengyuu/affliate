# ADR-002: Kiến trúc tiến trình, Quyền sở hữu dữ liệu và Ranh giới tin cậy (Process Architecture, Data Ownership, and Trust Boundaries)

**Mã tài liệu:** `ADR-002`  
**Ngày:** 2026-11-16  
**Trạng thái:** `ACCEPTED`  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T04` — ADR kiến trúc & threat model  
**Tham chiếu gốc:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md), [`docs/GLOSSARY.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/GLOSSARY.md), [`docs/decisions/ADR-001-toolchain.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/decisions/ADR-001-toolchain.md), [`docs/OPENBOT_PROTOCOL.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/OPENBOT_PROTOCOL.md)

---

## 1. BỐI CẢNH & MỤC TIÊU THIẾT KẾ (CONTEXT & OBJECTIVES)

### 1.1 Bối cảnh hệ thống
**Bòn Bon Automation** là ứng dụng desktop cục bộ (**Local-first Desktop Application**) phục vụ quản trị viên tiếp thị liên kết (Affiliate Marketing) trên các nền tảng chat (Zalo, Telegram) với sàn thương mại điện tử hạt nhân là **Shopee**.

Hệ sinh thái của ứng dụng bao gồm 3 phân vùng công nghệ kết hợp:
1. **Frontend UI:** Xây dựng bằng `React 19` + `TypeScript` + `Vite` + `shadcn/ui preset b0` (Tailwind CSS v4).
2. **Desktop Core Host:** `Tauri v2` viết bằng `Rust stable`, quản lý vòng đời ứng dụng native, bảo mật và tương tác hệ điều hành.
3. **Channel Adapters (Node.js Sidecar):** Tiến trình phụ trợ viết bằng `Node.js` / `TypeScript` đóng gói binary độc lập, chạy các thư viện giao tiếp mạng chat (đặc biệt là thư viện Zalo cá nhân `zca-js` và Telegram Bot API).

### 1.2 Các vấn đề kiến trúc cần giải quyết triệt để
- **Nguy cơ tranh chấp dữ liệu (Double DB Ownership):** Tránh tình trạng cả tầng Rust (`sqlx`) lẫn tầng Frontend (Tauri SQL plugin) hoặc Node.js sidecar (Prisma / ORM) cùng mở kết nối ghi vào SQLite cục bộ, gây xung đột khóa (database locked), phá vỡ tính toàn vẹn nghiệp vụ và vi phạm phân quyền bảo mật.
- **Ranh giới tin cậy và kiểm soát rủi ro mạng (Trust Boundaries):** Thư viện Zalo cá nhân (`zca-js`) là phần mềm kết nối phi chính thức (unofficial reverse-engineered), tiềm ẩn lỗi bộ nhớ, rò rỉ kết nối hoặc rủi ro khóa tài khoản; cần phải cô lập hoàn toàn tiến trình này khỏi dữ liệu cốt lõi và secrets.
- **Tính phi đối xứng trong gửi tin (At-least-once vs Idempotency):** Các nền tảng chat bên ngoài không hỗ trợ token idempotency khi gửi tin nhắn; nếu tiến trình gửi gặp sự cố (crash) khi đang gửi, việc tự động thử lại (auto-retry) mù quáng sẽ dẫn đến gửi lặp tin nhắn (spam storm), khiến tài khoản bị khóa vĩnh viễn.
- **Quyền riêng tư & tuân thủ dữ liệu:** Ngăn chặn việc thu thập dữ liệu tùy tiện từ các nhóm chat công cộng/cá nhân mà không có sự đồng ý rõ ràng (unsolicited scraping).

---

## 2. QUYẾT ĐỊNH KIẾN TRÚC CỐT LÕI (CORE ARCHITECTURAL DECISIONS)

### 2.1 Quyết định 1: Rust là chủ sở hữu duy nhất của Cơ sở dữ liệu và Hàng đợi (Single DB & Queue Ownership)
- **Quy định bất biến:** Khối **Rust Core** (`src-tauri/src/db/`) là thực thể **duy nhất** được quyền mở kết nối đọc/ghi trực tiếp tới tệp cơ sở dữ liệu SQLite (`bonbon.db`) thông qua thư viện `sqlx`.
- **Cấm hoàn toàn:**
  - Không cài đặt hoặc kích hoạt plugin `@tauri-apps/plugin-sql` tại tầng frontend React.
  - Không nhúng Prisma, TypeORM, Better-SQLite3 hay bất kỳ thư viện truy cập database nào vào tiến trình Node.js Sidecar.
- **Cấu hình SQLite chuẩn hóa:**
  - Chế độ ghi: `WAL` (Write-Ahead Logging) cho phép đọc đồng thời nhiều luồng trong khi một luồng ghi đang xử lý.
  - Khóa ngoại: Bật bắt buộc `PRAGMA foreign_keys = ON;`.
  - Cơ chế chờ khóa: `PRAGMA busy_timeout = 5000;` (chờ tối đa 5 giây trước khi báo lỗi).
  - Quản lý phiên bản bảng dữ liệu: Quản lý 100% bằng file migration có số thứ tự (`migrations/0001_initial.sql`, ...) do Rust thực thi tự động khi khởi động.

### 2.2 Quyết định 2: Node.js Sidecar chỉ là Adapter ngoại vi (Channel Adapters Only)
- **Chức năng duy nhất:** Node.js Sidecar chỉ đóng vai trò là "cầu nối giao thức" (Protocol Adapter) chuyển đổi giữa sự kiện mạng của các nền tảng chat bên ngoài (Zalo WebSocket/HTTP, Telegram Bot API) và các khung dữ liệu chuẩn hóa (normalized envelopes).
- **Không sở hữu trạng thái bền vững:** Sidecar hoàn toàn **stateless** đối với dữ liệu nghiệp vụ của Bòn Bon. Sidecar không lưu danh sách nhóm, không lưu lịch sử tin nhắn, không lưu cấu hình route.
- **Quản lý secrets:** Sidecar không lưu file `.env` hoặc file token trên đĩa. Khi khởi tạo phiên kết nối, Rust Core trích xuất credential từ Secure Vault trong bộ nhớ và truyền qua kênh IPC an toàn sang Sidecar; Sidecar chỉ giữ credential trong RAM của tiến trình trong suốt phiên hoạt động.

### 2.3 Quyết định 3: Giao diện React tương tác hoàn toàn qua Typed Tauri IPC Invoke
- **Không gọi trực tiếp:** Tầng UI tuyệt đối không gọi trực tiếp ra internet tới API Zalo, Telegram, hoặc thực thi câu lệnh shell hệ thống (`shell:allow-execute` bị cấm hoàn toàn).
- **Mô hình tương tác:**
  - **Commands (Yêu cầu chủ động từ UI):** Gọi thông qua `invoke('plugin:bonbon|<command_name>', payload)` có định kiểu 2 đầu (Zod schemas tại TypeScript và Serde structs tại Rust).
  - **Events (Thông báo thụ động từ Rust):** Lắng nghe qua `listen('bonbon://<event_name>')`.
  - **Nguyên tắc Reconnect-Safe:** Event từ Rust chỉ là thông báo (notification/signal) để UI biết có thay đổi. Dữ liệu hiển thị chuẩn tắc (canonical state) luôn được nạp lại thông qua câu lệnh `invoke()` khi giao diện mount hoặc reconnect, tránh tình trạng mất mát dữ liệu do drop event trên WebSocket/WebView IPC.

---

## 3. SƠ ĐỒ TIẾN TRÌNH VÀ RANH GIỚI TIN CẬY (PROCESS ARCHITECTURE & TRUST BOUNDARIES)

### 3.1 Sơ đồ kiến trúc tiến trình và các phân vùng tin cậy

```mermaid
flowchart TB
  subgraph TZ1 ["Trust Zone 1: Giao diện & Hiển thị (Tauri WebView - Least Privileged)"]
    UI["React 19 + shadcn/ui (Vite)\n- Quản lý trạng thái giao diện\n- Zod validation\n- KHÔNG giữ secret, KHÔNG gọi shell/DB"]
  end

  subgraph TZ2 ["Trust Zone 2: Nhân hệ thống đáng tin cậy (Rust Core - Highest Privileged)"]
    direction TB
    IPC_GW["Tauri IPC Gateway\n(Typed Commands & Event Emitter)"]
    AUTH["Bộ kiểm tra phân quyền\n& Ingestion Filter (Allowlist)"]
    ENG["Affiliate & Route Engine\n- URL Canonicalizer\n- Deduplication & Anti-loop"]
    QUEUE["Durable Outbox & Dispatcher\n(Job State Machine & Lease Manager)"]
    DB_MGR["SQLite Driver (sqlx, WAL)\n[SINGLE OWNER]"]
    VAULT["OS Credential Vault /\nTauri Stronghold (Secrets)"]
    SEC_AUDIT["Audit Logger\n(Redaction Filter)"]
    
    IPC_GW --> AUTH
    AUTH --> ENG
    ENG --> QUEUE
    QUEUE --> DB_MGR
    VAULT -.-> QUEUE
    SEC_AUDIT --> DB_MGR
  end

  subgraph TZ3 ["Trust Zone 3: Vùng cô lập Adapter (Node.js Sidecar - Risk-Bearing)"]
    direction TB
    SIDE_TRANS["IPC Transport (Stdin / Stdout NDJSON)\n- RequestId / Timeout / Replay Guard"]
    ADAPTER_MGR["Channel Adapter Dispatcher"]
    MOCK_AD["Mock Adapter\n(Dev & Test)"]
    ZALO_AD["Zalo Personal Adapter\n(zca-js - Gated P1)"]
    TG_AD["Telegram Bot Adapter\n(Official API - P2)"]
    GMF_AD["Zalo GMF Adapter\n(Official OA - P2)"]
    
    SIDE_TRANS --> ADAPTER_MGR
    ADAPTER_MGR --> MOCK_AD
    ADAPTER_MGR --> ZALO_AD
    ADAPTER_MGR --> TG_AD
    ADAPTER_MGR --> GMF_AD
  end

  subgraph TZ0 ["Trust Zone 0: Môi trường ngoại vi & Nền tảng bên ngoài (Untrusted External)"]
    SH_SRV["Shopee Web / CDN / API\n(Affiliate Redirection)"]
    ZL_SRV["Zalo Chat Servers"]
    TG_SRV["Telegram Bot Gateway"]
    FS_DB[("Tệp SQLite cục bộ\nbonbon.db (File System)")]
  end

  %% Tương tác qua ranh giới tin cậy
  UI <== "Ranh giới B1: Typed Tauri IPC (Invoke & Listen)" ==> IPC_GW
  QUEUE <== "Ranh giới B2: Stdin/Stdout NDJSON Pipe (Local IPC)" ==> SIDE_TRANS
  DB_MGR <== "Truy cập độc quyền SQLite" ==> FS_DB
  
  ZALO_AD <== "Ranh giới B3: HTTPS / Secure WSS (Internet)" ==> ZL_SRV
  TG_AD <== "Ranh giới B3: HTTPS (Internet)" ==> TG_SRV
  ENG <== "Ranh giới B4: Safe HTTP Resolver (SSRF Filtered)" ==> SH_SRV
```

### 3.2 Bảng phân loại ranh giới tin cậy (Trust Boundaries)

| Ranh giới | Điểm nối giữa các bên | Giao thức truyền thông | Cơ chế kiểm soát an ninh & Xác thực |
|---|---|---|---|
| **Boundary B1** | React WebView $\leftrightarrow$ Rust Core | Tauri Internal IPC (Tauri Invoke System) | Chặn toàn bộ shell/raw SQL; dữ liệu vào/ra bắt buộc qua schema Zod/Serde; CSP chặn inline/remote scripts. |
| **Boundary B2** | Rust Core $\leftrightarrow$ Node.js Sidecar | Cặp Stdin / Stdout đường ống (Pipe), định dạng Newline-Delimited JSON (NDJSON) | Điểm-nối-điểm nội bộ; **không mở bất kỳ cổng HTTP/TCP nào ra ngoài**; kiểm tra `requestId`, `eventId`, xác thực phiên bản frame; timeout nghiêm ngặt; tự động thu hồi (reap/kill) tiến trình nếu mất phản hồi. |
| **Boundary B3** | Sidecar Adapters $\leftrightarrow$ Chat Servers | HTTPS / WSS | Mã hóa TLS; xác thực qua session token/cookie lưu tạm trong RAM; không ghi token vào log file hay stdout. |
| **Boundary B4** | Rust Engine $\leftrightarrow$ Shopee Services | HTTP Client (reqwest) | Chính sách SSRF nghiêm ngặt: giới hạn chỉ các domain Shopee hợp lệ, tối đa 3 bước chuyển hướng (hops), chặn dải IP nội bộ/loopback, kích thước tối đa 1MB, timeout 5s. |

---

## 4. QUẢN LÝ DỮ LIỆU, LƯU TRỮ VÀ THỜI GIAN LƯU TRỮ (DATA RETENTION POLICY)

### 4.1 Triết lý bảo vệ quyền riêng tư người dùng
Bòn Bon Automation tuân thủ triết lý **Thu thập tối thiểu (Data Minimization)**:
- **Tuyệt đối không lưu trữ toàn bộ nội dung tin nhắn chat của các thành viên trong nhóm.**
- Chỉ lưu trữ các trường dữ liệu cần thiết phục vụ việc phát hiện deal: mã tin nhắn ngoại vi (`external_message_id`), thời điểm nhận (`received_at`), hàm băm nội dung (`content_hash`) và đoạn trích ngắn chứa URL sản phẩm (`payload_min`).
- Không lưu avatar, không lưu danh bạ cá nhân ngoài định danh nhóm phục vụ định tuyến.

### 4.2 Chính sách lưu trữ dữ liệu (Retention & Purge Schedule)

| Bảng dữ liệu | Mục đích sử dụng | Thời gian lưu trữ mặc định | Cơ chế dọn dẹp tự động |
|---|---|---|---|
| `source_messages` | Hộp thư đến ghi nhận tin chứa link deal | **7 ngày** (Cấu hình: 3 – 30 ngày) | Job dọn dẹp chạy mỗi 24h: xóa các bản ghi có `received_at < NOW() - INTERVAL`. |
| `deals` | Dữ liệu sản phẩm bóc tách và link affiliate | **30 ngày** (Cấu hình: 7 – 90 ngày) | Xóa tự động khi tin nhắn nguồn tương ứng bị xóa (CASCADE) hoặc hết hạn. |
| `publish_jobs` | Hàng đợi xuất bản (Outbox) và trạng thái duyệt | **14 ngày** đối với job đã hoàn tất (`SENT`, `CANCELLED`, `PERMANENT_FAILED`) | Giữ lại lịch sử đủ để đối soát; tự động dọn dẹp các lượt hoàn tất cũ. |
| `publish_attempts` | Chi tiết từng lần gọi gửi tin nhắn | **14 ngày** (đi kèm `publish_jobs`) | Dọn dẹp liên kết khóa ngoại CASCADE. |
| `activity_events` | Nhật ký kiểm toán hệ thống (Audit Trail) | **30 ngày** | Không lưu secrets; dọn dẹp sau 30 ngày trừ khi người dùng xuất file lưu trữ thủ công. |
| `app_settings` | Cấu hình ứng dụng và quy tắc | **Vĩnh viễn** (hoặc đến khi Reset) | Người dùng chủ động thay đổi hoặc xóa bỏ qua giao diện Cài đặt. |

### 4.3 Khả năng xóa tức thì (Instant Purge / GDPR-like Right to be Forgotten)
- Cung cấp chức năng **"Xóa dữ liệu nhóm"** tại màn hình Cài đặt: Cho phép xóa sạch toàn bộ lịch sử tin nhắn, deal và job liên quan đến một nhóm cụ thể ngay lập tức khi admin rời nhóm hoặc bị thu hồi quyền.

---

## 5. MÔ HÌNH PHÂN QUYỀN VÀ KIỂM SOÁT ĐỊNH TUYẾN (PERMISSIONS, ROUTES & LIMITS)

### 5.1 Nguyên tắc Cho phép Tường minh (Explicit Opt-In Permission Model)
Mọi nhóm chat mà tài khoản bot tham gia khi mới được phát hiện đều mặc định ở trạng thái **`UNAUTHORIZED`** (Chưa được cấp phép).
Bảng `group_permissions` là nguồn chân lý duy nhất (**authoritative source of truth**):
- **Vai trò `SOURCE`:** Nhóm được phép làm nguồn thu thập tin tức và deal.
- **Vai trò `DESTINATION`:** Nhóm được phép nhận tin nhắn xuất bản từ bot.
- **Quy tắc Ingestion Gate:** Khi Sidecar phát ra sự kiện tin nhắn mới, Rust Core kiểm tra ngay tại cửa ngõ `group_permissions`. Nếu nhóm chưa có quyền `SOURCE`, nội dung tin nhắn bị hủy ngay lập tức trong RAM; Rust chỉ ghi một dòng log tối thiểu ẩn danh (`UNAUTHORIZED_GROUP_MESSAGE_DROPPED`).

### 5.2 Ràng buộc định tuyến (Route Safety Constraints)
Mỗi quy tắc định tuyến (`Route`) quản lý việc chuyển deal từ một nhóm nguồn tới một hoặc nhiều nhóm đích phải thỏa mãn các điều kiện:
1. **Ranh giới tách biệt nguồn $\neq$ đích:** Nhóm nguồn không được đồng thời là nhóm đích trong cùng một cấu hình `CROSS_GROUP_REPUBLISH`.
2. **Chống chu trình vòng lặp (Anti-Loop Guard):** Thuật toán định tuyến kiểm tra đồ thị phụ thuộc; nghiêm cấm tạo các tuyến song song dẫn đến phản hồi lặp ($A \to B$ và $B \to A$).
3. **Bỏ qua tin nhắn từ chính mình (Self-Message Suppression):** Thuộc tính `sender_is_self == true` bị loại bỏ ngay từ đầu, ngăn chặn việc bot tự đọc tin của chính mình và phát sinh vòng lặp vô tận.

### 5.3 Giới hạn tần suất và Giờ yên lặng (Rate Limits & Quiet Hours)
Nhằm bảo vệ tài khoản bot trước các thuật toán phát hiện bất thường của nền tảng chat:
- **Khoảng trễ an toàn giữa các lượt gửi (Send Pacing):** Tối thiểu từ **3 đến 5 giây** giữa hai lần gửi liên tiếp trên cùng một tài khoản chat. Khi phát tin broadcast (P1), áp dụng jitter ngẫu nhiên từ 5 đến 15 giây giữa các nhóm đích.
- **Hạn ngạch gửi tin tối đa (Volume Caps):**
  - Tối đa không quá **20 tin nhắn/giờ/nhóm** trong chế độ tự động.
  - Tối đa không quá **100 tin nhắn/ngày/tài khoản** đối với Zalo cá nhân thử nghiệm.
- **Khung giờ yên lặng (Quiet Hours):** Cấu hình mặc định từ **23:00 đến 07:00** sáng hôm sau. Mọi deal phát sinh trong khung giờ này bắt buộc phải lưu trong hàng đợi và hoãn phát hành (`POSTPONED`) cho đến khi hết giờ yên lặng.
- **Cơ chế Phê duyệt mặc định (`Review-by-Default`):** Mọi deal sau khi chuyển đổi xong link được đưa vào trạng thái `NEEDS_REVIEW`. Admin bắt buộc phải bấm nút "Duyệt" trên giao diện mới chuyển sang hàng đợi xuất bản `QUEUED`.

---

## 6. XỬ LÝ SỰ CỐ SẬP TIẾN TRÌNH TRƯỚC VÀ SAU XUẤT BẢN (CRASH HANDLING & RESILIENCE)

### 6.1 Máy trạng thái công việc (Job State Machine)
Mọi tác vụ xuất bản tin nhắn đều tuân thủ chặt chẽ vòng đời trạng thái:

```text
  DETECTED ──> PARSED ──> NEEDS_REVIEW ──> APPROVED ──> QUEUED ──> SENDING
     │           │             │                           │           │
     ▼           ▼             ▼                           │           ├─> SENT (Đã có ACK xác nhận)
  INVALID     SKIPPED      CANCELLED                       │           ├─> RETRYABLE_FAILED (Lỗi mạng xác định)
                                                           │           ├─> PERMANENT_FAILED (Lỗi nội dung/Cấm nhóm)
                                                           │           └─> UNKNOWN_RESULT (Sập trước/trong khi chờ ACK)
                                                           ▼
                                                    RECONCILIATION UI
```

### 6.2 Phân tích chi tiết các kịch bản sập tiến trình (Crash Scenarios)

#### Kịch bản 1: Sập tiến trình TRƯỚC KHI Sidecar phát lệnh gửi (`QUEUED` hoặc `APPROVED`)
- **Tình huống:** Người dùng đã duyệt bài (`APPROVED`) hoặc bài đã vào hàng đợi (`QUEUED`), nhưng trước khi Rust gửi lệnh `DISPATCH_SEND` qua Stdin tới Sidecar thì ứng dụng bị tắt đột ngột, mất điện hoặc hệ điều hành kết thúc tiến trình.
- **Trạng thái trên DB:** Job vẫn giữ nguyên trạng thái `QUEUED` với `lease_until = NULL`.
- **Cơ chế phục hồi khi khởi động lại:**
  1. Khi ứng dụng khởi động lại, Worker tiến hành quét bảng `publish_jobs` tìm các job có trạng thái `QUEUED`.
  2. Vì chưa có bất kỳ lệnh gửi nào được phát ra ngoài mạng chat, job này an toàn 100% để tiếp tục xử lý.
  3. Không có rủi ro trùng lặp tin nhắn (Zero duplicate risk).

#### Kịch bản 2: Sập tiến trình TRONG KHI gửi hoặc TRƯỚC KHI nhận được ACK (`SENDING`)
- **Tình huống:** Rust đã phát lệnh gửi qua Stdin, Sidecar đã gửi gói tin lên máy chủ Zalo/Telegram, nhưng trước khi máy chủ chat trả về phản hồi xác nhận (ACK) thì một trong các sự cố sau xảy ra:
  - Node.js Sidecar bị crash (lỗi bộ nhớ v8, disconnect đột ngột).
  - Kết nối internet bị ngắt quãng giữa chừng.
  - Rust Core bị tắt trước khi kịp ghi nhận kết quả gửi thành công vào DB.
- **Rủi ro cốt lõi:** **Tính bất định (Ambiguity)** — Tin nhắn có thể đã được hiển thị trên nhóm chat của người dùng, hoặc có thể chưa tới được máy chủ chat. Nền tảng chat **không có cơ chế gửi tin nhắn idempotent** (không có token chống lặp tin nhắn).
- **Quy tắc xử lý bất biến (CRITICAL ARCHITECTURAL INVARIANT):**
  1. **TUYỆT ĐỐI KHÔNG TỰ ĐỘNG THỬ LẠI (NO AUTOMATIC RETRY).**
  2. Khi phát hiện lease bị quá hạn (`lease_until < NOW()`) hoặc Sidecar báo lỗi mất kết nối giữa chừng, Rust chuyển trạng thái job thành **`UNKNOWN_RESULT`**.
  3. Ghi nhận lỗi và hiển thị cảnh báo nổi bật trên giao diện `/queue` (Giao diện Đối soát - Reconciliation UI).
  4. Quản trị viên nhìn thấy thời điểm gửi, nội dung tin nhắn và nhóm đích tương ứng; admin mở điện thoại/máy tính kiểm tra thực tế trong nhóm:
     - Nếu tin nhắn **ĐÃ XUẤT HIỆN**: Admin bấm nút **"Xác nhận đã gửi"** (`Mark as Sent`) $\to$ Chuyển sang `SENT`.
     - Nếu tin nhắn **CHƯA XUẤT HIỆN**: Admin bấm nút **"Gửi lại thủ công"** (`Retry Send`) $\to$ Chuyển sang `QUEUED`.

#### Kịch bản 3: Sập tiến trình SAU KHI nhận ACK thành công từ Channel
- **Tình huống:** Sidecar đã nhận được ACK từ server chat, gửi về cho Rust qua Stdout. Rust mở transaction cập nhật:
  - `publish_jobs.status = 'SENT'`
  - Ghi nhận `publish_attempts.result = 'SUCCESS'`, lưu mã `channel_ack_id`.
  - Tạo sự kiện trong `activity_events`.
- **Cơ chế:** Toàn bộ quá trình chuyển trạng thái được bao bọc trong một Database Transaction duy nhất của SQLite. Nếu sập trước khi commit, cơ chế phục hồi Kịch bản 2 sẽ kích hoạt bảo vệ. Nếu đã commit, trạng thái `SENT` được bảo toàn bền vững trên đĩa.

#### Kịch bản 4: Xử lý Job độc (Poison Job) và Lỗi vĩnh viễn
- Các lỗi thuộc nhóm: Tài khoản bị chặn gửi tin, nhóm đích đã bị giải tán, định dạng tin nhắn bị máy chủ từ chối $\to$ Đánh dấu ngay thành **`PERMANENT_FAILED`**.
- Không đưa vào hàng đợi thử lại; ghi nhật ký kiểm toán nguyên nhân cụ thể để admin nắm bắt.

---

## 7. ĐỐI CHIẾU QUYẾT ĐỊNH XÁC NHẬN VÀ CÁC GIẢ ĐỊNH / ĐIỂM MỞ (DECISION MATRIX)

| Hạng mục kiến trúc | Trạng thái kỹ thuật | Căn cứ tài liệu & Ranh giới |
|---|---|---|
| **Chủ sở hữu SQLite duy nhất** | **XÁC NHẬN (CONFIRMED)** | Rust (`sqlx`) độc quyền quản lý DB; cấm Tauri SQL plugin và cấm DB access từ Sidecar. |
| **Giao tiếp Rust $\leftrightarrow$ Sidecar** | **XÁC NHẬN (CONFIRMED)** | Stdin/Stdout NDJSON frame định kiểu; không mở cổng HTTP/TCP nội bộ. |
| **Nguyên tắc Duyệt trước khi đăng** | **XÁC NHẬN (CONFIRMED)** | Mặc định `approval_required=true`; job vào `NEEDS_REVIEW` trước khi phát hành. |
| **Cấm auto-retry khi mất ACK** | **XÁC NHẬN (CONFIRMED)** | Chuyển `UNKNOWN_RESULT`, bắt buộc người dùng đối soát qua UI, không tự động bắn lại tin. |
| **Hệ điều hành mục tiêu chính** | **GIẢ ĐỊNH (ASSUMPTION)** | Mặc định coi **Windows x64** là đích chính, không ngăn cản biên dịch trên macOS (hiện đang dev trên macOS). |
| **Độ ổn định Zalo cá nhân (`zca-js`)** | **GIẢ ĐỊNH CÓ RỦI RO (RISK-BEARING)** | Thư viện dịch ngược không chính thức; tiềm ẩn nguy cơ thay đổi giao thức từ Zalo; chỉ dùng cho tài khoản thử nghiệm. |
| **Cơ chế đăng nhập QR Zalo** | **ĐIỂM MỞ (OPEN POINT)** | Thời gian sống của QR code và tần suất phiên cần làm mới phụ thuộc hoàn toàn vào chính sách máy chủ Zalo tại thời điểm chạy. |
| **Thời gian lưu cookie Shopee** | **ĐIỂM MỞ (UNVERIFIED / SOURCE-DEPENDENT)** | Không khẳng định con số cố định 7 ngày hay 30 ngày trong kiến trúc lõi; phụ thuộc vào chính sách của từng chiến dịch Shopee Affiliate. |

---

## 8. KẾT LUẬN & TÁC ĐỘNG KIẾN TRÚC (CONSEQUENCES)

- **Ưu điểm kiến trúc (Pros):**
  - Đảm bảo tính toàn vẹn dữ liệu 100%, không bao giờ gặp lỗi SQLite Lock do nhiều tiến trình tranh chấp.
  - Cách ly rủi ro hoàn toàn: Nếu thư viện Node.js bị lỗi hoặc crash, dữ liệu tài khoản và database lõi vẫn an toàn tuyệt đối.
  - Bảo vệ tối đa uy tín cộng đồng của người dùng nhờ cơ chế chặn spam lặp tin khi gặp sự cố crash mạng.
- **Đánh đổi kiến trúc (Trade-offs):**
  - Cần duy trì các lớp chuyển đổi kiểu dữ liệu (DTO contracts) đồng bộ giữa TypeScript (Zod) và Rust (Serde).
  - Người dùng phải chấp nhận thêm một thao tác đối soát thủ công nếu xảy ra sự cố sập mạng đúng tích tắc đang gửi tin nhắn.
