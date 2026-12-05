# Bòn Bon Automation

Bòn Bon Automation is a local-first desktop tool for reviewing Shopee affiliate links and, when an explicitly supported connector is available, routing approved content between chat groups. Its availability and behavior depend on the connector in the build. A valid affiliate URL or a queued job is not proof of attribution or delivery.

## Project and release status

This repository is still under development. Do not treat its local build artifacts as a released or supported installer, and do not distribute them.

Packaging checks currently recorded for P07-T06:

- macOS ARM64 and x86_64 `.app` and `.dmg` artifacts were built and both disk images verified. The ARM64 sidecar passed an isolated-`PATH` smoke check; x86_64 execution was not tested because Rosetta was unavailable.
- An isolated copy of the app from the verified ARM64 DMG, assigned a test bundle ID and ad-hoc re-signed, rendered its UI and launched its bundled sidecar. A setting changed from `deals_days` 30 to 37 survived quit/relaunch, and removing only that copied `.app` left its isolated database intact. This result applies only to the modified test copy.
- Read-only inspection of the original DMGs confirmed the expected app and sidecar architectures. Strict signature verification failed for the ARM64 app because sealed resources were missing. The Intel app and both DMGs were unsigned, and both sidecar signatures verified.
- The Windows `.exe` sidecar resolver has host unit-test coverage. The `x86_64-pc-windows-gnu` library check (`cargo check --lib`) passed with Tauri external binaries disabled. The Windows MSVC release build, installer creation, and Windows runtime behavior remain **unverified**.
- The Tauri packaging command uses `--no-sign`. Signing status of the Windows release artifacts remains unverified. No artifacts have been distributed.

Do not use these artifacts for real account connections or production sending. See the [user guide](docs/USER_GUIDE.md) and [troubleshooting guide](docs/TROUBLESHOOTING.md) for safe local use and error recovery.

## Run from a fresh clone

### Requirements for macOS desktop development

- Git
- Node.js `22.23.0` (the sidecar build script pins this version)
- Corepack with the repository-pinned pnpm `11.1.2`
- Rust `1.90` or later and the macOS prerequisites for Tauri. See the [Rust installation guide](https://www.rust-lang.org/tools/install) and [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

### Start the desktop development app on macOS

The default `tauri dev` workflow requires macOS to build the sidecar. The fresh-clone replay verified desktop launch on macOS ARM64 only.

```sh
git clone https://github.com/zfengyuu/affliate.git bonbon-openbot
cd bonbon-openbot
corepack pnpm install --frozen-lockfile
corepack pnpm exec tauri dev
```

The Tauri development command builds the sidecar and starts the frontend development server before opening the desktop shell. Do not connect a live account unless the build explicitly provides a supported connector and you have reviewed the permissions it requests.

### Run repository checks

From the repository root:

```sh
corepack pnpm test
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm build
```

`corepack pnpm dev` starts the frontend development server without the Tauri desktop shell. Use it for UI development, not as evidence that the desktop app or bundled sidecar is working.

## Safety basics

- Review each route and group permission. Grant only the access needed for the selected source and destination.
- Keep routes disabled until you have reviewed the destination and approval behavior. Review content before scheduling it.
- Treat QR codes, session identifiers, account data, and exported history as sensitive. Never include them in a public issue or screenshot.
- Affiliate attribution is labeled `UNVERIFIED` until confirmed by official Shopee reporting. Bòn Bon Automation does not guarantee clicks, orders, attribution, or commission.
- A job with an `UNKNOWN` or `UNKNOWN_RESULT` outcome may already have been delivered. Check the provider's official app and delivery records, but do not retry it or assume it failed. The Queue screen has no reconciliation action, so leave the app status unresolved.

For detailed operating guidance, start with [docs/USER_GUIDE.md](docs/USER_GUIDE.md).
See also the [manual test guide](docs/MANUAL_TESTING.md) and [open task snapshot](docs/OPEN_TASKS.md).
