# P07-T03 offline recovery stress checks

These checks exercise queue and sidecar recovery with temporary SQLite databases, a fake JSONL
child process, mock acknowledgements, and fixed timestamps. They never connect to a provider or
send a real message.

## Acceptance coverage

| Scenario | Regression test |
|---|---|
| Reopen each durable job state and validate lease fields | `queue::tests::every_durable_queue_state_reopens_with_valid_lease_invariants` |
| Crash before dispatch/ack leaves durable queued work available | `queue::tests::crash_before_provider_ack_keeps_queued_item_durable` |
| Ambiguous send plus expired lease becomes UNKNOWN; no automatic retry; manual reconcile only | `queue::tests::crash_after_provider_ack_becomes_unknown_and_is_never_resent_automatically` |
| Concurrent workers claim and record one mock send per job | `queue::tests::simultaneous_workers_claim_and_record_each_mock_send_once` |
| Replay 1,000 duplicate inbox events without duplicate source rows/deals | `pipeline::ingest::tests::replay_of_one_thousand_events_keeps_exactly_one_row_per_key` |
| Bounded backpressure, repeated child crash/restart, and no request replay | `sidecar::tests::request_queue_refuses_excess_work_with_backpressure` and `sidecar::tests::repeated_fake_sidecar_crashes_restart_once_without_replaying_requests` |
| Queued SQLite work survives a sidecar restart | `sidecar::tests::queued_database_job_survives_sidecar_restart` |

`fake-sidecar.mjs` holds a synthetic send until a HEALTH frame releases it, or exits on an explicit
crash flag. The Rust test observes the active pending-request count before asserting backpressure;
it does not depend on an arbitrary sleep to establish the queue state.

## Commands

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib queue::tests --offline
cargo test --manifest-path src-tauri/Cargo.toml --lib sidecar::tests --offline
cargo test --manifest-path src-tauri/Cargo.toml --lib pipeline::ingest::tests::replay_of_one_thousand_events_keeps_exactly_one_row_per_key --offline
cargo test --manifest-path src-tauri/Cargo.toml --lib --offline
cargo check --manifest-path src-tauri/Cargo.toml --lib --offline
corepack pnpm --filter @bonbon/sidecar test
corepack pnpm -r test
```
