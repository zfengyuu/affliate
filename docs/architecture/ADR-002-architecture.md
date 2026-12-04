# ADR-002: Kiến trúc tiến trình, Quyền sở hữu dữ liệu và Ranh giới tin cậy (Process Architecture, Data Ownership, and Trust Boundaries)

**Mã tài liệu:** `ADR-002`  
**Ngày:** 2026-11-16 (Bản sửa đổi soát xét nguồn)  
**Trạng thái:** `ACCEPTED` (Đặc tả thiết kế kiến trúc và mô hình đe dọa)  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T04` — ADR kiến trúc & threat model  
**Tham chiếu gốc:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md), [`docs/GLOSSARY.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/GLOSSARY.md), [`docs/decisions/ADR-001-toolchain.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/decisions/ADR-001-toolchain.md), [`docs/OPENBOT_PROTOCOL.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/OPENBOT_PROTOCOL.md)

---

## 1. BỐI CẢNH & MỤC TIÊU THIẾT KẾ (CONTEXT & OBJECTIVES)

### 1.1 Bối cảnh hệ thống
**Bòn Bon Automation** là ứng dụng desktop cục bộ (**Local-first Desktop Application**) phục vụ quản trị viên tiếp thị liên kết (Affiliate Marketing) trên các nền tảng chat (Zalo, Telegram) với sàn thương mại điện tử hạt nhân là **Shopee**.

Hệ thống bao gồm 3 phân vùng công nghệ kết hợp:
1. **Frontend UI:** Xây dựng bằng `React 19` + `TypeScript` + `Vite` + `shadcn/ui preset b0` (Tailwind CSS v4).
2. **Desktop Core Host:** `Tauri v2` viết bằng `Rust stable`, quản lý vòng đời ứng dụng native, bảo mật và tương tác hệ điều hành.
3. **Channel Adapters (Node.js Sidecar):** Tiến trình phụ trợ viết bằng `Node.js` / `TypeScript` đóng gói binary độc lập, chạy các thư viện giao tiếp mạng chat (đặc biệt là thư viện Zalo cá nhân `zca-js` và Telegram Bot API).

### 1.2 Các vấn đề kiến trúc cần giải quyết
- **Nguy cơ tranh chấp dữ liệu (Double DB Ownership):** Tránh tình trạng cả tầng Rust (`sqlx`) lẫn tầng Frontend (Tauri SQL plugin) hoặc Node.js sidecar (Prisma / ORM) cùng mở kết nối ghi vào SQLite cục bộ, gây xung đột khóa (database locked), phá vỡ tính toàn vẹn nghiệp vụ và vi phạm phân quyền bảo mật.
- **Ranh giới tin cậy và kiểm soát rủi ro mạng (Trust Boundaries):** Thư viện Zalo cá nhân (`zca-js`) là phần mềm kết nối phi chính thức (unofficial reverse-engineered), tiềm ẩn lỗi bộ nhớ, rò rỉ kết nối hoặc rủi ro khóa tài khoản; cần phải phân định ranh giới giữa tiến trình này với dữ liệu cốt lõi và secrets.
- **Tính phi đối xứng trong gửi tin (At-least-once vs Idempotency):** Các nền tảng chat bên ngoài không hỗ trợ token idempotency khi gửi tin nhắn; nếu tiến trình gửi gặp sự cố (crash) khi đang gửi, việc tự động thử lại (auto-retry) mù quáng có nguy cơ dẫn đến gửi lặp tin nhắn, ảnh hưởng đến người dùng và tài khoản.
- **Quyền riêng tư & tuân thủ dữ liệu:** Ngăn chặn việc thu thập dữ liệu tùy tiện từ các nhóm chat công cộng/cá nhân mà không có sự đồng ý rõ ràng (unsolicited scraping).

---

## 2. QUYẾT ĐỊNH KIẾN TRÚC CỐT LÕI (CORE ARCHITECTURAL DECISIONS)

