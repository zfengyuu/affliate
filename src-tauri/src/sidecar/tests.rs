use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::json;
use sqlx::SqlitePool;

use super::{SidecarConfig, SidecarError, SidecarHandle, SidecarManager};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn new(label: &str) -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "bonbon-{label}-{}-{nonce}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temporary test directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fake_sidecar_config(mode: &str, restart_delay: Duration) -> SidecarConfig {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../sidecar/src/transport/test-fixtures/fake-sidecar.mjs");
    let mut config = SidecarConfig::new(node_executable());
    config.args = vec![fixture.into_os_string(), mode.into()];
    config.max_pending = 64;
    config.max_events = 8;
    config.request_timeout = Duration::from_secs(2);
    config.heartbeat_interval = Duration::from_secs(60);
    config.restart_delay = restart_delay;
    config.stop_timeout = Duration::from_millis(250);
    config
}

fn fake_sidecar(mode: &str, restart_delay: Duration) -> SidecarManager {
    SidecarManager::spawn(fake_sidecar_config(mode, restart_delay))
        .expect("spawn local fake sidecar")
}

fn stress_fake_sidecar(restart_delay: Duration) -> SidecarManager {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/stress/fake-sidecar.mjs");
    let mut config = SidecarConfig::new(node_executable());
    config.args = vec![fixture.into_os_string()];
    config.max_pending = 2;
    config.max_events = 1;
    config.request_timeout = Duration::from_secs(3);
    config.heartbeat_interval = Duration::from_secs(60);
    config.restart_delay = restart_delay;
    config.stop_timeout = Duration::from_millis(250);
    SidecarManager::spawn(config).expect("spawn deterministic P07-T03 fake sidecar")
}

fn node_executable() -> PathBuf {
    let search_path = std::env::var_os("PATH").expect("PATH is available for tests");
    std::env::split_paths(&search_path)
        .map(|directory| directory.join("node"))
        .find(|candidate| candidate.is_file())
        .expect("Node.js is available on PATH")
}

fn wait_for_pending(handle: &SidecarHandle, expected: usize) {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let session = handle
            .shared
            .current
            .lock()
            .expect("lock active sidecar session")
            .clone()
            .expect("sidecar session is active");
        let actual = session.pending.lock().expect("lock pending RPC map").len();
        if actual == expected {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "pending RPC count did not reach {expected}; got {actual}"
        );
        thread::yield_now();
    }
}

fn wait_for_healthy_generation(handle: &SidecarHandle, previous: u64) -> u64 {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let generation = handle.shared.generation.load(Ordering::Acquire);
        if generation > previous
            && handle
                .request(
                    "HEALTH",
                    None,
                    None,
                    json!({}),
                    Some(Duration::from_millis(250)),
                )
                .is_ok()
        {
            return generation;
        }
        assert!(
            Instant::now() < deadline,
            "sidecar did not recover after generation {previous}"
        );
        thread::yield_now();
    }
}

#[test]
fn correlates_fifty_concurrent_requests_and_heartbeat() {
    let manager = fake_sidecar("normal", Duration::from_millis(20));
    let handle = manager.handle();
    let mut workers = Vec::new();
    for index in 0..50 {
        let handle = handle.clone();
        workers.push(thread::spawn(move || {
            handle
                .request(
                    "SEND_MESSAGE",
                    Some("acct-test"),
                    Some("MOCK"),
                    json!({"n": index}),
                    Some(Duration::from_secs(3)),
                )
                .expect("request should receive its correlated response")
        }));
    }
    let mut values = Vec::new();
    for worker in workers {
        values.push(
            worker.join().unwrap().result.unwrap()["payload"]["n"]
                .as_u64()
                .unwrap(),
        );
    }
    values.sort_unstable();
    assert_eq!(values, (0..50).collect::<Vec<_>>());
    assert!(
        handle
            .heartbeat()
            .expect("HEALTH should be acknowledged")
            .ok
    );
    assert!(handle.last_heartbeat().is_some());
    manager.stop().expect("manager should reap child on stop");
}

