# P04-T07 — Group Sync & Permission Metadata — QA Acceptance

- Verdict: **PASS**
- Code under test: `738e6cb82747ed2c5ec8ef03c35c3a23d0ff4bba` (base) + `aaa73327d5d70f7b723af3a9d8c21e289f3cec28` (account scoping)
- Metadata: `dceffc9f724b07f145c9d29e98e5057b66003ca1` (supersedes `86f6eea`; only report/STATUS changes)
- Linus PASS: `f8130a5a-e773-4c1d-9d96-79983003d586`
- QA request: `624683cc-171b-4124-8f02-f01c2a9a4fe8`
- Date: 2026-11-18

## Acceptance results

| Criterion | Result | Evidence |
|---|---|---|
| Discovered groups start UNAUTHORIZED and disabled; no auto-enable | PASS | `GroupRepository::sync_discovered` inserts `'UNAUTHORIZED', 0, NULL, NULL`; `groups::tests::sync_fetches_all_pages_and_preserves_explicit_roles_and_consent` asserts new groups are unauthorized/disabled with no timestamp/reason; UI defaults to UNAUTHORIZED and unchecked/disabled |
| Role/enabled changes require explicit save and non-empty justification | PASS | UI only calls `setGroupPermission` on **Lưu quyền**; save is disabled when reason is blank; Rust `validate_permission` rejects missing timestamp or whitespace-only notes; `groups::tests::permission_regression_requires_justification_before_role_use` |
| Refresh updates names but preserves role, enabled state, authorized_at, reason | PASS | `ON CONFLICT(channel, account_id, group_id) DO UPDATE SET group_name = excluded.group_name`; same Rust test asserts all four fields are preserved across a two-page refresh |
| `account_id` + `group_id` disambiguates duplicate provider IDs | PASS | `commands::tests::group_permission_update_targets_the_account_scoped_group` creates `shared-group-id` under accounts A and B, grants B, and asserts A remains UNAUTHORIZED/disabled; browser check sent `account_id=account-a` then `account_id=account-b` for the same `group_id` |
| Malformed requests fail closed | PASS | Requests use `#[serde(deny_unknown_fields)]`; `validate_id`, role allowlist, note bounds, and justification are checked before lookup/update; client schema rejects missing `account_id` without invoking (`tauri-client.test.ts`); `commands::tests::rejects_malformed_ids_and_bounds` |
| Failed/cyclic pagination writes no partial rows | PASS | `sync_paginated_groups` fetches and validates every page before `sync_discovered`; `failed_refresh_does_not_persist_partial_pages` and `pagination_cursor_cycles_fail_closed_without_writing` assert zero rows |
| UI retains saved groups when refresh returns CONNECTOR_UNAVAILABLE | PASS | `groups/index.test.tsx`; live browser mock showed the alert and kept the saved group visible with its draft intact |
| `/groups` route and accessibility state | PASS | Router test and real browser: active nav “Nhóm”, H1 “Nhóm và quyền”; axe 0 violations / 0 incomplete in desktop and non-desktop states, light and dark modes |
| `authorized_at` label means grant time | PASS | UI text “Vai trò được cấp lúc:”; command writes a fresh `authorized_at` on role grant, and refresh preserves it |

## Commands verified

- `corepack pnpm test` → 13 files, **117/117**
- `corepack pnpm typecheck` → exit 0
- `corepack pnpm lint` → exit 0
- `corepack pnpm build` → exit 0 (chunk-size advisory only)
- `corepack pnpm --filter @bonbon/contracts test` → **8/8**
- `corepack pnpm --filter @bonbon/contracts typecheck` → exit 0
- `cd src-tauri && cargo test --lib` → **41/41**
- `cargo test --lib groups::` → **4/4**
- `cargo test --lib group_permission_update_targets_the_account_scoped_group` → **1/1**
- `rustfmt --check --edition 2024` on touched Rust files → exit 0
- `git diff --check` and `git show --check aaa7332` → exit 0

## Browser evidence

Vite dev server on port 5199; `__TAURI_INTERNALS__` mocked to simulate the desktop IPC boundary, because this task's `sync_groups` command intentionally returns `CONNECTOR_UNAVAILABLE` until P04-T04.

- Non-desktop `/groups`: H1 “Nhóm và quyền”, active nav “Nhóm”, desktop-only card, no sample data; axe clean.
- Desktop mock account A: initial role UNAUTHORIZED, checkbox unchecked/disabled, no timestamp; refresh error preserved the group and draft.
- Grant A: empty reason left save disabled; after reason + enable, request carried `account_id=account-a`, `group_id=shared-group-id`, `role=SOURCE`, `enabled=true`; success badge and “Vai trò được cấp lúc” appeared.
- Account B shares `shared-group-id`: listing showed only B; grant request carried `account_id=account-b`; both rows stayed independent.
- axe on the granted desktop state: 0 violations / 0 incomplete in dark and light mode.

## Findings

No functional findings.

The earlier traceability finding is resolved: the report at `86f6eea` cited orphaned commit `ff8fff2`; `dceffc9` now records `86f6eea` as traceability metadata and the Linus PASS reply.

## Limits

- No real Tauri desktop runtime or real connector was used; the UI was exercised in a browser with mocked IPC.
- `sync_groups` remains unavailable until P04-T04, as accepted by Linus for fixture-backed sync.
- No live provider, account, credentials, or network calls.
