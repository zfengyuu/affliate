# BÒN BON AUTOMATION — MASTER EXECUTION SPEC FOR OPENBOT

**Version:** 1.0 · **Date:** 2026-11-16 · **Status:** PLAN APPROVED FOR HANDOFF (not implemented)

> Tài liệu này là **spec đề xuất xây mới** dựa trên khảo sát menu và Overview Affinex + tài liệu công khai. Không phải bản sao source / UI chưa được quan sát. Không tuyên bố `an_redir` tự dựng chắc chắn có hoa hồng.

## 0. Điều OpenBot PHẢI tuân thủ trước khi code

1. Đọc **toàn bộ** `MASTER_PLAN.md`, `OPENBOT_INSTRUCTIONS.md`, `TASKS.json`, `TASK_BOARD.md`, audit Affinex rồi mới code.
2. **Một task tại một thời điểm** theo topological dependencies. Không tự gom nhiều task thành một báo cáo. Commit riêng mỗi task (nếu môi trường Git cho phép); không báo `DONE` khi chưa đạt tất cả acceptance criteria.
3. **Sau MỖI task**: cập nhật status ngay và **gửi người dùng TASK REPORT** theo format cố định. Không đợi xong phase/sprint. Nếu bị chặn, báo `BLOCKED` kèm chứng cứ và hướng khắc phục; không tự giả lập chức năng và tuyên bố thành công.
4. Không đổi stack, không đổi `b0`, không chuyển sang Next.js/Electron/n8n, không bổ sung backend HTTP server vô cớ. Thay đổi kiến trúc cần ADR + approval.
5. **Rust làm single owner SQLite / jobs / permission**; Node sidecar **chỉ giao tiếp chat connector**; React chỉ giao tiếp qua typed Tauri IPC, không sở hữu secrets và không phát tin trực tiếp.
6. Chưa có xác minh Shopee Việt Nam về phương thức dựng link `an_redir` thì UI luôn hiện trạng thái `UNVERIFIED_ATTRIBUTION`; không bật tự động công khai trước sandbox approval.
7. Kết nối Zalo cá nhân bằng `zca-js` là **unofficial**; không lách CAPTCHA, hệ thống phát hiện bot, hạn chế tài khoản, không quét lén nhóm; tài khoản test + nhóm sở hữu/được phép; feature flag OFF cho đến gate.
8. **Default tất cả routes = OFF, approval_required = true**, source/destination explicit allowlist, global emergency stop ON until review; không broadcast vào nhóm không cho phép.
9. Không lấy lại ảnh/caption của người khác nếu không có quyền; sản phẩm nguồn chỉ được dùng theo chính sách và sự đồng ý nguồn. Không nhận đường dẫn chứa cookie/tokens vào logs.
10. Mọi thay đổi phải có test hoặc bằng chứng QA. Khi thấy tài liệu không đủ: ghi `ASSUMPTION` hoặc `BLOCKED`, không đoán endpoint/private API.

## 1. Product definition và operating modes

### 1.1 Mục tiêu
Desktop app Bòn Bon Automation cho admin: kết nối nguồn hợp lệ, chọn nhóm, nhận tin có Shopee URL, canonicalize → affiliate link (mode draft hoặc official), review, đăng vào nhóm Zalo/Telegram đích, theo dõi trạng thái và báo cáo. **Không phải nền tảng SaaS**; single user local-first; không cần account/billing/multi-tenant MVP.

### 1.2 Phân biệt 4 mode, không được nhập làm một

| Mode | Trigger | Destination | Default | Điều kiện |
|---|---|---|---|---|
| `MANUAL_CONVERT` | Người dùng dán URL/text | Clipboard/preview/queue | ON | Không gửi ra chat |
| `IN_GROUP_REPLY` | Thành viên trong nhóm admin quản lý gửi URL | Chính nhóm đó | OFF | Nhóm được phép, giới hạn tần suất, không phản hồi chính bot |
| `CROSS_GROUP_REPUBLISH` | Tin nhóm nguồn có quyền xử lý | Nhóm đích do admin quản lý | OFF | Nguồn và đích đều opt-in, caption mới, review mặc định |
| `MANUAL_BROADCAST` | Admin soạn/duyệt | Các nhóm được chọn | OFF ở MVP | Confirm danh sách đích, rate cap, không spam |

Không xây mô hình 'watch mọi nhóm tôi tham gia và đăng hết' làm mặc định. Các nhóm riêng tư không có consent bị từ chối ở ingestion/routing.

### 1.3 In-scope và out-of-scope
- **P0:** desktop shell; onboarding; connections mock; nhóm và quyền nguồn/đích; Shopee parser; `an_redir` draft; routes; review queue; durable jobs; history; kill switch; unit/integration/E2E; installer.
- **P1 gated:** thử nghiệm Zalo cá nhân có consent; UI broadcast; message rewriting; schedule; Open API converter khi có App ID/Secret.
- **P2:** Telegram, Zalo OA GMF, import report click/orders/commissions có quyền, đối soát theo Sub ID, tùy chọn domain hosting có backend riêng.
- **P3:** TikTok/Lazada/BHX, multi-account, CRM, khách hàng, chia hoa hồng.
- **NON-GOALS:** clone code/tài nguyên Affinex; bypass bảo vệ Zalo/Shopee; cam kết hoa hồng; tự động hóa inbox ngoài quyền; link shortener public từ desktop offline; tạo traffic/click ảo.

## 2. Research evidence và Affinex module parity

**Evidence labels:** `O` quan sát từ tab đã đăng nhập (chỉ `/overview` và các link trong sidebar); `P` website công khai; `U` có menu nhưng UX chi tiết chưa nhìn được; `D` giải pháp đề xuất Bòn Bon.

| Route Affinex | Label Affinex | Evidence | Bòn Bon route | P |
|---|---|---|---|---|
| `/overview` | Tổng quan | O | `/dashboard` | P0 |
| `/doanh-thu` | Doanh thu | U | `/analytics` (cần dữ liệu Shopee) | P2 |
| `/report` | Lịch sử chuyển đổi | O menu/U content | `/history` | P0 |
| `/bots` | Bot & Nhóm | O menu/P | `/connections`, `/groups` | P0 |
| `/ip-rieng` | IP riêng | U | Out of scope | — |
| `/connect-shopee` | Kết nối Shopee | O menu/P | `/converter`, `/settings/affiliate` | P0 |
| `/connect-tiktok` | TikTok | U | Future adapter | P3 |
| `/connect-lazada` | Lazada | U | Future adapter | P3 |
| `/connect-bhx` | Bách Hóa Xanh | U | Future adapter | P3 |
| `/tra-ma-sub` | Tra mã sub | U | `/analytics/sub-ids` | P2 |
| `/orders` | Đơn hàng | U | `/analytics/orders` | P2 |
| `/commission` | Đối soát hoa hồng | U | `/analytics/commission` | P2 |
| `/khach-hang` | Khách hàng | U | Future CRM | P3 |
| `/yeu-cau` | Yêu cầu khách | U | Future CRM | P3 |
| `/convert-message` | Đổi link trong tin | U | `/message-converter` | P1 |
| `/domain` | Tên miền/URL | O menu/P | Future hosted service | P2 |
| `/broadcast` | Gửi hàng loạt | O menu/P | `/broadcast` | P1 |
| `/billing` | Thông tin gói | O menu | Không cần local single-user | — |

**Overview UI observed:** left grouped sidebar + collapsed control, theme button, four-step setup checklist (domain, bot, group, Shopee), four KPI tiles (bot, group, conversions, estimated commission), plan usage, shortcuts, support. **NOT observed:** inner page form fields, exact layout, modal states. Affinex landing page claims chat bot converts Shopee URLs, Telegram/Zalo, click and commission analytics, basic broadcaster, custom response/domain. Do not reuse marketing figures as real data or replicate look pixel-by-pixel.

## 3. Stack: contract không được thay

- `pnpm` package manager; React/TypeScript/Vite generated by `pnpm dlx shadcn@latest init --preset b0 --template vite` with `--name bonbon-automation --no-monorepo` if creating directory. **Never manually decode preset code**; inspect generated `components.json`, commit as-is. Add shadcn components via CLI. CLI flags can change; run `--help` to validate.
- UI: shadcn/ui generated pieces + Tailwind from preset + Lucide icons, react-router, React Hook Form + Zod, TanStack Table for rich tables if needed, Vitest/Testing Library. State: TanStack Query for server/cache commands; limited Zustand if necessary.
- Desktop: Tauri v2, Rust stable, `sqlx` (single SQLite owner), migrations; Tauri IPC with typed TS wrappers; event streams to React. Tauri Stronghold or OS credential vault for secrets. No arbitrary shell access exposed from UI.
- Sidecar: Node.js with Typescript compiled to **self-contained binary**, bundled per target triple; `zca-js` only behind `EXPERIMENTAL_ZALO_PERSONAL` gate. Must run proof-of-concept bundling **before** implementing real Zalo flows. If a bundler fails with dynamic deps, file an ADR and test alternative, don't silently replace stack.
- Internal communication: Rust process spawn, newline-delimited JSON frames with requestId, eventId, type/version, timeout; read and validate both sides; no open external HTTP port. Sidecar must NEVER touch app DB.
- UTC for storage, Asia/Ho_Chi_Minh for display/scheduling. IDs UUIDv7/ULID consistent across system; choose once in ADR. Timestamps ISO 8601 at app contract, integer epoch ms or ISO in DB consistently.
- Default OS target: **Windows x64 first** as an assumption, without blocking macOS compilation. If actual target is macOS, flip target plan in ADR.

### 3.1 Exact bootstrap order

