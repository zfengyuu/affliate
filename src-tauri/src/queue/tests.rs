use std::{collections::HashSet, fs, path::PathBuf};

use sqlx::{query_scalar, SqlitePool};
use uuid::Uuid;

use super::{
    approve_pending_job, cancel_pending_job, claim_next, create_pending_job, enqueue_approved_job,
    expire_leases, get_job, mark_confirmed_failure, mark_sent, reconcile_unknown,
    retry_confirmed_failure, skip_deal_jobs, ManualResolution, NewQueueJob, QueueError, QueueState,
};

struct TestDatabase {
    path: PathBuf,
    pool: SqlitePool,
}

impl TestDatabase {
    async fn new() -> Self {
        let parent = std::env::temp_dir().join("bonbon-p05-t06-tests");
        fs::create_dir_all(&parent).expect("create isolated queue test parent");
        let path = parent.join(Uuid::new_v4().to_string());
        fs::create_dir(&path).expect("create isolated queue test database directory");
        let pool = crate::db::open_database_at(&path)
            .await
            .expect("open fully migrated temporary database");
        let database = Self { path, pool };
        seed_parent_rows(&database.pool).await;
        database
    }

    async fn restart(&mut self) {
        self.pool.close().await;
        self.pool = crate::db::open_database_at(&self.path)
            .await
            .expect("reopen the same migrated database after simulated process crash");
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

async fn seed_parent_rows(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO routes (id, name, source_channel, source_group_id, destination_channel, \
         destination_group_id, created_at, updated_at) \
         VALUES ('route-fixture', 'Fixture route', 'MOCK', 'source', 'MOCK', 'destination', \
         '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')",
    )
    .execute(pool)
    .await
    .expect("insert mock route for queue fixtures");
    sqlx::query(
        "INSERT INTO deals (id, raw_url, canonical_url, shop_id, item_id, created_at, updated_at) \
         VALUES ('deal-fixture', 'https://fixture.invalid/item', 'https://fixture.invalid/item', \
         'shop-fixture', 'item-fixture', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')",
    )
    .execute(pool)
    .await
    .expect("insert mock deal for queue fixtures");
}

fn new_job(id: &str) -> NewQueueJob {
    NewQueueJob {
        id: id.to_owned(),
        deal_id: "deal-fixture".to_owned(),
        route_id: "route-fixture".to_owned(),
        destination_channel: "MOCK".to_owned(),
        destination_account_id: "mock-account".to_owned(),
        destination_group_id: format!("destination-{id}"),
        payload_text: format!("fixture payload for {id}"),
    }
}

async fn queue_job(db: &SqlitePool, id: &str, now_ms: i64) {
    create_pending_job(db, &new_job(id), now_ms)
        .await
        .expect("create durable review item");
    approve_pending_job(db, id, now_ms + 1)
        .await
        .expect("approve review item");
    enqueue_approved_job(db, id, now_ms + 2)
        .await
        .expect("put approved item on queue");
}

#[tokio::test]
async fn lifecycle_is_transactional_ids_are_unique_and_only_pending_review_can_cancel() {
    let database = TestDatabase::new().await;
    let pending = create_pending_job(&database.pool, &new_job("job-cancel"), 1_000)
        .await
        .expect("create a pending review job");
    assert_eq!(pending.status, QueueState::PendingReview);

    let duplicate = create_pending_job(&database.pool, &new_job("job-cancel"), 1_001).await;
    assert!(matches!(duplicate, Err(QueueError::Conflict)));

    let cancelled = cancel_pending_job(&database.pool, "job-cancel", 1_002)
        .await
        .expect("cancel only while pending review");
    assert_eq!(cancelled.status, QueueState::Cancelled);
    assert!(matches!(
        approve_pending_job(&database.pool, "job-cancel", 1_003).await,
        Err(QueueError::InvalidTransition {
            current: QueueState::Cancelled
        })
    ));

    create_pending_job(&database.pool, &new_job("job-progress"), 2_000)
        .await
        .expect("create a second review item");
    assert_eq!(
        approve_pending_job(&database.pool, "job-progress", 2_001)
            .await
            .expect("approve job")
            .status,
        QueueState::Approved
    );
    assert!(matches!(
        cancel_pending_job(&database.pool, "job-progress", 2_002).await,
        Err(QueueError::InvalidTransition {
            current: QueueState::Approved
        })
    ));
    assert_eq!(
        enqueue_approved_job(&database.pool, "job-progress", 2_003)
            .await
            .expect("enqueue approved job")
            .status,
        QueueState::Queued
    );
    assert!(matches!(
        cancel_pending_job(&database.pool, "job-progress", 2_004).await,
        Err(QueueError::InvalidTransition {
            current: QueueState::Queued
        })
    ));
}

#[tokio::test]
async fn leases_are_unique_and_only_confirmed_failures_can_be_retried() {
    let database = TestDatabase::new().await;
    queue_job(&database.pool, "job-send", 10_000).await;
    let lease = claim_next(&database.pool, 10_010, 5_000)
        .await
        .expect("claim next job")
        .expect("queued job available");
    assert_eq!(lease.job.id, "job-send");
    assert_eq!(lease.job.status, QueueState::Sending);
    assert_eq!(lease.job.attempts, 1);
    assert!(lease.job.lease_until.is_some());

    let sent = mark_sent(
        &database.pool,
        &lease.job.id,
        &lease.token,
        Some("provider-ack-1"),
        10_020,
    )
    .await
    .expect("persist provider ACK under the active lease");
    assert_eq!(sent.status, QueueState::Sent);
    assert_eq!(
        sent.external_sent_message_id.as_deref(),
        Some("provider-ack-1")
    );
    assert_eq!(sent.lease_until, None);

    queue_job(&database.pool, "job-failed", 20_000).await;
    let failed_lease = claim_next(&database.pool, 20_010, 5_000)
        .await
        .expect("claim second job")
        .expect("second queued job available");
    let failed = mark_confirmed_failure(
        &database.pool,
        &failed_lease.job.id,
        &failed_lease.token,
        "provider definitively rejected before delivery",
        20_020,
    )
    .await
    .expect("record definitive no-delivery failure");
    assert_eq!(failed.status, QueueState::Failed);
    let retried = retry_confirmed_failure(&database.pool, &failed.id, 20_030)
        .await
        .expect("explicitly retry only known non-delivery");
    assert_eq!(retried.status, QueueState::Queued);
    let retry_lease = claim_next(&database.pool, 20_040, 5_000)
        .await
        .expect("claim confirmed failure retry")
        .expect("retry is queued");
    assert_eq!(retry_lease.job.id, failed.id);
    assert_eq!(retry_lease.job.attempts, 2);
}

#[tokio::test]
async fn crash_before_provider_ack_keeps_queued_item_durable() {
    let mut database = TestDatabase::new().await;
    queue_job(&database.pool, "job-before-ack", 30_000).await;
    database.restart().await;

    let recovered = get_job(&database.pool, "job-before-ack")
        .await
        .expect("read queue row after process restart");
    assert_eq!(recovered.status, QueueState::Queued);
    let lease = claim_next(&database.pool, 30_010, 5_000)
        .await
        .expect("claim recovered work")
        .expect("durable queued work is not lost");
    assert_eq!(lease.job.id, "job-before-ack");
    assert_eq!(lease.job.attempts, 1);
}

#[tokio::test]
async fn crash_after_provider_ack_becomes_unknown_and_is_never_resent_automatically() {
    let mut database = TestDatabase::new().await;
    queue_job(&database.pool, "job-after-ack", 40_000).await;
    let lease = claim_next(&database.pool, 40_010, 1_000)
        .await
        .expect("claim work before simulated provider call")
        .expect("queued work exists");
    assert_eq!(lease.job.attempts, 1);

    // Simulate a provider ACK followed by a process crash before persisting SENT.
    database.restart().await;
    assert_eq!(expire_leases(&database.pool, 41_011).await.unwrap(), 1);
    let unknown = get_job(&database.pool, "job-after-ack")
        .await
        .expect("read uncertain delivery state");
    assert_eq!(unknown.status, QueueState::Unknown);
    assert_eq!(unknown.lease_until, None);
    assert!(matches!(
        retry_confirmed_failure(&database.pool, &unknown.id, 41_012).await,
        Err(QueueError::InvalidTransition {
            current: QueueState::Unknown
        })
    ));
    assert!(claim_next(&database.pool, 41_013, 1_000)
        .await
        .expect("UNKNOWN is excluded from automatic claims")
        .is_none());
    assert_eq!(
        get_job(&database.pool, &unknown.id).await.unwrap().attempts,
        1
    );

    let reconciled = reconcile_unknown(
        &database.pool,
        &unknown.id,
        &ManualResolution::ConfirmedSent {
            external_message_id: Some("provider-ack-after-crash".to_owned()),
        },
        41_014,
    )
    .await
    .expect("operator reconciles the provider ACK");
    assert_eq!(reconciled.status, QueueState::Sent);
    assert_eq!(reconciled.attempts, 1);
}

#[tokio::test]
async fn every_durable_queue_state_reopens_with_valid_lease_invariants() {
    let states = [
        ("job-state-pending", QueueState::PendingReview),
        ("job-state-approved", QueueState::Approved),
        ("job-state-queued", QueueState::Queued),
        ("job-state-sending", QueueState::Sending),
        ("job-state-sent", QueueState::Sent),
        ("job-state-failed", QueueState::Failed),
        ("job-state-unknown", QueueState::Unknown),
        ("job-state-skipped", QueueState::Skipped),
        ("job-state-cancelled", QueueState::Cancelled),
    ];

    for (job_id, expected_state) in states {
        let mut database = TestDatabase::new().await;
        create_pending_job(&database.pool, &new_job(job_id), 100_000)
            .await
            .expect("create state fixture");

        match expected_state {
            QueueState::PendingReview => {}
            QueueState::Approved => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
            }
            QueueState::Queued => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
                enqueue_approved_job(&database.pool, job_id, 100_002)
                    .await
                    .expect("enqueue fixture");
            }
            QueueState::Sending => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
                enqueue_approved_job(&database.pool, job_id, 100_002)
                    .await
                    .expect("enqueue fixture");
                claim_next(&database.pool, 100_003, 5_000)
                    .await
                    .expect("claim sending fixture")
                    .expect("fixture is queued");
            }
            QueueState::Sent => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
                enqueue_approved_job(&database.pool, job_id, 100_002)
                    .await
                    .expect("enqueue fixture");
                let lease = claim_next(&database.pool, 100_003, 5_000)
                    .await
                    .expect("claim sent fixture")
                    .expect("fixture is queued");
                mark_sent(
                    &database.pool,
                    job_id,
                    &lease.token,
                    Some("mock-receipt-state-sent"),
                    100_004,
                )
                .await
                .expect("persist mock acknowledgement");
            }
            QueueState::Failed => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
                enqueue_approved_job(&database.pool, job_id, 100_002)
                    .await
                    .expect("enqueue fixture");
                let lease = claim_next(&database.pool, 100_003, 5_000)
                    .await
                    .expect("claim failed fixture")
                    .expect("fixture is queued");
                mark_confirmed_failure(
                    &database.pool,
                    job_id,
                    &lease.token,
                    "mock provider definitively rejected the send",
                    100_004,
                )
                .await
                .expect("persist definitive mock failure");
            }
            QueueState::Unknown => {
                approve_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("approve fixture");
                enqueue_approved_job(&database.pool, job_id, 100_002)
                    .await
                    .expect("enqueue fixture");
                claim_next(&database.pool, 100_003, 1_000)
                    .await
                    .expect("claim unknown fixture")
                    .expect("fixture is queued");
                assert_eq!(expire_leases(&database.pool, 101_004).await.unwrap(), 1);
            }
            QueueState::Skipped => {
                skip_deal_jobs(&database.pool, "deal-fixture", 100_001)
                    .await
                    .expect("skip pending mock job");
            }
            QueueState::Cancelled => {
                cancel_pending_job(&database.pool, job_id, 100_001)
                    .await
                    .expect("cancel pending mock job");
            }
        }

        database.restart().await;
        let reopened = get_job(&database.pool, job_id)
            .await
            .expect("load state after reopening SQLite");
        assert_eq!(reopened.status, expected_state, "state for {job_id}");

        let lease_until_ms: Option<i64> =
            sqlx::query_scalar("SELECT lease_until_ms FROM jobs WHERE id = ?")
                .bind(job_id)
                .fetch_one(&database.pool)
                .await
                .expect("read persisted lease deadline");
        let lease_token: Option<String> =
            sqlx::query_scalar("SELECT lease_token FROM jobs WHERE id = ?")
                .bind(job_id)
                .fetch_one(&database.pool)
                .await
                .expect("read persisted lease token");
        let should_have_lease = expected_state == QueueState::Sending;
        assert_eq!(
            lease_until_ms.is_some(),
            should_have_lease,
            "deadline for {job_id}"
        );
        assert_eq!(
            lease_token.is_some(),
            should_have_lease,
            "token for {job_id}"
        );
        assert_eq!(
            reopened.lease_until.is_some(),
            should_have_lease,
            "decoded deadline for {job_id}"
        );
    }
}

