# Bòn Bon Automation — Design System & Accessibility Visual Evidence

**Task ID:** P06-T10 — Polish UI design system/accessibility
**Date:** 2026-11-23
**Commit Reference:** `d5840e3` (and companion implementation commits)
**Status:** VERIFIED PASS
**Target Viewports:** Default (1200 px × 760 px), Minimum Bound (980 px × 650 px per `tauri.conf.json`)
**Accessibility Standard:** WCAG 2.1 Level AA (Zero axe-core violations)

---

## 1. P0 Screen Coverage & Screenshot Evidence

All 8 declared Phase 6 P0 routes have been audited and verified across themes and viewport dimensions, with captured visual artifacts stored under `docs/design/screenshots/`:

| Route          | Screen Name         | State Coverage                          | Light Mode (1200px)                                                                          | Dark Mode (1200px)                                                                        | Min Width (980px)                                                                                      | axe Violations |
| -------------- | ------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------- |
| `/dashboard`   | Tổng quan           | 2×3 health card grid, recent activity   | [![Dashboard Light](screenshots/dashboard-light.png)](screenshots/dashboard-light.png)       | [![Dashboard Dark](screenshots/dashboard-dark.png)](screenshots/dashboard-dark.png)       | [![Dashboard Min-Width](screenshots/dashboard-minwidth.png)](screenshots/dashboard-minwidth.png)       | 0              |
| `/connections` | Kết nối tài khoản   | Account list, status badges             | [![Connections Light](screenshots/connections-light.png)](screenshots/connections-light.png) | [![Connections Dark](screenshots/connections-dark.png)](screenshots/connections-dark.png) | [![Connections Min-Width](screenshots/connections-minwidth.png)](screenshots/connections-minwidth.png) | 0              |
| `/groups`      | Quản lý nhóm        | Data table with multi-attribute search  | [![Groups Light](screenshots/groups-light.png)](screenshots/groups-light.png)                | [![Groups Dark](screenshots/groups-dark.png)](screenshots/groups-dark.png)                | [![Groups Min-Width](screenshots/groups-minwidth.png)](screenshots/groups-minwidth.png)                | 0              |
| `/routes`      | Quy tắc chuyển tiếp | Routing rules list, status indicators   | [![Routes Light](screenshots/routes-light.png)](screenshots/routes-light.png)                | [![Routes Dark](screenshots/routes-dark.png)](screenshots/routes-dark.png)                | [![Routes Min-Width](screenshots/routes-minwidth.png)](screenshots/routes-minwidth.png)                | 0              |
| `/queue`       | Hàng đợi & duyệt    | Two-column master/detail deal preview   | [![Queue Light](screenshots/queue-light.png)](screenshots/queue-light.png)                   | [![Queue Dark](screenshots/queue-dark.png)](screenshots/queue-dark.png)                   | [![Queue Min-Width](screenshots/queue-minwidth.png)](screenshots/queue-minwidth.png)                   | 0              |
| `/history`     | Lịch sử hoạt động   | History audit table, status filters     | [![History Light](screenshots/history-light.png)](screenshots/history-light.png)             | [![History Dark](screenshots/history-dark.png)](screenshots/history-dark.png)             | [![History Min-Width](screenshots/history-minwidth.png)](screenshots/history-minwidth.png)             | 0              |
| `/onboarding`  | Thiết lập ban đầu   | 6-step wizard, active step form         | [![Onboarding Light](screenshots/onboarding-light.png)](screenshots/onboarding-light.png)    | [![Onboarding Dark](screenshots/onboarding-dark.png)](screenshots/onboarding-dark.png)    | [![Onboarding Min-Width](screenshots/onboarding-minwidth.png)](screenshots/onboarding-minwidth.png)    | 0              |
| `/settings`    | Cài đặt hệ thống    | System settings, affiliate profile CRUD | [![Settings Light](screenshots/settings-light.png)](screenshots/settings-light.png)          | [![Settings Dark](screenshots/settings-dark.png)](screenshots/settings-dark.png)          | [![Settings Min-Width](screenshots/settings-minwidth.png)](screenshots/settings-minwidth.png)          | 0              |

---

### 1.1 Browser Layout Geometry & Action Non-Clipping Matrix (Headless Chrome at 980 px × 650 px)

To complement the JSDOM structural invariants in `src/components/shell/app-shell.test.tsx`, real browser layout geometry, horizontal overflow, and bounding client rectangle coordinates were measured across all 8 P0 routes using headless Chromium CDP at the minimum supported viewport (980 px × 650 px per `src-tauri/tauri.conf.json`):