```bash
# Preflight (run locally; do not claim it has run if not)
node --version
pnpm --version
rustc --version
cargo --version

# Create React/Vite + b0 from user command:
pnpm dlx shadcn@latest init --name bonbon-automation --preset b0 --template vite --no-monorepo
cd bonbon-automation

# Validate scaffold before modifying configs:
cat components.json
pnpm install
pnpm dev
pnpm build

# Add Tauri to existing Vite project, do NOT scaffold a second frontend:
pnpm add -D @tauri-apps/cli
pnpm add @tauri-apps/api
pnpm tauri init
pnpm tauri dev
```

`pnpm tauri init` is an expected workflow; answer its interactive prompts and confirm devUrl/port/outDir against the generated Vite config, rather than hardcoding assumed defaults. Install native prerequisites per OS. Do not use `npm create tauri-app` in this project; user requires shadcn-first setup.

### 3.2 Repository layout (single repo; workspace for core/sidecar)

```text
bonbon-automation/
├─ src/
│  ├─ app/{router,providers}/
│  ├─ components/{ui,shell,shared,connections,groups,queue}/
│  ├─ pages/{onboarding,dashboard,connections,groups,routes,
│  │         converter,message-converter,queue,broadcast,history,
│  │         analytics,settings}/
│  ├─ features/{affiliate,groups,routes,jobs,diagnostics}/
│  ├─ hooks/
│  ├─ lib/{tauri-client,validators,formatters}/
│  ├─ mocks/
│  └─ styles/
├─ src-tauri/
│  ├─ src/{commands,db,security,sidecar,channels,
│  │         rules,pipeline,queue,scheduler,audit,backup,desktop}/
│  ├─ migrations/
│  ├─ capabilities/
│  ├─ binaries/             # generated per target; don't commit binary by default
│  └─ tauri.conf.json
├─ sidecar/src/{adapters/{mock,zalo-personal,zalo-gmf,telegram},
│               transport,lifecycle,index.ts}
├─ packages/
│  ├─ affiliate-core/src/{parser,resolver,canonicalize,converters,shopee-api}
│  └─ contracts/src/{index,channels,affiliate,routes,ipc}
├─ tests/{fixtures,integration,e2e,stress,security}
├─ docs/{design,architecture,research,security,go-no-go,release}
├─ .openbot/{status.json,reports/}
├─ TASK_BOARD.md
└─ pnpm-workspace.yaml
```

**Avoid double DB ownership:** not both Rust `sqlx` and frontend Tauri SQL plugin `execute`. Prefer Rust to enforce permission. No Prisma inside sidecar. Frontend config persisted via Tauri Rust commands.

## 4. UI/UX implementation spec — b0-first (đề xuất, không mô phỏng Affinex 1:1)

### 4.1 Design system rules
- **DO:** giữ `components.json`/CSS variables do `b0` sinh. Dùng semantic tokens (`background`, `foreground`, `muted`, `border`, `primary`, `destructive`) thay vì hardcode dự đoán. Layer brand orange as explicit optional accent tokens after b0 scaffold; preserve light/dark contrast. Font theo preset; không thay từ đầu.
- **App shell:** sidebar 240px expanded / 72px collapsed, topbar 56px; title + subtitle; max content 1440px; min app 980×650px; desktop at 1280/1440/1920; overflow safely, sticky headers, keyboard.
- **Density:** 8px spacing base, cards 16/20 padding, form labels above fields, compact data tables with row details drawer. Icons with text/tooltip; avoid all-caps badges for labels.
- **States per screen:** loading skeleton, initial empty, no matching results, success toast, validation inline, API/network error, permission/disabled warning, stale data; tab focus and keyboard navigation.
- **Patterns:** shadcn Sidebar, Card, Button, Badge only semantic unusual states, Alert, Dialog/AlertDialog, Drawer/Sheet, Table, Form, Input, Select, Switch, Tabs, Tooltip, Skeleton, Sonner toast, Command/Combobox.
- **Usability:** never conflate configured with online; show last heartbeat and last event. A green 'connected' must not imply listening. Buttons disabled while action pending, copy toasts, destructive confirm. UI displays exact authorization and data provenance.
- **Accessibility:** minimum contrast 4.5:1 for regular text, 44px click targets for high-consequence actions, focus visible, labels, reduced motion, dark mode.

### 4.2 Screen contracts (list routes exactly, do not create undeclared routes)

#### `/onboarding` — P0
- Stepper: **1 Local DB / 2 Affiliate profile / 3 Connector [Mock/Test] / 4 Select allowed groups / 5 Route / 6 Dry run**.
- Buttons `Continue`, `Back`, `Save and exit`, `Run sample test`; persist progress.
- Completion condition: 6/6 or explicitly skipped unavailable connector. Do NOT label 6/6 as live bot active; show `Configured` vs `Listening`.
- Error: missing affiliate ID, no source permission, disconnected adapter, unknown attribution.

#### `/dashboard` — P0
- Top action bar: `Pause All` (global kill switch), `Test conversion`, `Open Activity`.
- Setup checklist with 6 steps, 2×3 health grid: `Connection`, `Listener`, `Processor`, `Queue`, `Sender`, `Affiliate verification`.
- KPI row: inbound messages, parsed URLs, drafts, approved jobs, sent, errors. Counts are **local app events**, not dashboard Shopee clicks.
- Timeline last 10 and action `Inspect`. **Never** show fake income or click counts.
- Empty: start onboarding. Error: actionable check reconnect / retry / inspect error.

#### `/connections` — P0
- Connector cards with `Mock`, `Zalo personal experimental`, `Telegram planned`, `OA GMF planned`.
- State chips: DISCONNECTED / CONNECTING / QR_WAIT / CONNECTED / LISTENING / DEGRADED / RECONNECTING / STOPPED.
- QR Dialog: `Scan QR`, `Waiting`, `Expired` (refresh), `Success`, `Failed`; do not print credentials.
- Actions: `Connect`, `Test`, `Disconnect`, `Remove session`; all audited.
- Experimental Zalo requires explicit acknowledgement; disabled until gate `P07-T05`.

#### `/groups` — P0
- Top: Account dropdown, `Sync`, search, filter `Source/Destination/All`, `Only authorized`.
- Table columns: Name, platform, member/group id (masked by default), role, permission state, last event, actions.
- Group detail drawer: account, role, admin's source permission note, consent expiry, destinations, `Test send (sandbox only)`.
- Discovering a group **does not** make it allowed. Group cannot be used in routes before explicit allowlist.

#### `/converter` — P0
- Paste textarea for 1/many URLs; profile dropdown (affiliate id, sub id); `Analyze`, `Copy result`, `Add to queue`, `Open original`.
- Cards input URL / parsed Shop ID + Item ID / cleaned URL / constructed affiliate URL / variant risk / redirect check / attribution check.
- Multiple matches: table with row-level errors and copy; no redirect loops, SSRF protection. `DRAFT_AN_REDIR` visibly marked not yet verified for commission.

#### `/routes` — P0
- Table: Rule name, mode, source, destinations, status, approval, last evaluated, errors.
- Create wizard: mode, source(s), destination(s), product filters, dedupe 24h default (assumption), max send frequency, schedule, approval, test/dry run, save disabled.
- No wildcard-all groups. Detect A→B→A cycles. Saving invalid route returns inline error.

#### `/queue` — P0
- Tabs: `Pending review`, `Approved`, `Scheduled`, `Publishing`, `Sent`, `Failed`, `Unknown`, `Skipped`.
- Left list searchable by product/name/route; right detail pane with source evidence, original message (only if permitted), link preview, variant warning, editable original caption, target group list.
- Buttons: `Approve`, `Skip`, `Edit`, `Send test`, `Schedule`, `Publish`. Confirm dialog lists exact destinations. `UNKNOWN` never auto-retry.

#### `/history` — P0
- Filters: UTC range rendered in VN timezone, platform, group, route, status, `sub_id`, event stage. Table + detail timeline.
- Each row shows source URL, canonical URL, generated affiliate URL, destination, send outcome, internal error code; copy with redaction.
- CSV export escapes formula injection; paginate; show empty/error/no matching states.

#### `/settings` — P0
- Tabs: `Affiliate Profiles`, `Permissions`, `Automation`, `Storage & Backup`, `Appearance`, `Diagnostics`, `About`.
- Configure affiliate id, sub-id default by route, default review, pause all, retention, backup/restore, theme, app startup (only if supported).
- Secrets fields masked; cleanup session via explicit action. Confirmation for irreversible delete.

#### `/message-converter` — P1
- Input paragraph, preserve non-Shopee URLs and punctuation; show editable before/after diff, copy, save draft; show product/variant warnings.

#### `/broadcast` — P1
- Composer, groups multi-select **only authorized**, scheduled time, preview per destination, confirm count, per-group progress / Cancel Pending, rate limiter. No unlimited unconsented blasts.

#### `/analytics` — P2
- Separate data sources: Local Activity / Imported Shopee Report / API Shopee. Clicks, orders, commissions disabled if no verified data source; record imported timestamp/provenance. Breakdown by sub-id and route, export.

### 4.3 Shared UI component inventory
- `AppShell`, `SidebarNav`, `Topbar`, `PageHeader`, `StatusText`, `HealthIndicator`, `SetupStepper`, `KpiCard`, `EventTimeline`, `EmptyState`, `ErrorState`, `PermissionBanner`, `AsyncButton`, `ConfirmActionDialog`, `GroupSelector`, `GroupDetailSheet`, `AffiliateProfileForm`, `UrlAnalysisPanel`, `RuleEditor`, `RuleDryRun`, `DealPreview`, `JobTimeline`, `DataTable`, `FilterToolbar`, `QrLoginDialog`, `GlobalPauseButton`.
- Required Story/Test cases for each major component: normal, long text, empty, loading, error, disabled, keyboard, dark mode.

## 5. Data model, migration và constraints

### 5.1 Entity keys and tables