### 2.1 Quyết định 1: Rust là chủ sở hữu duy nhất của Cơ sở dữ liệu và Hàng đợi (Single DB & Queue Ownership)
- **Quy định bất biến:** Khối **Rust Core** (`src-tauri/src/db/`) là thực thể **duy nhất** được quyền mở kết nối đọc/ghi trực tiếp tới tệp cơ sở dữ liệu SQLite (`bonbon.db`) thông qua thư viện `sqlx`.
- **Cấm hoàn toàn theo quy ước kiến trúc:**
  - Không cài đặt hoặc kích hoạt plugin `@tauri-apps/plugin-sql` tại tầng frontend React.
  - Không nhúng Prisma, TypeORM, Better-SQLite3 hay bất kỳ thư viện truy cập database nào vào tiến trình Node.js Sidecar.
- **Cấu hình SQLite chuẩn hóa:**
  - Chế độ ghi: `WAL` (Write-Ahead Logging) hỗ trợ xử lý đọc đồng thời trong khi luồng ghi đang thao tác.
  - Khóa ngoại: Bật bắt buộc `PRAGMA foreign_keys = ON;`.
  - Cơ chế chờ khóa: `PRAGMA busy_timeout = 5000;` (chờ tối đa 5 giây trước khi báo lỗi bận).
  - Quản lý phiên bản bảng dữ liệu: Quản lý tập trung bằng các tệp migration tuần tự (`migrations/0001_initial.sql`, ...) do Rust thực thi khi khởi động.

### 2.2 Quyết định 2: Node.js Sidecar chỉ là Adapter ngoại vi (Channel Adapters Only)
- **Chức năng:** Node.js Sidecar đóng vai trò là "cầu nối giao thức" (Protocol Adapter) chuyển đổi giữa sự kiện mạng của các nền tảng chat bên ngoài (Zalo WebSocket/HTTP, Telegram Bot API) và các khung dữ liệu chuẩn hóa (normalized envelopes).
- **Không sở hữu trạng thái bền vững:** Sidecar được thiết kế **stateless** đối với dữ liệu nghiệp vụ của Bòn Bon. Sidecar không lưu danh sách nhóm, không lưu lịch sử tin nhắn, không lưu cấu hình route trên đĩa.
- **Quản lý secrets:** Sidecar không đọc tệp cấu hình chứa secret trực tiếp từ đĩa. Khi khởi tạo phiên kết nối, Rust Core trích xuất credential từ Secure Vault trong bộ nhớ và truyền qua kênh IPC an toàn sang Sidecar; Sidecar chỉ giữ credential trong RAM của tiến trình trong suốt phiên hoạt động.
- **Ranh giới bảo vệ & Giới hạn Sandbox:** Sự cô lập giữa Rust Core và Sidecar ở phiên bản MVP dựa trên **quy ước kiến trúc và quản lý phụ thuộc (Architectural & Dependency Convention)**, không phải là một Sandbox cấp hệ điều hành (OS-level Sandbox). Cả hai tiến trình đều chạy dưới cùng quyền của người dùng desktop (same OS user space). Defense-in-depth dựa trên việc không giao đường dẫn database cho Sidecar và Rust đóng vai trò Gateway xác thực dữ liệu đầu vào.

### 2.3 Quyết định 3: Giao diện React tương tác hoàn toàn qua Typed Tauri IPC Invoke
- **Không gọi trực tiếp:** Tầng UI không gọi trực tiếp ra internet tới API Zalo, Telegram, và không thực thi câu lệnh shell hệ thống tùy ý (`shell:allow-execute` bị cấm).
- **Mô hình tương tác:**
  - **Commands (Yêu cầu chủ động từ UI):** Gọi thông qua `invoke('plugin:bonbon|<command_name>', payload)` có định kiểu 2 đầu (Zod schemas tại TypeScript và Serde structs tại Rust).
  - **Events (Thông báo thụ động từ Rust):** Lắng nghe qua `listen('bonbon://<event_name>')`.
  - **Nguyên tắc Reconnect-Safe:** Event từ Rust chỉ là thông báo (notification/signal) để UI biết có thay đổi. Dữ liệu hiển thị chuẩn tắc (canonical state) luôn được nạp lại thông qua câu lệnh `invoke()` khi giao diện mount hoặc reconnect, tránh tình trạng mất mát dữ liệu do drop event trên kênh truyền nội bộ.