#[tokio::test]
async fn simultaneous_workers_claim_and_record_each_mock_send_once() {
    let database = TestDatabase::new().await;
    let job_count = 24;
    for index in 0..job_count {
        queue_job(
            &database.pool,
            &format!("job-concurrent-{index:02}"),
            50_000,
        )
        .await;
    }

    let mut workers = Vec::new();
    for _ in 0..8 {
        let pool = database.pool.clone();
        workers.push(tokio::spawn(async move {
            let mut claimed = Vec::new();
            while let Some(lease) = claim_next(&pool, 60_000, 30_000)
                .await
                .expect("worker claim should serialize safely")
            {
                let job_id = lease.job.id.clone();
                let external_id = format!("mock-receipt-{job_id}");
                let sent = mark_sent(&pool, &job_id, &lease.token, Some(&external_id), 60_001)
                    .await
                    .expect("each mock send acknowledgement is persisted once");
                claimed.push((job_id, sent.external_sent_message_id.unwrap()));
            }
            claimed
        }));
    }

    let mut claimed = Vec::new();
    for worker in workers {
        claimed.extend(worker.await.expect("worker task should finish"));
    }
    let unique_jobs = claimed
        .iter()
        .map(|(job_id, _)| job_id)
        .collect::<HashSet<_>>();
    let unique_receipts = claimed
        .iter()
        .map(|(_, receipt)| receipt)
        .collect::<HashSet<_>>();
    assert_eq!(claimed.len(), job_count);
    assert_eq!(
        unique_jobs.len(),
        job_count,
        "a queue job was claimed more than once"
    );
    assert_eq!(
        unique_receipts.len(),
        job_count,
        "a mock send receipt was duplicated"
    );
    let sent_count: i64 = query_scalar("SELECT COUNT(*) FROM jobs WHERE status='SENT'")
        .fetch_one(&database.pool)
        .await
        .expect("count jobs with persisted mock acknowledgements");
    assert_eq!(sent_count, job_count as i64);
}