| Table | Primary columns | Unique/Index | Purpose |
|---|---|---|---|
| `accounts` | id, channel, display_name, state, secret_ref, created_at | channel+external_account_id when known | Connections only |
| `groups` | id, account_id, external_group_id, name, sync_at | unique(account_id,external_group_id) | Discovered groups |
| `group_permissions` | group_id, role, permission_granted, evidence_note, expires_at | unique(group_id,role) | Explicit opt-in |
| `affiliate_profiles` | id, marketplace, affiliate_id, default_sub_id, converter_mode, enabled | marketplace,id | Public affiliate IDs; secrets referenced only |
| `routes` | id, name, mode, source_group_id, enabled, approval_required, filters_json, quiet_hours, rate_config_json | index(source_group_id,enabled) | Rules |
| `route_destinations` | route_id, destination_group_id | unique(route_id,destination_group_id) | Fan-out |
| `source_messages` | id, account_id, group_id, external_message_id, sender_is_self, content_hash, received_at, payload_min | unique(account_id,group_id,external_message_id) | Durable inbox |
| `deals` | id, source_message_id, shop_id, item_id, model_id, original_url, canonical_url, affiliate_url, conversion_status | index(shop_id,item_id,model_id) | Product candidate |
| `publish_jobs` | id, route_id, deal_id, destination_group_id, idempotency_key, status, next_run_at, lease_until, attempts | unique(idempotency_key) | Durable outbox |
| `publish_attempts` | id, job_id, attempt_num, started_at, finished_at, channel_ack_id, result, error_code | unique(job_id,attempt_num) | Reconciling send |
| `activity_events` | id, correlation_id, actor, type, entity_id, timestamp, redacted_json | index(type,timestamp) | Append-only audit |
| `app_settings` | key, json_value, updated_at | PK key | Config, no secrets |
| `import_sources` | id, provider, imported_at, source_label, checksum, status | unique(provider,checksum) | Shopee report provenance P2 |

**Do not** store full private chat histories by default. For consented messages, limit metadata and required excerpt, configurable retention; allow immediate delete. Migrations foreign keys ON, indexes, WAL, transactional, rollback safe. `group_permissions` is authoritative; UI flags are merely projections.

### 5.2 Two independent state machines

**Connection:** `DISCONNECTED → CONNECTING → QR_WAIT? → CONNECTED → LISTENING → DEGRADED/RECONNECTING → LISTENING | DISCONNECTED`; `STOPPED` terminal until explicit resume. `CONNECTED ≠ LISTENING`.

**Job:**
```text
DETECTED → PARSED → NEEDS_REVIEW → APPROVED → QUEUED → SENDING
   └─INVALID/SKIPPED              └→ CANCELLED            └→ SENT
                                                         ├→ RETRYABLE_FAILED
                                                         ├→ PERMANENT_FAILED
                                                         └→ UNKNOWN_RESULT
```
- `UNKNOWN_RESULT` happens if sidecar crashes after send initiation but before clear ACK: **do not auto-retry**, show reconciliation UI. Avoid promise of guaranteed exactly-once delivery when platform doesn't offer idempotent send API.
- `RETRYABLE_FAILED` only when definitely not sent. Retry bounded; max attempts configurable; poison jobs quarantined. Use lease token and compare-and-set for worker concurrency.
- `SENT` is confirmed by channel ACK only, **not** Shopee attribution; no claim of read/delivery if platform ACK only indicates request accepted.

## 6. Type-safe contracts (proposed API, adjust with ADR if real library differs)

### 6.1 Node sidecar message protocol

```ts
type Channel = 'MOCK'|'ZALO_PERSONAL'|'ZALO_GMF'|'TELEGRAM';
type RpcRequest = {
  v: 1; id: string; op: 'CONNECT'|'DISCONNECT'|'LIST_GROUPS'|'SEND_MESSAGE'|'HEALTH';
  accountId: string; payload: unknown; sentAt: string;
};
type RpcResponse = {
  v: 1; requestId: string; ok: boolean;
  result?: unknown; error?: { code: string; message: string; retryable: boolean };
};
type ConnectorEvent = {
  v: 1; eventId: string; accountId: string; channel: Channel;
  kind: 'QR'|'AUTH'|'MESSAGE'|'HEALTH'|'ERROR'; timestamp: string;
  groupId?: string; messageId?: string; fromSelf?: boolean;
  content?: { text?: string; urls?: string[] };
};
```
- Use one JSON object per newline. Verify payload length ≤ chosen cap e.g. 64 KB for text messages; larger attachments handled separately. Unique requestId and per-call timeout. Reject unknown event versions and unexpected operations; ACK only after DB commit for inbound messages.
- Auth/sessions only inside protected runtime; QR image may be shown to UI short-lived in memory, never logged or stored.

### 6.2 Tauri command surface, proposed names

```text
get_app_status() -> AppStatus
list_connections() -> ConnectionSummary[]
connect_channel(account_id, approved_mode) -> Result
stop_channel(account_id) -> Result
sync_groups(account_id) -> GroupSummary[]
set_group_permission(group_id, role, enabled, evidence) -> Result
list_affiliate_profiles() / upsert_affiliate_profile(profile)
preview_convert(input_text, profile_id) -> ConversionPreview
list_routes(query) / save_route(rule) / dry_run_route(rule, example)
list_jobs(query) / get_job(id) / approve_job(id) / skip_job(id)
publish_test(job_id, destination_id) -> Result
set_global_paused(paused) -> Result
list_activity(query) / export_activity(query)
backup_database(destination) / restore_database(file)
```
- All commands require input validation, permission checks and typed errors; frontend may not invoke arbitrary shell, SQL or network. Rust events `app_status_changed`, `connector_event`, `job_updated`, `activity_recorded` are **notifications**, UI loads canonical state from commands on reconnect to prevent event-loss.

### 6.3 Error codes
`INVALID_SHOPEE_URL`, `UNSUPPORTED_LINK`, `LINK_RESOLVE_BLOCKED`, `AFFILIATE_ID_MISSING`, `AFFILIATE_ATTRIBUTION_UNVERIFIED`, `SOURCE_NOT_AUTHORIZED`, `DEST_NOT_AUTHORIZED`, `ROUTE_CYCLE`, `DUPLICATE_EVENT`, `SESSION_EXPIRED`, `CONNECTOR_UNAVAILABLE`, `SEND_TIMEOUT_UNKNOWN`, `SEND_REJECTED`, `RATE_LIMITED`, `DATABASE_MIGRATION_FAILED`, `SIDE_CAR_CRASHED`, `SECRET_STORE_LOCKED`.
Each maps to UI message Vietnamese + next action. Never expose raw stack including cookies.

## 7. End-to-end flows & error handling

### F0: First-run setup
1. App startup → Rust migration → load settings and global paused state (default PAUSED) → render Onboarding.
2. Configure Affiliate Profile. Validate affiliate ID numeric format; do not infer legitimacy from syntax.
3. Configure Mock connector; groups opt-in individually; source role and destination role distinct.
4. Create `CROSS_GROUP_REPUBLISH` route disabled + approval true; dry-run a fixture.
5. Enable route only after manual confirmation + gate; inspect success log.
**AC:** all config persists after restart, no real posts on first launch.

### F1: User pastes Shopee link
1. Parse text, find URLs including encoded Shopee slug and shortlinks; validate domain. Shortlink resolve under SSRF policy.
2. Extract `shop_id`, `item_id`, optional `display_model_id`; canonical URL generated.
3. Convert using `DRAFT_AN_REDIR` adapter: set `origin_link` with `encodeURIComponent` once, affiliate id, sub-id; never modify arbitrary affiliate URL parameters in place.
4. Show original, canonical, output, variant warning; copy/draft. Status `redirect_check=UNKNOWN`, `attribution=UNVERIFIED` until evidence.
**AC:** fixture Xiaomi `i.78946027.47360009741` becomes canonical `product-i.78946027.47360009741` and does NOT claim selected model preserved.

### F2: Zalo/Mock group message received
1. Sidecar adapter reads event from allowed source and emits normalized `MESSAGE` envelope.
2. Rust validates and commits `source_messages` with unique compound key; ACK. If not permitted, discard content and log minimal authorization failure.
3. Extract URL(s), create per-product `deals`; if no match, mark ignored. Duplicate event ignored by unique; bot self messages ignored.
4. Evaluate enabled routes; include/exclude logic; no A→B→A cycles. Fan-out to jobs for each allowed dest.
5. Place in `NEEDS_REVIEW`, never send until approved by human (MVP). User previews and edits original caption.
6. On approval, enqueue transaction; dispatcher checks kill switch, rate, quiet hours, permission & connector status again.
7. Send via sidecar; process definitive ACK. `SENT` or confirmed failure; ambiguous ACK → UNKNOWN.
8. Emit audit trail + UI update. **No false Shopee click/commission metrics.**

### F3: Bot reply in same group
Same ingestion but `IN_GROUP_REPLY`: ensure group owned/authorized, ignore own message, limit one response per user message, use allowed reply/quote API, opt-in disclosures. If unsupported quote, fall back to normal reply with source reference; no infinite auto-replies.

### F4: Manual broadcast
Admin writes caption + link, select allowed targets; confirm exact count and preview; schedule/queue; cancel jobs not yet `SENDING`. Error per target does not erase others.

### F5: Outage and restart
- Sidecar stops → mark connector DEGRADED, stop enqueuing sends, preserve inbox/jobs.
- Restart while QUEUED → recover using database; while SENDING with unknown ACK → UNKNOWN_RESULT, **no automatic resend**.
- QR expires → prompt reconnect, don't spam login attempts. Limit connect attempts and obey platform policies.
- User revokes source permission → stop processing new messages and cancel queued jobs pending for that source after review.
- Shopee redirect succeeds but click report absent → attribution remains UNVERIFIED and final publication gate stays according to admin settings.

## 8. Security, privacy, compliance gates

