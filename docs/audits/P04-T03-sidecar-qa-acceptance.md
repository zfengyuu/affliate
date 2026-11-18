# P04-T03 — Sidecar Node Build Feasibility — QA Acceptance

- Verdict: **PASS** (reconciled upon task closure a4c5252)
- Implementation: `aefe9142bb95fbc874aa87329e98209cabc89056`
- Metadata: `a4c52528c0cf88a0b29300b595f2fa6c1ecb883d` (closure: `56ab279` sync, `a4c5252` close)
- Linus PASS: message `44344809-3151-4859-82fd-c0ddd62a8f7d`; review artifact `P04-T03_DIFFERENTIAL_REVIEW_2026-11-18.md`
- QA request: `d4895d2c-c58e-4772-8998-80dda6fb9b54`
- Date: 2026-11-18
- Host: Apple Silicon (arm64), macOS; no global Node on the isolated PATH

## Acceptance results

| TASKS.json criterion | Result | Evidence |
|---|---|---|
| Dev binaries for x64 and arm64 | PASS | `src-tauri/binaries/sidecar-aarch64-apple-darwin` = Mach-O 64-bit executable arm64 (108.3 MiB); `sidecar-x86_64-apple-darwin` = Mach-O 64-bit executable x86_64 (111.4 MiB). Both contain `segname NODE_SEA` / `sectname __NODE_SEA_BLOB`; `codesign -v` exits 0 for both. |
| Runs without global Node | PASS | `env -i PATH="/usr/bin:/bin" sidecar-aarch64-apple-darwin --smoke` → `{"status":"ok","target":"arm64","bundler":"node-sea+esbuild","modules":{"zca_js":true,"ws":true,"qrcode":true},"qr_sample_len":1562,...}`, exit 0. `--version` → `0.1.0`, `--help` prints usage. |
| Bundler decision traded off in ADR | PASS | `docs/decisions/ADR-003-sidecar.md` compares Node SEA + esbuild against `pkg`, `caxa`, and `bun build --compile` across licensing, build time, runtime reliability, global-Node independence, target triples, and stack compliance, then records the Node SEA decision, pipeline, and three spike findings. |
| Build hooks wired and live `tauri dev` verified | PASS | `src-tauri/tauri.conf.json` sets `beforeDevCommand`/`beforeBuildCommand` to `node scripts/build-sidecar.mjs && …`, `externalBin: ["binaries/sidecar"]`, `devUrl` 5173. Test 6 passed in 22.2 s asserting `Running BeforeDevCommand (node scripts/build-sidecar.mjs` and `Running target/debug/bonbon-automation`. |

## Claimed edge cases rechecked

- **Isolated environment:** re-ran with `env -i PATH="/usr/bin:/bin"`; no `node`/`npm`/`nvm` reachable, binary still exits 0.
- **Host architecture sensitivity:** rebuild log shows `Using host Node arm64 binary for SEA generation: /Users/phongvudzz/.local/bin/node`; the cached x64 base is used only as the injection target, then structurally validated.
- **Exact version parity:** shell `node -v` is `v26.13.1`, yet the build selected `v22.23.0` exactly, proving the `versionOut !== NODE_VERSION` guard works and that a mismatched default runtime cannot silently produce the blob. ADR documents the requirement.
- **Artifact isolation:** intermediates are written to `sidecar/dist/` (`bundle.cjs`, `sea-config.json`, `sea-prep.blob`), separate from Vite's repo-root `dist/`; a full rebuild followed by the 6-test suite (which runs Vite via `tauri dev`) succeeded with no resource errors.
- **Mach-O integrity:** `codesign -v` exit 0 on both binaries after rebuild; test asserts empty output for both.

## Commands rerun

- `node scripts/build-sidecar.mjs` → exit 0; bundle 1.5 MB, blob 1,581,808 bytes, both binaries injected, structural and host smoke checks pass; x64 execution explicitly skipped because Rosetta is not installed.
- `node --test scripts/build-sidecar.test.mjs` → **6/6** pass, 25.8 s (includes `cargo check` and live `tauri dev`).
- `corepack pnpm@11.1.2 -r test` → contracts 8/8, sidecar 11/11, affiliate-core 50/50.
- `corepack pnpm@11.1.2 test` (root app) → 13 files, **117/117**.
- `corepack pnpm@11.1.2 -r typecheck` → exit 0; `-r lint` → exit 0.
- `git diff --check` → 0; `git show --check aefe914` → 0.

## Findings (non-blocking)

- **Metadata recording Linus PASS:** Resolved in task closure commit `a4c52528c0cf88a0b29300b595f2fa6c1ecb883d` (and `56ab279`). Linus PASS message `44344809-3151-4859-82fd-c0ddd62a8f7d` and review artifact `P04-T03_DIFFERENTIAL_REVIEW_2026-11-18.md` are fully recorded across `STATUS.json`, `TASK_BOARD.md`, `.openbot/status.json`, and `.openbot/reports/P04-T03.md`.
- **Sidecar test count:** Resolved in task closure commit `a4c52528c0cf88a0b29300b595f2fa6c1ecb883d`. Bookkeeping corrected from 9/9 to verified 11/11 tests across `STATUS.json`, `.openbot/status.json`, and `.openbot/reports/P04-T03.md`.

## Limits

- x64 sidecar execution was not verified: this host has no Rosetta, so `sidecar-x86_64-apple-darwin` fails with `Bad CPU type in executable`. Structural checks (Mach-O arch, NODE_SEA, signature) pass; Intel-host execution remains unverified here.
- Windows target triples, notarization, and real Gatekeeper distribution were not tested (ad-hoc signature only, as scoped).
- No IPC transport or connector behavior is part of this spike; P04-T04/P04-T05 own it.

## Writes from this read-only review

- `docs/audits/P04-T03-sidecar-qa-acceptance.md` (this new report).
- Regenerated gitignored build artifacts: `src-tauri/binaries/sidecar-*` and `sidecar/dist/*` via the rebuild.
- Temp logs: `$TMPDIR/opencode/p04t03_tc.log`, `$TMPDIR/opencode/p04t03_lint.log`.
- No source, test, ADR, or metadata files were modified.