const BROADCAST_NOW: i64 = 1_900_000_000_000;
const BROADCAST_DUE: i64 = BROADCAST_NOW + 60_000;

async fn broadcast_account(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at) \
         VALUES ('broadcast-mock','MOCK','offline-broadcast','Mock broadcast','ONLINE',1,'2026-01-01T00:00:00Z')",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn broadcast_permission(
    pool: &SqlitePool,
    group_id: &str,
    role: &str,
    enabled: bool,
) -> super::BroadcastTarget {
    let target = super::BroadcastTarget {
        permission_id: format!("permission-{group_id}"),
        channel: "MOCK".to_owned(),
        account_id: "broadcast-mock".to_owned(),
        group_id: group_id.to_owned(),
    };
    sqlx::query(
        "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at,notes) \
         VALUES (?,'MOCK','broadcast-mock',?,?,?,?,'2026-01-01T00:00:00Z',?,'Offline grant')",
    )
    .bind(&target.permission_id)
    .bind(group_id)
    .bind(group_id)
    .bind(role)
    .bind(enabled)
    .bind((role == "BIDIRECTIONAL").then_some("2099-01-01T00:00:00Z"))
    .execute(pool)
    .await
    .unwrap();
    target
}

async fn create_broadcast(
    pool: &SqlitePool,
    batch: &str,
    targets: &[super::BroadcastTarget],
) -> Result<Vec<super::QueueJob>, QueueError> {
    super::create_broadcast_jobs(
        pool,
        batch,
        "Offline mock message https://example.invalid/item",
        &super::format_timestamp(BROADCAST_DUE).unwrap(),
        crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE,
        targets,
        BROADCAST_NOW,
    )
    .await
}

