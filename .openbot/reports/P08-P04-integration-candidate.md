# P08-T04 / P04-T08 integration candidate

Date: 2026-12-09

## Status

Candidate only on `agents/p08-p04-integration-candidate`, based on P08 `b5ef57e64073d77069271fec6cb663c247ae91a6` plus P04 source `5be93e80775d219f44b0169c71d14b9a8fd3fd05`; both source branches remain unchanged. Linus reviewed the first integration commit `d65f5cc90788918eabbf9e42f1d8663bd2826906` as partial and found three issues: packaged Telegram events bypassed durable ACK, resume with Zalo off could lower the app-wide send latch before SQLite committed, and a Zalo permission edit with Zalo off could sync through and retire the shared Telegram child. The candidate contains fixes and offline regressions for all three. Linus code review and Alan security review PASSed exact code HEAD `d832e80bd51321d48e71cf7e3378da3d7a198776`; GPM reported the post-fix offline suites below. Vera independently passed offline QA and ARM64 package smoke at exact HEAD `c606d97f0e9fa09b44c4205eab1480803d50dbcd`. Her direct UI read was blocked by the locked screen, but she accepted the prior visual screenshot of the same bundled app as sufficient evidence for the visible default-off state. The user accepted the offline scope at candidate HEAD `9deb0131be7c6dd80004df9300fd4ccba2325b71` on 2026-12-09; both tasks remain `IN_PROGRESS` because stop-switch UI behavior, x64 runtime, Developer ID distribution, and live behavior remain unverified.

Zalo remains default-off. This work used only fake IPC/adapters and local package tests. No real account, credential, QR generation, SDK/API request, or message send was used or authorized.

## Reconciled behavior

- One Rust worker reads sidecar events, routes the flat envelope by channel/account, and drops events from retired generations. The packaged entry routes Telegram channel events through `telegram.onEvent`; the poll cursor advances only after Rust's durable event ACK. Zalo keeps the provider-neutral flat writer.
- Telegram private credential frames retain paired queue admission, account correlation, expiry, and retry behavior. Adapter identity and lifecycle stay scoped by account/channel.
- With Zalo disabled, pause RPCs do not lower the shared sender latch. `SenderControl` clears it only after SQLite confirms resume; a failed write leaves sending paused.
- Zalo permission changes still persist to SQLite when the adapter is disabled, but skip runtime grant sync so overload cannot retire a healthy Telegram child or disturb pending Telegram requests.
- Source events re-check test-account identity and source grants; sends re-check account, destination grant, approval, and schedule. Child environment remains cleared except explicitly approved Zalo opt-in/pause values.

## Verification

- Focused Rust pause, SQLite-failure, and Zalo-off backpressure regressions — 4/4 passed. The shared sidecar child kept two queued Telegram requests pending during the Zalo permission edit, then acknowledged both; a later heartbeat succeeded.
- Focused packaged Telegram event test — 1/1 passed. `GROUP_UPSERTED`, `MESSAGE_RECEIVED`, and `GROUP_REMOVED` each held the Telegram cursor until explicit ACK; Zalo continues through the flat writer in the companion writer test.
- `TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo test --lib --offline --locked --manifest-path src-tauri/Cargo.toml -- --quiet` — 202/202 passed; matching `cargo check --lib --offline --locked` passed.
- `corepack pnpm --dir sidecar test` — 77/77; sidecar typecheck/lint passed. `corepack pnpm test` — 324/324; E2E — 26/26; security — 11/11.
- App typecheck, lint, and production build passed. Prettier and `git diff --check` passed.
- `rustfmt --check --edition 2024` on the touched Rust modules reports existing file-wide formatting differences outside the new code; no broad reformat was applied.
- `corepack pnpm --dir sidecar build:sidecar` passed; ARM64 isolated-PATH smoke loaded `zca-js`, `ws`, and `qrcode` with `qr_generated: false`. The x64 binary was built and structurally checked; execution was skipped because Rosetta is unavailable.
- Rebuilt ARM64 app: `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/bonbon-automation.app` (131.20 MiB; `codesign` reports `adhoc,linker-signed`). Bundled sidecar `--ipc-jsonl` HEALTH returned a correlated success with opt-in `0` and pause latch `1`.
- Manual visual check on 2026-12-09 of the running app at the bundled ARM64 path: the Kết nối page showed the notice “Zalo cá nhân mặc định tắt,” no local accounts, and a disabled “Thêm tài khoản Zalo thử nghiệm” button. The ownership confirmation remained unchecked. No account, QR, SDK/API call, or message send was used. The screenshot was captured from the running app and accepted by Vera as sufficient evidence for this UI state; the user accepted this offline scope at `9deb013` on 2026-12-09.
- Vera's independent QA at exact HEAD `c606d97f0e9fa09b44c4205eab1480803d50dbcd` reported Rust 202/202, sidecar 77/77, UI 324/324, E2E 26/26, security 11/11; focused Rust 1/1, Telegram 4/4, and Zalo dispatcher 4/4; `cargo check`, app/sidecar typecheck and lint passed. ARM64 app and sidecar smoke passed with Zalo environment unset; `--smoke` returned `status: ok` and `qr_generated: false`, and accountless `HEALTH` returned `ok: true`. Vera could not directly read the app window during that turn because macOS was locked, and accepted the prior visual screenshot for the UI check.
- Historical handoff smoke at code commit `d832e80bd51321d48e71cf7e3378da3d7a198776` (then-current HEAD): the bundled sidecar `--smoke` returned `status: ok`, `target: arm64`, and `qr_generated: false`; an accountless `HEALTH` request returned `ok: true`. These CLI checks did not open the app window or exercise live accounts.

## Remaining limits

Linus and Alan PASSed the corrected integrated code at `d832e80`; Vera's offline QA/package smoke PASSed at `c606d97` and she accepted the prior screenshot for the visible UI check. The user accepted the offline scope at `9deb013` on 2026-12-09. Stop-switch UI behavior, x64 runtime, Developer ID signing/distribution, and live Zalo behavior remain unverified. The local ARM64 app has an ad-hoc linker signature (`adhoc,linker-signed`) and was not distributed.
