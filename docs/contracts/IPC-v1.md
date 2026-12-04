# ĐẶC TẢ GIAO DIỆN IPC & HỢP ĐỒNG DỮ LIỆU V1 (IPC-v1 SPECIFICATION)

**Mã tài liệu:** `DOC-CONTRACT-001`  
**Phiên bản:** `1.0.0` (Bản hợp đồng chuẩn hóa UI, Rust Core và Node Sidecar)  
**Ngày ban hành:** 2026-11-16  
**Trạng thái:** `APPROVED` (Đặc tả hợp đồng kỹ thuật mục tiêu)  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T05` — Thiết kế schema data + IPC v1  
**Tham chiếu kỹ thuật:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`docs/PRD.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/PRD.md), [`docs/architecture/ADR-002-architecture.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md), [`docs/security/THREAT_MODEL.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/security/THREAT_MODEL.md)

---

## 1. TỔNG QUAN VÀ NGUYÊN TẮC THIẾT KẾ (DESIGN PRINCIPLES)

Tài liệu này xác lập **Hợp đồng dữ liệu (Data Contracts)** và **Giao thức truyền thông liên tiến trình (IPC Interface)** phiên bản `v1` cho ứng dụng **Bòn Bon Automation**. Hợp đồng này là căn cứ duy nhất để liên kết 3 thành phần chính của hệ thống:
1. **React UI (Frontend):** WebView giao diện người dùng (React 19 + shadcn b0 preset).
2. **Rust Core (Backend):** Nhân hệ thống Tauri v2, chủ sở hữu duy nhất của cơ sở dữ liệu SQLite cục bộ (`bonbon.db`), quản lý hàng đợi bền vững, bảo mật và routing.
3. **Node.js Sidecar (Adapter):** Tiến trình tách biệt làm cầu nối giao tiếp mạng với các nền tảng chat (Zalo `zca-js`, Telegram, Mock).

```
+-----------------------------------------------------------------------------------------+
|                                    React 19 Frontend                                    |
+-----------------------------------------------------------------------------------------+
                    │                                             ▲
                    ▼ (invoke commands)                           │ (listen events)
+-----------------------------------------------------------------------------------------+
|                Ranh giới B1: Typed Tauri IPC (Zod Schema <-> Serde Struct)              |
+-----------------------------------------------------------------------------------------+
                    │                                             ▲
                    ▼                                             │
+-----------------------------------------------------------------------------------------+
|                        Rust Core (Tauri v2 + sqlx SQLite DB)                            |
+-----------------------------------------------------------------------------------------+
                    │                                             ▲
                    ▼ (Stdin NDJSON Requests)                     │ (Stdout NDJSON Events)
+-----------------------------------------------------------------------------------------+
|                Ranh giới B2: Stdin/Stdout NDJSON Pipe (No open network ports)           |
+-----------------------------------------------------------------------------------------+
                    │                                             ▲
                    ▼                                             │
+-----------------------------------------------------------------------------------------+
|                             Node.js Sidecar (Stateless Adapter)                         |
+-----------------------------------------------------------------------------------------+
```

### 1.1 Các bất biến cốt lõi (Core Invariants)
1. **Phiên bản lược đồ (`schema_version`):** Mọi envelope, gói tin IPC và cấu trúc dữ liệu bền vững đều gắn nhãn `schema_version = 1`. Mọi thông điệp có phiên bản không khớp đều bị từ chối rõ ràng.
2. **Định danh ổn định (Stable IDs):** Mọi thực thể nghiệp vụ (`account_id`, `group_id`, `deal_id`, `job_id`, `route_id`, `event_id`, `trace_id`) đều sử dụng chuỗi định danh duy nhất (UUID v4 hoặc chuỗi tiền tố chuẩn tắc, ví dụ `deal_...`, `job_...`).
3. **Mốc thời gian chuẩn hóa UTC (UTC Timestamps):** Toàn bộ trường thời gian bắt buộc là chuỗi ISO 8601 UTC kết thúc bằng `Z` hoặc `+00:00` (ví dụ: `2026-11-16T14:47:19.000Z`).
4. **Mô hình kết quả thống nhất (Canonical Result / Error Pattern):**
   - Mọi command và request trả về dạng nhị phân: `{ ok: true, data: T }` hoặc `{ ok: false, error: AppError }`.
   - `AppError` bao gồm: mã lỗi máy đọc (`code`), thông điệp tiếng Việt hướng dẫn hành động (`message`), chi tiết ngữ cảnh không nhạy cảm (`details`), cờ an toàn thử lại (`retryable`) và thời điểm phát sinh (`timestamp`).
5. **Chính sách không rò rỉ bí mật (Zero-Secret Policy):**
   - Tuyệt đối cấm đưa cookie đăng nhập (`cookie`, `zalo_cookie`), mã truy cập (`token`, `bot_token`, `api_token`), khóa phiên (`session_key`, `secret_key`), mật khẩu (`password`), hoặc chuỗi mã QR đăng nhập (`qrCodeText`, `qr_secret`) vào bất kỳ event payload hoặc log xuất bản nào.
   - Khi kênh chat cần quét QR để đăng nhập, event chỉ phát thông báo trạng thái `QR_PAIRING_REQUIRED` chứa siêu dữ liệu phi nhạy cảm (`expiresInSeconds`, `sessionStartedAt`). Chuỗi mã QR ghép nối chỉ được truyền độc quyền qua luồng typed ngắn hạn theo yêu cầu trực tiếp từ UI qua command `get_ephemeral_qr` (giữ tạm thời trong RAM, không ghi log, không lưu vào cơ sở dữ liệu và bị hủy ngay khi phiên hoàn tất).
