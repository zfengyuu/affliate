# P07-T04 — Security & Privacy QA Audit Report

- **Date:** 2026-11-21
- **Task:** P07-T04 (`Security & privacy QA`)
- **Owner:** Social Automation Developer
- **Review Gates:** Alan Security Reviewer (Security Gatekeeper) & Linus Developer (Lead Engineer)
- **Acceptance Gate:** Vera QA

---

## 1. Executive Summary

This audit report records the implementation, verification, and hardening for all three confirmed security gaps identified by Alan Security Reviewer for task `P07-T04`, together with complete IPC and Settings UI integration approved by Ada Architect (`549c91a9-9988-4b27-b6bd-9548fca629fa`).

All implementations adhere strictly to the offline invariant (zero real network access, zero live social connectors, zero credential access). File deletion is strictly isolated to regular, non-symlink `activity-*.csv` files within the app data export directory, and verified with deterministic tests using temporary directories.

---

## 2. Security Gaps & Implementation Details

### Gap 1: Content Security Policy (CSP) Separation

- **Problem:** Production desktop builds must enforce a strict Content Security Policy disallowing `unsafe-eval` and arbitrary remote network connections, while development environments require connecting to the Vite local dev server and its Hot Module Replacement (HMR) WebSocket without weakening production security.
- **Implementation:** Configured in `src-tauri/tauri.conf.json`:
  - `app.security.csp` (Production):
    ```
    default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' asset: https: data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; frame-src 'none'; object-src 'none'; base-uri 'self';
    ```
    - Strictly blocks `unsafe-eval` and unauthorized script origins.
    - Limits `connect-src` strictly to `'self'`, `ipc:`, and `http://ipc.localhost`.
    - Disallows framing (`frame-src 'none'`) and object embedding (`object-src 'none'`).
    - Locks base URL (`base-uri 'self'`) against base tag hijacking.
  - `app.security.devCsp` (Development):
    ```
    default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' asset: https: data:; font-src 'self' data:; connect-src 'self' ws://localhost:5173 http://localhost:5173 ipc: http://ipc.localhost; frame-src 'none'; object-src 'none'; base-uri 'self';
    ```
    - Permits Vite dev server HMR (`ws://localhost:5173` and `http://localhost:5173`) exclusively in development builds.
    - Preserves `object-src 'none'`, `frame-src 'none'`, and `base-uri 'self'`.
- **Verification:** `tests/security/csp-policy.test.ts` (3/3 passed).

---

### Gap 2: Spreadsheet Formula Injection (CSV Injection / DDE) Escaping

- **Problem:** When users export converted deals or activity logs to CSV and open them in spreadsheet applications (Microsoft Excel, Google Sheets, LibreOffice Calc), cells beginning with formula trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`) can execute arbitrary Dynamic Data Exchange (DDE) commands or leak data.
- **Implementation:**
  - **TypeScript Frontend:** Implemented `sanitizeCsvCell` in `src/components/converter/converter-engine.ts`. Any string whose first non-whitespace character or literal start matches `[=+\-@\t\r]` is prepended with a single quote (`'`) before quotation doubling.
  - **Rust Backend:** Implemented `sanitize_csv_cell` in `src-tauri/src/backup/store.rs` neutralizing formula characters for activity exports.
- **Verification:**
  - `src/components/converter/converter-batch.test.tsx` (3/3 passed).
  - `tests/security/csv-formula-injection.test.ts` (3/3 passed against 11 formula attack vectors).
  - `src/pages/converter/converter-batch.test.tsx` (23/23 passed).

---

### Gap 3: Symlink-Safe Activity CSV Cleanup & IPC/UI Integration