#[test]
fn request_queue_refuses_excess_work_with_backpressure() {
    let manager = stress_fake_sidecar(Duration::from_millis(10));
    let handle = manager.handle();
    let first_handle = handle.clone();
    let first = thread::spawn(move || {
        first_handle.request(
            "SEND_MESSAGE",
            Some("test-account"),
            Some("MOCK"),
            json!({"holdUntilHealth": true}),
            Some(Duration::from_secs(2)),
        )
    });
    wait_for_pending(&handle, 1);
    let second = handle.request(
        "SEND_MESSAGE",
        Some("test-account"),
        Some("MOCK"),
        json!({}),
        Some(Duration::from_secs(2)),
    );
    assert!(matches!(second, Err(SidecarError::Backpressure)));
    let health = handle
        .request(
            "HEALTH",
            None,
            None,
            json!({}),
            Some(Duration::from_secs(2)),
        )
        .expect("reserved liveness slot releases the held mock request");
    assert!(health.ok);
    assert!(first.join().unwrap().is_ok());
    manager.stop().expect("stop test sidecar");
}

#[test]
fn zalo_grant_sync_reaps_the_old_sidecar_when_both_in_band_commands_are_backpressured() {
    let manager = stress_fake_sidecar(Duration::from_millis(10));
    let handle = manager.handle();
    let generation = handle.shared.generation.load(Ordering::Acquire);
    let revision = handle.active_zalo_source_revision().unwrap().unwrap();
    let held_handle = handle.clone();
    let held = thread::spawn(move || {
        held_handle.request(
            "SEND_MESSAGE",
            Some("fixture"),
            Some("MOCK"),
            json!({"holdUntilHealth": true}),
            Some(Duration::from_secs(5)),
        )
    });
    wait_for_pending(&handle, 1);

    let empty_grants = json!({"source_grants": []});
    assert!(matches!(
        handle.request_with_zalo_source_revision(
            "ZALO_SOURCE_GRANTS",
            "fixture-zalo",
            empty_grants.clone(),
            revision,
        ),
        Err(SidecarError::Backpressure),
    ));
    assert!(matches!(
        handle.request(
            "DISCONNECT",
            Some("fixture-zalo"),
            Some("ZALO_PERSONAL"),
            json!({}),
            None
        ),
        Err(SidecarError::Backpressure),
    ));
    let retiring = handle
        .shared
        .current
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .retiring
        .clone();
    handle
        .shared
        .events_tx
        .send(super::SidecarEvent {
            generation,
            retiring,
            value: json!({"eventId": "already-buffered-fixture"}),
        })
        .unwrap();

    handle
        .sync_zalo_source_grants("fixture-zalo", empty_grants, revision)
        .unwrap();
    assert!(
        handle
            .shared
            .current
            .lock()
            .unwrap()
            .as_ref()
            .is_none_or(|session| { session.generation != generation })
    );
    assert!(matches!(
        held.join().unwrap(),
        Err(SidecarError::Unavailable)
    ));
    assert!(matches!(
        handle.recv_event(Duration::from_millis(25)),
        Err(SidecarError::Timeout)
    ));
    assert_eq!(
        wait_for_healthy_generation(&handle, generation),
        generation + 1
    );
    manager.stop().unwrap();
}

#[test]
fn zalo_grant_sync_preserves_live_child_with_proven_revision_and_retires_on_unproven_ack() {
    let manager = fake_sidecar("zalo-grants-ack", Duration::from_millis(10));
    let handle = manager.handle();
    let generation = handle.shared.generation.load(Ordering::Acquire);
    let revision = handle.next_zalo_source_revision().unwrap();
    handle
        .sync_zalo_source_grants("fixture-zalo", json!({"source_grants": []}), revision)
        .unwrap();
    assert_eq!(handle.shared.generation.load(Ordering::Acquire), generation);

    let incomplete = handle.next_zalo_source_revision().unwrap();
    handle
        .sync_zalo_source_grants(
            "fixture-zalo",
            json!({"source_grants": [], "omitFixtureAck": true}),
            incomplete,
        )
        .unwrap();
    let replacement = wait_for_healthy_generation(&handle, generation);
    // The retired child's delayed caller cannot kill the replacement.
    handle
        .sync_zalo_source_grants("fixture-zalo", json!({"source_grants": []}), incomplete)
        .unwrap();
    assert_eq!(
        handle.shared.generation.load(Ordering::Acquire),
        replacement
    );
    manager.stop().unwrap();
}

