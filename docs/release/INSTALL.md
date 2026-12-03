# Build, install, and uninstall

This runbook describes local packaging for the supported desktop targets. The
packaging command creates unsigned local artifacts and never publishes or
uploads them.

**Windows status:** the Rust sidecar resolver now checks the bundled `.exe`
candidate before its extensionless fallback. `BONBON_SIDECAR_PATH` remains an
explicit exact-path override. Resolver unit tests passed 3/3 on macOS.

The Windows GNU library check passed on macOS ARM64 only with Tauri external
binaries disabled:

```sh
TAURI_CONFIG='{"bundle":{"externalBin":[]}}' \
  cargo check --locked --manifest-path src-tauri/Cargo.toml \
  --target x86_64-pc-windows-gnu --lib --jobs 4
```

The same `cargo check` with the default configuration failed because Tauri could
not find `binaries/sidecar-x86_64-pc-windows-gnu.exe`. The actual Windows package
target is `x86_64-pc-windows-msvc`. Its build, bundled sidecar startup, installer
creation and launch, restart persistence, uninstall and data retention, and
signing status remain unverified pending an interactive Windows x64 host with the
MSVC and Tauri build tools.

## Supported targets

| Rust target triple       | Build host                                                  | Local package formats | Sidecar file                         |
| ------------------------ | ----------------------------------------------------------- | --------------------- | ------------------------------------ |
| `aarch64-apple-darwin`   | macOS Apple Silicon                                         | `.app`, `.dmg`        | `sidecar-aarch64-apple-darwin`       |
| `x86_64-apple-darwin`    | macOS Intel or Apple Silicon with the Rust target installed | `.app`, `.dmg`        | `sidecar-x86_64-apple-darwin`        |
| `x86_64-pc-windows-msvc` | Windows x64                                                 | `.msi`, NSIS `.exe`   | `sidecar-x86_64-pc-windows-msvc.exe` |

Build the requested target on its native operating system:

```sh
node scripts/package/package.mjs --target aarch64-apple-darwin
node scripts/package/package.mjs --target x86_64-apple-darwin
node scripts/package/package.mjs --target x86_64-pc-windows-msvc
```

The macOS builds use the existing Node SEA sidecar builder. The packaging script
keeps release build scripts and proc macros unstripped to avoid a macOS 27 dyld
`__LINKEDIT` alignment failure; this does not change stripping of the runtime
app binary. It creates the DMG directly from the `.app` bundle, avoiding the
Finder AppleScript step that times out in unattended builds.

The Windows build script is designed for a native Windows x64 host with Node
v22.23.0; it packages the Node SEA payload in a PE executable as a Windows
resource. The bundled `.exe` resolver fix is implemented, but packaged Windows
startup has not been validated on a Windows host. The standalone sidecar is
intended to run without Node, npm, pnpm, or nvm on the end user's `PATH`.

The script validates the exact Rust target triple, sidecar filename, app icons,
and bundle output. It skips package generation on a different OS. Windows MSI
and NSIS generation must run on Windows with the corresponding Tauri build
prerequisites installed. `--dry-run` prints the resolved target and bundle types
without building. The packager merges
`scripts/package/tauri.package.config.json` into Tauri's default configuration
to run the frontend build after creating the sidecar, without invoking the
macOS-only default sidecar hook on Windows.

## Signing status and installer smoke checks

Local output uses `--no-sign`. macOS sidecar binaries are ad-hoc signed by the
existing SEA builder; the app bundle and disk image are not Developer ID signed
or notarized. The Windows build is configured to produce unsigned PE sidecar,
MSI, and NSIS outputs. Verify the actual Windows artifacts once built. These
artifacts are for local smoke checks only and must not be distributed. A release
build needs platform-owned signing credentials and a separate signing and
notarization verification step.

On each target OS, install the local package, launch the app, confirm the bundled
sidecar reaches its ready state, create a harmless local setting or fixture, quit
and reopen the app, and verify that the setting remains. Confirm the app works
with a restricted `PATH` that omits Node and package-manager directories. Record
the installer type, target triple, sidecar launch result, data-persistence result,
and signing status in the task evidence. This repository task does not distribute
packages.

## Two-tier uninstall and data policy

### 1. Standard uninstall: remove program files, retain user data

The intended policy is to remove the installed app and bundled sidecar while
keeping the app data directory and credentials in the operating system's
protected credential store. This lets a reinstall reopen the same database.
The database remained after removing a modified, isolated macOS ARM64 test app.
Windows uninstall and data retention, and credential retention on either
platform, remain unverified.

The database is named `bonbon.db`; SQLite may also create `bonbon.db-wal` and
`bonbon.db-shm` while the app is running. Backups and exported activity are in
the same per-app data directory.

### 2. Full local-data removal: explicit user action

First quit the app and export any data the user wants to keep. Then manually
remove only the Bòn Bon Automation data directory:

- **macOS:** `~/Library/Application Support/com.bonbon.automation`
- **Windows:** `%APPDATA%\com.bonbon.automation`

Credentials are stored separately by the OS under the service name
`com.bonbon.automation.credentials`. To remove them, use **Keychain Access** on
macOS or **Credential Manager** on Windows and delete only entries belonging to
this service/app. Do not clear the whole keychain or credential store. Removing
the app data directory alone does not delete those credentials.

The app's SQLite database and native credentials are separate stores; deleting
one is not evidence that the other was removed. After a full cleanup, reinstall
starts with a new empty local database and requires the user to reconnect any
accounts.