- No login cookie/QR tokens/session in plaintext logs, markdown exports, crash dumps or support screenshots. Session secrets in secure vault and only in connector process memory while active.
- URL resolver: allowlisted Shopee hostnames only, fixed number of redirects, block localhost/private address ranges/metadata endpoints, DNS revalidation after redirect, limit download size and time.
- No unsafe general `shell:allow-execute args=true` from untrusted frontend; Tauri sidecar spawn and args strictly fixed in Rust.
- CSP Tauri webview deny remote executable JS. No analytics exfiltration; store minimal chat messages with deletion/retention.
- GDPR/privacy like considerations: clear disclosures of group monitoring, source consent, processing scope, and data export/delete. Legal terms/platform rules should be reviewed before production deployment.
- Separate `TEST` and `PRODUCTION`: live adapter **disabled by default**; manual sandbox test with explicit account/group; no automation of mass unsolicited posting or policy bypass.
- If Shopee API credentials become available, prefer official `generateShortLink` and report queries. Authentication requires granted app credentials; do not fake API responses.

## 9. Testing matrix and release gate

| Scenario | Fixture / Procedure | Expected |
|---|---|---|
| L01 | Long Xiaomi slug `-i.78946027.47360009741` | Parse shop/item |
| L02 | `shopee.vn/product-i.78946027.47360009741` | Canonical stable |
| L03 | `shopee.vn/product/78946027/47360009741` | Valid alternate URL |
| L04 | Long link with `extraParams.display_model_id` | Store variant and show warning |
| L05 | Official Shopee shortlink | Expand with domain restrictions |
| L06 | `an_redir` received as input | Extract original safely or reject recursion; no nested redirect |
| L07 | Domain evil-shopee.vn | Reject |
| L08 | localhost / private IP redirection | Block SSRF |
| L09 | 5 redirect loops | Stop with typed error |
| L10 | Mixed non-Shopee links + punctuation | Only replace valid product URLs |
| M01 | Same message 1000 times | Exactly one durable inbox record |
| M02 | Message from bot itself | No loop / no publish |
| M03 | Group found but not approved | Discard before storing content |
| M04 | Source→Destination→Source | Route cycle blocked |
| M05 | Missing destination permission | No job allowed |
| Q01 | Crash before commit | Safe replay |
| Q02 | Crash after inbox commit | Replay only to next stage |
| Q03 | Crash before channel SEND call | Retry eligible if definitely not sent |
| Q04 | Crash after SEND but before ACK | UNKNOWN, no auto-retry |
| Q05 | Remote definitive reject | FAILED with code |
| Q06 | Retryable non-send network error | Bounded retry |
| Q07 | Cancel queued task | Not sent |
| Q08 | Kill switch during queue | No new send |
| C01 | QR expiry | Correct UI; no secret in log |
| C02 | Connector disconnect | DEGRADED, recover without lost queue |
| C03 | ZCA listener already connected elsewhere | UI actionable warning; no hidden override |
| UI01 | Empty DB first launch | Onboarding; no misleading KPIs |
| UI02 | Theme light/dark, 125% zoom | Readable, accessible |
| UI03 | Keyboard modal and Table | Focus visible / no trap escape |
| UI04 | Errors and recoveries | Vietnamese actionable toast |
| SEC01 | CSV formula injection string `=...` | Escaped on export |
| SEC02 | Cookie value in error | Redacted |
| REL01 | Clean Windows install | App opens; no Node globally needed |
| REL02 | DB restored after restart | Same state and no double send |

**Definition of Done global:** source checked in; types/lint/test pass; screenshots/log for UI; migrations verified; status sent **after each task**; no high risk P0 issue; release manual gate approved.

## 10. Development phases, task DAG, acceptance per task

The following section is **generated from `TASKS.json`** and is source-of-truth alongside it. Do each task in dependency order. `P0` tasks must pass before release. `P1` experimental features blocked by GO/NO-GO.

### P00 — Product/Architecture (6 tasks)

Decision gates and contracts.

#### `P00-T01` — Đóng băng scope và thuật ngữ [P0]
- **Dependencies:** none
- **Goal and exact scope:** Chốt một người dùng local-first; 1 tài khoản Zalo test; Shopee trước; review-by-default; tự đăng chỉ nhóm được cấp phép.
- **Expected files:** `docs/PRD.md`, `docs/GLOSSARY.md`
- **Acceptance criteria:** Phân biệt Auto Reply / Cross-group Republish / Broadcast; Ghi P0/P1/P2 và non-goals; Ghi rõ click != commission và connector Zalo không chính thức.
- **Mandatory checks:** Review văn bản bằng checklist sản phẩm; Không có claim chưa xác minh.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P00-T02` — Lập evidence matrix Affinex [P0]
- **Dependencies:** `P00-T01`
- **Goal and exact scope:** Chuyển audit Affinex thành ma trận Observed/Published/Unknown/Designed, không reverse-engineer private app.
- **Expected files:** `docs/research/AFFINEX_MATRIX.md`
- **Acceptance criteria:** Đủ 18 menu kể cả Overview; Mỗi tính năng có nguồn và confidence; Gắn nhãn U cho trang chưa quan sát.
- **Mandatory checks:** Review route list so với audit; Không mô tả form U là observed.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P00-T03` — Xác minh toolchain/preset b0 [P0]
- **Dependencies:** `P00-T01`
- **Goal and exact scope:** Đo phiên bản pnpm/node/Rust; chạy shadcn CLI trong scratch; kiểm tra preset b0 và components.json do CLI sinh.
- **Expected files:** `docs/decisions/ADR-001-toolchain.md`
- **Acceptance criteria:** Dùng preset b0 nguyên trạng; không tự đoán theme tokens; Lockfile được commit; Lệnh bootstrap chạy lại từ máy sạch được.
- **Mandatory checks:** pnpm -v; node -v; rustc -V; pnpm exec shadcn --help hoặc --version.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P00-T04` — ADR kiến trúc & threat model [P0]
- **Dependencies:** `P00-T01`, `P00-T03`
- **Goal and exact scope:** Chốt Rust là owner DB/queue; Node sidecar chỉ adapter; UI qua typed invoke, không gọi Zalo trực tiếp.
- **Expected files:** `docs/architecture/ADR-002-architecture.md`, `docs/security/THREAT_MODEL.md`
- **Acceptance criteria:** Có sơ đồ process + trust boundary; Data retention, quyền nguồn/đích, giới hạn send; Nêu xử lý crash trước/sau publish ACK.
- **Mandatory checks:** Architecture review; Threat model có ít nhất 10 tình huống.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P00-T05` — Thiết kế schema data + IPC v1 [P0]
- **Dependencies:** `P00-T04`
- **Goal and exact scope:** Định nghĩa bảng/trạng thái/schemas type-safe, schema_version và contract error/result.
- **Expected files:** `docs/contracts/IPC-v1.md`, `packages/contracts/src/index.ts`
- **Acceptance criteria:** Có ID stable, timestamps UTC, enums hợp lệ; UI/Node/Rust dùng cùng event names; Không đưa cookie/QR secret vào events.
- **Mandatory checks:** Schema contract tests; Typecheck shared types.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P00-T06` — Nguyên tắc status sau mỗi task [P0]
- **Dependencies:** `P00-T01`
- **Goal and exact scope:** Tạo protocol OpenBot: task status file, 1 commit/task, progress message ngay sau PASS, không báo DONE khi chưa test.
- **Expected files:** `docs/OPENBOT_PROTOCOL.md`, `.openbot/status.json`, `TASKS.md`
- **Acceptance criteria:** Có mẫu DONE/BLOCKED/FAILED; Một task chỉ DONE khi AC+test pass; Report gồm commit/hash, evidence, next task.
- **Mandatory checks:** Tạo một báo cáo task dry-run rồi reset TODO; JSON schema status valid.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P01 — UI+Tauri Foundation (7 tasks)

b0 Vite setup, Tauri, shell.

#### `P01-T01` — Khởi tạo shadcn b0 Vite React [P0]
- **Dependencies:** `P00-T03`, `P00-T05`
- **Goal and exact scope:** Chạy đúng CLI được user chọn, đặt dự án bonbon-automation; giữ CSS variables preset.
- **Expected files:** `package.json`, `components.json`, `src/main.tsx`, `src/index.css`
- **Acceptance criteria:** Vite chạy; preset b0 được giữ; không thêm UI kit khác; ESLint, TS strict cấu hình ban đầu.
- **Mandatory checks:** pnpm dev; pnpm build.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T02` — Thêm Tauri v2 vào Vite [P0]
- **Dependencies:** `P01-T01`
- **Goal and exact scope:** Dùng pnpm tauri init cho dự án Vite đã có; thiết lập beforeDevCommand, devUrl, frontendDist.
- **Expected files:** `src-tauri/tauri.conf.json`, `src-tauri/src/lib.rs`, `src-tauri/capabilities/default.json`
- **Acceptance criteria:** Tauri dev mở webview, không có white screen; App identifier ổn định, icon placeholder.
- **Mandatory checks:** pnpm tauri dev; cargo check.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T03` — Thiết lập workspace, scripts và CI [P0]
- **Dependencies:** `P01-T02`
- **Goal and exact scope:** Cấu hình pnpm workspace cho packages/contracts, packages/affiliate-core, sidecar; scripts test/typecheck/lint.
- **Expected files:** `pnpm-workspace.yaml`, `package.json`, `.github/workflows/ci.yml`
- **Acceptance criteria:** pnpm -r typecheck/lint/test hoạt động; CI không cần credentials; Tránh cài thêm framework fullstack.
- **Mandatory checks:** pnpm install --frozen-lockfile; pnpm lint && pnpm typecheck.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T04` — Thiết lập routing và app shell [P0]
- **Dependencies:** `P01-T01`, `P00-T05`
- **Goal and exact scope:** Tạo sidebar, topbar, breadcrumbs, breadcrumbs, error boundary, skeleton, page placeholder.
- **Expected files:** `src/app/router.tsx`, `src/components/shell/`, `src/pages/`
- **Acceptance criteria:** Tất cả 10 route P0/P1 điều hướng được; Sidebar 240/72, keyboard, responsive; Không copy asset/style Affinex.
- **Mandatory checks:** React test links, axe smoke; Visual compare light/dark.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T05` — Áp dụng b0 design tokens và component library [P0]
- **Dependencies:** `P01-T04`
- **Goal and exact scope:** Dựa trên CSS variables thật từ preset; thêm theme switch, icon, toast, dialog, form, table primitives.
- **Expected files:** `src/components/ui/`, `src/styles/`, `docs/design/FOUNDATIONS.md`
- **Acceptance criteria:** Không overwrite components.json; Tông Bòn Bon là layer branding, không hardcode token giả; Focus, contrast, modal trap đúng.
- **Mandatory checks:** Component tests + keyboard; Snapshot theme.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T06` — Mock repositories và seed UI [P0]
- **Dependencies:** `P01-T04`, `P00-T05`
- **Goal and exact scope:** Xây mock data theo contracts, có scenario empty/loading/error/success; UI chưa gọi thật DB.
- **Expected files:** `src/mocks/`, `src/lib/repositories/`
- **Acceptance criteria:** Mock được bật chỉ dev/test, không lộ trong production; Mọi màn hình có realistic state; Không ngụy tạo click/commission.
- **Mandatory checks:** Unit mock provider; pnpm build no demo secrets.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P01-T07` — Desktop UX: app state, tray, single instance [P0]
- **Dependencies:** `P01-T02`, `P01-T04`
- **Goal and exact scope:** Thiết lập window min-size, tray menu pause/open/quit; đóng window vs thoát rõ; single-instance plugin.
- **Expected files:** `src-tauri/src/desktop/`, `src-tauri/tauri.conf.json`
- **Acceptance criteria:** Thoát app dừng sidecar an toàn; Ẩn tray chỉ khi người dùng bật; Không giữ bot chạy khi UI báo đã dừng.
- **Mandatory checks:** Manual window close/reopen; Single-instance test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P02 — Local Data & Security (6 tasks)

SQLite Rust owner, secrets, IPC.

#### `P02-T01` — SQLite migrations initial [P0]
- **Dependencies:** `P00-T05`, `P01-T02`
- **Goal and exact scope:** Dùng sqlx Rust trực tiếp; migrations versioned; bật WAL, busy_timeout, FK; Rust owner duy nhất.
- **Expected files:** `src-tauri/migrations/0001_init.sql`, `src-tauri/src/db/`
- **Acceptance criteria:** Migrate fresh và existing được; Không cấp UI raw SQL write permission; Dữ liệu dưới app data directory.
- **Mandatory checks:** cargo test migrations; Open/close DB twice.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P02-T02` — Repository CRUD cho config/accounts/groups [P0]
- **Dependencies:** `P02-T01`
- **Goal and exact scope:** Repository Rust typed, transaction semantics, constraints, timestamp; paginate.
- **Expected files:** `src-tauri/src/db/repositories/`
- **Acceptance criteria:** CRUD group/accounts/profile hoạt động; Unique indexes chặn trùng; Không lưu secrets plaintext.
- **Mandatory checks:** cargo test repository; FK integrity tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P02-T03` — Secrets encryption và redact logs [P0]
- **Dependencies:** `P02-T01`
- **Goal and exact scope:** Dùng OS secure store hoặc Stronghold; session/tokens không đi vào frontend/local logs; hỗ trợ xoá phiên.
- **Expected files:** `src-tauri/src/security/`, `docs/security/SECRETS.md`
- **Acceptance criteria:** No secret in SQLite plaintext/console; Có revoke & wipe; Redaction test cho cookie, token, query.
- **Mandatory checks:** Rust unit redaction; grep test fixture logs.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P02-T04` — Typed IPC commands [P0]
- **Dependencies:** `P02-T02`, `P00-T05`
- **Goal and exact scope:** Tauri invoke allowlist read/write configs, groups, routes, jobs; errors code typed và giới hạn input.
- **Expected files:** `src-tauri/src/commands/`, `src/lib/tauri-client.ts`
- **Acceptance criteria:** Không có exec shell tùy ý từ UI; Validation Zod TS + serde Rust; Mọi command có output kiểu ổn định.
- **Mandatory checks:** Contract integration test; Invalid args returns error.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P02-T05` — Activity audit log + health store [P0]
- **Dependencies:** `P02-T01`, `P02-T04`
- **Goal and exact scope:** Lưu append-only event timeline, heartbeat time, correlation ID, trace ID; chỉ dữ liệu tối thiểu.
- **Expected files:** `src-tauri/src/audit/`, `src-tauri/src/db/`
- **Acceptance criteria:** Report error cause + phase; Redact PII/secret; Filter theo route/job/time.
- **Mandatory checks:** Rust tests log serialization; Redaction regression.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P02-T06` — Backup/export/retention policy [P0]
- **Dependencies:** `P02-T01`, `P02-T03`
- **Goal and exact scope:** Backup DB nhất quán, restore with validation, export CSV logs stripped, cleanup retention mặc định.
- **Expected files:** `src-tauri/src/backup/`, `src/pages/settings/`
- **Acceptance criteria:** Backup restore mở app khác chính xác; Lịch xóa configurable; Không backup session secret mặc định.
- **Mandatory checks:** Restore test; CSV injection escaping.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P03 — Shopee Affiliate Engine (8 tasks)