---

## 3. SƠ ĐỒ TIẾN TRÌNH VÀ RANH GIỚI TIN CẬY (PROCESS ARCHITECTURE & TRUST BOUNDARIES)

### 3.1 Sơ đồ kiến trúc tiến trình và các phân vùng tin cậy

```mermaid
flowchart TB
  subgraph TZ1 ["Trust Zone 1: Giao diện & Hiển thị (Tauri WebView - Least Privileged)"]
    UI["React 19 + shadcn/ui (Vite)\n- Quản lý trạng thái giao diện\n- Zod validation\n- Không giữ secret, Không gọi shell/DB trực tiếp"]
  end

  subgraph TZ2 ["Trust Zone 2: Nhân hệ thống (Rust Core - Highest Privileged)"]
    direction TB
    IPC_GW["Tauri IPC Gateway\n(Typed Commands & Event Emitter)"]
    AUTH["Bộ kiểm tra phân quyền\n& Ingestion Filter (Allowlist)"]
    ENG["Affiliate & Route Engine\n- URL Canonicalizer\n- Deduplication & Anti-loop"]
    QUEUE["Durable Outbox & Dispatcher\n(Job State Machine & Lease Manager)"]
    DB_MGR["SQLite Driver (sqlx, WAL)\n[SINGLE OWNER]"]
    VAULT["OS Credential Vault /\nTauri Stronghold (Secrets - Thiết kế mục tiêu)"]
    SEC_AUDIT["Audit Logger\n(Redaction Filter - Thiết kế mục tiêu)"]
    
    IPC_GW --> AUTH
    AUTH --> ENG
    ENG --> QUEUE
    QUEUE --> DB_MGR
    VAULT -.-> QUEUE
    SEC_AUDIT --> DB_MGR
  end

  subgraph TZ3 ["Trust Zone 3: Vùng Adapter (Node.js Sidecar - Risk-Bearing, Code-Isolated)"]
    direction TB
    SIDE_TRANS["IPC Transport (Stdin / Stdout NDJSON)\n- RequestId / Timeout / Replay Guard"]
    ADAPTER_MGR["Channel Adapter Dispatcher"]
    MOCK_AD["Mock Adapter\n(Dev & Test)"]
    ZALO_AD["Zalo Personal Adapter\n(zca-js - Gated P1, Unofficial)"]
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
  QUEUE <== "Ranh giới B2: Stdin/Stdout NDJSON Pipe (Local IPC, No open network port)" ==> SIDE_TRANS
  DB_MGR <== "Truy cập độc quyền SQLite" ==> FS_DB
  
  ZALO_AD <== "Ranh giới B3: HTTPS / Secure WSS (Internet)" ==> ZL_SRV
  TG_AD <== "Ranh giới B3: HTTPS (Internet)" ==> TG_SRV
  ENG <== "Ranh giới B4: Safe HTTP Resolver (SSRF Filtered)" ==> SH_SRV
```

### 3.2 Bảng phân loại ranh giới tin cậy (Trust Boundaries)

| Ranh giới | Điểm nối giữa các bên | Giao thức truyền thông | Cơ chế kiểm soát an ninh & Xác thực |
|---|---|---|---|
| **Boundary B1** | React WebView $\leftrightarrow$ Rust Core | Tauri Internal IPC (Tauri Invoke System) | Chặn toàn bộ shell/raw SQL; dữ liệu vào/ra bắt buộc qua schema Zod/Serde; CSP chặn inline/remote scripts. |
| **Boundary B2** | Rust Core $\leftrightarrow$ Node.js Sidecar | Cặp Stdin / Stdout đường ống (Pipe), định dạng Newline-Delimited JSON (NDJSON) | Điểm-nối-điểm nội bộ; **không mở cổng HTTP/TCP lắng nghe ra ngoài**; kiểm tra `requestId`, `eventId`, xác thực phiên bản frame; timeout; tự động thu hồi (reap/kill) tiến trình nếu mất phản hồi. |
| **Boundary B3** | Sidecar Adapters $\leftrightarrow$ Chat Servers | HTTPS / WSS | Mã hóa TLS; xác thực qua session token/cookie lưu tạm trong RAM; không ghi token vào log file hay stdout. |
| **Boundary B4** | Rust Engine $\leftrightarrow$ Shopee Services | HTTP Client (reqwest) | Chính sách SSRF thiết kế mục tiêu: giới hạn tên miền Shopee hợp lệ, tối đa 3 bước chuyển hướng (hops), chặn dải IP nội bộ/loopback, kích thước tối đa 1MB, timeout 5s. |