#[test]
fn zalo_pause_reaps_the_backpressured_sidecar_and_discards_its_buffered_events() {
    let latch = Arc::new(AtomicBool::new(false));
    let mut config = fake_sidecar_config("zalo-pause-ack", Duration::from_millis(10));
    config.zalo_pause_latch = Some(latch.clone());
    config.zalo_personal_enabled = true;
    config.max_pending = 2;
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let old = handle
        .request("HEALTH", None, None, json!({"fixtureEvent": "old"}), None)
        .unwrap()
        .result
        .unwrap();
    assert_eq!(old["startedPaused"], false);

    let generation = handle.shared.generation.load(Ordering::Acquire);
    let held_handle = handle.clone();
    let held = thread::spawn(move || {
        held_handle.request(
            "SEND_MESSAGE",
            Some("fixture"),
            Some("MOCK"),
            json!({"delayMs": 5000}),
            Some(Duration::from_secs(5)),
        )
    });
    wait_for_pending(&handle, 1);
    assert!(matches!(
        handle.request(
            "ZALO_KILL_SWITCH",
            None,
            None,
            json!({"engaged": true}),
            None
        ),
        Err(SidecarError::Backpressure)
    ));

    handle
        .set_zalo_paused(true)
        .expect("pause must reap the child when the queue is full");
    assert!(latch.load(Ordering::Acquire));
    assert!(matches!(
        held.join().unwrap(),
        Err(SidecarError::Unavailable)
    ));
    let replacement = wait_for_healthy_generation(&handle, generation);
    assert_eq!(replacement, generation + 1);
    handle.retire_generation(generation).unwrap();

    let new = handle
        .request("HEALTH", None, None, json!({"fixtureEvent": "new"}), None)
        .unwrap()
        .result
        .unwrap();
    assert_eq!(new["startedPaused"], true);
    assert_ne!(old["pid"], new["pid"]);
    assert_eq!(
        handle.recv_event(Duration::from_secs(1)).unwrap()["eventId"],
        "new"
    );
    manager.stop().unwrap();
}

#[test]
fn zalo_pause_reaps_the_sidecar_without_a_positive_ack() {
    for mode in [
        "zalo-pause-missing-ack",
        "zalo-pause-negative-ack",
        "zalo-pause-timeout",
    ] {
        let latch = Arc::new(AtomicBool::new(true));
        let mut config = fake_sidecar_config(mode, Duration::from_millis(10));
        config.zalo_pause_latch = Some(latch);
        config.zalo_personal_enabled = true;
        config.request_timeout = Duration::from_millis(250);
        let manager = SidecarManager::spawn(config).unwrap();
        let handle = manager.handle();
        let generation = handle.shared.generation.load(Ordering::Acquire);
        handle
            .set_zalo_paused(true)
            .unwrap_or_else(|error| panic!("{mode}: {error}"));
        assert_eq!(
            wait_for_healthy_generation(&handle, generation),
            generation + 1
        );
        manager.stop().unwrap();
    }
}