parser, resolver, URL generation, attribution.

#### `P03-T01` — Shopee URL parser unit engine [P0]
- **Dependencies:** `P01-T03`, `P00-T05`
- **Goal and exact scope:** Parser pure TS, URL decoded safely; support long -i.shop.item, product-i.shop.item, /product/shop/item; detect aff links.
- **Expected files:** `packages/affiliate-core/src/parser.ts`, `packages/affiliate-core/test/parser.test.ts`
- **Acceptance criteria:** Extract shop,item cho >=25 fixture; Reject malformed/other domains; Không dựa vào tên sản phẩm.
- **Mandatory checks:** pnpm test parser; Fuzz malformed input.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T02` — Short-link resolver an toàn [P0]
- **Dependencies:** `P03-T01`
- **Goal and exact scope:** Resolve 1-3 redirect trên allowlist Shopee; HEAD->GET fallback khi cần; timeout; block local/private IP.
- **Expected files:** `packages/affiliate-core/src/resolver.ts`, `packages/affiliate-core/test/resolver.test.ts`
- **Acceptance criteria:** Không fetch localhost/private/custom DNS; Giới hạn 3 hops/5s/response size; Không gửi cookies hoặc credentials.
- **Mandatory checks:** SSRF unit tests; Timeout/redirect loops.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T03` — Canonicalization + variant warnings [P0]
- **Dependencies:** `P03-T01`
- **Goal and exact scope:** Tạo shopee.vn/product-i.shop.item; parse extraParams.display_model_id; ghi warning mất biến thể.
- **Expected files:** `packages/affiliate-core/src/canonicalize.ts`
- **Acceptance criteria:** Không đổi Shop/Item; selectedModelId preserved in metadata; Cảnh báo khi link clean không giữ lựa chọn SKU.
- **Mandatory checks:** Fixtures long slug, query, encoded URL; Invariant tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T04` — Affiliate converter strategy interface [P0]
- **Dependencies:** `P03-T03`, `P00-T05`
- **Goal and exact scope:** Implement mode DRAFT_AN_REDIR, OFFICIAL_API và DISABLED; mode draft không được claim commission validated.
- **Expected files:** `packages/affiliate-core/src/converters/`, `packages/contracts/src/affiliate.ts`
- **Acceptance criteria:** encode query đúng một lần; affiliate_id/sub_id validated; No nested an_redir; Status unverified until official evidence.
- **Mandatory checks:** Unit exact URL; invalid ID/sub-ID.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T05` — Shopee Open API adapter (credential-gated) [P1]
- **Dependencies:** `P03-T04`, `P02-T03`
- **Goal and exact scope:** Define interface và optional GraphQL generateShortLink; không hardcode key; demo mock nếu không có app secret.
- **Expected files:** `packages/affiliate-core/src/shopee-api/`
- **Acceptance criteria:** Code disabled khi thiếu credential; Secret không đi vào UI/log; Network & rate-limit errors handled.
- **Mandatory checks:** Mock GraphQL response; Missing key gives actionable message.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T06` — Attribution validation states [P0]
- **Dependencies:** `P03-T04`
- **Goal and exact scope:** Tách redirect tested / Shopee dashboard click verified / order verified / commission approved; không suy diễn.
- **Expected files:** `packages/contracts/src/affiliate.ts`, `src/pages/converter/`
- **Acceptance criteria:** Có 4 nhãn không đánh đồng; Audit source/time mỗi xác minh; No fake dashboard click KPI.
- **Mandatory checks:** Unit state transitions; UI snapshot statuses.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T07` — Converter UI & batch paste [P0]
- **Dependencies:** `P03-T04`, `P01-T05`, `P02-T04`
- **Goal and exact scope:** Dán link/text, preview raw+clean+affiliate, variant warning, batch rows, copy/export; lỗi inline.
- **Expected files:** `src/pages/converter/`, `src/components/converter/`
- **Acceptance criteria:** User preview thấy đầy đủ redirects, IDs, sub_id; Bấm copy một link chính xác; Disabled action khi failed validation.
- **Mandatory checks:** RTL/playwright test copy; Bad input/variant tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P03-T08` — Manual message rewriter [P1]
- **Dependencies:** `P03-T04`, `P03-T07`
- **Goal and exact scope:** Nhận văn bản chứa nhiều URL; thay từng URL Shopee vào vị trí; giữ text do người dùng sở hữu; tránh tự sao chép nguồn.
- **Expected files:** `packages/affiliate-core/src/message-rewriter.ts`, `src/pages/message-converter/`
- **Acceptance criteria:** Non-Shopee URL giữ nguyên; Có dry run diff, undo/copy; Không thay nhầm URL trùng substring.
- **Mandatory checks:** Tests multi-URL and punctuation; UI diff snapshot.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P04 — Channel Adapters (10 tasks)

mock then Zalo feasibility.

#### `P04-T01` — Adapter interface & event envelope [P0]
- **Dependencies:** `P00-T05`, `P02-T04`
- **Goal and exact scope:** Define connect/disconnect/listGroups/subscribe/send/health, normalized group/message envelope, retry classification.
- **Expected files:** `packages/contracts/src/channels.ts`, `sidecar/src/adapters/types.ts`
- **Acceptance criteria:** Không rò lớp ZCA vào domain; Stable event_id/thread id; ACK per command.
- **Mandatory checks:** Typecheck all packages; Contract fixtures.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T02` — Mock adapter & simulator [P0]
- **Dependencies:** `P04-T01`
- **Goal and exact scope:** Mock groups/messages/outbound ACK, faults, disconnect, duplicate messages, race; full offline.
- **Expected files:** `sidecar/src/adapters/mock/`, `tests/fixtures/chat/`
- **Acceptance criteria:** Có 3 nhóm 2 account giả lập; send failure + ambiguous result mô phỏng; Không internet.
- **Mandatory checks:** Mock integration E2E; Failure injection scripts.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T03` — Sidecar Node build feasibility spike [P0]
- **Dependencies:** `P04-T01`, `P01-T02`
- **Goal and exact scope:** Chọn binary bundler compatible với zca-js; smoke load ESM, QR deps, ws & target triple; quyết định trước phát triển connector thật.
- **Expected files:** `sidecar/package.json`, `scripts/build-sidecar.*`, `docs/decisions/ADR-003-sidecar.md`
- **Acceptance criteria:** Tạo binary x64/arm64 target dev; Chạy không cần global Node; Nếu blocker thì ADR phương án bundle runtime, không đoán.
- **Mandatory checks:** Run packaged binary; Launch via Tauri dev.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T04` — IPC Rust ↔ sidecar robust [P0]
- **Dependencies:** `P04-T02`, `P04-T03`, `P02-T04`
- **Goal and exact scope:** JSONL stdin/stdout hoặc local socket riêng, request_id timeout, heartbeat, max payload, replay guarded; Rust launch/reap.
- **Expected files:** `src-tauri/src/sidecar/`, `sidecar/src/transport/`
- **Acceptance criteria:** Không IPC qua HTTP public port; Bounded queue/backpressure; Sidecar restart does not lose DB queue.
- **Mandatory checks:** 50 request IPC test; Malformed JSON and crash.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T05` — Connection lifecycle state machine [P0]
- **Dependencies:** `P04-T04`, `P02-T03`
- **Goal and exact scope:** DISCONNECTED/CONNECTING/QR_WAIT/CONNECTED/LISTENING/DEGRADED/RECONNECTING/STOPPED; no duplicate listeners.
- **Expected files:** `src-tauri/src/channels/`, `sidecar/src/lifecycle/`
- **Acceptance criteria:** UI distinguish connected vs listening; Retry bounded with user-visible errors; Explicit Disconnect terminates listener.
- **Mandatory checks:** Unit transitions; Simulated expired QR/reconnect.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T06` — Connections UI [P0]
- **Dependencies:** `P04-T05`, `P01-T05`
- **Goal and exact scope:** Connection cards, QR modal, local permission warning, logs, connect/stop; QR privacy protection.
- **Expected files:** `src/pages/connections/`, `src/components/connections/`
- **Acceptance criteria:** QR expiry + refresh + no session leak; State updates reliable; One-click disconnect and delete session.
- **Mandatory checks:** Keyboard tests; Mock QR states.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T07` — Group sync & permission metadata [P0]
- **Dependencies:** `P04-T01`, `P02-T02`
- **Goal and exact scope:** Sync paginated group list, preserve user source/destination roles; require permission justification before use.
- **Expected files:** `src-tauri/src/groups/`, `src/pages/groups/`
- **Acceptance criteria:** No auto-enable all discovered groups; Group opt-in explicit; Refresh does not overwrite consent.
- **Mandatory checks:** CRUD+sync fixtures; Permissions regression.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T08` — Zalo personal adapter experimental [P1]
- **Dependencies:** `P04-T05`, `P04-T07`
- **Goal and exact scope:** Spike zca-js on TEST ACCOUNT only; QR, list groups, listener, send 1 test to owned/authorized group; kill switch.
- **Expected files:** `sidecar/src/adapters/zalo-personal/`, `docs/risks/ZALO.md`
- **Acceptance criteria:** Feature flag default OFF; No session logging; Only authorized groups; If TOS/security not acceptable, block release.
- **Mandatory checks:** Manual one controlled test; Restart/disconnect test.
- **Risk/remark:** Unofficial API; can cause account suspension. Do not automate bypass of enforcement or capchas.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T09` — Zalo OA GMF adapter feasibility [P2]
- **Dependencies:** `P04-T01`
- **Goal and exact scope:** Investigate official API eligibility, webhook, auth, supported group constraints and event mapping; prototype only if access granted.
- **Expected files:** `docs/research/ZALO_GMF.md`, `sidecar/src/adapters/zalo-gmf/`
- **Acceptance criteria:** Document differences from personal groups; No fabricated endpoints/credentials; Adapter compile can be stubbed.
- **Mandatory checks:** Mock webhook signature test if documented; Decision gate.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P04-T10` — Telegram Bot API adapter [P2]
- **Dependencies:** `P04-T01`, `P04-T04`
- **Goal and exact scope:** grammY-based send/read with bot token stored securely; explicit group permission; optional after core.
- **Expected files:** `sidecar/src/adapters/telegram/`
- **Acceptance criteria:** No Telegram user session scraping; Connected group consent; Send ack/status mapped.
- **Mandatory checks:** Mock grammY updates; Test chat sandbox.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P05 — Automation Engine (10 tasks)

