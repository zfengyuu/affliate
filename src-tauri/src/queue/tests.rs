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