#[test]
fn broadcast_only_creates_confirmed_destinations_and_rejects_invalid_batches_atomically() {
    tauri::async_runtime::block_on(async {
        let mut db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let a = broadcast_permission(&db.pool, "group-a", "DESTINATION", true).await;
        let _unselected = broadcast_permission(&db.pool, "unselected", "DESTINATION", true).await;
        let b = broadcast_permission(&db.pool, "group-b", "BIDIRECTIONAL", true).await;
        let source = broadcast_permission(&db.pool, "source-only", "SOURCE", true).await;
        let disabled = broadcast_permission(&db.pool, "disabled", "DESTINATION", false).await;
        let expired = broadcast_permission(&db.pool, "expired", "BIDIRECTIONAL", true).await;
        let no_grant = broadcast_permission(&db.pool, "no-grant", "DESTINATION", true).await;
        let no_reason = broadcast_permission(&db.pool, "no-reason", "DESTINATION", true).await;
        let no_expiry = broadcast_permission(&db.pool, "no-expiry", "BIDIRECTIONAL", true).await;
        for (column, permission_id) in [
            ("authorized_at", &no_grant.permission_id),
            ("notes", &no_reason.permission_id),
            ("expires_at", &no_expiry.permission_id),
        ] {
            sqlx::query(&format!(
                "UPDATE group_permissions SET {column}=NULL WHERE id=?"
            ))
            .bind(permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        }
        sqlx::query("UPDATE group_permissions SET expires_at=? WHERE id=?")
            .bind(super::format_timestamp(BROADCAST_DUE - 1_000).unwrap())
            .bind(&expired.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();

        let targets = [a.clone(), b.clone()];
        let created = create_broadcast(&db.pool, "batch-ok", &targets)
            .await
            .unwrap();
        assert_eq!(created.len(), 2);
        assert!(created.iter().all(|job| {
            job.status == QueueState::PendingReview
                && job.deal_id.is_none()
                && job.route_id.is_none()
        }));
        let repeated = create_broadcast(&db.pool, "batch-ok", &targets)
            .await
            .unwrap();
        assert_eq!(
            created.iter().map(|job| &job.id).collect::<HashSet<_>>(),
            repeated.iter().map(|job| &job.id).collect::<HashSet<_>>(),
        );
        assert!(matches!(
            create_broadcast(&db.pool, "batch-ok", std::slice::from_ref(&a)).await,
            Err(QueueError::Conflict),
        ));
        assert!(matches!(
            create_broadcast(&db.pool, "duplicate", &[a.clone(), a.clone()]).await,
            Err(QueueError::InvalidInput),
        ));
        let wrong_permission = super::BroadcastTarget {
            permission_id: a.permission_id.clone(),
            ..b
        };
        assert!(matches!(
            create_broadcast(&db.pool, "wrong-permission", &[wrong_permission]).await,
            Err(QueueError::UnauthorizedDestination),
        ));
        for denied in [source, disabled, expired, no_grant, no_reason, no_expiry] {
            assert!(matches!(
                create_broadcast(&db.pool, "batch-invalid", &[a.clone(), denied]).await,
                Err(QueueError::UnauthorizedDestination),
            ));
        }
        db.restart().await;
        let (jobs, total) = super::list_broadcast_jobs(&db.pool, 20, 0).await.unwrap();
        assert_eq!(total, 2);
        assert_eq!(
            jobs.iter()
                .map(|job| job.destination_group_id.as_str())
                .collect::<HashSet<_>>(),
            HashSet::from(["group-a", "group-b"]),
        );
    });
}

#[derive(Default)]
struct BroadcastMockProvider(std::sync::atomic::AtomicUsize);

impl super::sender::ProviderSender for BroadcastMockProvider {
    fn send(
        &self,
        job: &super::QueueJob,
        telegram: Option<(crate::pipeline::permissions::TelegramSendPermission, i64)>,
    ) -> super::sender::ProviderOutcome {
        assert!(telegram.is_none());
        assert_eq!(job.destination_channel, "MOCK");
        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        super::sender::ProviderOutcome::Acknowledged {
            external_message_id: None,
        }
    }
}

async fn enabled_broadcast_sender(pool: &SqlitePool) -> super::sender::SenderControl {
    let control = super::sender::SenderControl::fail_closed();
    super::sender::set_pause_state(pool, &control, false)
        .await
        .unwrap();
    super::sender::set_send_gate(pool, &control, true)
        .await
        .unwrap();
    control
}

#[test]
fn broadcast_cancel_and_dispatch_lease_have_one_winner() {
    use super::{BroadcastAction, sender};
    use std::sync::{Arc, atomic::Ordering};

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let target = broadcast_permission(&db.pool, "race", "DESTINATION", true).await;
        let job = create_broadcast(&db.pool, "batch-race", &[target])
            .await
            .unwrap()
            .remove(0);
        super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
            .await
            .unwrap();
        let control = enabled_broadcast_sender(&db.pool).await;
        let provider = Arc::new(BroadcastMockProvider::default());
        assert!(matches!(
            sender::process_next(&db.pool, &control, provider.clone(), BROADCAST_DUE - 1_000)
                .await
                .unwrap(),
            sender::SendStep::NoEligibleJob,
        ));
        let (cancel, dispatch) = tokio::join!(
            super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Cancel, BROADCAST_DUE),
            sender::process_next(&db.pool, &control, provider.clone(), BROADCAST_DUE),
        );
        let final_job = get_job(&db.pool, &job.id).await.unwrap();
        if cancel.is_ok() {
            assert_eq!(final_job.status, QueueState::Cancelled);
            assert!(matches!(dispatch.unwrap(), sender::SendStep::NoEligibleJob));
            assert_eq!(provider.0.load(Ordering::Relaxed), 0);
        } else {
            assert!(matches!(cancel, Err(QueueError::InvalidTransition { .. })));
            assert_eq!(final_job.status, QueueState::Sent);
            assert!(matches!(dispatch.unwrap(), sender::SendStep::Sent { .. }));
            assert_eq!(provider.0.load(Ordering::Relaxed), 1);
        }
    });
}