durable inbox, routes, queue, sender.

#### `P05-T01` — Message ingestion + durable inbox [P0]
- **Dependencies:** `P02-T01`, `P04-T02`, `P04-T04`
- **Goal and exact scope:** Normalize and store first, ACK after DB commit, unique(account,group,messageId), ignoring bot/self messages.
- **Expected files:** `src-tauri/src/pipeline/ingest.rs`
- **Acceptance criteria:** Duplicates ignored; No lost messages after app restart; Quarantine unsupported content.
- **Mandatory checks:** Replay 1000 events; Restart at insert boundary.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T02` — Source allowlist/consent enforcement [P0]
- **Dependencies:** `P05-T01`, `P04-T07`
- **Goal and exact scope:** Only read/store/process allowed groups; source consent status per group/route; retention guard.
- **Expected files:** `src-tauri/src/pipeline/permissions.rs`
- **Acceptance criteria:** Disallowed source dropped before persistence of content; Expired consent pauses rules; UI shows why ignored.
- **Mandatory checks:** Permission integration tests; Revocation test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T03` — Content extraction & URL processing [P0]
- **Dependencies:** `P05-T02`, `P03-T04`
- **Goal and exact scope:** Handle plain text, multiple links, URL shortener, nested/tracking links; attach product candidates + warnings.
- **Expected files:** `src-tauri/src/pipeline/processor.rs`, `packages/affiliate-core/src/`
- **Acceptance criteria:** Unsupported content yields diagnostic not crash; No raw affiliate URL substitution without origin; Variant issue marked NEEDS_REVIEW.
- **Mandatory checks:** Fixture E2E 25 messages; Mixed-case/Unicode tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T04` — Duplicate detection & loop prevention [P0]
- **Dependencies:** `P05-T03`
- **Goal and exact scope:** Message hash + product/window checks; own-bot id suppression; origin tag/correlation to prevent cross-group cycles.
- **Expected files:** `src-tauri/src/pipeline/dedupe.rs`
- **Acceptance criteria:** No same source event processed twice; No forwarding group A->B->A; Time-window configurable.
- **Mandatory checks:** Cycle A-B-A test; Repeated 10x event.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T05` — Routing rules engine [P0]
- **Dependencies:** `P05-T04`, `P02-T02`
- **Goal and exact scope:** Rules source→destinations mode REPLY/REPUBLISH, filters, cap, schedule, approval, permission; preview evaluation.
- **Expected files:** `src-tauri/src/rules/`, `packages/contracts/src/routes.ts`
- **Acceptance criteria:** Deterministic priority; No wildcard all groups default; Invalid source=dest republish denied.
- **Mandatory checks:** Matrix rules table tests; Rule dry-run output.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T06` — Durable publish queue & state machine [P0]
- **Dependencies:** `P05-T05`, `P02-T01`
- **Goal and exact scope:** Enqueue per destination; states PENDING_REVIEW→APPROVED→QUEUED→SENDING→SENT/FAILED/UNKNOWN; transactions+leases.
- **Expected files:** `src-tauri/src/queue/`, `src-tauri/migrations/0002_queue.sql`
- **Acceptance criteria:** Retries never double-send uncertain status; Lease expiry enters UNKNOWN (manual reconcile); Cancel pending only; Ids unique.
- **Mandatory checks:** Crash at before/after ACK; Concurrent workers test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T07` — Sender, rate limit & kill switch [P0]
- **Dependencies:** `P05-T06`, `P04-T04`
- **Goal and exact scope:** Per-account/group rate limits conservative configurable; randomized gap not a bypass tactic; cancel/pause all; stop on account warnings.
- **Expected files:** `src-tauri/src/queue/sender.rs`, `src-tauri/src/commands/automation.rs`
- **Acceptance criteria:** Per destination ACK logged; No retries on ambiguous send; All send disabled unless gate enabled.
- **Mandatory checks:** Fault injection 429/reconnect; Kill switch under load.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T08` — In-group reply mode [P0]
- **Dependencies:** `P05-T07`
- **Goal and exact scope:** Only within owned/authorized group; format transparent affiliate disclosure; ignore self; optional approval.
- **Expected files:** `src-tauri/src/modes/reply.rs`
- **Acceptance criteria:** Reply references original message when platform supports; No echo loop; Default off until click validation.
- **Mandatory checks:** Offline end-to-end; 1 sandbox send.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T09` — Cross-group republish mode [P0]
- **Dependencies:** `P05-T07`
- **Goal and exact scope:** User-authorized source content only; generate original caption template, no copy others images/text; manual approve default.
- **Expected files:** `src-tauri/src/modes/republish.rs`
- **Acceptance criteria:** Source ownership check; Destination explicit opt-in; Metadata links source, route, publish job.
- **Mandatory checks:** Offline group A→B E2E; Attempt unauthorized blocked.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P05-T10` — Schedule/quiet hours & job recovery [P1]
- **Dependencies:** `P05-T06`
- **Goal and exact scope:** Persist schedule UTC+timezone Asia/Ho_Chi_Minh; restart replay safe; quiet-hours.
- **Expected files:** `src-tauri/src/scheduler/`
- **Acceptance criteria:** No send outside allowed time; DST-safe generic timezone logic; Reboot no duplicate.
- **Mandatory checks:** Clock injection tests; Offline missed job tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P06 — Desktop UI/UX (10 tasks)

screen-by-screen implementation.

#### `P06-T01` — Onboarding wizard UI [P0]
- **Dependencies:** `P01-T05`, `P03-T07`, `P04-T06`
- **Goal and exact scope:** Steps local setup → affiliate → mock/connector → groups → route → dry-run; progress persist.
- **Expected files:** `src/pages/onboarding/`
- **Acceptance criteria:** Exit/reopen resumes; Skip unavailable Zalo live until qualified; Clear risks, no deceptive "ready".
- **Mandatory checks:** Wizard route tests; Empty/blocked tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T02` — Dashboard/health UI [P0]
- **Dependencies:** `P02-T05`, `P04-T05`, `P05-T06`
- **Goal and exact scope:** Cards configured/connected/listening/converting/sending distinct, last heartbeat, recent activity, quick test.
- **Expected files:** `src/pages/dashboard/`, `src/components/dashboard/`
- **Acceptance criteria:** Live health from local store; Charts label local counts vs Shopee metrics; All cards drill down.
- **Mandatory checks:** Mock state tests; Snapshot 1280/1440.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T03` — Groups UI & details drawer [P0]
- **Dependencies:** `P04-T07`, `P01-T05`
- **Goal and exact scope:** DataTable searchable; source/destination roles; consent badge with explanation; sync/test.
- **Expected files:** `src/pages/groups/`
- **Acceptance criteria:** Group permission can be edited/revoked; No hidden implicit permission; Loading/empty/error states.
- **Mandatory checks:** Filter tests; Role assignment tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T04` — Routing rules editor UI [P0]
- **Dependencies:** `P05-T05`, `P06-T03`
- **Goal and exact scope:** Rule list + wizard with filters/destinations/review; dry-run route evaluation.
- **Expected files:** `src/pages/routes/`
- **Acceptance criteria:** Cannot save invalid route; Dry-run result explains include/exclude; Source/dest required.
- **Mandatory checks:** Form tests; Mode A/B fixtures.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T05` — Deal review queue UI [P0]
- **Dependencies:** `P05-T06`, `P03-T07`
- **Goal and exact scope:** Two-column list+preview, edit caption, variant warning, approval/skip/schedule, destination preview.
- **Expected files:** `src/pages/queue/`
- **Acceptance criteria:** No publish without explicit allow on test defaults; Duplicate warning; Button state matches queue transitions.
- **Mandatory checks:** Approve then send mock; Undo edit/skip tests.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T06` — History & event timeline UI [P0]
- **Dependencies:** `P02-T05`, `P05-T07`
- **Goal and exact scope:** Filters by source/dest/status/sub_id/date, detail drawer showing timeline and redacted error, export.
- **Expected files:** `src/pages/history/`
- **Acceptance criteria:** Explain failures with actionable labels; No raw sensitive data; Paginated view.
- **Mandatory checks:** Filter/export tests; Error trace snapshot.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T07` — Settings UX & operations [P0]
- **Dependencies:** `P02-T03`, `P02-T06`, `P05-T07`
- **Goal and exact scope:** Profiles, theme, retention, backups, auto-start, safe disconnect, global pause, data delete.
- **Expected files:** `src/pages/settings/`
- **Acceptance criteria:** Dangerous actions require confirmation; No ability to leak stored secrets via copy; Restart preserves settings.
- **Mandatory checks:** Settings mutation tests; Danger dialog keyboard.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T08` — Broadcast composer UI [P1]
- **Dependencies:** `P05-T07`, `P06-T03`
- **Goal and exact scope:** Manual broadcast text/link to selected authorized groups, schedule, preview, confirmation per target.
- **Expected files:** `src/pages/broadcast/`
- **Acceptance criteria:** Unselected groups never receive; Preview destinations counted; Can cancel pending; No unrestricted spam blast.
- **Mandatory checks:** Mock send group matrix; Cancel race test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T09` — Analytics UI & attribution import [P2]
- **Dependencies:** `P03-T06`, `P06-T06`
- **Goal and exact scope:** Local events dashboard plus CSV/API import Shopee reports when authorized, provenance badge and time range.
- **Expected files:** `src/pages/analytics/`
- **Acceptance criteria:** Clicks not inferred from request logs; Source dates/timezone explicit; Reports export reproducible.
- **Mandatory checks:** Import invalid CSV test; KPI provenance test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P06-T10` — Polish UI design system/accessibility [P0]
- **Dependencies:** `P06-T01`, `P06-T02`, `P06-T03`, `P06-T04`, `P06-T05`, `P06-T06`
- **Goal and exact scope:** Global empty/loading/error states, keyboard, hover, font scaling, light/dark, minimum width.
- **Expected files:** `src/components/ui/`, `docs/design/SCREENSHOTS.md`
- **Acceptance criteria:** No inaccessible critical actions; No content cutoff at min width; Consistent b0 tokens.
- **Mandatory checks:** axe audit all P0 screens; Visual regression.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P07 — QA & Distribution (8 tasks)