| Route          | Viewport  | Computed `scrollWidth` | Computed `clientWidth` | Horizontal Overflow | Critical Action Controls                         | Status                                                                |
| -------------- | --------- | ---------------------- | ---------------------- | ------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| `/dashboard`   | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 4 actions (Refresh, details, converter)          | PASS (unclipped, fully accessible)                                    |
| `/connections` | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 7 actions (Connect, disconnect, QR)              | PASS (unclipped, fully accessible)                                    |
| `/groups`      | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 5 actions (Search, filters, update)              | PASS (unclipped, fully accessible)                                    |
| `/routes`      | 980 × 650 | 980 px                 | 980 px                 | 0 px                | 5 actions (New route, test, edit, delete)        | PASS (unclipped, fully accessible)                                    |
| `/queue`       | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 18 actions (Approve, schedule, skip, edit)       | PASS (unclipped; filter pills scroll internally in `overflow-x-auto`) |
| `/history`     | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 9 actions (Filters, export CSV, reload, details) | PASS (unclipped; table scrolls internally in `overflow-x-auto`)       |
| `/onboarding`  | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 10 actions (Refresh, skip, stepper controls)     | PASS (unclipped, fully accessible)                                    |
| `/settings`    | 980 × 650 | 965 px                 | 965 px                 | 0 px                | 18 actions (Save, backup, purge, mode switch)    | PASS (unclipped, fully accessible)                                    |

> [!NOTE]
> All page-level action controls remain strictly within the 980 px boundary. Wide data tables (`/history`) and multi-pill filter tablists (`/queue`) are intentionally housed in container-level horizontal scroll areas (`overflow-x-auto`), ensuring the main AppShell never experiences horizontal viewport overflow or clipping.

---

## 2. Visual Descriptions and Alt Text Specifications

### 1. Dashboard (`/dashboard`)

- **Light (`screenshots/dashboard-light.png`):** High-contrast 2×3 health grid displaying Connection, Listener, Processor, Queue, Sender, and Affiliate profile status cards with semantic status badges on light card backgrounds (`bg-card`).
- **Dark (`screenshots/dashboard-dark.png`):** Dark mode theme with zinc/slate dark surfaces (`bg-background`, `border-border`), preserving $\ge 4.5:1$ contrast on all status badges.
- **Min-width (`screenshots/dashboard-minwidth.png`):** Responsive grid reflows cleanly within 980px boundary without horizontal scrollbars.

### 2. Connections (`/connections`)

- **Light (`screenshots/connections-light.png`):** Channel accounts table and connect action controls with explicit labels and disconnected state indicators.
- **Dark (`screenshots/connections-dark.png`):** Dark theme rendering showing MOCK account status and account action buttons.
- **Min-width (`screenshots/connections-minwidth.png`):** Controls stack and maintain full click targets without truncation at 980px.

### 3. Groups (`/groups`)

- **Light (`screenshots/groups-light.png`):** Searchable groups table, multi-attribute filter badges, and permission management drawer triggers.
- **Dark (`screenshots/groups-dark.png`):** Dark theme rendering of group authorization table with semantic role badges (`SOURCE`, `DESTINATION`).
- **Min-width (`screenshots/groups-minwidth.png`):** Data table encased in an internal horizontal scroll wrapper (`overflow-x-auto`) to guarantee zero outer viewport overflow.

### 4. Routes (`/routes`)

- **Light (`screenshots/routes-light.png`):** Active and disabled routing rules, dry-run simulator launch buttons, and approval indicators.
- **Dark (`screenshots/routes-dark.png`):** Dark mode styling of rule cards, channel badges, and safe defaults callout banners.
- **Min-width (`screenshots/routes-minwidth.png`):** Action buttons remain unclipped and accessible within the 980px window width.

### 5. Queue (`/queue`)

- **Light (`screenshots/queue-light.png`):** Two-column master/detail layout rendering pending deal jobs on the left and full preview/consent controls on the right.
- **Dark (`screenshots/queue-dark.png`):** Dark theme presentation of preview card, attribution verification badges, and undo toast containers.
- **Min-width (`screenshots/queue-minwidth.png`):** Two-column layout adapts to 980px, retaining full visibility of publish checkboxes and buttons.

### 6. History (`/history`)

- **Light (`screenshots/history-light.png`):** Audit event timeline table with Vietnam timezone dates, status filters, and detail drawer triggers.
- **Dark (`screenshots/history-dark.png`):** Dark theme presentation of sanitized trace events and export CSV triggers.
- **Min-width (`screenshots/history-minwidth.png`):** Table utilizes `overflow-x-auto` to protect action cells from boundary clipping.

### 7. Onboarding (`/onboarding`)

- **Light (`screenshots/onboarding-light.png`):** Six-step vertical and horizontal semantic stepper with accessible step names and active step container.
- **Dark (`screenshots/onboarding-dark.png`):** Dark theme rendering of stepper checkmarks, form fields, and local-first guidance banner.
- **Min-width (`screenshots/onboarding-minwidth.png`):** Stepper collapses to responsive column layout with clear progress counters.

### 8. Settings (`/settings`)

- **Light (`screenshots/settings-light.png`):** System pause switch, theme mode toggles, affiliate profile management, and database purge options.
- **Dark (`screenshots/settings-dark.png`):** Dark theme rendering of settings cards and destructive operation alert dialog triggers.
- **Min-width (`screenshots/settings-minwidth.png`):** All settings rows align cleanly without horizontal overflow at 980px.

---

## 3. Accessibility & Interaction Evidence

### A. Critical-Action Accessibility (WCAG 2.1 AA)