#[test]
fn zalo_pause_reports_an_error_until_the_supervisor_confirms_exit() {
    let latch = Arc::new(AtomicBool::new(false));
    let mut config = fake_sidecar_config("zalo-pause-ack", Duration::from_millis(10));
    config.zalo_pause_latch = Some(latch.clone());
    config.zalo_personal_enabled = true;
    config.stop_timeout = super::RETIRE_CONFIRMATION_TIMEOUT + Duration::from_secs(1);
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let held_handle = handle.clone();
    let held = thread::spawn(move || {
        held_handle.request(
            "SEND_MESSAGE",
            Some("fixture"),
            Some("MOCK"),
            json!({"delayMs": 20000, "fixtureEvent": "holding-child-open"}),
            Some(Duration::from_secs(10)),
        )
    });
    assert_eq!(
        handle.recv_event(Duration::from_secs(2)).unwrap()["eventId"],
        "holding-child-open"
    );

    // Simulate pause overlapping a graceful shutdown whose grace period exceeds
    // the confirmation deadline. The fixture stays alive after stdin closes.
    handle.shared.stopping.store(true, Ordering::Release);
    assert!(matches!(
        handle.set_zalo_paused(true),
        Err(SidecarError::Stopped)
    ));
    assert!(latch.load(Ordering::Acquire));
    assert!(handle
        .shared
        .current
        .lock()
        .unwrap()
        .as_ref()
        .is_some());

    manager.stop().unwrap();
    assert!(handle.shared.current.lock().unwrap().is_none());
    assert!(matches!(held.join().unwrap(), Err(SidecarError::Stopped)));
}

#[test]
fn zalo_pause_preserves_the_sidecar_after_a_matching_ack() {
    let latch = Arc::new(AtomicBool::new(true));
    let mut config = fake_sidecar_config("zalo-pause-ack", Duration::from_millis(10));
    config.zalo_pause_latch = Some(latch);
    config.zalo_personal_enabled = true;
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let generation = handle.shared.generation.load(Ordering::Acquire);
    handle.set_zalo_paused(true).unwrap();
    assert!(handle.heartbeat().unwrap().ok);
    assert_eq!(handle.shared.generation.load(Ordering::Acquire), generation);
    manager.stop().unwrap();
}

#[test]
fn zalo_pause_is_a_noop_for_the_shared_child_and_latch_when_zalo_is_off() {
    let latch = Arc::new(AtomicBool::new(false));
    let mut config = fake_sidecar_config("zalo-pause-ack", Duration::from_millis(10));
    config.zalo_pause_latch = Some(latch.clone());
    assert!(!config.zalo_personal_enabled);
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let generation = handle.shared.generation.load(Ordering::Acquire);

    handle.set_zalo_paused(true).unwrap();
    assert!(latch.load(Ordering::Acquire));
    assert!(handle.heartbeat().unwrap().ok);
    assert_eq!(handle.shared.generation.load(Ordering::Acquire), generation);

    handle.set_zalo_paused(false).unwrap();
    assert!(
        latch.load(Ordering::Acquire),
        "the sender clears its shared pause latch only after SQLite confirms resume"
    );
    assert!(handle.heartbeat().unwrap().ok);
    assert_eq!(handle.shared.generation.load(Ordering::Acquire), generation);
    manager.stop().unwrap();
}

#[test]
fn malformed_json_fails_pending_request_and_reaps_child() {
    let manager = fake_sidecar("malformed", Duration::from_millis(50));
    let error = manager
        .handle()
        .request(
            "HEALTH",
            None,
            None,
            json!({}),
            Some(Duration::from_secs(2)),
        )
        .expect_err("malformed child stdout must not be accepted");
    assert!(matches!(
        error,
        SidecarError::Unavailable | SidecarError::Timeout | SidecarError::Protocol(_)
    ));
    manager
        .stop()
        .expect("manager should stop after malformed output");
}