stress, risk gate, package.

#### `P07-T01` — Test harness & fixtures [P0]
- **Dependencies:** `P01-T03`, `P00-T05`
- **Goal and exact scope:** Khởi tạo smoke tests cho parser, contracts, queue, sidecar, UI với test data, không dùng tài khoản thật
- **Expected files:** `tests/fixtures/`, `tests/README.md`
- **Acceptance criteria:** Deterministic tests offline; No hard-coded login data; CI executes.
- **Mandatory checks:** pnpm test; cargo test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T02` — End-to-end mock flows [P0]
- **Dependencies:** `P05-T08`, `P05-T09`, `P06-T05`
- **Goal and exact scope:** Demo A: group bot reply; B: cross-group review; C: message converter; D: error retry
- **Expected files:** `tests/e2e/`, `docs/demo/`
- **Acceptance criteria:** Four flows pass with screenshots/logs; No real messages sent by test; Unhappy paths included.
- **Mandatory checks:** pnpm test:e2e; Manual acceptance video/screenshots.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T03` — Recovery & idempotency stress [P0]
- **Dependencies:** `P05-T06`, `P07-T02`
- **Goal and exact scope:** Crash/reboot at every queue state; 1000 duplicated inbox events; sidecar killed and restarted
- **Expected files:** `tests/stress/`, `docs/test-reports/`
- **Acceptance criteria:** No duplicate sends from known states; UNKNOWN manual review; No lost jobs.
- **Mandatory checks:** Crash inject tests; Lease/ACK reconciliation.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T04` — Security & privacy QA [P0]
- **Dependencies:** `P02-T03`, `P03-T02`, `P07-T02`
- **Goal and exact scope:** CSP, capabilities least privilege, SSRF, log redaction, CSV escaping, secret leak, export retention
- **Expected files:** `docs/security/QA.md`, `tests/security/`
- **Acceptance criteria:** No secret exposure; SSRF private IP blocked; Least privilege checked.
- **Mandatory checks:** Security checklist + audit; Secret search.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T05` — Live sandbox GO/NO-GO [P1]
- **Dependencies:** `P04-T08`, `P07-T04`, `P07-T03`
- **Goal and exact scope:** Chỉ nhóm test thuộc quyền quản lý, user approves, validate click/commission separately; connector flag OFF default
- **Expected files:** `docs/go-no-go/ZALO_SHOPEE.md`
- **Acceptance criteria:** All consents documented; Manual real test limited and auditable; Fail gate disables connector.
- **Mandatory checks:** One approved sandbox sample; Dashboard manual reconciliation.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T06` — Packaging Windows/macOS [P0]
- **Dependencies:** `P04-T03`, `P07-T03`, `P06-T10`
- **Goal and exact scope:** Build per target triple, pack sidecar, app icons, installer, verify no Node global required
- **Expected files:** `scripts/package/`, `docs/release/INSTALL.md`
- **Acceptance criteria:** Installer opens and app persists data; Sidecar launched bundled; Clean uninstall policy.
- **Mandatory checks:** Installer smoke on target OS; Code signing status.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T07` — Release docs & troubleshooting [P0]
- **Dependencies:** `P07-T06`, `P06-T07`
- **Goal and exact scope:** README, manual, FAQ QR expired/session, affiliate unverified, app restart, queue UNKNOWN
- **Expected files:** `README.md`, `docs/USER_GUIDE.md`, `docs/TROUBLESHOOTING.md`
- **Acceptance criteria:** Steps reproducible from fresh clone; User guidance for security and no commission guarantee; Troubleshooting by error code.
- **Mandatory checks:** Fresh-machine runbook replay; Link checks.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P07-T08` — Final QA signoff [P0]
- **Dependencies:** `P07-T02`, `P07-T03`, `P07-T04`, `P07-T06`, `P07-T07`
- **Goal and exact scope:** Trace each AC with evidence, no open P0 blockers, release checklist signed
- **Expected files:** `docs/release/SIGNOFF.md`
- **Acceptance criteria:** All P0 AC evidence present; Tasks statuses synchronized; Tagged release notes.
- **Mandatory checks:** Release check all CI green; Manual signoff.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

### P08 — Deferred Extensions (4 tasks)

orders, domain, multiple platforms.

#### `P08-T01` — Import Shopee conversionReport [P2]
- **Dependencies:** `P03-T05`, `P06-T09`
- **Goal and exact scope:** Use authorized API credentials only, pull conversion/validated reports; apply rate limits and reconcile by provenance.
- **Expected files:** `src-tauri/src/reports/`, `packages/affiliate-core/src/shopee-api/`
- **Acceptance criteria:** Must not show commission without source and time; Idempotent sync; Permission required.
- **Mandatory checks:** Mock GraphQL tests; Reconcile duplicates.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P08-T02` — Domain/shortlink service discovery [P2]
- **Dependencies:** `P03-T04`
- **Goal and exact scope:** Determine need for hosted redirect; desktop offline cannot offer public link host; document optional service architecture.
- **Expected files:** `docs/decisions/ADR-004-short-domain.md`
- **Acceptance criteria:** No fake local publicly reachable URLs; Threat model hosting/analytics; Can defer without breaking app.
- **Mandatory checks:** Link redirect design review.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P08-T03` — Additional marketplace connector interface [P3]
- **Dependencies:** `P03-T04`
- **Goal and exact scope:** Define capability flags for TikTok Shop/Lazada/BHX, no speculative implementation of unsupported platforms.
- **Expected files:** `packages/contracts/src/marketplaces.ts`
- **Acceptance criteria:** Disabled if no approved integration; UI labels supported vs planned; No fake commissions.
- **Mandatory checks:** Mock capability test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

#### `P08-T04` — Multi-account and profiles [P3]
- **Dependencies:** `P04-T05`, `P07-T08`
- **Goal and exact scope:** Support more than one account per channel with session isolation, watcher constraints, adapter licensing/permission.
- **Expected files:** `src-tauri/src/accounts/`, `sidecar/src/`
- **Acceptance criteria:** Zalo single web listener per account; No account cross-contamination; Private secrets separately scoped.
- **Mandatory checks:** Session isolation test.
- **Status:** `TODO`; implementer changes only when AC/tests have actual proof.

## 11. Dependency gates — STOP if previous phase missing

| Gate | Can move forward when | Do not do |
|---|---|---|
| G0 | P00 decisions, contracts & status protocol accepted | Create domain code before contracts |
| G1 | `pnpm dev`, `pnpm build`, `pnpm tauri dev` and b0 styling pass | Replace b0 with own theme |
| G2 | SQLite migrations, typed IPC, secrets complete | Send raw DB writes from frontend |
| G3 | Parser fixtures + SSRF + variant warnings + attribution states pass | Publicly claim tracking/payout |
| G4 | Mock adapter + IPC + sidecar binary bundle smoke test | Develop live Zalo adapter blind |
| G5 | All mock routing, idempotency, crash recovery pass | Turn on unattended posting |
| G6 | Onboarding, queue, history, settings states pass | Claim complete UX by only rendering dashboard |
| G7 | QA, permissions, manual sandbox approval and packaged binary pass | Distribute as production-safe |

## 12. Task reporting protocol — mandatory after EACH DONE

OpenBot must do these **in this order for every task**:

1. Select a task all deps DONE; set it `IN_PROGRESS` in `.openbot/status.json` and `TASK_BOARD.md`.
2. Perform smallest implementation meeting the task; document uncertainty rather than guessing; run named tests.
3. If tests fail: mark `FAILED` or `BLOCKED` and **report immediately**, do not silently mark DONE or proceed.
4. If tests pass: `git add` relevant files, `git commit -m "feat(PXX-TYY): <task title>"` if Git available; record commit SHA. Mark `DONE` in all status files; add brief evidence `.openbot/reports/PXX-TYY.md`.
5. **Immediately send user-visible TASK REPORT for exactly that task.** Do not wait until all phase tasks complete; do not pretend automatic scheduled notifications if agent cannot emit them during execution.
6. After report, choose next unlocked task and repeat if session permits. If uncertain require user decision, stop and ask ONE question.

### ✅/⛔ TASK REPORT — `{TASK_ID}`
- **Tên task:** {title}
- **Status:** DONE | BLOCKED | FAILED
- **Kết quả:** {mô tả ngắn, có thể kiểm chứng}
- **Files changed:** {đường dẫn cụ thể}
- **Commands run / result:** `{lệnh}` → PASS/FAIL
- **Acceptance criteria:** {n}/{n} passed; liệt kê mục chưa đạt
- **Evidence:** {commit SHA, test log, screenshot path; không tự tạo bằng chứng giả}
- **Risks / limitations:** {lỗi còn lại, sai khác so với đặc tả}
- **Next task unlocked:** `{TASK_ID}` / NONE
- **Need decision?:** {no / câu hỏi một ý}


**Heartbeat:** At the start of long-running task, give a brief update; if >20s without verified progress, provide meaningful progress or blocker, not generic waiting. But only claim `DONE` for actual verified code.

### Status JSON schema shape
```json
{
  "project": "bonbon-automation",
  "version": "1.0",
  "last_updated": null,
  "tasks": {
    "P00-T01": {
      "status": "TODO",
      "started_at": null,
      "finished_at": null,
      "commit": null,
      "test_results": [],
      "evidence": [],
      "blocker": null
    }
  }
}
```
Allowed status values: `TODO`, `IN_PROGRESS`, `BLOCKED`, `FAILED`, `DONE`. If dev environment lacks Git/target OS, say so, and do not claim binary packaging. Each `DONE` task must have at least one evidence item and actual acceptance checks run.

## 13. Reference repositories and docs (read for mechanisms, not copy-paste blindly)

| Reference | URL | Reference it for |
|---|---|---|
| shadcn/ui monorepo | https://github.com/shadcn-ui/ui | CLI, preset handling, generated UI components |
| shadcn CLI docs | https://ui.shadcn.com/docs/cli | `init --preset b0 --template vite` flags |
| shadcn Vite docs | https://ui.shadcn.com/docs/installation/vite | Vite React and components |
| Tauri core | https://github.com/tauri-apps/tauri | Tauri v2 process/commands/build patterns |
| Tauri sidecar official | https://v2.tauri.app/develop/sidecar/ | externalBin + permission/target triple |
| Node sidecar guide | https://v2.tauri.app/learn/sidecar-nodejs/ | self-contained Node binary integration |
| Tauri SQL guide | https://v2.tauri.app/plugin/sql/ | SQLite migration concepts (we select Rust sqlx ownership) |
| Tauri Stronghold | https://v2.tauri.app/plugin/stronghold/ | secrets management approach |
| ZCA-JS | https://github.com/RFS-ADRENO/zca-js | Experimental QR, listener, sendMessage, group semantics; unofficial risk |
| ZCA-JS API docs | https://zca-js.tdung.com | Actual current signatures: verify before coding |
| alden-bot open-source bot framework | https://github.com/alden-project/alden-bot | Event bus, permission middleware, sessions, rate-limited sends and plugin architecture; evaluate maturity |
| n8n-nodes-zalo-tools | https://github.com/nguyenvinh1234/n8n-nodes-zalo-tools | Reference QR/group/send/message-trigger mapping; **do not install n8n in this architecture** |
| zca-zalo-service | https://github.com/leanhluong/zca-zalo-service | Illustrates Zalo to upstream event pipe; its README warns fire-and-forget loss and unsecured local port; do NOT copy private-licensed code |
| Zalo Developers | https://developers.zalo.me/docs/ | Official OA GMF vs personal Zalo distinction |
| Telegram grammY | https://github.com/grammyjs/grammY | Official Bot API adapter in future |
| Shopee Affiliate Open API Explorer V2 | https://open-api.affiliate.shopee.vn/explorer/v2 | `generateShortLink`, `generateBatchShortLink`, reports; credentials needed |
| Affinex product | https://affinex.vn/ | **Public feature/flow reference only** |
| Affinex dashboard routes | https://affinex.vn/overview | **Authenticated menu & Overview only**; no claim full screen access |

### Important reference limitations
- The Affinex website is **not an open-source repository**; no claim of source availability, scraping private routes or copied code.
- ZCA-JS **does not imply Affinex uses ZCA-JS**; only a feasible reference implementation. Its README warns of account lock/ban and one web listener/account.
- Shopee `an_redir` observed redirect parameters, but dashboard click/order/commission status must be independently validated. Use private account's real reports; do not brute-force/artificially inflate clicks.
- No need for Figma/source screenshot unless available. If user later supplies page screenshots, attach source of evidence and update UI specs, not quietly rewrite observed facts.

## 14. Acceptance demonstration sequence for MVP

1. Clean install application → first run Onboarding, all live connectors OFF.
2. Create Affiliate Profile id `17390430626` only as demo metadata if user owns this ID; `sub_id=bonbon_test`, verify no hardcoded ID in committed source.
3. Paste Xiaomi long Shopee URL from user → extract `shop_id=78946027`, `item_id=47360009741`, canonical URL and `display_model_id` warning; output draft an_redir, status UNVERIFIED.
4. Mock group `SOURCE_A` permitted → simulate message with URL → source event stored once.
5. Mock group `DEST_B` permitted → enabled route with manual review → one draft displayed in Queue; edit caption and approve.
6. Mock sender accepts → job SENT with full timeline; kill switch pauses next job.
7. Simulate duplicate message and A→B→A cycle → no second job.
8. Simulate sidecar crash after send before ACK → job UNKNOWN, **not retried automatically**.
9. Close/reopen app → settings, groups, queue, history survive; no duplicate send.
10. Package Windows x64 (or agreed target) and open on clean OS without global Node.

**Release means these checks have evidence, not merely that code compiled.**
