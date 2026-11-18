# ADR-003: Lựa chọn Binary Bundler và Đóng gói Node.js Sidecar

**Mã tài liệu:** `ADR-003`
**Ngày:** 2026-11-18
**Trạng thái:** `ACCEPTED` (Đã hoàn thành feasibility spike, tạo dev binary x64/arm64, kiểm chứng chạy độc lập không cần global Node)
**Chủ sở hữu:** Social Automation Developer
**Đội ngũ phản biện:** Linus Developer (Core & Runtime Engineer), Vera QA
**Nhiệm vụ:** `P04-T03` — Sidecar Node build feasibility spike
**Tham chiếu:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`TASKS.json`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/TASKS.json), [`OPENBOT_INSTRUCTIONS.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/OPENBOT_INSTRUCTIONS.md), [`ADR-001-toolchain.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/decisions/ADR-001-toolchain.md), [`ADR-002-architecture.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md)

---

## 1. BỐI CẢNH & YÊU CẦU KỸ THUẬT (CONTEXT)

Theo kiến trúc đã phê duyệt tại [`ADR-002`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/architecture/ADR-002-architecture.md) và đặc tả tại [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md):
- Ứng dụng Bòn Bon Automation chạy trên nền tảng **Tauri v2 + Rust** (sở hữu SQLite và IPC).
- Các adapter kết nối mạng trò chuyện (đặc biệt là Zalo cá nhân qua thư viện `zca-js`, WebSocket `ws`, và thư viện tạo mã QR `qrcode`) được cách ly hoàn toàn bên trong tiến trình phụ **Node.js Sidecar**.
- **Ràng buộc bắt buộc (Non-negotiable constraints):**
  1. **Không yêu cầu người dùng cài đặt Node.js toàn cục (Zero Global Node Dependency):** Ứng dụng desktop phân phối cho người dùng cuối phải tự chứa runtime hoàn chỉnh, có thể khởi chạy binary sidecar mà không cần `node`, `npm`, hay `nvm` trong biến môi trường `$PATH`.
  2. **Tương thích hoàn toàn với hệ sinh thái npm hiện đại:** Phải hỗ trợ ES Modules, dynamic imports, WebSocket (`ws`), xử lý mã hóa (`crypto-js`, `pako`, `spark-md5` bên trong `zca-js`), và tạo mã QR (`qrcode`).
  3. **Hỗ trợ đa kiến trúc (Target Triples):** Phải đóng gói được binary theo chuẩn quy ước sidecar của Tauri v2 (`<name>-<target-triple>`), cụ thể là:
     - `aarch64-apple-darwin` (macOS Apple Silicon)
     - `x86_64-apple-darwin` (macOS Intel)
     - Sẵn sàng mở rộng sang `x86_64-pc-windows-msvc` (Windows x64) khi đóng gói phát hành.
  4. **An toàn & Minh bạch:** Không vượt tường bảo vệ, không eval mã không rõ nguồn gốc, ad-hoc codesign hợp lệ trên macOS để tránh bị Gatekeeper chặn.

Mục tiêu của nhiệm vụ **`P04-T03`** là thực hiện spike kỹ thuật để chọn giải pháp bundler tối ưu, đóng gói thành công dev binaries cho cả x64 và arm64, chứng minh khả năng khởi chạy không cần Node toàn cục và smoke-load thành công `zca-js`, `ws`, `qrcode` trước khi bước vào phát triển connector thật.

---

## 2. ĐÁNH GIÁ CÁC GIẢI PHÁP BUNDLER ỨNG VIÊN (EVALUATION)

Nhóm phát triển đã tiến hành khảo sát và thử nghiệm thực tế 4 phương án đóng gói:

| Tiêu chí so sánh | Phương án 1: Node SEA + esbuild (CHỌN) | Phương án 2: `@yao-pkg/pkg` / `pkg` | Phương án 3: `caxa` (Self-extracting) | Phương án 4: `bun build --compile` |
| :--- | :--- | :--- | :--- | :--- |
| **Bản quyền & Chuẩn hóa** | **Chuẩn chính thức từ Node.js Core (Node 20/22 LTS)** | Thư viện bên thứ ba (Vercel đã dừng bảo trì `pkg`) | Thư viện độc lập bên thứ ba | Runtime khác hoàn toàn (Bun) |
| **Thời gian đóng gói** | **Cực nhanh (~45ms esbuild + ~500ms postject)** | Chậm (>10s do phân tích AST sâu) | Trung bình (~2s giải nén) | Rất nhanh (<100ms) |
| **Độ tin cậy Runtime** | **Tuyệt đối (Chạy native Node runtime thật)** | Thấp (VFS dễ lỗi với dynamic imports) | Trung bình (Dễ lỗi quyền ghi file /tmp) | Tiềm ẩn rủi ro không tương thích `zca-js` |
| **Không cần Global Node** | **ĐẠT (Binary chứa sẵn Node runtime)** | ĐẠT | ĐẠT | ĐẠT |
| **Target Triples (x64 / arm64)**| **ĐẠT (Inject blob vào target node binary)** | ĐẠT (Tải prebuilt node) | ĐẠT (Yêu cầu node binary) | ĐẠT |
| **Tuân thủ quy định dự án**| **100% đúng stack Node.js** | 100% đúng stack Node.js | 100% đúng stack Node.js | **VI PHẠM QUY ĐỊNH (cấm đổi stack)** |
| **Kết luận đánh giá** | **CHẤP THUẬN (ACCEPTED)** | **BỊ LOẠI (REJECTED)** | **DỰ PHÒNG (BACKUP)** | **BỊ BÁC BỎ (DISQUALIFIED)** |

---

## 3. PHÂN TÍCH KỸ THUẬT SÂU: GIẢI PHÁP NODE SEA + ESBUILD

### 3.1 Cơ chế hoạt động (Pipeline)
1. **Giai đoạn 1 (Code Bundling):** `esbuild` được sử dụng để đóng gói toàn bộ mã nguồn TypeScript của sidecar cùng tất cả các dependency (`zca-js`, `ws`, `qrcode`, `pako`, `form-data`, `spark-md5`,...) thành một tệp CommonJS duy nhất `dist/sidecar/bundle.cjs`. Quá trình này khử bỏ toàn bộ sai biệt về module resolution và giải quyết triệt để các dynamic import.
2. **Giai đoạn 2 (SEA Preparation Blob):** Sinh tệp cấu hình `sea-config.json` chỉ định `main: bundle.cjs` và chạy `node --experimental-sea-config sea-config.json` để tạo ra tệp nhị phân `sea-prep.blob`.
3. **Giai đoạn 3 (Binary Injection):**
   - Sao chép bản binary Node.js nền tĩnh (static binary) tương ứng với kiến trúc mục tiêu (`darwin-arm64` hoặc `darwin-x64`).
   - Xóa bỏ chữ ký số cũ (`codesign --remove-signature`).
   - Sử dụng công cụ chuẩn `postject` để cấy `NODE_SEA_BLOB` vào binary với khóa Fuse chính thức.
   - Ký số ad-hoc trên macOS (`codesign --sign -`).
   - Đặt tệp kết quả vào thư mục `src-tauri/binaries/sidecar-<target-triple>`.

### 3.2 Các phát hiện quan trọng trong Spike (Critical Technical Findings)
Trong quá trình thực nghiệm trực tiếp trên máy trạm, nhóm phát triển đã phát hiện và khắc phục 3 cạm bẫy kỹ thuật đặc thù:
1. **Fuse Sentinel chính xác của Node.js v22+:**
   Tài liệu cũ thường ghi fuse `NODE_SEA_FUSE_fce680ab2e460d826f124fd116b765d8`. Tuy nhiên, lệnh quét thực tế chuỗi `NODE_SEA` trong binary Node v22.23.0 chỉ ra fuse chính xác là:
   `NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`.
   Sử dụng sai fuse sẽ khiến `postject` báo lỗi `Could not find the sentinel in the binary`.
2. **Yêu cầu Binary tĩnh (Static Linkage vs Dynamic Linkage):**
   Binary Node cài qua Homebrew (`/opt/homebrew/bin/node`) được biên dịch liên kết động với `@rpath/libnode.dylib`. Khi copy sang thư mục khác, binary bị lỗi `dyld: Library not loaded`. Giải pháp: Sử dụng bản phân phối chuẩn tĩnh từ nodejs.org hoặc Node cài qua `.local/bin/node`, bảo đảm chỉ liên kết với các thư viện hệ thống cơ bản của macOS (`CoreFoundation`, `Security`, `libc++`, `libSystem`).
3. **Quy trình ký Mach-O:**
   Trên macOS (đặc biệt là Apple Silicon arm64), nhân hệ điều hành từ chối chạy bất kỳ file thực thi nào bị sửa đổi sau khi đã ký. Do đó, việc xóa chữ ký trước khi inject và ký ad-hoc sau khi inject là bắt buộc để binary chạy trơn tru.

---

## 4. KẾT QUẢ KIỂM CHỨNG THỰC TẾ (VERIFICATION EVIDENCE)

Toàn bộ các tiêu chí nghiệm thu của `P04-T03` đã được kiểm chứng và đạt 100%:

### 4.1 Tạo Dev Binaries cho cả x64 và arm64
- **Binary arm64:** `src-tauri/binaries/sidecar-aarch64-apple-darwin` (108 MB)
- **Binary x64:** `src-tauri/binaries/sidecar-x86_64-apple-darwin` (111 MB)
- Cả hai binary đều chứa đầy đủ Node v22 runtime, mã bundle 1.5MB bao gồm `zca-js`, `ws`, `qrcode`, và toàn bộ thư viện phụ trợ.

### 4.2 Khởi chạy không cần Global Node
Thực thi kiểm tra với môi trường cô lập tuyệt đối, biến môi trường `$PATH` chỉ chứa `/usr/bin:/bin` (không có Node, không có npm):
```bash
env -i PATH="/usr/bin:/bin" src-tauri/binaries/sidecar-aarch64-apple-darwin --smoke
```
**Kết quả đầu ra:**
```json
{
  "status": "ok",
  "target": "arm64",
  "bundler": "node-sea+esbuild",
  "modules": {
    "zca_js": true,
    "ws": true,
    "qrcode": true
  },
  "qr_sample_len": 1562,
  "timestamp": "2026-11-18T13:57:18.470Z"
}
```
Binary chạy thành công, import và kiểm tra kiểu của `Zalo`, `ZaloApiError`, `WebSocket`, `QRCode`, tạo thử nghiệm mã QR hợp lệ trong bộ nhớ và thoát với exit code 0.

### 4.3 Kiểm tra Mach-O x86_64 và Segment NODE_SEA
```bash
file src-tauri/binaries/sidecar-x86_64-apple-darwin
# Kết quả: Mach-O 64-bit executable x86_64

otool -l src-tauri/binaries/sidecar-x86_64-apple-darwin | grep -A 2 NODE_SEA
# Kết quả: segname NODE_SEA, sectname __NODE_SEA_BLOB (size 0x1822f0)

codesign -v src-tauri/binaries/sidecar-x86_64-apple-darwin
# Kết quả: Hợp lệ (exit code 0)
```

### 4.4 Tương thích cấu hình Tauri dev và Hook Build tự động
Trong `src-tauri/tauri.conf.json`, mục `bundle.externalBin` và các hook build đã được cấu hình:
```json
"build": {
  "frontendDist": "../dist",
  "devUrl": "http://localhost:5173",
  "beforeDevCommand": "node scripts/build-sidecar.mjs && corepack pnpm dev",
  "beforeBuildCommand": "node scripts/build-sidecar.mjs && corepack pnpm build"
},
"bundle": {
  "externalBin": [
    "binaries/sidecar"
  ]
}
```
Lệnh `corepack pnpm tauri dev` đã được kiểm chứng tự động khởi chạy thành công:
1. Thực thi `beforeDevCommand` tự động đóng gói sidecar dev binaries nếu chưa có.
2. Khởi chạy máy chủ frontend Vite tại `http://localhost:5173`.
3. Biên dịch và khởi chạy nhị phân desktop `bonbon-automation` trơn tru.

### 4.5 Kiểm soát kiến trúc, xác thực nhạy theo kiến trúc máy trạm (Host-aware Verification) và khởi chạy Tauri nghiêm ngặt
Script `scripts/build-sidecar.mjs` không sử dụng bất kỳ đường dẫn tuyệt đối tĩnh nào. Script thực hiện phân giải động qua `os.homedir()`, `$PATH`, và thư mục nvm nếu có. Đồng thời:
1. **Cô lập thư mục trung gian đóng gói (Artifact Directory Isolation):** Toàn bộ tệp bundle (`bundle.cjs`), cấu hình SEA (`sea-config.json`) và preparation blob (`sea-prep.blob`) được đặt tại `sidecar/dist/`, hoàn toàn tách biệt khỏi `dist/` của Vite frontend (vốn bị Vite xóa sạch khi biên dịch `frontendDist`). Tránh triệt để xung đột tài nguyên "Can't read resource file" khi chạy đồng thời với Tauri dev/build.
2. **Sinh SEA Blob bằng Node tương thích máy trạm và ghim phiên bản chính xác (Host-native Blob Generation & Exact Version Pinning):** Script sử dụng hàm phân giải đối xứng `findStaticNode('arm64')` và `findStaticNode('x64')`. Khi thực thi `--experimental-sea-config`, script luôn chọn bản Node tương ứng với máy trạm thực tế (`process.arch === 'x64' ? nodeX64Base : nodeArm64Base`), bảo đảm máy trạm Intel Mac không bao giờ cố chạy nhị phân ARM64 để tạo blob. Đồng thời, hàm kiểm tra phiên bản bắt buộc phải khớp chính xác `NODE_VERSION` (`v22.23.0`) theo đúng khuyến nghị của tài liệu Node SEA chính thức (tránh hiện tượng V8 bytecode / snapshot mismatch khi blob và binary khác patch version). Tệp blob được kiểm tra tồn tại và kích thước hợp lệ trước khi gọi postject.
3. **Kiểm tra tĩnh cấu trúc (Structural checks) cho cả 2 binary:** Cả `sidecar-aarch64-apple-darwin` và `sidecar-x86_64-apple-darwin` luôn được kiểm tra định dạng Mach-O (`file`), sự hiện diện của phân đoạn `NODE_SEA` (`otool -l`), và tính toàn vẹn của chữ ký số ad-hoc (`codesign -v`).
4. **Kiểm tra thực thi smoke test nhạy theo máy trạm (Host-aware execution):** Để bảo đảm lệnh build không bị crash khi chạy trên máy Intel Mac hoặc Apple Silicon, script phân nhánh theo `process.arch`:
   - Trên Apple Silicon (`process.arch === 'arm64'`): Thực thi `sidecar-aarch64-apple-darwin --smoke` trong môi trường cô lập không có Node toàn cục (`PATH="/usr/bin:/bin"`), khẳng định `parsed.target === 'arm64'`. Thử nghiệm x64 tùy chọn qua Rosetta nếu có.
   - Trên Intel Mac (`process.arch === 'x64'`): Thực thi `sidecar-x86_64-apple-darwin --smoke` trong môi trường cô lập tương tự, khẳng định `parsed.target === 'x64'`.
5. **Xác nhận khởi chạy Tauri dev nghiêm ngặt:** Test suite `scripts/build-sidecar.test.mjs` kiểm tra trực tiếp quá trình `corepack pnpm tauri dev`, bắt buộc phải quan sát thấy cả hook `Running BeforeDevCommand` và chuỗi khởi chạy nhị phân thực tế `Running \`target/debug/bonbon-automation\`` trước khi xác nhận PASS.

---

## 5. QUYẾT ĐỊNH & HƯỚNG DẪN KỸ THUẬT CHO P04-T04+ (DECISION)

1. **Chính thức chọn Node SEA + esbuild** làm giải pháp đóng gói nhị phân cho Node.js Sidecar của dự án Bòn Bon Automation.
2. **Quy chuẩn hóa Build Script:** Toàn bộ quy trình đóng gói được quản lý tập trung tại `scripts/build-sidecar.mjs`, tích hợp sẵn lệnh `pnpm --filter @bonbon/sidecar run build:sidecar`.
3. **Mở đường cho P04-T04 (IPC Rust ↔ Sidecar):**
   - Entrypoint của binary đã sẵn sàng hỗ trợ các cờ CLI và chuẩn bị kênh truyền thông tin qua `stdin`/`stdout` JSONL theo chuẩn [`docs/contracts/IPC-v1.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/docs/contracts/IPC-v1.md).
   - Rust sẽ quản lý vòng đời (spawn, monitor heartbeat, reap) của `sidecar-<target-triple>` thông qua `externalBin`.
