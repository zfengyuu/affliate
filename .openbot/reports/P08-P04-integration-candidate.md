# P08-T04 / P04-T08 integration candidate

Date: 2026-12-07

## Status

Integrated candidate only on `agents/p08-p04-integration-candidate`. P08-T04 and P04-T08 remain `IN_PROGRESS`. The candidate is based on P08 HEAD `b5ef57e64073d77069271fec6cb663c247ae91a6` and integrates P04-T08 source HEAD `5be93e80775d219f44b0169c71d14b9a8fd3fd05`; neither source branch was modified. Integrated-code review by Linus and Alan, Vera QA/package smoke on the exact integrated HEAD, and safe manual acceptance remain pending. The Zalo adapter remains off; no real account, credential, QR, SDK/API request, or send is authorized or was used.

## Reconciled behavior

- Rust starts one generation-scoped sidecar event worker. It routes the flat provider-neutral event envelope by channel and account; retired-generation events are discarded. Telegram events keep the durable SQLite-before-ACK path.
- Zalo source events re-check the current test-account identity and source grant in SQLite before forwarding. Zalo sends re-check account, group, destination grant, review approval, and schedule immediately before dispatch, with a bounded authorization window held against concurrent grant edits.
- Telegram private credential frames retain paired queue admission, per-account correlation, expiry, and retry behavior. Dispatcher adapter identity and lifecycle state remain scoped by account and channel.
- Rust clears the child environment and supplies only the approved Zalo opt-in and pause-latch variables. Zalo stays off by default; pausing Zalo while it is off does not retire the shared sidecar used by Telegram.
- The packaged-sidecar module smoke checks that `zca-js`, `ws`, and `qrcode` load without generating a QR payload (`qr_generated: false`).

## Verification

- `TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo test --lib --offline --locked --manifest-path src-tauri/Cargo.toml` — 199/199 passed.
- `corepack pnpm --dir sidecar test` — 75/75 passed; sidecar typecheck and lint passed.
- `corepack pnpm test` — 324/324 passed; `corepack pnpm test:e2e` — 26/26 passed; `corepack pnpm test:security` — 11/11 passed.
- `corepack pnpm typecheck` and the package hook `corepack pnpm build` passed.
- `corepack pnpm --dir sidecar build:sidecar` passed. The ARM64 sidecar module smoke passed with `qr_generated: false`; the x64 binary passed structural checks, while x64 execution was skipped because Rosetta is unavailable.
- `node --test --test-name-pattern='host sidecar binary runs without global Node' scripts/build-sidecar.test.mjs` — 1/1 passed.
- The packaged ARM64 sidecar was started with `--ipc-jsonl`, opt-in `0`, and pause latch `1`; an accountless `HEALTH` request received a successful correlated ACK. The packaged `.app` process and its bundled sidecar child both started with the opt-in unset.
- The unsigned packaged app is at `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/bonbon-automation.app`. The app and bundled sidecar processes started with the opt-in unset; a sidecar `HEALTH` request returned a correlated ACK with opt-in `0` and pause latch `1`. The app window existed, but its UI tree could not be inspected because the Mac screen was locked. The built UI bundle is included, while visual/manual UI acceptance remains pending.
- No real account, credential, QR payload, SDK/API request, or message send was used. The x64 runtime (Rosetta unavailable), signed distribution package, and live Zalo behavior were not verified. The unsigned local `.app` was a smoke artifact only and was not distributed.