---

## 4. QUẢN LÝ DỮ LIỆU, LƯU TRỮ VÀ THỜI GIAN LƯU TRỮ (DATA RETENTION POLICY)

### 4.1 Định hướng bảo vệ quyền riêng tư người dùng
Theo nguyên tắc kiến trúc tại [`MASTER_PLAN.md:5.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md):
- **Không lưu trữ toàn bộ nội dung tin nhắn chat riêng tư của các thành viên trong nhóm.**
- Chỉ lưu trữ các trường dữ liệu cần thiết phục vụ việc phát hiện deal: mã tin nhắn ngoại vi (`external_message_id`), thời điểm nhận (`received_at`), hàm băm nội dung (`content_hash`) và đoạn trích ngắn chứa URL sản phẩm (`payload_min`).
- Cung cấp cấu hình lưu trữ có thể tùy biến và hỗ trợ xóa tức thì (`configurable retention; allow immediate delete`).

### 4.2 Chính sách lưu trữ dữ liệu (Retention & Purge Schedule — Tham số đề xuất)

> [!NOTE]
> Các khoảng thời gian dưới đây là **tham số cấu hình đề xuất mặc định (proposed default presets)** nhằm làm cơ sở thiết kế schema tại `P00-T05` và triển khai tại `P02`. Các con số này có thể cấu hình được và sẽ được quyết định chi tiết theo nhu cầu sử dụng thực tế:

| Bảng dữ liệu | Mục đích sử dụng | Thời hạn lưu trữ đề xuất | Cơ chế dọn dẹp dự kiến |
|---|---|---|---|
| `source_messages` | Hộp thư đến ghi nhận tin chứa link deal | **7 ngày** (cấu hình mặc định tham chiếu) | Job dọn dẹp định kỳ xóa các bản ghi có `received_at < NOW() - INTERVAL`. |
| `deals` | Dữ liệu sản phẩm bóc tách và link affiliate | **30 ngày** (cấu hình mặc định tham chiếu) | Xóa tự động khi tin nhắn nguồn tương ứng bị xóa hoặc hết hạn. |
| `publish_jobs` | Hàng đợi xuất bản (Outbox) và trạng thái duyệt | **14 ngày** đối với job đã hoàn tất (`SENT`, `CANCELLED`, `PERMANENT_FAILED`) | Giữ lại lịch sử đủ để đối soát; tự động dọn dẹp các lượt hoàn tất cũ. |
| `publish_attempts` | Chi tiết từng lần gọi gửi tin nhắn | **14 ngày** (đi kèm `publish_jobs`) | Dọn dẹp liên kết khóa ngoại CASCADE. |
| `activity_events` | Nhật ký kiểm toán hệ thống (Audit Trail) | **30 ngày** (cấu hình mặc định tham chiếu) | Không lưu secrets; dọn dẹp định kỳ trừ khi người dùng xuất file lưu trữ thủ công. |
| `app_settings` | Cấu hình ứng dụng và quy tắc | **Theo vòng đời ứng dụng** | Người dùng chủ động thay đổi hoặc xóa bỏ qua giao diện Cài đặt. |

### 4.3 Khả năng xóa tức thì (Instant Purge / Xóa dữ liệu tức thì)
- Cung cấp chức năng cho phép xóa toàn bộ dữ liệu lịch sử liên quan đến một nhóm cụ thể theo yêu cầu quản trị viên khi rời nhóm hoặc hủy ủy quyền.

---

## 5. MÔ HÌNH PHÂN QUYỀN VÀ KIỂM SOÁT ĐỊNH TUYẾN (PERMISSIONS, ROUTES & LIMITS)

### 5.1 Nguyên tắc Cho phép Tường minh (Explicit Opt-In Permission Model)
Mọi nhóm chat mà tài khoản bot tham gia khi mới được phát hiện đều mặc định ở trạng thái **`UNAUTHORIZED`** (Chưa được cấp phép).
Bảng `group_permissions` là nguồn chân lý duy nhất (**authoritative source of truth**):
- **Vai trò `SOURCE`:** Nhóm được phép làm nguồn thu thập tin tức và deal.
- **Vai trò `DESTINATION`:** Nhóm được phép nhận tin nhắn xuất bản từ bot.
- **Quy tắc Ingestion Gate:** Khi Sidecar phát ra sự kiện tin nhắn mới, Rust Core kiểm tra tại cửa ngõ `group_permissions`. Nếu nhóm chưa có quyền `SOURCE`, nội dung tin nhắn bị hủy trong RAM; Rust chỉ ghi nhận sự kiện tối thiểu ẩn danh.

### 5.2 Ràng buộc định tuyến (Route Safety Constraints)
Mỗi quy tắc định tuyến (`Route`) quản lý việc chuyển deal từ một nhóm nguồn tới một hoặc nhiều nhóm đích phải thỏa mãn các điều kiện:
1. **Ranh giới tách biệt nguồn $\neq$ đích:** Nhóm nguồn không được đồng thời là nhóm đích trong cùng một cấu hình `CROSS_GROUP_REPUBLISH`.
2. **Chống chu trình vòng lặp (Anti-Loop Guard):** Thuật toán định tuyến kiểm tra đồ thị phụ thuộc; nghiêm cấm tạo các tuyến song song dẫn đến phản hồi lặp ($A \to B$ và $B \to A$).
3. **Bỏ qua tin nhắn từ chính mình (Self-Message Suppression):** Thuộc tính `sender_is_self == true` bị loại bỏ ngay từ đầu, ngăn chặn việc bot xử lý tin do chính mình phát ra.

### 5.3 Giới hạn tần suất và Khung giờ yên lặng (Rate Limits & Quiet Hours — Tham số đề xuất)
Theo quy định tại [`MASTER_PLAN.md:5.1`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), cấu trúc `routes` chứa trường `quiet_hours` và `rate_config_json`. Mục tiêu của cơ chế này là tuân thủ giới hạn kỹ thuật của nền tảng và ổn định I/O cục bộ (không nhằm mục đích né tránh kiểm duyệt nền tảng):
- **Khoảng giãn cách kỹ thuật giữa các lượt gửi (Send Pacing — Tham số đề xuất):** Mặc định giãn cách tối thiểu từ **3 đến 5 giây** giữa hai lần gửi liên tiếp trên cùng một tài khoản chat. Khi phát tin broadcast (P1), áp dụng độ trễ điều độ tuần tự giữa các nhóm đích.
- **Hạn ngạch gửi tin tham chiếu (Volume Caps — Tham số đề xuất):**
  - Mức trần cấu hình mặc định tham khảo: tối đa 20 tin nhắn/giờ/nhóm trong chế độ tự động và 100 tin nhắn/ngày/tài khoản thử nghiệm (có thể điều chỉnh trong cài đặt).
- **Khung giờ yên lặng (Quiet Hours — Tham số đề xuất):** Khung giờ mặc định tham chiếu từ **23:00 đến 07:00** sáng hôm sau. Mọi deal phát sinh trong khung giờ này được giữ lại trong hàng đợi và hoãn phát hành cho đến khi hết giờ yên lặng nếu tùy chọn này được kích hoạt.
- **Cơ chế Phê duyệt mặc định (`Review-by-Default`):** Mọi deal sau khi chuyển đổi xong link được đưa vào trạng thái `NEEDS_REVIEW`. Quản trị viên chủ động duyệt trên giao diện trước khi job chuyển sang hàng đợi xuất bản `QUEUED`.

---

## 6. XỬ LÝ SỰ CỐ SẬP TIẾN TRÌNH TRƯỚC VÀ SAU XUẤT BẢN (CRASH HANDLING & RESILIENCE)

### 6.1 Máy trạng thái công việc (Job State Machine)
Mọi tác vụ xuất bản tin nhắn đều tuân thủ vòng đời trạng thái:

```text
  DETECTED ──> PARSED ──> NEEDS_REVIEW ──> APPROVED ──> QUEUED ──> SENDING
     │           │             │                           │           │
     ▼           ▼             ▼                           │           ├─> SENT (Đã có ACK xác nhận)
  INVALID     SKIPPED      CANCELLED                       │           ├─> RETRYABLE_FAILED (Lỗi mạng xác định rõ)
                                                           │           ├─> PERMANENT_FAILED (Lỗi nội dung/Cấm nhóm)
                                                           │           └─> UNKNOWN_RESULT (Sập trước/trong khi chờ ACK)
                                                           ▼
                                                    RECONCILIATION UI
```

### 6.2 Phân tích các kịch bản sập tiến trình (Crash Scenarios)

#### Kịch bản 1: Sập tiến trình TRƯỚC KHI dispatch sang Sidecar (`QUEUED` hoặc `APPROVED`)
- **Tình huống:** Người dùng đã duyệt bài (`APPROVED`) hoặc bài đã vào hàng đợi (`QUEUED`), nhưng trước khi Rust gửi lệnh dispatch qua Stdin tới Sidecar thì ứng dụng bị tắt đột ngột hoặc mất nguồn.
- **Điều kiện phục hồi an toàn:**
  1. Khi ứng dụng khởi động lại, Worker quét bảng `publish_jobs`.
  2. **Chỉ được tiếp tục xử lý tự động khi durable state (dữ liệu bền vững trong SQLite) chứng minh rằng lệnh gửi chưa từng được dispatch**: `status = 'QUEUED'`, `lease_until` là NULL hoặc đã hết hạn, và không tồn tại bản ghi `publish_attempts` tương ứng cho lần gửi này.
  3. Khi thỏa mãn điều kiện trên, job được nạp lại vào hàng đợi an toàn để điều độ bình thường.

#### Kịch bản 2: Sập tiến trình TRONG KHI gửi hoặc TRƯỚC KHI nhận được ACK (`SENDING`)
- **Tình huống:** Rust đã phát lệnh gửi qua Stdin, Sidecar đã gửi gói tin lên máy chủ chat, nhưng trước khi máy chủ chat trả về phản hồi xác nhận (ACK) thì một trong các sự cố sau xảy ra:
  - Node.js Sidecar bị crash hoặc mất kết nối mạng.
  - Rust Core bị tắt trước khi kịp ghi nhận kết quả gửi thành công vào DB.
- **Rủi ro:** Các nền tảng chat bên ngoài không hỗ trợ token gửi tin idempotent; việc tự động gửi lại có nguy cơ gây lặp tin nhắn.
- **Quy tắc xử lý:**
  1. **KHÔNG TỰ ĐỘNG THỬ LẠI (NO AUTOMATIC RETRY):** Hệ thống không kích hoạt cơ chế auto-retry khi job ở trạng thái chưa rõ kết quả gửi.
  2. Khi phát hiện lease bị quá hạn (`lease_until < NOW()`) hoặc Sidecar báo lỗi mất kết nối giữa chừng, Rust chuyển trạng thái job thành **`UNKNOWN_RESULT`**.
  3. Hiển thị cảnh báo trên giao diện `/queue` (Giao diện Đối soát - Reconciliation UI).
  4. Quản trị viên đối chiếu thực tế trong nhóm chat để xử lý:
     - Nếu tin nhắn **ĐÃ XUẤT HIỆN**: Bấm **"Xác nhận đã gửi"** (`Mark as Sent`) $\to$ Chuyển sang `SENT`.
     - If tin nhắn **CHƯA XUẤT HIỆN**: Bấm **"Gửi lại thủ công"** (`Retry Send`) $\to$ Đưa lại vào `QUEUED`.

#### Kịch bản 3: Sập tiến trình SAU KHI nhận ACK thành công từ Channel
- **Tình huống:** Sidecar đã nhận được ACK từ server chat, gửi về cho Rust qua Stdout.
- **Cơ chế:** Toàn bộ quá trình chuyển trạng thái được bao bọc trong một Database Transaction của SQLite (`publish_jobs.status = 'SENT'`, ghi nhận `publish_attempts.result = 'SUCCESS'`). Nếu sập trước khi commit, cơ chế phục hồi Kịch bản 2 sẽ kích hoạt. Nếu đã commit, trạng thái `SENT` được bảo toàn trên đĩa.

#### Kịch bản 4: Xử lý Job lỗi vĩnh viễn (Permanent Failure)
- Các lỗi thuộc nhóm: Tài khoản bị chặn gửi tin, nhóm đích đã bị giải tán, định dạng tin nhắn bị máy chủ từ chối $\to$ Đánh dấu thành **`PERMANENT_FAILED`**.
- Không đưa vào hàng đợi thử lại; ghi nhật ký kiểm toán nguyên nhân cụ thể để quản trị viên xử lý.

---

## 7. ĐỐI CHIẾU QUYẾT ĐỊNH XÁC NHẬN VÀ CÁC GIẢ ĐỊNH / ĐIỂM MỞ (DECISION MATRIX)

| Hạng mục kiến trúc | Trạng thái kỹ thuật | Căn cứ tài liệu & Ranh giới |
|---|---|---|
| **Chủ sở hữu SQLite duy nhất** | **XÁC NHẬN (CONFIRMED)** | Rust (`sqlx`) độc quyền quản lý DB; cấm Tauri SQL plugin và cấm DB access từ Sidecar theo quy ước kiến trúc. |
| **Giao tiếp Rust $\leftrightarrow$ Sidecar** | **XÁC NHẬN (CONFIRMED)** | Stdin/Stdout NDJSON frame định kiểu; không mở cổng HTTP/TCP nội bộ. |
| **Nguyên tắc Duyệt trước khi đăng** | **XÁC NHẬN (CONFIRMED)** | Mặc định `approval_required=true`; job vào `NEEDS_REVIEW` trước khi phát hành. |
| **Không auto-retry khi mất ACK** | **XÁC NHẬN (CONFIRMED)** | Chuyển `UNKNOWN_RESULT`, yêu cầu đối soát qua UI, không tự động gửi lại. |
| **Hệ điều hành mục tiêu chính** | **GIẢ ĐỊNH (ASSUMPTION)** | Mặc định coi **Windows x64** là đích chính trong kế hoạch phát hành, không ngăn cản biên dịch trên macOS (môi trường phát triển hiện tại). |
| **Độ ổn định Zalo cá nhân (`zca-js`)** | **GIẢ ĐỊNH CÓ RỦI RO (RISK-BEARING)** | Thư viện dịch ngược không chính thức; tiềm ẩn nguy cơ thay đổi giao thức; chỉ dùng cho tài khoản thử nghiệm. |
| **Cơ chế đăng nhập QR Zalo** | **ĐIỂM MỞ (OPEN POINT)** | Thời gian sống của QR code và tần suất phiên cần làm mới phụ thuộc vào chính sách máy chủ Zalo tại thời điểm chạy. |
| **Thời gian lưu cookie Shopee** | **ĐIỂM MỞ (UNVERIFIED / SOURCE-DEPENDENT)** | Không khẳng định con số cố định 7 ngày hay 30 ngày trong kiến trúc lõi; phụ thuộc vào chính sách của từng chiến dịch Shopee Affiliate. |
| **Ranh giới OS Sandbox cho Sidecar** | **ĐIỂM MỞ KIẾN TRÚC (OPEN TRADEOFF)** | MVP áp dụng ranh giới mã nguồn và dependency; chưa triển khai sandbox cấp hệ điều hành (chroot/AppContainer). |

---

## 8. KẾT LUẬN & ĐÁNH ĐỔI KIẾN TRÚC (CONSEQUENCES & TRADE-OFFS)

- **Ưu điểm kiến trúc:**
  - Loại trừ nguy cơ xung đột ghi SQLite nhờ quy ước một chủ sở hữu duy nhất (`sqlx`).
  - Phân tách vai trò rõ ràng: Lỗi trong thư viện adapter Node.js không làm hỏng tiến trình chính và không trực tiếp truy cập vào cơ sở dữ liệu.
  - Ngăn ngừa tình trạng gửi lặp tin nhắn diện rộng khi gặp sự cố crash mạng.
- **Đánh đổi & Giới hạn:**
  - Cần duy trì các lớp chuyển đổi kiểu dữ liệu (DTO contracts) đồng bộ giữa TypeScript (Zod) và Rust (Serde).
  - Không có Sandbox cấp HĐH ở MVP: Nếu Sidecar bị tấn công RCE hoàn toàn, việc bảo vệ hệ thống tệp phụ thuộc vào quyền hạn của tài khoản người dùng trên HĐH.
  - Cần thao tác đối soát thủ công từ người dùng khi xảy ra sự cố mạng ở trạng thái `UNKNOWN_RESULT`.

### Telegram Bot API trên macOS

Telegram sử dụng grammY trong Node sidecar và Keychain do Rust quản lý. Kênh cấp thông tin xác thực là socket macOS riêng của tiến trình con. Định dạng JSONL vẫn chỉ mang dữ liệu đã chuẩn hóa và định danh tương quan. Web chạy trong trình duyệt hiển thị dữ liệu mô phỏng. Windows được hoãn.

Bot nhận cập nhật bằng long polling sau khi người dùng bật lắng nghe. Nhóm xuất hiện qua cập nhật thành viên hoặc tin nhắn bot được phép nhận. Ứng dụng lưu nhóm mới ở trạng thái chưa cấp quyền. Việc nhận tin tuân theo quyền nguồn của từng nhóm và xử lý giao dịch trước khi xác nhận cập nhật. Hàng đợi kiểm tra quyền gửi của đúng tài khoản và nhóm ngay trước khi gửi. Khi nhận cập nhật bot rời nhóm, ứng dụng thu hồi quyền đã lưu cho nhóm đó trước khi cho gửi tiếp. Kết nối tài khoản chưa mở quyền gửi. Sau khi bật lắng nghe hoặc khôi phục polling, sidecar đợi xử lý xong các cập nhật đang chờ và kiểm tra trạng thái thành viên hiện tại của bot trước mỗi lần gửi.

Telegram chỉ giữ cập nhật tối đa 24 giờ. Rust lưu mốc polling theo tài khoản sau khi các cập nhật đang chờ đã được xử lý. Nếu chưa có mốc hợp lệ hoặc mốc đã cũ từ 23 giờ, Rust thu hồi quyền nhóm cũ trước khi xử lý cập nhật và mở lại gửi. Người vận hành phải cấp quyền lại cho từng nhóm. Với quyền hai chiều, sidecar kiểm tra lại hạn quyền sau khi xác minh thành viên, ngay trước lệnh gửi.

Trên macOS, khôi phục bản sao lưu đợi lượt gửi và sự kiện Telegram đang xử lý hoàn tất, rồi thay tiến trình kết nối trước khi nạp dữ liệu. Bản sao lưu không mang mốc polling đang hoạt động. Sau khi khôi phục, người vận hành cần kết nối lại Telegram, cấp lại quyền cho nhóm và bật lại gửi.

Cho lần triển khai này, tin gửi hướng tới nhóm hoặc supergroup ở vị trí mặc định. Nguồn tin hỗ trợ văn bản bot nhận được theo quyền và chế độ riêng tư của Telegram. Sau khi cấu hình webhook cho bot, phải dùng một bot khác hoặc bỏ webhook theo quyết định của người quản trị trước khi ứng dụng có thể polling.
