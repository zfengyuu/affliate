# Internal QA signoff — macOS ARM64 and web

**Decision:** PASS for the user-approved internal macOS ARM64/web QA scope.
**Signed by:** Ada Architect, manual internal QA signoff, 2026-12-05.
**Verified source:** `0ca1645dad5d2040381bc096f5ce41d3cb6d48c5` on `agents/integration-mac-web`.
**Release status:** This is not a release approval. Do not distribute artifacts or create a release tag from this signoff.

## Scope

The user approved internal macOS ARM64 and web QA and deferred Windows acceptance. Windows MSVC build, installer, runtime, data-retention, and signing are excluded. macOS x86_64/Rosetta runtime is unverified. No cross-platform release is claimed.

## Evidence reviewed

- P07-T02 mock end-to-end flows, P07-T03 recovery/idempotency stress, and P07-T04 security/privacy QA are recorded DONE in the project status.
- P07-T06: 4/4 scoped criteria passed. The ARM64 package was built from source HEAD `0ca1645`; `hdiutil verify` passed. DMG SHA-256: `78302f4ee65da556ff57939f5c0c52b8a9a7b8173d56381a80abb2629d226f81`. The isolated DMG-derived copy rendered the UI, launched its bundled sidecar, saved `deals_days=37`, and retained that value after restart. Removing only the test `.app` left the isolated test DB; temporary test data and copied bundle were cleaned up. Test-copy bundle identity and ad-hoc re-signing are disclosed in the P07-T06 report.
- Local CI-equivalent matrix passed at source HEAD `0ca1645`: fixture credential-field scan, `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`, `pnpm test` (323/323), `cargo test --manifest-path src-tauri/Cargo.toml --lib` (182/182), `pnpm lint`, `pnpm typecheck`, and `pnpm build`. The build emitted a large-chunk advisory; jsdom emitted optional Canvas limitations.
- P07-T07: 3/3 documentation acceptance criteria passed; fresh-clone setup, safety/no-commission guidance, and troubleshooting were reviewed. Linus and Vera approved the final scoped evidence and content.
- Linus's P07-T06 review passed 4/4 scoped criteria (reply `ef1da851-15cf-4028-be33-67c59e494bed`). Vera's final metadata consistency review passed after wording corrections (reply `03c8a128-1fd6-4176-999b-f568d64b8e03`).
- 71 task IDs match across TASKS/STATUS/board, and operational statuses are synchronized.

## Limitations

The original ARM64 app fails `codesign --verify --deep --strict` because sealed resources are missing. The DMG is unsigned and has no notarization ticket; no Developer ID signature or notarization was observed. The test-copy smoke does not establish the original app's signature validity or a general uninstall guarantee. Intel/Rosetta runtime, Windows packaging/runtime/signing, and GitHub CI for this local unpushed source HEAD are unverified.

The integration source HEAD has not been pushed, so no remote GitHub Actions result exists for it. The local CI-equivalent matrix is the recorded check for this scope.

**Final status:** Internal macOS ARM64/web QA PASS only. No release tag, publication, or artifact distribution is authorized by this record.