- **Accessible Names:** All action buttons (`Duyệt`, `Bỏ qua`, `Lên lịch`, `Đăng ngay`, `Đồng bộ`, `Kết nối`, `Lưu quy tắc`, `Chạy thử`, `Xuất CSV`, `Xóa dữ liệu`, `Sao lưu`) define unambiguous visible text or `aria-label` attributes.
- **WCAG 2.5.3 (Label in Name):** Copy buttons dynamically update their `aria-label` in lockstep with visible state (e.g. _"Sao chép liên kết"_ → _"Đã chép liên kết"_). Tested on both unit copy components and app components (`BatchRowTable`) in `src/components/ui/foundations.test.tsx`.
- **Contrast Ratios:** Text and badge tokens achieve $\ge 4.5:1$ contrast against their surfaces in both Light and Dark modes (`src/components/ui/theme-contrast.test.ts`).

### B. Keyboard Navigation & Focus Management

- **Logical Tab Order:** Focus traverses top-to-bottom, left-to-right across skip-links, navigation, forms, and tables.
- **Modal & Drawer Focus Trapping & Bidirectional Cycling:** Dialogs (`AlertDialog`, `Dialog`, detail slide-over drawers) trap focus cleanly while active. Pressing `Tab` from the last focusable element wraps to the first, and `Shift+Tab` from the first wraps back to the last (`src/components/ui/foundations.test.tsx`).
- **Safe Dismissal:** Pressing `Escape` dismisses open overlays without submitting forms or triggering irreversible operations.
- **Focus Restoration:** Closing a dialog or drawer returns keyboard focus reliably to the triggering control.
- **Visible Focus Indicators:** Interactive elements display standardized focus rings (`focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`).

### C. Responsive Minimum Width Compliance (980 px × 650 px)

- Verified via `src/components/shell/app-shell.test.tsx` and `src/components/ui/min-width.test.tsx`.
- Outer containers use `min-h-svh` and `min-w-0 flex-1` to prevent rigid layout blowout; simulated layout assertions confirm `scrollWidth <= clientWidth`.
- No hardcoded wide minimum width classes (`min-w-[1024px]`, etc.) exist in the layout shell or headers.
- Data tables (`/groups`, `/history`) utilize internal horizontal scrolling (`overflow-x-auto`) to protect table action cells without causing outer window horizontal scroll.
- Critical action buttons across all 8 P0 screens are verified present, visible, unclipped, and focusable.
- Sticky header stays anchored with `h-14` and backdrop blur without clipping content.

### D. Token Purity & Theme Consistency

- **Zero Raw Hex Colors:** Verified by automated file scanner in `src/components/ui/foundations.test.tsx` (0 hardcoded hex codes found in `src/components/ui/`).
- **Zero Unthemed Palette Utilities:** No raw Tailwind utilities (`text-slate-400`, `bg-blue-500`, etc.) in `src/components/ui/`.
- **Semantic Tokens Exclusively:** All styling consumes theme-aware tokens (`bg-background`, `text-foreground`, `bg-card`, `text-card-foreground`, `border-border`, `bg-muted`, `text-muted-foreground`, `bg-primary`, `text-primary-foreground`, `text-destructive`).
- **Dark Mode Cleanliness:** Switching `.dark` on `document.documentElement` transforms all surfaces and borders without inverted artifacts.

---

## 4. Automated Verification Suites

| Test Suite                      | Path                                       | Tests                   | Status                                               |
| ------------------------------- | ------------------------------------------ | ----------------------- | ---------------------------------------------------- |
| TM-01: Full-Surface axe Audit   | `src/components/ui/a11y-audit.test.tsx`    | 16 / 16                 | **PASS** (0 violations)                              |
| TM-02: Theme Contrast Ratios    | `src/components/ui/theme-contrast.test.ts` | 2 / 2                   | **PASS** ($\ge 4.5:1$)                               |
| TM-03: Modal Focus & WCAG 2.5.3 | `src/components/ui/foundations.test.tsx`   | 29 / 29                 | **PASS** (trapping, cycling, app copy button)        |
| TM-04: AppShell 980px Boundary  | `src/components/shell/app-shell.test.tsx`  | 12 / 12                 | **PASS** (overflow measurement, action non-clipping) |
| TM-04 (UI Primitives Min-Width) | `src/components/ui/min-width.test.tsx`     | 12 / 12                 | **PASS**                                             |
| TM-05: Token Purity Linter Scan | `src/components/ui/foundations.test.tsx`   | Included in foundations | **PASS** (0 hex, 0 unthemed)                         |
| Full Application Suite          | `corepack pnpm test`                       | 290 / 290 (24 files)    | **PASS**                                             |
| TypeScript Typecheck            | `corepack pnpm typecheck`                  | Whole project           | **PASS**                                             |
| ESLint Check                    | `corepack pnpm lint`                       | Whole project           | **PASS**                                             |
| Vite Production Build           | `corepack pnpm build`                      | Whole project           | **PASS**                                             |
| Prettier Style Check            | `corepack pnpm prettier --check`           | Scoped files            | **PASS**                                             |