6. **Nguyên tắc an toàn khi kết nối lại (Reconnect-Safe Events):**
   - Các event từ Rust Core gửi lên UI (`bonbon://...`) chỉ đóng vai trò là **tín hiệu thông báo (signals)**.
   - Giao diện người dùng luôn truy vấn lại trạng thái chuẩn tắc (canonical state) từ SQLite thông qua các lệnh `invoke()` khi khởi động hoặc sau khi kết nối lại, đảm bảo không phụ thuộc vào việc lưu giữ lịch sử event.
7. **Cấm thực thi shell tùy ý và truy vấn SQL thô (Zero Raw Shell / No Raw SQL):**
   - Tầng UI bị vô hiệu hóa hoàn toàn quyền gọi shell hệ thống (`shell:allow-execute` tắt).
   - Rust Core không cung cấp bất kỳ command nào cho phép truyền chuỗi truy vấn SQL thô (no raw SQL). Mọi thao tác đọc ghi dữ liệu đều phải đi qua các hàm repository định kiểu sẵn trong Rust Core sử dụng truy vấn tham số hóa (parameterized queries) của `sqlx`.

---

## 2. BẢNG MÃ LỖI CHUẨN TẮC (CANONICAL ERROR CODES)

Quy định tại [`MASTER_PLAN.md:304`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md#L304):

| Mã lỗi (`ErrorCode`) | Ý nghĩa kỹ thuật | Khả năng tự thử lại (`retryable`) | Hành động khắc phục hiển thị cho người dùng |
|---|---|:---:|---|
| `INVALID_SHOPEE_URL` | Đường link không đúng cú pháp sàn Shopee | ❌ Không | Kiểm tra lại định dạng link sản phẩm Shopee. |
| `UNSUPPORTED_LINK` | Link thuộc sàn chưa hỗ trợ (TikTok, Lazada) | ❌ Không | Hiện tại hệ thống chỉ hỗ trợ sàn Shopee. |
| `LINK_RESOLVE_BLOCKED` | Resolver chặn do vi phạm chính sách SSRF (IP nội bộ/hop > 3) | ❌ Không | Link chuyển hướng không an toàn hoặc trỏ về mạng nội bộ. |
| `AFFILIATE_ID_MISSING` | Chưa cấu hình mã affiliate ID trong hồ sơ | ❌ Không | Mở Cài đặt $\to$ Hồ sơ Affiliate để thiết lập mã. |
| `AFFILIATE_ATTRIBUTION_UNVERIFIED` | Link affiliate dạng draft chưa xác minh ghi nhận hoa hồng | ❌ Không | Trạng thái kỹ thuật: Link đang ở dạng kiểm tra sơ bộ. |
| `SOURCE_NOT_AUTHORIZED` | Nhóm nguồn chưa được cấp quyền `SOURCE` trong `group_permissions` | ❌ Không | Vào Quản lý nhóm để cấp quyền thu thập tin. |
| `DEST_NOT_AUTHORIZED` | Nhóm đích chưa được cấp quyền `DESTINATION` | ❌ Không | Cấp quyền phát tin cho nhóm đích trước khi gửi. |
| `ROUTE_CYCLE` | Tuyến định tuyến có chu trình vòng lặp (nguồn trùng đích) | ❌ Không | Nhóm nguồn và nhóm đích không được trùng nhau. |
| `DUPLICATE_EVENT` | Tin nhắn bị trùng lặp khóa duy nhất `(account, group, msg_id)` | ❌ Không | Bỏ qua tin nhắn trùng lặp đã xử lý trước đó. |
| `SESSION_EXPIRED` | Phiên đăng nhập tài khoản chat đã hết hạn | ❌ Không | Mở Cài đặt tài khoản $\to$ Quét lại mã QR để đăng nhập. |
| `CONNECTOR_UNAVAILABLE` | Adapter kênh chat đang ngoại tuyến hoặc bị tắt | 🔄 Có | Đang kết nối lại bộ điều hợp kênh chat... |
| `SEND_TIMEOUT_UNKNOWN` | Hết thời gian chờ ACK từ máy chủ chat (`UNKNOWN_RESULT`) | ❌ Không | Đã đưa vào danh sách đối soát thủ công; kiểm tra chat thực tế. |
| `SEND_REJECTED` | Máy chủ chat từ chối nhận tin nhắn | ❌ Không | Nhóm bị cấm chat hoặc tài khoản bị giới hạn gửi tin. |
| `RATE_LIMITED` | Vượt ngưỡng giới hạn tốc độ gửi tin an toàn | 🔄 Có | Tự động hoãn gửi theo khoảng cách an toàn (pacing). |
| `DATABASE_MIGRATION_FAILED` | Lỗi khởi tạo cấu trúc cơ sở dữ liệu SQLite | ❌ Không | Không thể cập nhật database; khởi động lại ứng dụng. |
| `SIDE_CAR_CRASHED` | Tiến trình Node.js Sidecar bị tắt đột ngột | 🔄 Có | Đang tự động khởi chạy lại tiến trình Sidecar... |
| `SECRET_STORE_LOCKED` | Không thể truy cập OS Credential Vault / Stronghold | ❌ Không | Vui lòng mở khóa Keychain / Credential Manager trên máy trạm. |
| `VALIDATION_FAILED` | Dữ liệu đầu vào không thỏa mãn schema kiểm tra | ❌ Không | Kiểm tra lại các trường thông tin bắt buộc. |
| `INTERNAL_ERROR` | Lỗi nội bộ không xác định trong Rust Core | ❌ Không | Lỗi hệ thống nội bộ; xem chi tiết trong log kiểm toán. |

---

## 3. CÁC TẬP HỢP GIÁ TRỊ ENUM CHUẨN TẮC (DOMAIN ENUMS)

### 3.1 Vòng đời công việc (`JobStatus`)
Máy trạng thái xử lý công việc từ khi phát hiện tin nhắn đến khi gửi thành công:
```
[DETECTED] ──> [PARSED] ──> [NEEDS_REVIEW] ──> [APPROVED] ──> [QUEUED] ──> [SENDING] ──> [SENT]
                                   │                              │             │
                                   ▼ (Từ chối)                    ▼             ├─> [RETRYABLE_FAILED]
                               [SKIPPED]                     [CANCELLED]        ├─> [FATAL_FAILED]
                                                                                └─> [UNKNOWN_RESULT]
                                                                                         │ (Đối soát)
                                                                                         ▼
                                                                                [SENT] hoặc [CANCELLED]
```
- `DETECTED`: Tin nhắn đầu vào vừa được tiếp nhận từ kênh chat hoặc nhập thủ công.
- `PARSED`: Đã trích xuất xong đường link, bóc tách `shop_id`/`item_id` và chuẩn hóa canonical URL.
- `NEEDS_REVIEW`: Trạng thái mặc định theo triết lý `review-by-default`, chờ admin xem trước và duyệt.
- `APPROVED`: Admin đã duyệt nội dung và đồng ý đưa vào hàng đợi phát hành.
- `QUEUED`: Đã commit bền vững vào bảng `jobs` trong transaction SQLite, chờ worker nhận xử lý.
- `SENDING`: Đã cấp hạn thuê (`lease_until`), job đang được gửi sang Sidecar để đẩy lên mạng chat.
- `SENT`: Đã nhận ACK xác nhận gửi thành công rõ ràng từ adapter kênh chat.
- `RETRYABLE_FAILED`: Lỗi mạng xác định rõ tin CHƯA ra khỏi máy trạm; được phép tự động thử lại có giới hạn.
- `FATAL_FAILED`: Lỗi không thể khắc phục (ví dụ tài khoản bị kích khỏi nhóm, mất quyền chat).
- `UNKNOWN_RESULT`: Mất kết nối mạng hoặc sập tiến trình trong khi đang chờ ACK. **CẤM TỰ ĐỘNG GỬI LẠI**; bắt buộc hiển thị trên Reconciliation UI để người dùng đối soát thực tế.
- `SKIPPED`: Admin từ chối deal hoặc hệ thống bỏ qua tin nhắn trùng lặp.
- `CANCELLED`: Admin chủ động hủy job đang nằm trong hàng đợi trước khi dispatch.

### 3.2 Kênh chat & Trạng thái kết nối
- **`ChannelType`:** `MOCK` (thử nghiệm offline), `ZALO_PERSONAL` (Zalo cá nhân qua zca-js), `ZALO_GMF` (Zalo OA chính thức - P2), `TELEGRAM` (Telegram Bot API - P2).
- **`ChannelStatus`:** `DISCONNECTED`, `CONNECTING`, `ONLINE`, `DEGRADED`, `QR_REQUIRED`, `ERROR`.

### 3.3 Phân quyền nhóm & Chế độ vận hành
- **`GroupRole`:** `UNAUTHORIZED` (mặc định cho nhóm mới), `SOURCE` (chỉ thu thập tin), `DESTINATION` (chỉ đăng tin), `BIDIRECTIONAL` (hai chiều, yêu cầu cấm vòng lặp).
- **`OperatingMode`:** `MANUAL_REVIEW` (duyệt từng deal), `SEMI_AUTO` (duyệt hàng loạt), `SCHEDULED_BATCH` (hẹn giờ gửi), `AUTO_ROUTING_PILOT` (tự động có kiểm soát).
- **`RouteMode`:** `CROSS_GROUP_REPUBLISH` (copy deal từ nhóm nguồn sang nhóm đích), `IN_GROUP_REPLY` (trả lời trích dẫn ngay tại nhóm nguồn).

### 3.4 Cấp độ xác minh hoa hồng (`AttributionStatus`)
Phân định rạch ròi 5 cấp độ xác minh nhằm tránh tuyên bố vượt nguồn:
- `UNVERIFIED`: Trạng thái ban đầu khi vừa tạo link `DRAFT_AN_REDIR`.
- `REDIRECT_TESTED`: Đã kiểm tra HTTP redirect thành công tới domain `shopee.vn`.
- `DASHBOARD_CLICK_VERIFIED`: Đã đối soát thấy phát sinh lượt click trên dashboard Shopee Affiliate.
- `ORDER_VERIFIED`: Đã ghi nhận đơn hàng phát sinh từ click tương ứng.
- `COMMISSION_APPROVED`: Hoa hồng đã được Shopee nghiệm thu và duyệt chi trả.

---

## 4. THỰC THỂ DỮ LIỆU & LƯỢC ĐỒ SQLITE (DATA MODELS & SCHEMAS)

### 4.1 Bảng `source_messages` (Tin nhắn nguồn đã thu thập)
```sql
CREATE TABLE source_messages (
    id TEXT PRIMARY KEY,                       -- UUID v4
    account_id TEXT NOT NULL,                  -- Định danh tài khoản nhận tin
    group_id TEXT NOT NULL,                    -- Định danh nhóm chat nguồn
    external_message_id TEXT NOT NULL,         -- ID tin nhắn từ nền tảng chat
    sender_id TEXT NOT NULL,                   -- ID người gửi trong nhóm
    sender_name TEXT,                          -- Tên hiển thị người gửi (tùy chọn)
    sender_is_self INTEGER NOT NULL DEFAULT 0, -- 1 nếu tin nhắn từ chính bot
    raw_text_excerpt TEXT NOT NULL,            -- Đoạn trích ngắn chứa link (giới hạn <= 1000 ký tự)
    content_hash TEXT NOT NULL,                -- SHA-256 chuỗi văn bản đã chuẩn hóa
    received_at TEXT NOT NULL,                 -- ISO 8601 UTC timestamp
    CONSTRAINT uq_source_msg UNIQUE (account_id, group_id, external_message_id)
);
```

### 4.2 Bảng `deals` (Deal affiliate đã bóc tách)
```sql
CREATE TABLE deals (
    id TEXT PRIMARY KEY,                       -- UUID v4
    source_message_id TEXT,                    -- Khóa ngoại trỏ về source_messages (nếu có)
    raw_url TEXT NOT NULL,                     -- URL thô ban đầu
    canonical_url TEXT NOT NULL,               -- URL chuẩn: https://shopee.vn/product-i.<shop_id>.<item_id>
    affiliate_url TEXT,                        -- URL affiliate đã sinh (DRAFT_AN_REDIR)
    shop_id TEXT NOT NULL,                     -- Mã người bán Shopee
    item_id TEXT NOT NULL,                     -- Mã sản phẩm Shopee
    display_model_id TEXT,                     -- Mã biến thể sản phẩm (nếu trích xuất được)
    title TEXT,                                -- Tên sản phẩm
    price_amount REAL,                         -- Giá sản phẩm
    price_currency TEXT DEFAULT 'VND',         -- Đơn vị tiền tệ
    original_caption TEXT,                     -- Caption gốc đi kèm link
    edited_caption TEXT,                       -- Caption do admin chỉnh sửa trước khi duyệt
    variant_warning TEXT,                      -- Cảnh báo rủi ro biến thể (ví dụ: model_id không bảo lưu)
    attribution TEXT NOT NULL DEFAULT 'UNVERIFIED', -- Cấp độ xác minh hoa hồng
    status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',    -- Trạng thái vòng đời deal
    created_at TEXT NOT NULL,                  -- ISO 8601 UTC timestamp
    updated_at TEXT NOT NULL,                  -- ISO 8601 UTC timestamp
    FOREIGN KEY (source_message_id) REFERENCES source_messages(id) ON DELETE SET NULL
);
```

### 4.3 Bảng `jobs` (Hàng đợi xuất bản bền vững - Outbox)
```sql
CREATE TABLE jobs (
    id TEXT PRIMARY KEY,                       -- UUID v4
    deal_id TEXT NOT NULL,                     -- Khóa ngoại trỏ về deals
    route_id TEXT NOT NULL,                    -- Khóa ngoại trỏ về routes
    destination_channel TEXT NOT NULL,         -- Kênh phát tin (MOCK, ZALO_PERSONAL, ...)
    destination_account_id TEXT NOT NULL,      -- Tài khoản gửi tin
    destination_group_id TEXT NOT NULL,        -- Nhóm chat đích nhận tin
    status TEXT NOT NULL DEFAULT 'QUEUED',     -- Trạng thái job (QUEUED, SENDING, SENT, ...)
    payload_text TEXT NOT NULL,                -- Toàn văn nội dung bài đăng xuất bản
    lease_until TEXT,                          -- Thời hạn thuê worker (chống xử lý đồng thời)
    attempts INTEGER NOT NULL DEFAULT 0,       -- Số lần đã thử gửi
    last_error TEXT,                           -- JSON chuỗi AppError nếu có lỗi gần nhất
    sent_at TEXT,                              -- Thời điểm gửi thành công (ISO 8601 UTC)
    external_sent_message_id TEXT,             -- ID tin nhắn trả về từ nền tảng chat
    created_at TEXT NOT NULL,                  -- ISO 8601 UTC timestamp
    updated_at TEXT NOT NULL,                  -- ISO 8601 UTC timestamp
    FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
    FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE RESTRICT
);
CREATE INDEX idx_jobs_status_lease ON jobs(status, lease_until);
```

### 4.4 Bảng `group_permissions` (Quyền hạn nhóm chat)
```sql
CREATE TABLE group_permissions (
    id TEXT PRIMARY KEY,                       -- UUID v4
    channel TEXT NOT NULL,                     -- Kênh chat
    account_id TEXT NOT NULL,                  -- Tài khoản liên kết
    group_id TEXT NOT NULL,                    -- ID nhóm trên nền tảng
    group_name TEXT NOT NULL,                  -- Tên nhóm chat
    role TEXT NOT NULL DEFAULT 'UNAUTHORIZED', -- UNAUTHORIZED, SOURCE, DESTINATION, BIDIRECTIONAL
    enabled INTEGER NOT NULL DEFAULT 0,        -- 1: Bật, 0: Tắt
    authorized_at TEXT,                        -- Thời điểm admin duyệt quyền
    notes TEXT,                                -- Ghi chú quản trị
    CONSTRAINT uq_group_permission UNIQUE (channel, account_id, group_id)
);
```

### 4.5 Bảng `routes` (Cấu hình luồng định tuyến)
```sql
CREATE TABLE routes (
    id TEXT PRIMARY KEY,                       -- UUID v4
    name TEXT NOT NULL,                        -- Tên gợi nhớ tuyến
    source_channel TEXT NOT NULL,              -- Kênh nguồn
    source_group_id TEXT NOT NULL,             -- Nhóm nguồn
    destination_channel TEXT NOT NULL,         -- Kênh đích
    destination_group_id TEXT NOT NULL,        -- Nhóm đích
    mode TEXT NOT NULL DEFAULT 'CROSS_GROUP_REPUBLISH', -- Chế độ phát tin
    enabled INTEGER NOT NULL DEFAULT 0,        -- 1: Kích hoạt, 0: Tạm dừng
    requires_approval INTEGER NOT NULL DEFAULT 1, -- 1: Luôn cần duyệt thủ công
    send_pacing_seconds INTEGER NOT NULL DEFAULT 5, -- Giãn cách tối thiểu giữa 2 lần gửi
    max_posts_per_hour INTEGER NOT NULL DEFAULT 20, -- Hạn ngạch trần gửi tin/giờ
    quiet_hours_start TEXT,                    -- Giờ bắt đầu yên lặng (ví dụ "23:00")
    quiet_hours_end TEXT,                      -- Giờ kết thúc yên lặng (ví dụ "07:00")
    keyword_filters TEXT,                      -- JSON mảng các từ khóa lọc
    created_at TEXT NOT NULL,                  -- ISO 8601 UTC timestamp
    updated_at TEXT NOT NULL                   -- ISO 8601 UTC timestamp
);
```

### 4.6 Bảng `activity_events` (Nhật ký kiểm toán hệ thống)
```sql
CREATE TABLE activity_events (
    id TEXT PRIMARY KEY,                       -- UUID v4
    severity TEXT NOT NULL DEFAULT 'INFO',     -- DEBUG, INFO, WARN, ERROR
    component TEXT NOT NULL,                   -- Thành phần phát sinh (UI, QUEUE, RESOLVER, SIDECAR)
    event_type TEXT NOT NULL,                  -- Loại sự kiện (AUTH, SEND, CRASH, PURGE, RECONCILE)
    message TEXT NOT NULL,                     -- Mô tả ngắn gọn sự kiện
    details TEXT,                              -- JSON chi tiết (đã qua bộ lọc khử nhạy cảm redact)
    created_at TEXT NOT NULL                   -- ISO 8601 UTC timestamp
);
CREATE INDEX idx_activity_created ON activity_events(created_at);
```

---

## 5. ĐẶC TẢ RANH GIỚI B1: TAURI IPC (UI $\leftrightarrow$ RUST CORE)

### 5.1 Danh mục Commands (UI Invoke $\to$ Rust)

Mọi invoke từ React UI tuân thủ cú pháp `invoke<T>(TAURI_COMMANDS.<NAME>, payload)`. Trả về đối tượng DTO trực tiếp hoặc trả lỗi có cấu trúc thông qua Promise rejection / Result envelope.

| Tên Command | Tham số Request | Dữ liệu trả về (Response) | Mô tả nghiệp vụ |
|---|---|---|---|
| `get_app_status` | `void` | `AppStatusDto` | Lấy trạng thái tổng quan ứng dụng (pause, counts, mode). |
| `set_kill_switch` | `{ paused: boolean }` | `AppStatusDto` | Kích hoạt hoặc giải tỏa nút Dừng Khẩn Cấp toàn cục. |
| `list_accounts` | `void` | `ChannelAccount[]` | Danh sách tài khoản kết nối và trạng thái trực tuyến. |
| `start_login` | `{ channel, account_id }` | `{ session_started, qr_required }` | Khởi tạo phiên đăng nhập kênh (bật quét QR nếu cần). |
| `get_ephemeral_qr` | `{ account_id }` | `{ account_id, qr_payload, expires_in_seconds }` | Luồng ngắn hạn riêng nạp mã QR vào RAM; không ghi log, không lưu DB. |
| `logout_account` | `{ account_id }` | `{ success: boolean }` | Đăng xuất tài khoản và xóa token khỏi bộ nhớ RAM. |
| `sync_groups` | `{ account_id }` | `GroupPermission[]` | Đồng bộ danh sách nhóm chat từ Sidecar vào DB cục bộ. |
| `list_groups` | `{ account_id?, role? }` | `GroupPermission[]` | Lấy danh sách nhóm chat và vai trò quyền hạn. |
| `set_group_permission` | `{ group_id, role, enabled, notes? }` | `GroupPermission` | Admin cấp quyền opt-in cho nhóm chat (`SOURCE`/`DESTINATION`). |
| `list_routes` | `void` | `RouteRule[]` | Lấy toàn bộ các cấu hình tuyến định tuyến. |
| `save_route` | `Omit<RouteRule, 'created_at'\|'updated_at'> & { id? }` | `RouteRule` | Tạo mới hoặc cập nhật cấu hình tuyến (có kiểm tra Anti-loop). |
| `delete_route` | `{ id: string }` | `{ success: boolean }` | Xóa một tuyến định tuyến đã lưu. |
| `dry_run_route` | `{ route_id, sample_text }` | `DryRunResultDto` | Chạy thử nghiệm đánh giá tuyến với đoạn văn mẫu (không gửi). |
| `preview_convert` | `{ input_text, profile_id? }` | `ConversionPreviewDto` | Xem trước kết quả bóc tách và tạo link affiliate (trang /converter). |
| `list_deals` | `PaginationQuery & { status? }` | `PaginatedResponse<Deal>` | Danh sách các deal trong hàng đợi duyệt `/queue`. |
| `get_deal` | `{ id: string }` | `Deal` | Chi tiết một deal cụ thể. |
| `update_deal` | `{ id: string, edited_caption? }` | `Deal` | Cập nhật nội dung caption do admin biên tập trước khi gửi. |
| `approve_deal` | `{ id: string }` | `{ deal: Deal, jobs_queued: number }` | Admin bấm "Duyệt gửi" deal $\to$ sinh các job vào hàng đợi outbox. |
| `reject_deal` | `{ id: string, reason? }` | `Deal` | Admin bấm "Từ chối" deal $\to$ chuyển trạng thái `SKIPPED`. |
| `list_jobs` | `PaginationQuery & { status? }` | `PaginatedResponse<Job>` | Danh sách công việc xuất bản trong hàng đợi outbox. |
| `get_job` | `{ id: string }` | `Job` | Chi tiết trạng thái của một job gửi tin. |
| `reconcile_job` | `{ id, action: 'CONFIRM_SENT'\|'RETRY_DISPATCH'\|'MARK_FAILED', external_message_id? }` | `Job` | Đối soát thủ công cho job rơi vào trạng thái `UNKNOWN_RESULT`. |
| `cancel_job` | `{ id: string }` | `Job` | Hủy một job đang chờ gửi (`QUEUED`). |
| `list_activity` | `PaginationQuery & { severity? }` | `PaginatedResponse<ActivityEvent>` | Lấy danh sách nhật ký kiểm toán hệ thống. |
| `get_local_activity_summary` | `{ from: IsoUtcTimestamp, to: IsoUtcTimestamp }` | `{ approved, sent, simulated, failed, unknown }` | Đếm các lượt chuyển trạng thái hàng đợi từ một lần đọc SQLite trong khoảng UTC bao gồm `from` và không bao gồm `to`. Duyệt broadcast được tính. Gửi mô phỏng có bộ đếm riêng. |
| `export_activity` | `{ from, to }` | `{ csv_path, row_count }` | Xuất file CSV nhật ký kiểm toán an toàn (đã redact). |
| `purge_data` | `{ target: 'EXPIRED'\|'ALL_MESSAGES'\|'ALL_HISTORY', older_than_days? }` | `{ rows_deleted, vacuum_completed }` | Thực hiện xóa dữ liệu tức thì (Instant Purge) và thu dọn đĩa. |

### 5.2 Danh mục Events (Rust Core $\to$ UI Listen)

Giao diện React đăng ký lắng nghe thông qua `listen(TAURI_EVENTS.<NAME>, callback)`:

| Tên Event (`TAURI_EVENTS`) | Cấu trúc Payload | Thời điểm kích hoạt |
|---|---|---|
| `bonbon://app-status-changed` | `AppStatusDto` | Thay đổi nút dừng khẩn cấp (Pause All), đổi chế độ vận hành. |
| `bonbon://connector-status-changed` | `{ account_id, channel, status, timestamp }` | Kênh chat thay đổi trạng thái kết nối (ONLINE, DISCONNECTED, QR). |
| `bonbon://deal-created` | `{ deal_id, status, canonical_url }` | Deal mới được bóc tách từ tin nhắn nguồn đưa vào `NEEDS_REVIEW`. |
| `bonbon://deal-updated` | `{ deal_id, status }` | Trạng thái deal thay đổi (được duyệt, chỉnh sửa caption, từ chối). |
| `bonbon://job-status-changed` | `{ job_id, deal_id, status, destination_group_id, attempts }` | Job chuyển trạng thái (QUEUED $\to$ SENDING $\to$ SENT/UNKNOWN_RESULT). |
| `bonbon://activity-logged` | `ActivityEvent` | Có bản ghi sự kiện kiểm toán mới được lưu trữ. |

---

## 6. ĐẶC TẢ RANH GIỚI B2: SIDECAR PROTOCOL (RUST CORE $\leftrightarrow$ NODE.JS SIDECAR)

Giao tiếp nội bộ điểm-nối-điểm qua Stdin / Stdout sử dụng định dạng **Newline-Delimited JSON (NDJSON)**. Mỗi gói tin là một chuỗi JSON hoàn chỉnh trên một dòng đơn, kết thúc bằng ký tự xuống dòng `\n`.

### 6.1 Cấu trúc RPC Request (Rust Core $\to$ Sidecar Stdin)
```json
{
  "v": 1,
  "id": "req_01HX98Z123ABC",
  "op": "SEND_MESSAGE",
  "accountId": "acc_zalo_test_01",
  "channel": "ZALO_PERSONAL",
  "sentAt": "2026-11-16T14:47:19.000Z",
  "payload": {
    "destinationGroupId": "grp_123456789",
    "text": "Săn deal Shopee chính hãng: https://s.shopee.vn/an_redir?origin_link=...",
    "idempotencyKey": "job_01HX98Z_attempt_1"
  }
}
```
- Các thao tác hỗ trợ (`op`): `CONNECT`, `DISCONNECT`, `LIST_GROUPS`, `SEND_MESSAGE`, `HEALTH`, `GET_EPHEMERAL_QR`.
- Mọi request đều có thời gian chờ (timeout mặc định: 15 giây). Nếu không có phản hồi, Rust Core coi tiến trình bị treo.

### 6.2 Cấu trúc RPC Response (Sidecar Stdout $\to$ Rust Core)
```json
{
  "v": 1,
  "requestId": "req_01HX98Z123ABC",
  "ok": true,
  "result": {
    "idempotencyKey": "job_01HX98Z_attempt_1",
    "externalMessageId": "zalo_msg_987654321",
    "sentAt": "2026-11-16T14:47:20.100Z"
  }
}
```
Trong trường hợp thất bại:
```json
{
  "v": 1,
  "requestId": "req_01HX98Z123ABC",
  "ok": false,
  "error": {
    "code": "RATE_LIMITED",
    "message": "Tài khoản đang bị giới hạn tốc độ gửi tin từ Zalo.",
    "retryable": true
  }
}
```

### 6.3 Cấu trúc Asynchronous Notification Event (Sidecar Stdout $\to$ Rust Core)
Khi Sidecar nhận sự kiện mạng chủ động từ chat server (tin nhắn mới, yêu cầu quét QR, thay đổi trạng thái):
```json
{
  "v": 1,
  "eventId": "evt_01HX99M888XYZ",
  "accountId": "acc_zalo_test_01",
  "channel": "ZALO_PERSONAL",
  "kind": "MESSAGE",
  "timestamp": "2026-11-16T14:47:21.000Z",
  "groupId": "grp_source_001",
  "messageId": "ext_msg_555444",
  "fromSelf": false,
  "content": {
    "text": "Deal hot hôm nay: https://shopee.vn/product-i.78946027.47360009741",
    "urls": ["https://shopee.vn/product-i.78946027.47360009741"]
  }
}
```
- Các loại sự kiện (`kind`): `STATUS`, `QR_PAIRING_REQUIRED`, `MESSAGE`, `SEND_ACK`, `HEALTH`, `ERROR`.
- **Ranh giới an ninh QR:** Sự kiện `QR_PAIRING_REQUIRED` chỉ chứa siêu dữ liệu thời hạn (`expiresInSeconds`, `sessionStartedAt`), tuyệt đối KHÔNG chứa chuỗi mã QR login hay token đăng nhập. Giao diện người dùng sẽ gọi luồng RPC riêng `get_ephemeral_qr` khi cần hiển thị mã quét.

### 6.4 Kiểm soát an ninh Zero-Secret tại Ranh giới B2
Mọi gói tin truyền qua Stdin/Stdout bắt buộc phải thỏa mãn:
1. **Không chứa khóa nhạy cảm:** Bất kỳ gói tin nào có chứa các thuộc tính: `cookie`, `zalo_cookie`, `cookies`, `token`, `telegram_token`, `bot_token`, `api_token`, `password`, `secret`, `session_key`, `authorization`, `secret_key`, `qrCodeText`, `qr_secret`, `qr_payload` đều bị hàm kiểm tra `assertNoSecrets()` chặn đứng và ném lỗi an ninh `[SECURITY VIOLATION]`.
2. **Xác thực phiên khởi tạo (Ephemerality):** Thông tin xác thực phiên (nếu có) được truyền trực tiếp một lần khi Rust Core gọi thao tác `CONNECT` qua Stdin vào RAM của Sidecar. Sidecar không bao giờ phát lại thông tin này qua Stdout hay ghi xuống tệp log.

---

## 7. BẢNG ĐỐI CHIẾU KIỂU DỮ LIỆU (CROSS-PLATFORM TYPE MAPPING)

| Kiểu dữ liệu logic | TypeScript (`packages/contracts`) | Rust (`src-tauri` / Serde) | SQLite Storage |
|---|---|---|---|
| Mã định danh ID | `string` | `String` / `Uuid` | `TEXT` |
| Mốc thời gian UTC | `IsoUtcTimestamp` (`string`) | `chrono::DateTime<Utc>` | `TEXT` (ISO 8601) |
| Trạng thái / Enum | `(typeof Enum)[keyof typeof Enum]` | `#[derive(Serialize, Deserialize)] enum` | `TEXT` |
| Cờ nhị phân (Boolean) | `boolean` | `bool` | `INTEGER` (`0` hoặc `1`) |
| Số nguyên (Integer) | `number` | `i32` / `i64` | `INTEGER` |
| Số thực (Price/Float) | `number` | `f64` / `rust_decimal` | `REAL` |
| Danh sách / JSON phụ | `string[]` / `Record<string, unknown>` | `Vec<String>` / `serde_json::Value` | `TEXT` (JSON encoded) |
| Kết quả thực thi | `AppResult<T, AppError>` | `Result<T, AppError>` | N/A |

---

## 8. HƯỚNG DẪN KIỂM CHỨNG VÀ KẾ THỪA Ở CÁC PHASE SAU

Mã nguồn triển khai ở các phase tiếp theo phải nhập khẩu và tuân thủ các kiểu dữ liệu từ `@bonbon/contracts`:
1. **Phase P01 (UI/Tauri Foundation):** Frontend React nhập các types từ `@bonbon/contracts` cho Zod schemas và React Query fetchers; sử dụng đúng các hằng số `TAURI_COMMANDS` và `TAURI_EVENTS`.
2. **Phase P02 (Local Database & Security):** Rust Core ánh xạ đúng các trường của `SourceMessage`, `Deal`, `Job` vào các câu lệnh SQL migration và `sqlx` query models; trạng thái `UNKNOWN_RESULT` phải được xử lý chính xác theo máy trạng thái công việc.
3. **Phase P03 (Shopee Engine):** Parser xuất dữ liệu chuẩn `ParsedShopeeUrl`, bộ tạo link xuất `GeneratedAffiliateLink` kèm nhãn `AttributionStatus = UNVERIFIED`.
4. **Phase P04 (Channel Adapters & Sidecar):** Tiến trình Node.js Sidecar nhận lệnh `RpcRequest` và phát `ConnectorEvent` đúng cấu trúc, vượt qua bài kiểm tra `assertNoSecrets()`.

### 6.5 Telegram trên macOS

Luồng Telegram dùng chính sách Zero-Secret của JSONL. Một socket kế thừa riêng cấp thông tin xác thực từ Rust cho đúng tiến trình con, theo `requestId` và `accountId`. Socket này không mở cổng mạng và không có lệnh từ WebView.

Sidecar phát `GROUP_UPSERTED`, `GROUP_REMOVED` và `MESSAGE` với ID ổn định. Rust lưu thay đổi nhóm hoặc hoàn tất kiểm tra quyền và xử lý tin nhắn trước khi gửi `ACK_TELEGRAM_EVENT` cho cùng thế hệ tiến trình. Sidecar chỉ tăng offset Telegram khi đã nhận xác nhận hoặc đã bỏ qua cập nhật không hỗ trợ. Nếu mất xác nhận, lần xử lý tiếp theo dùng cùng ID tin nhắn. Sidecar bỏ offset sau một poll rỗng đã xác nhận lô cũ. Offset còn lại hết hạn trước khi Telegram có thể cấp ID thấp hơn sau một tuần không có cập nhật.

`TELEGRAM_POLL_CHECKPOINT` dùng `CHECK` để Rust xác minh mốc polling của đúng tài khoản trước khi xử lý cập nhật, và `RECORD` để lưu mốc sau khi xử lý xong. Rust xác nhận từng bước sau khi hoàn tất thay đổi. Mốc nằm trong dữ liệu sức khỏe cục bộ nên không được khôi phục từ bản sao lưu. Lệnh khôi phục khóa xử lý sự kiện và gửi, đồng thời dừng thế hệ sidecar cũ. Thế hệ mới phải qua `CHECK` trước khi xử lý cập nhật. Mốc thiếu hoặc đã cũ từ 23 giờ buộc cấp lại quyền nhóm.

`SEND_MESSAGE` chỉ gọi Telegram sau khi listener đã xử lý hết cập nhật đang chờ, Rust kiểm tra quyền của đúng tài khoản và nhóm, và Telegram xác minh bot hiện có quyền gửi trong nhóm. Nếu listener chưa bắt kịp hoặc gặp lỗi, yêu cầu được hoãn trước khi gọi `sendMessage`. Hàng đợi giữ công việc để kiểm tra quyền lại trong lượt sau. Đối với Telegram, Rust chuyển `consent_expires_at_ms` của đúng quyền qua IPC. Giá trị `null` dành cho quyền điểm đến không có hạn. `dispatch_before_ms` ngăn sidecar bắt đầu gửi khi IPC đã chờ gần hết thời gian Rust giữ khóa quyền hoặc route đã vào giờ yên lặng. Sidecar kiểm tra lại hạn của quyền hai chiều ngay trước `sendMessage` và trả `TELEGRAM_CONSENT_REQUIRED` nếu quyền đã hết hạn hoặc thiếu. Khi xác nhận gửi thành công, `SEND_MESSAGE` trả về Telegram `message_id`. Lỗi 429 xác nhận lần gửi chưa giao. Timeout hoặc mất kết nối sau yêu cầu chuyển sang đối soát, không tự gửi lại.

### Lịch gửi theo route và Broadcast thủ công

Worker kiểm tra thời điểm UTC đã lưu ngay trước khi chuyển yêu cầu gửi. Job theo route áp dụng giờ yên lặng của route theo múi giờ IANA đã lưu. Job theo route chưa đặt lịch dùng múi giờ mặc định `Asia/Ho_Chi_Minh`. Broadcast thủ công áp dụng thời điểm UTC đã lưu, quyền của từng nhóm đích và giới hạn gửi chung. Giờ yên lặng theo route chỉ áp dụng cho job có route.

### Báo cáo Shopee Affiliate

| Lệnh | Yêu cầu | Kết quả |
| --- | --- | --- |
| `shopee_report_status` | `profile_id`, `from`, `to`, `page` (bắt đầu từ 0) | `grant` là `OFF`, `ACTIVE` hoặc `REVOCATION_REQUIRED`, tối đa 25 dòng và `has_more` |
| `grant_shopee_report` | `profile_id`, `app_id`, `app_secret`, `consent: true` | `{ success: true }`. Thông tin xác thực chỉ được ghi vào kho khóa hệ điều hành |
| `revoke_shopee_report` | `profile_id` | `{ success: true }`. Tắt quyền trước khi xóa mục kho khóa. Có thể thử lại sau lỗi |
| `sync_shopee_report` | `profile_id`, `from`, `to`, `source` là `CONVERSION` hoặc `VALIDATED`. Cần `validation_id` dạng chuỗi cho `VALIDATED` | `{ received, changed }`, hoặc `null` khi người dùng hủy hộp thoại xác nhận native |

Khoảng `[from,to)` là UTC, độ chính xác đến giây và tối đa 90 ngày. Giao diện quy đổi từ nửa đêm theo `Asia/Ho_Chi_Minh`. Dòng báo cáo gồm `source`, `affiliate_id`, `conversion_id`, `purchase_at`, `net_commission` dưới dạng chuỗi thập phân, `imported_at`, `range_from`, `range_to` và `validation_id` nếu có. Số hoa hồng chuyển đổi và số đã xác thực được hiển thị theo từng nguồn. Báo cáo API và CSV tách riêng và không suy diễn lượt nhấp hoặc đơn hàng từ hai truy vấn này.

Chỉ ứng dụng desktop có quyền gọi lệnh. Người dùng phải xác nhận trong hộp thoại của hệ điều hành mỗi lần đồng bộ. Rust gửi yêu cầu đến HTTPS cố định của Shopee Việt Nam theo [hợp đồng tạo yêu cầu của Explorer](https://open-api.affiliate.shopee.vn/explorer/v2). Mỗi lần áp dụng tối đa 50 trang, 50 bản ghi mỗi trang, ít nhất một giây giữa các yêu cầu, 10 giây và 128 KiB mỗi phản hồi, 90 giây mỗi lượt thu thập. Gặp lỗi hoặc hết hạn con trỏ thì giữ dữ liệu trước đó. Các trang hợp lệ được nhập trong một giao dịch, với khóa hồ sơ, nguồn báo cáo và mã chuyển đổi. Đồng bộ lại cùng dữ liệu không đổi thời điểm nhập.

Bản sao lưu giữ dữ liệu và nguồn của báo cáo, đồng thời loại bỏ mục cấp quyền và tham chiếu kho khóa. Sau khi khôi phục cần cấp lại quyền một cách rõ ràng. Thu hồi mục kho khóa trên máy đích trước khi khôi phục để bảo toàn khả năng xóa thông tin xác thực. Dữ liệu xác thực không xuất hiện trong DTO trạng thái, các bản xuất CSV hay nhật ký ứng dụng.