#[test]
fn broadcast_rechecks_permission_on_approval_and_dispatch() {
    use super::{BroadcastAction, sender};
    use std::sync::{Arc, atomic::Ordering};

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let target = broadcast_permission(&db.pool, "revoked", "DESTINATION", true).await;
        let job = create_broadcast(&db.pool, "batch-revoke", std::slice::from_ref(&target))
            .await
            .unwrap()
            .remove(0);
        sqlx::query("UPDATE group_permissions SET notes=? WHERE id=?")
            .bind(" \n\t ")
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        assert!(matches!(
            super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
                .await,
            Err(QueueError::UnauthorizedDestination),
        ));
        sqlx::query("UPDATE group_permissions SET notes='Offline grant' WHERE id=?")
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
            .await
            .unwrap();
        sqlx::query("UPDATE group_permissions SET authorized_at=NULL WHERE id=?")
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        let control = enabled_broadcast_sender(&db.pool).await;
        let provider = Arc::new(BroadcastMockProvider::default());
        let step = sender::process_next(&db.pool, &control, provider.clone(), BROADCAST_DUE)
            .await
            .unwrap();
        assert!(matches!(step, sender::SendStep::NoEligibleJob));
        assert_eq!(provider.0.load(Ordering::Relaxed), 0);
        let saved = get_job(&db.pool, &job.id).await.unwrap();
        assert_eq!(saved.status, QueueState::Queued);
        assert_eq!(saved.attempts, 0);
        assert_eq!(
            super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Cancel, BROADCAST_DUE)
                .await
                .unwrap()
                .status,
            QueueState::Cancelled,
        );
    });
}

