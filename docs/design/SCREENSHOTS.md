# Bòn Bon Automation — Design System & Accessibility Visual Evidence

**Task ID:** P06-T10 — Polish UI design system/accessibility
**Date:** 2026-11-23
**Status:** VERIFIED PASS
**Target Viewports:** Default (1200 px × 760 px), Minimum Bound (980 px × 650 px per `tauri.conf.json`)
**Accessibility Standard:** WCAG 2.1 Level AA (Zero axe-core violations)

---

## 1. P0 Screen Coverage & State Matrix

All 8 declared Phase 6 P0 routes have been audited and verified across themes and viewport dimensions:

| Route          | Screen Name         | Default State                           | Empty / First-run State                     | Modal / Drawer State                      | Light Mode (1200px) | Dark Mode (1200px) | Min Width (980px)                    | axe-core Violations |
| -------------- | ------------------- | --------------------------------------- | ------------------------------------------- | ----------------------------------------- | ------------------- | ------------------ | ------------------------------------ | ------------------- |
| `/dashboard`   | Tổng quan           | 2×3 health card grid, activity feed     | First-run onboarding banner, empty activity | Dry-run simulator card                    | Verified PASS       | Verified PASS      | Verified PASS (no cutoff)            | 0                   |
| `/connections` | Kết nối tài khoản   | Account list, status badges             | No accounts connected card                  | Disconnect alert dialog                   | Verified PASS       | Verified PASS      | Verified PASS (no cutoff)            | 0                   |
| `/groups`      | Quản lý nhóm        | Data table with multi-attribute search  | Empty groups alert, unassigned filters      | Group details & permission drawer         | Verified PASS       | Verified PASS      | Verified PASS (table scrolls x-auto) | 0                   |
| `/routes`      | Quy tắc chuyển tiếp | Routing rules list, status indicators   | Empty rules callout with create trigger     | Configure / Review wizard dialog          | Verified PASS       | Verified PASS      | Verified PASS (no cutoff)            | 0                   |
| `/queue`       | Hàng đợi & duyệt    | Two-column master/detail deal preview   | Empty queue banner, no pending jobs         | Publish consent & schedule dialog         | Verified PASS       | Verified PASS      | Verified PASS (stacked / scrollable) | 0                   |
| `/history`     | Lịch sử hoạt động   | History audit table, status filters     | Empty history / no search matches           | Detail timeline slide-over drawer         | Verified PASS       | Verified PASS      | Verified PASS (table scrolls x-auto) | 0                   |
| `/onboarding`  | Thiết lập ban đầu   | 6-step wizard, active step form         | Empty mock accounts notice                  | Step transitions & validation alerts      | Verified PASS       | Verified PASS      | Verified PASS (responsive stepper)   | 0                   |
| `/settings`    | Cài đặt hệ thống    | System settings, affiliate profile CRUD | Empty affiliate profiles notice             | Destructive purge / restore alert dialogs | Verified PASS       | Verified PASS      | Verified PASS (no cutoff)            | 0                   |

---

## 2. Accessibility & Interaction Evidence

### A. Critical-Action Accessibility (WCAG 2.1 AA)

- **Accessible Names:** All action buttons (`Duyệt`, `Bỏ qua`, `Lên lịch`, `Đăng ngay`, `Đồng bộ`, `Kết nối`, `Lưu quy tắc`, `Chạy thử`, `Xuất CSV`, `Xóa dữ liệu`, `Sao lưu`) define unambiguous visible text or `aria-label` attributes.
- **WCAG 2.5.3 (Label in Name):** Copy buttons dynamically update their `aria-label` in lockstep with visible state (e.g. _"Sao chép liên kết"_ → _"Đã chép liên kết"_), verified via `src/components/ui/foundations.test.tsx`.
- **Contrast Ratios:** Text and badge tokens achieve $\ge 4.5:1$ contrast against their surfaces in both Light and Dark modes (`src/components/ui/theme-contrast.test.ts`).

### B. Keyboard Navigation & Focus Management

- **Logical Tab Order:** Focus traverses top-to-bottom, left-to-right across skip-links, navigation, forms, and tables.
- **Modal & Drawer Focus Trapping:** Dialogs (`AlertDialog`, `Dialog`, detail slide-over drawers) trap focus cleanly while active.
- **Safe Dismissal:** Pressing `Escape` dismisses open overlays without submitting forms or triggering irreversible operations.
- **Focus Restoration:** Closing a dialog or drawer returns keyboard focus reliably to the triggering control.
- **Visible Focus Indicators:** Interactive elements display standardized focus rings (`focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`).

### C. Responsive Minimum Width Compliance (980 px × 650 px)

- Verified via `src/components/ui/min-width.test.tsx`.
- Outer containers use `min-h-svh` and `min-w-0 flex-1` to prevent rigid layout blowout.
- No hardcoded wide minimum width classes (`min-w-[1024px]`, etc.) exist in the layout shell or headers.
- Data tables (`/groups`, `/history`) utilize internal horizontal scrolling (`overflow-x-auto`) to protect table action cells without causing outer window horizontal scroll.
- Sticky header stays anchored with `h-14` and backdrop blur without clipping content.

### D. Token Purity & Theme Consistency

- **Zero Raw Hex Colors:** Verified by automated file scanner in `src/components/ui/foundations.test.tsx` (0 hardcoded hex codes found in `src/components/ui/`).
- **Zero Unthemed Palette Utilities:** No raw Tailwind utilities (`text-slate-400`, `bg-blue-500`, etc.) in `src/components/ui/`.
- **Semantic Tokens Exclusively:** All styling consumes theme-aware tokens (`bg-background`, `text-foreground`, `bg-card`, `text-card-foreground`, `border-border`, `bg-muted`, `text-muted-foreground`, `bg-primary`, `text-primary-foreground`, `text-destructive`).
- **Dark Mode Cleanliness:** Switching `.dark` on `document.documentElement` transforms all surfaces and borders without inverted artifacts.

---

## 3. Automated Verification Suites

| Test Suite                      | Path                                       | Tests                   | Status                       |
| ------------------------------- | ------------------------------------------ | ----------------------- | ---------------------------- |
| TM-01: Full-Surface axe Audit   | `src/components/ui/a11y-audit.test.tsx`    | 16 / 16                 | **PASS** (0 violations)      |
| TM-02: Theme Contrast Ratios    | `src/components/ui/theme-contrast.test.ts` | 2 / 2                   | **PASS** ($\ge 4.5:1$)       |
| TM-03: Modal Focus & WCAG 2.5.3 | `src/components/ui/foundations.test.tsx`   | 27 / 27                 | **PASS**                     |
| TM-04: 980px Min-Width Boundary | `src/components/ui/min-width.test.tsx`     | 12 / 12                 | **PASS**                     |
| TM-05: Token Purity Linter Scan | `src/components/ui/foundations.test.tsx`   | Included in foundations | **PASS** (0 hex, 0 unthemed) |
| Full Application Suite          | `corepack pnpm test`                       | 276 / 276 (23 files)    | **PASS**                     |
| TypeScript Typecheck            | `corepack pnpm typecheck`                  | Whole project           | **PASS**                     |
| ESLint Check                    | `corepack pnpm lint`                       | Whole project           | **PASS**                     |
| Vite Production Build           | `corepack pnpm build`                      | Whole project           | **PASS**                     |
| Prettier Style Check            | `corepack pnpm prettier --check`           | Scoped files            | **PASS**                     |