- **Problem:** App-generated activity CSV exports accumulate over time. Deleting them must never follow symlinks, never allow directory traversal (`..`), never delete database files (`bonbon.db`, `bonbon.db-wal`, `bonbon.db-shm`), must require explicit user confirmation, and must never delete automatically. Furthermore, the cleanup command must be isolated to avoid merge conflicts with active development in `commands.rs`.
- **Implementation:**
  - **Isolated Backend Logic:** `src-tauri/src/backup/cleanup.rs` implements `cleanup_exported_activity_csv`:
    - Strict whitelist matching `activity-[0-9a-zA-Z_-]+\.csv`.
    - Strict symlink detection via `std::fs::symlink_metadata` — rejects symlinks immediately with `CleanupError::SymlinkOrSpecialFile` without following or removing target.
    - Path traversal boundary verification ensuring canonicalized entry starts with and is a direct child of the canonicalized exports directory.
    - Explicit database file protection asserting non-containment of `.db`.
  - **Isolated Command Module:** `src-tauri/src/backup/commands.rs` houses `cleanup_activity_exports`, registered in `src-tauri/src/lib.rs` without modifying `commands.rs`.
  - **Typed IPC Contract:** Added `CLEANUP_ACTIVITY_EXPORTS: "cleanup_activity_exports"` to `packages/contracts/src/ipc.ts`, with client method `tauriClient.cleanupActivityExports()` and Zod schema validation in `src/lib/tauri-client.ts`.
  - **Settings UI Wire-up:** Added user-triggered button in `src/pages/settings/index.tsx` under "Xuất nhật ký hoạt động" opening an explicit `AlertDialog` ("Xóa các tệp CSV xuất nhật ký?"). Zero automatic deletion.
- **Verification:**
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib backup::cleanup` (4/4 passed).
  - `tests/security/path-traversal-cleanup.test.ts` (4/4 passed).
  - `src/lib/tauri-client.test.ts` (19/19 passed).
  - `src/pages/settings/index.test.tsx` (18/18 passed).

---

## 3. Test Matrix & Verification Evidence

| Test Suite | Scope & Invariants Verified | Result | Duration |
| :--- | :--- | :--- | :--- |
| `tests/security/csp-policy.test.ts` | Strict prod CSP, no unsafe-eval, separate Vite HMR devCsp | 3/3 PASS | 2ms |
| `tests/security/csv-formula-injection.test.ts` | 11 DDE formula attack vectors, safe string preservation, full CSV export | 3/3 PASS | 2ms |
| `tests/security/path-traversal-cleanup.test.ts` | Whitelist pattern, DB file protection, symlink refusal, IPC mapping | 4/4 PASS | 2ms |
| `src/components/converter/converter-batch.test.tsx` | Batch CSV export, formula triggers neutralized in row cells | 3/3 PASS | 2ms |
| `src/lib/tauri-client.test.ts` | Typed IPC client contract for `cleanupActivityExports` with Zod validation | 19/19 PASS | 13ms |
| `src/pages/settings/index.test.tsx` | User-triggered cleanup button, explicit confirmation dialog, status feedback | 18/18 PASS | 1.00s |
| `cargo test --lib backup::cleanup` | Rust symlink refusal, canonical path bounds, DB immunity, temp dir safety | 4/4 PASS | 0.00s |
| `corepack pnpm test:e2e` | All 4 end-to-end mock flows remain PASS with zero network calls | 26/26 PASS | 1.02s |
| `corepack pnpm -r test` | Workspace unit test suites (contracts: 8, affiliate-core: 56, sidecar: 36) | 100/100 PASS | 1.50s |

---

## 4. Threat Matrix & Residual Risks

| Threat Vector | Mitigation | Residual Risk / Status |
| :--- | :--- | :--- |
| **XSS leading to script execution / eval** | Production CSP locks `script-src` to `'self'`, removes `unsafe-eval`, blocks object/frame embedding. | Fully Mitigated |
| **HMR breakage in dev environment** | Dedicated `devCsp` allows localhost dev server and websockets without weakening production builds. | Fully Mitigated |
| **DDE / Formula Injection via CSV** | Prepend `'` to any cell starting with `=, +, -, @, \t, \r` in both frontend and backend CSV generators. | Fully Mitigated |
| **Arbitrary file deletion via symlink in exports** | `fs::symlink_metadata` inspects file without following symlink; rejects symlinks immediately. | Fully Mitigated |
| **Path traversal deletion (`../`)** | Path canonicalization check enforces `path.starts_with(exports_dir)` and `path.parent() == exports_dir`. | Fully Mitigated |
| **SQLite database accidental deletion** | Regex whitelist `activity-*.csv` strictly excludes `.db`, `.db-wal`, `.db-shm`. Explicit protection check. | Fully Mitigated |
| **Merge conflict with P06-T06A in `commands.rs`** | New command isolated in `src-tauri/src/backup/commands.rs` and registered in `lib.rs`. | Fully Mitigated |