#[test]
fn crash_restarts_child_without_replaying_side_effect_request() {
    let manager = fake_sidecar("normal", Duration::from_millis(10));
    let handle = manager.handle();
    let error = handle
        .request(
            "SEND_MESSAGE",
            Some("acct-test"),
            Some("MOCK"),
            json!({"crash": true}),
            Some(Duration::from_secs(2)),
        )
        .expect_err("crashing request must not be reported as success");
    assert!(matches!(
        error,
        SidecarError::Unavailable | SidecarError::Timeout
    ));

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    let mut recovered = false;
    while std::time::Instant::now() < deadline {
        if handle
            .request(
                "HEALTH",
                None,
                None,
                json!({}),
                Some(Duration::from_millis(200)),
            )
            .is_ok()
        {
            recovered = true;
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(
        recovered,
        "supervisor should launch a fresh sidecar after reaping a crashed child"
    );
    manager
        .stop()
        .expect("manager should stop and reap restarted child");
}

#[test]
fn zalo_source_snapshot_is_not_replayed_into_a_restarted_sidecar() {
    let manager = fake_sidecar("normal", Duration::from_millis(10));
    let handle = manager.handle();
    let previous_generation = handle.shared.generation.load(Ordering::Acquire);
    let stale = handle.next_zalo_source_revision().unwrap();
    let sent = handle
        .request_with_zalo_source_revision(
            "ZALO_SOURCE_GRANTS",
            "fixture-account",
            json!({"source_grants": []}),
            stale,
        )
        .unwrap();
    assert!(sent.ok);
    assert_eq!(sent.result.unwrap()["payload"]["source_revision"], 1);

    let retiring = handle
        .shared
        .current
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .retiring
        .clone();
    let event = json!({"eventId": "buffered-before-unrelated-restart"});
    handle
        .shared
        .events_tx
        .send(super::SidecarEvent {
            generation: previous_generation,
            retiring,
            value: event.clone(),
        })
        .unwrap();
    let crashed = handle.request(
        "SEND_MESSAGE",
        Some("fixture-account"),
        Some("MOCK"),
        json!({"crash": true}),
        None,
    );
    assert!(crashed.is_err());
    wait_for_healthy_generation(&handle, previous_generation);
    assert!(matches!(
        handle.recv_event(Duration::from_millis(50)),
        Err(SidecarError::Timeout)
    ));
    let fresh = handle
        .request(
            "HEALTH",
            None,
            None,
            json!({"fixtureEvent": "fresh-after-restart"}),
            None,
        )
        .unwrap();
    assert!(fresh.ok);
    assert_eq!(
        handle.recv_event(Duration::from_millis(100)).unwrap()["eventId"],
        "fresh-after-restart"
    );
    assert!(matches!(
        handle.request_with_zalo_source_revision(
            "START_LISTENING",
            "fixture-account",
            json!({"source_grants": []}),
            stale,
        ),
        Err(SidecarError::Unavailable),
    ));
    let current = handle.next_zalo_source_revision().unwrap();
    let sent = handle
        .request_with_zalo_source_revision(
            "ZALO_SOURCE_GRANTS",
            "fixture-account",
            json!({"source_grants": []}),
            current,
        )
        .unwrap();
    assert!(sent.ok);
    assert_eq!(sent.result.unwrap()["payload"]["source_revision"], 2);
    manager.stop().unwrap();
}

#[test]
fn repeated_fake_sidecar_crashes_restart_once_without_replaying_requests() {
    let manager = stress_fake_sidecar(Duration::from_millis(10));
    let handle = manager.handle();

    for attempt in 0..3 {
        let previous_generation = handle.shared.generation.load(Ordering::Acquire);
        let error = handle
            .request(
                "SEND_MESSAGE",
                Some("acct-test"),
                Some("MOCK"),
                json!({"crash": true, "fixtureAttempt": attempt}),
                Some(Duration::from_secs(2)),
            )
            .expect_err("a fake child crash leaves the single request ambiguous");
        assert!(matches!(
            error,
            SidecarError::Unavailable | SidecarError::Timeout
        ));

        let recovered_generation = wait_for_healthy_generation(&handle, previous_generation);
        assert_eq!(
            recovered_generation,
            previous_generation + 1,
            "supervisor must restart once and must not replay the ambiguous request"
        );
    }

    manager.stop().expect("stop and reap the final fake child");
}

#[test]
fn queued_database_job_survives_sidecar_restart() {
    tauri::async_runtime::block_on(async {
        let directory = TemporaryDirectory::new("sidecar-db");
        let database = crate::db::open_database_at(directory.path())
            .await
            .expect("open migrated app database");
        insert_queued_job(&database).await;

        let manager = fake_sidecar("normal", Duration::from_millis(10));
        let handle = manager.handle();
        let _ = handle.request(
            "SEND_MESSAGE",
            Some("acct-test"),
            Some("MOCK"),
            json!({"crash": true}),
            Some(Duration::from_secs(2)),
        );

        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        let mut recovered = false;
        while std::time::Instant::now() < deadline {
            if handle
                .request(
                    "HEALTH",
                    None,
                    None,
                    json!({}),
                    Some(Duration::from_millis(250)),
                )
                .is_ok()
            {
                recovered = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            recovered,
            "sidecar supervisor should recover after a child restart"
        );
        let status: String =
            sqlx::query_scalar("SELECT status FROM jobs WHERE id = 'job-survives-restart'")
                .fetch_one(&database)
                .await
                .expect("queued job remains in Rust-owned SQLite");
        assert_eq!(status, "QUEUED");
        manager.stop().expect("reap child after persistence check");
        database.close().await;
    });
}

async fn insert_queued_job(database: &SqlitePool) {
    let now = "2026-11-18T00:00:00Z";
    sqlx::query("INSERT INTO accounts (id, channel, display_name, created_at) VALUES ('acct-test', 'MOCK', 'Test', ?)")
        .bind(now).execute(database).await.unwrap();
    sqlx::query("INSERT INTO routes (id, name, source_channel, source_group_id, destination_channel, destination_group_id, created_at, updated_at) VALUES ('route-test', 'Test', 'MOCK', 'source', 'MOCK', 'dest', ?, ?)")
        .bind(now).bind(now).execute(database).await.unwrap();
    sqlx::query("INSERT INTO deals (id, raw_url, canonical_url, shop_id, item_id, created_at, updated_at) VALUES ('deal-test', 'https://example.invalid', 'https://example.invalid', 'shop', 'item', ?, ?)")
        .bind(now).bind(now).execute(database).await.unwrap();
    sqlx::query("INSERT INTO jobs (id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id, status, payload_text, created_at, updated_at) VALUES ('job-survives-restart', 'deal-test', 'route-test', 'MOCK', 'acct-test', 'dest', 'QUEUED', 'queued message', ?, ?)")
        .bind(now).bind(now).execute(database).await.unwrap();
}

#[test]
fn rust_protocol_correlates_responses_caps_frames_and_blocks_secrets() {
    use super::protocol::{
        contains_secret_field, decode_message, ProtocolError, RpcRequest, SidecarMessage,
    };

    let request = RpcRequest::new("HEALTH", None, None, json!({}));
    let frame = request
        .encode(1024)
        .expect("valid request encodes as JSONL");
    assert_eq!(frame.last(), Some(&b'\n'));
    let missing_newline = br#"{"v":1,"requestId":"r1","ok":true,"result":{}}"#;
    assert!(matches!(
        decode_message(missing_newline),
        Err(ProtocolError::MissingNewline)
    ));

    let response = format!(
        r#"{{"v":1,"requestId":"{}","ok":true,"result":{{}}}}"#,
        request.id
    ) + "\n";
    assert!(matches!(
        decode_message(response.as_bytes()).expect("response decodes"),
        SidecarMessage::Response(_)
    ));
    assert!(contains_secret_field(
        &json!({"nested": {"accessToken": "redacted"}})
    ));
    assert!(matches!(
        decode_message(
            b"{\"v\":1,\"requestId\":\"r1\",\"ok\":true,\"result\":{\"accessToken\":\"x\"}}\n"
        ),
        Err(ProtocolError::SecretField)
    ));

    let invalid = RpcRequest::new("SHELL", None, None, json!({}));
    assert!(matches!(
        invalid.encode(1024),
        Err(ProtocolError::InvalidOperation)
    ));
}
