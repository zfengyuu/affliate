# User guide

This guide describes safe operation of the current local development build. Connector and packaging capabilities vary by build. The current P07-T06 status is summarized in the root [README](../README.md); an isolated copy of the ARM64 DMG app passed a UI/sidecar/restart smoke, but that does not validate the original app signature. x86_64 execution and Windows installer/runtime behavior remain unverified.

## Start the app

For a fresh clone, install the pinned dependencies and launch the Tauri development app using the steps in [README: Run from a fresh clone](../README.md#run-from-a-fresh-clone). This is a developer workflow, not a released installer. If a future release provides a signed package for your operating system, follow that release's own installation notes.

The app is local-first: its application database is stored on the device, and credential values are held by the operating system's credential service. The database stores references to credentials, not their plaintext values. Keep your operating-system account protected and treat backups and exports as sensitive.

## Connect an account and choose groups

1. Open the connection area and select a connector that the current build reports as available. A channel name in the interface does not mean a live provider adapter is installed. If the connector is unavailable, do not work around the restriction with unofficial automation.
2. If the connector uses QR pairing, request a new QR code and scan it promptly in the provider's official app. A QR code is short-lived sign-in material: do not save it, forward it, or include it in support messages. If it expires, request a fresh one. If the account session expires later, reconnect it.
3. Select only the groups needed for your workflow. Grant source/read permission and destination/send permission separately where the UI offers them. Check the group name and account before saving; revoke access when it is no longer needed.
4. If a permission has an expiry, confirm the displayed expiry and renew consent through the app when it lapses. An expired source permission should stop processing until renewed.

If no live connector is available, use a MOCK option only for local demonstration or testing. Mock results do not represent provider delivery.

## Configure affiliate links

1. Add the affiliate profile using the Shopee affiliate ID from your own account.
2. Preview the generated link and review any diagnostics before using it.
3. Keep the attribution label visible. Generated links are marked `UNVERIFIED` unless actual attribution evidence has been checked against official Shopee reports.

The app cannot guarantee that a link is accepted by Shopee, that a click or order is attributed to you, or that commission will be earned or approved. A syntactically valid link, redirect test, or successful message delivery does not establish commission. Resolve disputes through the official affiliate dashboard and its support process.

## Review routes and queue items

- Define the source, destination, and required permissions explicitly. Avoid source/destination combinations that send content back to its origin.
- Keep a route disabled until you have checked its groups, account, permission, and approval settings. Enable it only when you intend the configured workflow to run.
- Inspect each item before approving or scheduling it. A queued or scheduled status means the job is waiting; it does not prove delivery.
- If a send becomes `UNKNOWN` or `UNKNOWN_RESULT`, check delivery manually in the provider's official app and records. The Queue screen has no reconciliation action; leave the app status unresolved and do not retry. See [Queue outcome is UNKNOWN](TROUBLESHOOTING.md#queue-outcome-is-unknown).

## Restart, backups, and uninstall

Settings behavior has automated coverage. A P07-T06 smoke test of a copied app from the verified ARM64 DMG used an isolated bundle ID and ad-hoc re-signed the copy's main executable. The copy rendered its UI, launched its bundled sidecar, and retained a `deals_days` change from 30 to 37 after quit/relaunch. Removing only that copied `.app` left its isolated database intact. This verifies the modified test copy only; it does not establish signature validity for the original DMG app or general persistence for unmodified packages. The original app executable reported a linker-generated ad-hoc signature, but `codesign --verify` failed because required sealed resources were missing. The DMG is unsigned and has no ticket. x86_64 execution remains unverified because Rosetta was unavailable. The Windows MSVC release build, installer and runtime persistence remain unverified.

Treat data retention after uninstall as an intended policy, not a verified guarantee. The only observed retention evidence is from P07-T06: removing a modified, isolated macOS ARM64 DMG-derived test copy's `.app` left that copy's test database intact. This does not establish credential retention; credential retention and Windows uninstall/data behavior remain unverified.

To remove app data deliberately, quit the app, export anything you need, and remove only this app's data directory. These are the app data locations to check; Windows uninstall/data behavior has not been tested:

- macOS: `~/Library/Application Support/com.bonbon.automation`
- Windows: `%APPDATA%\com.bonbon.automation`

The operating-system credential store is separate from the app database. To remove stored credentials, remove only this app's credential entry (`com.bonbon.automation.credentials`) from Keychain Access on macOS or Credential Manager on Windows. Never clear the entire credential store. Credential retention during uninstall has not been verified.

## Security and privacy

- Use the least permission needed for each group and account. Review the destination before enabling a route.
- Do not share QR codes, session IDs, credentials, private message contents, or unredacted exports. Remove personal data from screenshots and reports.
- Credentials are stored through the operating system's credential service; there is no plaintext-file fallback. If that service is locked or unavailable, unlock or repair it rather than saving credentials in a file.
- Local-first does not mean risk-free: protect the device, OS account, backups, and exported activity.
- The current development build and its local artifacts are not a production release. The Tauri packaging command uses `--no-sign`. The original ARM64 DMG app executable has a linker-generated ad-hoc signature that failed `codesign --verify` because required sealed resources are missing. The sidecar's ad-hoc signature verified and the DMG is unsigned with no ticket. No Developer ID signature or notarization was observed. Signing status of the Windows release artifacts remains unverified. No package has been distributed.

For code-specific recovery steps, use the [troubleshooting guide](TROUBLESHOOTING.md).