#[test]
fn broadcast_expiry_is_checked_after_waiting_for_the_write_lock() {
    use super::{BroadcastAction, format_timestamp, sender};
    use std::{
        cell::Cell,
        future::{Future, poll_fn},
        task::Poll,
    };

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let target = broadcast_permission(&db.pool, "lease-expiry", "BIDIRECTIONAL", true).await;
        let expiry = BROADCAST_DUE + 1_000;
        sqlx::query("UPDATE group_permissions SET expires_at=? WHERE id=?")
            .bind(format_timestamp(expiry).unwrap())
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        let job = create_broadcast(&db.pool, "lease-expiry", &[target])
            .await
            .unwrap()
            .remove(0);
        super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
            .await
            .unwrap();

        let lock = db.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let now_ms = Cell::new(BROADCAST_DUE);
        let samples = Cell::new(0);
        let clock = || {
            samples.set(samples.get() + 1);
            time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms.get()) * 1_000_000)
                .unwrap()
        };
        let claim = sender::claim_job(&db.pool, &job.id, &clock);
        tokio::pin!(claim);
        poll_fn(|context| {
            assert!(claim.as_mut().poll(context).is_pending());
            Poll::Ready(())
        })
        .await;
        assert_eq!(samples.get(), 0);
        now_ms.set(expiry);
        lock.commit().await.unwrap();

        assert!(claim.await.unwrap().is_none());
        assert!(samples.get() > 0);
        let queued = get_job(&db.pool, &job.id).await.unwrap();
        assert_eq!(queued.status, QueueState::Queued);
        assert_eq!(queued.attempts, 0);
    });
}

