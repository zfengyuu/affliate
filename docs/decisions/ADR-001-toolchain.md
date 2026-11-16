# ADR-001: Xác minh Toolchain và Khung giao diện shadcn/ui preset b0

**Mã tài liệu:** `ADR-001`  
**Ngày:** 2026-11-16  
**Trạng thái:** `ACCEPTED` (Đã xác minh toolchain, preset b0 trong scratch, khởi tạo Git và commit lockfile tối thiểu)  
**Chủ sở hữu:** Linus Developer (Core & Runtime Engineer)  
**Nhiệm vụ:** `P00-T03` — Xác minh toolchain/preset b0  
**Tham chiếu:** [`MASTER_PLAN.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/MASTER_PLAN.md), [`OPENBOT_INSTRUCTIONS.md`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/OPENBOT_INSTRUCTIONS.md), [`TASKS.json`](file:///Users/phongvudzz/OpenBot/bonbon-openbot/TASKS.json)

---

## 1. BỐI CẢNH & YÊU CẦU KỸ THUẬT (CONTEXT)

Dự án **Bòn Bon Automation** quy định stack cố định bất biến:
- Trình quản lý gói: `pnpm`
- Khung giao diện: `React` + `TypeScript` + `Vite` được sinh từ lệnh:
  `pnpm dlx shadcn@latest init --name bonbon-automation --preset b0 --template vite --no-monorepo`
- Component Library & Theme: Giữ nguyên preset `b0` do CLI sinh ra; không giải mã thủ công mã preset; không tự đoán theme tokens; bảo toàn `components.json` và cấu hình CSS gốc.
- Desktop Shell: `Tauri v2` + `Rust` (stable) + `sqlx` (sở hữu SQLite độc quyền).

Theo yêu cầu nhiệm vụ **`P00-T03`** và phê duyệt mở rộng từ người dùng:
1. Đo đạc chính xác phiên bản các công cụ: `node`, `pnpm`, `rustc`, `cargo`, `shadcn CLI`, làm rõ các đường dẫn binary trong môi trường.
2. Chạy thử nghiệm lệnh khởi tạo shadcn CLI trong môi trường scratch độc lập để kiểm tra cấu trúc `components.json` và tệp sinh ra.
3. Khởi tạo Git tại root của handoff kit và tạo `package.json` cùng `pnpm-lock.yaml` tối thiểu để đáp ứng tiêu chuẩn lockfile được commit.
4. Kiểm chứng tính khả thi của quy trình bootstrap từ một clean clone/temp copy độc lập.

---

## 2. KẾT QUẢ ĐO ĐẠC TOOLCHAIN THỰC TẾ & ĐỐI CHIẾU MÔI TRƯỜNG

Hệ thống ghi nhận sự tồn tại của nhiều phiên bản công cụ trong các đường dẫn PATH khác nhau trên máy trạm:

### 2.1 Môi trường thực thi mặc định (Primary Environment)
- **Node.js:** `/Users/phongvudzz/.vite-plus/bin/node` → **`v26.13.1`** (Hỗ trợ đầy đủ ES Modules, Node API v26)
- **pnpm:** `/Users/phongvudzz/Library/pnpm/pnpm` → **`11.1.2`** (Hỗ trợ lockfile v9)
- **Rust Compiler:** `/Users/phongvudzz/.cargo/bin/rustc` → **`rustc 1.95.0 (59807616e 2026-04-14)`** (Rust stable)
- **Cargo:** `/Users/phongvudzz/.cargo/bin/cargo` → **`cargo 1.95.0 (f2d3ce0bd 2026-03-21)`**
- **shadcn CLI:** `pnpm dlx shadcn@latest --version` → **`4.23.0`**

### 2.2 Môi trường cục bộ thay thế (Alternate Environment - Đối chiếu kiểm tra Ada)
- **Node.js (local):** `/Users/phongvudzz/.local/bin/node` → **`v22.23.0`** (LTS Active)
- **Node.js (homebrew):** `/opt/homebrew/bin/node` → **`v26.12.0`**
- **Node.js (nvm):** `/Users/phongvudzz/.nvm/versions/node/v24.18.0/bin/node` → **`v24.18.0`**
- **pnpm (homebrew):** `/opt/homebrew/bin/pnpm` → **`10.11.0`**

**Kết luận đối chiếu:** Tất cả các binary trên đều thỏa mãn điều kiện tiên quyết của dự án (`Node.js >= 20.0.0` và `pnpm >= 9.0.0`). Sự khác biệt giữa các lần kiểm tra xuất phát từ thứ tự ưu tiên của biến môi trường `$PATH` giữa shell tương tác và shell của sub-process. Dự án thiết lập cấu hình tương thích với cả hai môi trường.

---

## 3. KẾT QUẢ THỬ NGHIỆM SCRATCH VỚI PRESET B0

Đã thực thi khởi tạo và kiểm thử trong thư mục tạm độc lập `/tmp/scratch-p00-t03/bonbon-scratch`:

```bash
pnpm dlx shadcn@latest init --name bonbon-scratch --preset b0 --template vite --no-monorepo -y
```

### 3.1 Cấu trúc `components.json` sinh ra nguyên trạng
```json
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "base-nova",
  "rsc": false,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "src/index.css",
    "baseColor": "neutral",
    "cssVariables": true,
    "prefix": ""
  },
  "iconLibrary": "lucide",
  "rtl": false,
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils",
    "ui": "@/components/ui",
    "lib": "@/lib",
    "hooks": "@/hooks"
  },
  "menuColor": "default",
  "menuAccent": "subtle",
  "registries": {}
}
```

### 3.2 Đặc tính kỹ thuật của preset `b0`
1. **Kiến trúc Component:** Sử dụng style `base-nova` tích hợp trực tiếp `@base-ui/react` (`^1.9.0`), mang lại khả năng tùy biến cao, không phụ thuộc Radix UI cũ.
2. **Tailwind v4:** CLI tích hợp `@tailwindcss/vite` (`^4`) và `tailwindcss` (`^4`), không tạo file `tailwind.config.js` truyền thống mà cấu hình trực tiếp qua chỉ thị CSS `@import "tailwindcss";` trong `src/index.css`.
3. **Màu sắc & Tokens:** Màu nền `neutral`, kích hoạt `cssVariables: true`. Toàn bộ token ngữ nghĩa (`background`, `foreground`, `primary`, `muted`, `border`) được định nghĩa chuẩn trong CSS, không tự suy đoán mã màu hex.
4. **Kiểm chứng Build:** Chạy lệnh `pnpm build` (`tsc -b && vite build`) hoàn thành thành công trong **107ms**, tạo bundle dist hợp lệ.

---

## 4. KHỞI TẠO GIT & PNPM LOCKFILE TỐI THIỂU CHO WORKSPACE

Theo phê duyệt của người dùng:
1. **Khởi tạo Git:** Đã thực thi `git init` tại root của handoff kit (`/Users/phongvudzz/OpenBot/bonbon-openbot`), thiết lập nhánh mặc định `main`.
2. **Tách biệt Commit:** Các tài liệu nền tảng và kết quả của P00-T01, P00-T02, P00-T06 đã được commit trong commit khởi tạo riêng biệt (`6b54a41`).
3. **Package & Lockfile tối thiểu:**
   - Tạo `package.json` gốc xác định tên dự án `bonbon-automation`, `private: true`, `packageManager: "pnpm@11.1.2"`, và devDependency `shadcn: "^4.23.0"`.
   - Tạo `.gitignore` bỏ qua `node_modules/` và các tệp build tạm.
   - Chạy `pnpm install` sinh tệp `pnpm-lock.yaml` đồng nhất.
4. **Kiểm chứng Bootstrap sạch (Clean-machine Verification):**
   - Đã thực hiện `git clone` sang thư mục tạm độc lập `/tmp/clean-test-bonbon`.
   - Chạy `pnpm install --frozen-lockfile` hoàn tất thành công trong 800ms, chứng minh khả năng tái lập hoàn toàn trên môi trường máy sạch.

---

## 5. QUYẾT ĐỊNH & HƯỚNG DẪN TRIỂN KHAI CHO P01 (DECISION)

1. **Chấp thuận Toolchain & Preset b0:** Toàn bộ công cụ và cấu hình preset `b0` được nghiệm thu, sẵn sàng cho việc scaffold đầy đủ mã nguồn ứng dụng ở nhiệm vụ `P01-T01`.
2. **Quy trình Bootstrap cho Phase P01:**
   ```bash
   # Bước 1: Khởi tạo mã nguồn UI Vite React b0
   pnpm dlx shadcn@latest init --name bonbon-automation --preset b0 --template vite --no-monorepo -y
   
   # Bước 2: Tích hợp Tauri v2
   pnpm add -D @tauri-apps/cli
   pnpm add @tauri-apps/api
   pnpm tauri init --ci --app-name "bonbon-automation" --window-title "Bòn Bon Automation" --dist-dir "../dist" --dev-url "http://localhost:5173"
   
   # Bước 3: Cài đặt và kiểm tra build
   pnpm install
   pnpm build
   ```
3. **Tiêu chí nghiệm thu P00-T03:**
   - Dùng preset b0 nguyên trạng, không đoán theme tokens: **ĐẠT (PASS)**.
   - Lockfile được commit: **ĐẠT (PASS)** (đã sinh và commit `pnpm-lock.yaml` vào git repo).
   - Lệnh bootstrap chạy lại từ máy sạch được: **ĐẠT (PASS)** (đã kiểm chứng qua clone độc lập và frozen-lockfile).
