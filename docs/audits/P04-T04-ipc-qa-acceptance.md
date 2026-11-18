# P04-T04 — Robust Rust ↔ Sidecar IPC — QA Acceptance

- Verdict: **PASS** (one non-blocking test-coverage gap)
- Implementation: `fcad4f84f773db8308436686c874010747bfbf34`
- Evidence: `d87579d7d750d05ac57f10afdad4b017346bd9e2`
- Approved scope amendment: `cb5651668bc1c7c1fc432040c8ac8f03566c5580` (`TASKS.json` paths + note only)
- Linus review record: `d74a5d440cfeac66074f345e1d2af87e0755e7c1`; expanded PASS `90b62b80-b69f-4158-a6ec-a2432ce0e110`
- QA request: `749555b4-331b-49c3-bc82-159a39819617`
- Date: 2026-11-18
- Host: Apple Silicon (arm64); no live provider, credential, or network connector used

## Acceptance results

| Criterion | Result | Evidence |
|---|---|---|
| No public HTTP IPC | PASS | Transport is stdio JSONL only. Grep over `sidecar/src/transport`, `src-tauri/src/sidecar`, and the entrypoint found no `createServer`, `listen`, HTTP client/server, or socket server code. No dependency changes in `fcad4f8`. |
| Bounded queues / backpressure | PASS | Rust: `max_pending` guards the pending map and writer channel; `request_queue_refuses_excess_work_with_backpressure` (max_pending 2) returns `Backpressure` while the in-flight call still succeeds. Node: `maxPending` 64 / `maxConcurrent` 8; input pauses at the limit and resumes at half; `handles 50 requests while bounded input backpressure drains safely` passes. Event buffer is a bounded `sync_channel(max_events)`; a full event buffer blocks the reader rather than dropping events. |
| SQLite queue survives child restart | PASS | `queued_database_job_survives_sidecar_restart` inserts a `QUEUED` job, crashes the child, waits for supervisor recovery, and re-reads `status = QUEUED`. Transport never deletes or replays queued jobs on restart. |
| Request correlation, timeouts, heartbeat | PASS | 50 concurrent correlated requests recover their exact payloads; unknown response IDs and cross-request IDs fail closed as `CorrelationMismatch`; expired IDs are tracked so late responses are ignored. Heartbeat thread issues HEALTH on an interval and forces a restart on timeout. Verified independently (see probe below), since the repo has no dedicated timeout/heartbeat-restart test. |
| Malformed input and crash handling | PASS | Rust: oversized/no-newline/malformed frames rejected; malformed child stdout fails the pending call and reaps the child. Node: bad JSON, oversized frame, bad request ID/op/timestamp/payload, deep nesting, replayed IDs, and secret fields all fail closed; handler output with a secret field returns `SECURITY_VIOLATION` without echoing the value. Crash test asserts the request is not reported successful and is not replayed after restart. |
| Packaged JSONL entrypoint scope | PASS | `scripts/build-sidecar.entry.ts` starts stdio IPC only when `--ipc-jsonl` is present; otherwise `--smoke`/`--version`/`--help` behave as before. Rebuilt binary: `printf HEALTH | sidecar-aarch64-apple-darwin --ipc-jsonl` returned `{"v":1,"requestId":"qa_health_1","ok":true,...}` with exit 0; `--smoke` still returns the feasibility JSON. |
| Scope containment | PASS | `fcad4f8` touches exactly the transport module, the sidecar module, `src-tauri/src/lib.rs` registration, and the packaged entrypoint; `cb56516` narrows the recorded allowance to those two integration files. No provider adapter was added; account operations fail closed as `CONNECTOR_UNAVAILABLE`, matching the report. |

## Independent timeout / heartbeat probe

The repo lacks dedicated tests for the timeout and heartbeat-restart paths, so I compiled the actual `sidecar/mod.rs` + `protocol.rs` in a throwaway crate under `$TMPDIR/opencode/p04t04_timeout_probe` and ran:

1. `slow_request_times_out_and_late_response_does_not_kill_session` — a 400 ms handler call with a 100 ms timeout returns `SidecarError::Timeout`; after the late response arrives, the next HEALTH still succeeds, proving expired IDs are ignored instead of killing the session. **Pass.**
2. `heartbeat_timeout_restarts_a_hung_child` — a child that deliberately never answers, with a 150 ms heartbeat interval and 100 ms request timeout, is restarted by the supervisor and the next HEALTH succeeds. **Pass.**

## Commands rerun

- `cd src-tauri && cargo test --lib --offline` → **47/47**.
- `cargo check --lib --offline` → exit 0.
- `rustfmt --check --edition 2024` on `src/sidecar/{mod,protocol,tests}.rs` and `src/lib.rs` → exit 0.
- `node --test sidecar/src/transport/*.test.mjs` → **11/11**.
- `corepack pnpm --filter @bonbon/sidecar test` → **22/22**; typecheck and lint exit 0.
- `corepack pnpm test` → 13 files, **117/117**; root typecheck and lint exit 0.
- `node scripts/build-sidecar.mjs` → exit 0 (bundle 1.5 MB, both binaries injected, isolated smoke pass).
- Packaged `--ipc-jsonl` HEALTH request → correlated response, exit 0.
- `git diff --check` and `git show --check fcad4f8` → clean.

## Finding (non-blocking)

**Timeout and heartbeat-timeout paths have no committed regression test.** The acceptance list names timeouts and heartbeat; the implementation is correct per independent probe, but a future change could regress it silently. Add two tests to `src-tauri/src/sidecar/tests.rs`: one asserting `SidecarError::Timeout` plus late-response tolerance, and one asserting a hung child is restarted by the heartbeat.

Minor observations, not defects: heartbeat only escalates on `Timeout` (a non-timeout HEALTH error leaves the session running, though write failures already escalate); the expired-ID set caps at `max_pending * 4`, after which an extremely late response would fail closed and reset the child, which is a safe but blunt outcome.

## Limits

- No provider adapter is wired by design; `CONNECT`/`LIST_GROUPS`/`SEND_MESSAGE` on real accounts return `CONNECTOR_UNAVAILABLE` until later tasks.
- I did not launch the full Tauri desktop window this round; transport behavior was exercised through `cargo test` and the packaged binary. Tauri registration was checked by code inspection (`DesktopState` is managed before setup; shutdown hook calls `manager.stop()`).
- x64 binary execution was not tested (no Rosetta on this host); structural injection checks pass.
- No Windows/Linux target, live connector, credentials, or network calls were used.

## Writes from this read-only review

- `docs/audits/P04-T04-ipc-qa-acceptance.md` (this new report).
- Regenerated gitignored artifacts: `src-tauri/binaries/sidecar-*` and `sidecar/dist/*`.
- Temp probe crate and logs: `$TMPDIR/opencode/p04t04_timeout_probe`, `$TMPDIR/opencode/p04t04_*.log`.
- No source or test files were modified by QA. The task was `IN_PROGRESS` during the audit and was marked `DONE` in the P04-T04 closure metadata after this PASS; the two coverage follow-ups remain non-blocking.