#[test]
fn broadcast_expiry_at_dispatch_releases_the_unsent_lease() {
    use super::{BroadcastAction, format_timestamp, sender};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let target = broadcast_permission(&db.pool, "dispatch-expiry", "BIDIRECTIONAL", true).await;
        let expiry = BROADCAST_DUE + 1_000;
        sqlx::query("UPDATE group_permissions SET expires_at=? WHERE id=?")
            .bind(format_timestamp(expiry).unwrap())
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        let job = create_broadcast(&db.pool, "dispatch-expiry", &[target])
            .await
            .unwrap()
            .remove(0);
        super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
            .await
            .unwrap();
        let control = enabled_broadcast_sender(&db.pool).await;
        let provider = Arc::new(BroadcastMockProvider::default());
        let samples = Arc::new(AtomicUsize::new(0));
        let clock = move || {
            // The iteration and both lease checks see a valid grant. The
            // blocking dispatch task starts at the exact expiry boundary.
            let now_ms = if samples.fetch_add(1, Ordering::Relaxed) < 3 {
                BROADCAST_DUE
            } else {
                expiry
            };
            time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms) * 1_000_000).unwrap()
        };
        let step = sender::process_next_with_clock(&db.pool, &control, provider.clone(), clock)
            .await
            .unwrap();
        assert!(matches!(step, sender::SendStep::NoEligibleJob));
        assert_eq!(provider.0.load(Ordering::Relaxed), 0);
        let queued = get_job(&db.pool, &job.id).await.unwrap();
        assert_eq!(queued.status, QueueState::Queued);
        assert_eq!(queued.attempts, 0);
    });
}

#[test]
fn broadcast_revocation_after_lease_prevents_provider_dispatch() {
    use super::{BroadcastAction, sender};
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    };
    use std::time::Duration;
    use tokio::sync::oneshot;

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let target =
            broadcast_permission(&db.pool, "revoked-after-lease", "DESTINATION", true).await;
        let job = create_broadcast(&db.pool, "revoke-race", std::slice::from_ref(&target))
            .await
            .unwrap()
            .remove(0);
        super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
            .await
            .unwrap();
        let control = enabled_broadcast_sender(&db.pool).await;
        let provider = Arc::new(BroadcastMockProvider::default());
        let (ready, before_dispatch) = oneshot::channel();
        let (resume, revoked) = oneshot::channel();
        let dispatch_barrier = Arc::new(Mutex::new(Some((ready, revoked))));
        let samples = Arc::new(AtomicUsize::new(0));
        let clock = move || {
            // The first three reads are the iteration and the two lease checks.
            if samples.fetch_add(1, Ordering::Relaxed) == 3 {
                let (ready, revoked) = dispatch_barrier.lock().unwrap().take().unwrap();
                ready.send(()).unwrap();
                revoked.blocking_recv().unwrap();
            }
            time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(BROADCAST_DUE) * 1_000_000)
                .unwrap()
        };
        let send = {
            let pool = db.pool.clone();
            let control = control.clone();
            let provider = provider.clone();
            tokio::spawn(async move {
                sender::process_next_with_clock(&pool, &control, provider, clock).await
            })
        };
        tokio::time::timeout(Duration::from_secs(5), before_dispatch)
            .await
            .expect("sender must reach dispatch")
            .unwrap();
        assert_eq!(
            get_job(&db.pool, &job.id).await.unwrap().status,
            QueueState::Sending
        );

        let request = serde_json::from_value(serde_json::json!({
            "account_id": target.account_id,
            "group_id": target.group_id,
            "role": "UNAUTHORIZED",
            "enabled": false
        }))
        .unwrap();
        let permission = tokio::time::timeout(
            Duration::from_secs(5),
            crate::commands::set_group_permission_inner(&db.pool, &control, request),
        )
        .await
        .expect("revocation may finish while the worker waits to dispatch")
        .unwrap();
        assert_eq!(permission["role"], "UNAUTHORIZED");
        assert_eq!(permission["enabled"], false);
        resume.send(()).unwrap();

        let step = send.await.unwrap().unwrap();
        assert_eq!(
            provider.0.load(Ordering::Relaxed),
            0,
            "provider called after revocation"
        );
        assert_eq!(step, sender::SendStep::NoEligibleJob);
        let queued = get_job(&db.pool, &job.id).await.unwrap();
        assert_eq!(queued.status, QueueState::Queued);
        assert_eq!(queued.attempts, 0);
        assert!(queued.lease_until.is_none());
    });
}

#[test]
fn telegram_broadcast_dispatch_uses_due_time_and_shared_rate_limit_without_a_route() {
    use super::{BroadcastAction, sender};
    use crate::pipeline::permissions::TelegramSendPermission;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use time::{Duration, OffsetDateTime, format_description::well_known::Rfc3339};

    #[derive(Default)]
    struct TelegramFixture(AtomicUsize);

    impl sender::ProviderSender for TelegramFixture {
        fn send(
            &self,
            job: &super::QueueJob,
            telegram: Option<(TelegramSendPermission, i64)>,
        ) -> sender::ProviderOutcome {
            assert!(job.route_id.is_none());
            assert_eq!(job.destination_channel, "TELEGRAM");
            let (grant, _) = telegram.expect("route-less Telegram dispatch still needs consent");
            assert!(grant.expires_at_ms.is_some());
            self.0.fetch_add(1, Ordering::Relaxed);
            sender::ProviderOutcome::Acknowledged {
                external_message_id: Some("42".into()),
            }
        }
    }

    tauri::async_runtime::block_on(async {
        let db = TestDatabase::new().await;
        broadcast_account(&db.pool).await;
        let mut target = broadcast_permission(&db.pool, "-101", "BIDIRECTIONAL", true).await;
        sqlx::query(
            "UPDATE accounts SET channel='TELEGRAM',secret_ref='secure-store://fixture' WHERE id=?",
        )
        .bind(&target.account_id)
        .execute(&db.pool)
        .await
        .unwrap();
        sqlx::query("UPDATE group_permissions SET channel='TELEGRAM' WHERE id=?")
            .bind(&target.permission_id)
            .execute(&db.pool)
            .await
            .unwrap();
        target.channel = "TELEGRAM".to_owned();
        // A route for the same destination is quiet at the chosen instant.
        // Its rate settings still apply to the broadcasts, which have no route.
        let due = super::parse_utc("2031-02-03T16:00:00.0006Z").unwrap();
        let due_ms = (due.unix_timestamp_nanos() / 1_000_000) as i64;
        sqlx::query(
            "UPDATE routes SET enabled=1,destination_channel='TELEGRAM',destination_group_id=?,
             quiet_hours_start='23:00',quiet_hours_end='07:00',send_pacing_seconds=10
             WHERE id='route-fixture'",
        )
        .bind(&target.group_id)
        .execute(&db.pool)
        .await
        .unwrap();
        let scheduled_at = due.format(&Rfc3339).unwrap();
        for id in ["batch-pace-a", "batch-pace-b", "batch-malformed"] {
            let job = super::create_broadcast_jobs(
                &db.pool,
                id,
                "Offline pacing test",
                &scheduled_at,
                crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE,
                std::slice::from_ref(&target),
                BROADCAST_NOW,
            )
            .await
            .unwrap()
            .remove(0);
            super::update_broadcast_job(&db.pool, &job.id, BroadcastAction::Approve, BROADCAST_NOW)
                .await
                .unwrap();
        }

        sqlx::query(
            "UPDATE jobs SET schedule_timezone='Invalid/Zone' WHERE broadcast_id='batch-malformed'",
        )
        .execute(&db.pool)
        .await
        .unwrap();

        let control = enabled_broadcast_sender(&db.pool).await;
        let provider = Arc::new(TelegramFixture::default());
        let step_at = |at: OffsetDateTime| {
            sender::process_next_with_clock(&db.pool, &control, provider.clone(), move || at)
        };
        let before_due = step_at(due - Duration::nanoseconds(1)).await.unwrap();
        assert!(matches!(before_due, sender::SendStep::NoEligibleJob));

        let first = step_at(due).await.unwrap();
        let sender::SendStep::Sent { job_id } = first else {
            panic!("first due, authorized job should send through the mock provider");
        };
        assert!(matches!(
            super::update_broadcast_job(&db.pool, &job_id, BroadcastAction::Cancel, due_ms).await,
            Err(QueueError::InvalidTransition {
                current: QueueState::Sent
            }),
        ));
        let paced = step_at(due).await.unwrap();
        assert!(matches!(paced, sender::SendStep::NoEligibleJob));
        let later = step_at(due + Duration::seconds(15)).await.unwrap();
        assert!(matches!(later, sender::SendStep::Sent { .. }));
        assert_eq!(provider.0.load(Ordering::Relaxed), 2);
        assert_eq!(
            step_at(due + Duration::seconds(30)).await.unwrap(),
            sender::SendStep::NoEligibleJob,
        );
        let malformed: (String, i64, Option<String>) = sqlx::query_as(
            "SELECT status,attempts,lease_token FROM jobs WHERE broadcast_id='batch-malformed'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(malformed, ("QUEUED".into(), 0, None));
        assert_eq!(provider.0.load(Ordering::Relaxed), 2);
    });
}
