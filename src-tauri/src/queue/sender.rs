//! Fail-closed queue sender with account/group pacing and explicit outcome handling.
//!
//! Route limits are read from the existing route configuration and applied to a composite
//! `(destination_account_id, destination_group_id)` key. The fixed ceiling and randomized
//! additive delay are safety controls; jitter can only make the wait longer.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use tauri::async_runtime::JoinHandle;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::sync::{watch, Semaphore};
use uuid::Uuid;

use super::{
    current_time_ms, decode_job, expire_leases, format_timestamp, mark_confirmed_failure,
    mark_sent, record_job_event_tx, record_job_transition_tx, QueueError, QueueJob, QueueLease,
};
use crate::sidecar::{SidecarError, SidecarHandle};

const POLL_INTERVAL: Duration = Duration::from_millis(250);
const SEND_TIMEOUT: Duration = Duration::from_secs(15);
const ZALO_DISPATCH_WINDOW_MS: i64 = 1_000;
const LEASE_TTL_MS: i64 = 60_000;
const MAX_CANDIDATES: i64 = 64;
const MIN_PACING_SECONDS: u64 = 10;
const MAX_POSTS_PER_HOUR: u32 = 20;
const MAX_ADDITIVE_JITTER_SECONDS: u64 = 5;
const SETTING_SEND_ENABLED: &str = "send_enabled";
const SETTING_IS_PAUSED: &str = "is_paused";

#[derive(Clone)]
pub struct SenderControl {
    enabled: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    pause_changes: Arc<tokio::sync::Mutex<()>>,
    slot: Arc<Semaphore>,
    scan_cursor: Arc<Mutex<Option<CandidateCursor>>>,
}

#[derive(Clone, Debug)]
struct CandidateCursor {
    created_at: String,
    id: String,
}

impl Default for SenderControl {
    fn default() -> Self {
        Self::fail_closed()
    }
}

impl SenderControl {
    /// A fresh runtime cannot send until its explicit gate is enabled.
    pub fn fail_closed() -> Self {
        Self {
            enabled: Arc::new(AtomicBool::new(false)),
            paused: Arc::new(AtomicBool::new(true)),
            pause_changes: Arc::new(tokio::sync::Mutex::new(())),
            slot: Arc::new(Semaphore::new(1)),
            scan_cursor: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn load_settings(&self, pool: &SqlitePool) -> Result<(), QueueError> {
        self.enabled.store(false, Ordering::Release);
        self.paused.store(true, Ordering::Release);
        let raw: Option<String> =
            sqlx::query_scalar("SELECT json_value FROM app_settings WHERE key=?")
                .bind(SETTING_IS_PAUSED)
                .fetch_optional(pool)
                .await?;
        let paused = raw
            .as_deref()
            .is_some_and(|value| serde_json::from_str::<bool>(value).unwrap_or(true));
        // The gate is an explicit per-run arm. A restart can never resume sending merely
        // because the previous process had enabled the persisted setting.
        store_bool_setting(pool, SETTING_SEND_ENABLED, false).await?;
        self.enabled.store(false, Ordering::Release);
        self.paused.store(paused, Ordering::Release);
        Ok(())
    }

    pub fn can_send(&self) -> bool {
        self.enabled.load(Ordering::Acquire) && !self.is_paused()
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }

    pub(crate) fn pause_latch(&self) -> Arc<AtomicBool> {
        self.paused.clone()
    }

    pub(crate) async fn lock_pause_changes(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.pause_changes.lock().await
    }

    fn pause_now(&self) {
        self.paused.store(true, Ordering::Release);
    }

    pub(crate) async fn wait_for_active_send(&self) {
        if let Ok(permit) = self.slot.clone().acquire_owned().await {
            drop(permit);
        }
    }

    async fn enter_send_slot(&self) -> Option<tokio::sync::OwnedSemaphorePermit> {
        if !self.can_send() {
            return None;
        }
        let permit = self.slot.clone().acquire_owned().await.ok()?;
        if !self.can_send() {
            drop(permit);
            return None;
        }
        Some(permit)
    }

    fn scan_cursor(&self) -> Option<CandidateCursor> {
        self.scan_cursor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn advance_scan_cursor(&self, job: &QueueJob) {
        *self
            .scan_cursor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(CandidateCursor {
            created_at: job.created_at.clone(),
            id: job.id.clone(),
        });
    }

    fn reset_scan_cursor(&self) {
        *self
            .scan_cursor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RateLimitPolicy {
    pub minimum_interval_seconds: u64,
    pub posts_per_hour: u32,
    pub additive_jitter_max_seconds: u64,
}

impl RateLimitPolicy {
    fn from_route(pacing_seconds: i64, posts_per_hour: i64) -> Option<Self> {
        let configured_interval = u64::try_from(pacing_seconds).ok()?;
        let configured_cap = u32::try_from(posts_per_hour).ok()?;
        if configured_interval == 0 || configured_cap == 0 {
            return None;
        }
        Some(Self {
            minimum_interval_seconds: configured_interval.max(MIN_PACING_SECONDS),
            posts_per_hour: configured_cap.min(MAX_POSTS_PER_HOUR),
            additive_jitter_max_seconds: MAX_ADDITIVE_JITTER_SECONDS,
        })
    }

    /// Returns a delay that is never shorter than the configured conservative interval.
    pub fn delay_seconds(self, jitter_seconds: u64) -> u64 {
        self.minimum_interval_seconds
            .saturating_add(jitter_seconds.min(self.additive_jitter_max_seconds))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProviderOutcome {
    Acknowledged {
        external_message_id: Option<String>,
    },
    /// The provider explicitly confirmed that it did not deliver the message (HTTP 429).
    RateLimitedNotDelivered,
    /// The sidecar rejected the dispatch authorization before calling the SDK.
    NotDispatched,
    /// The account returned a warning, with no reliable delivery disposition.
    AccountWarning,
    /// Timeout, reconnect, or any response that cannot prove delivery or non-delivery.
    Ambiguous,
}

pub struct ZaloDispatchAuthorization {
    expected_user_id: String,
    not_after_ms: i64,
}

pub trait ProviderSender: Send + Sync + 'static {
    fn send(
        &self,
        job: &QueueJob,
        zalo_authorization: Option<&ZaloDispatchAuthorization>,
    ) -> ProviderOutcome;
    fn pause_connectors(&self) -> Result<(), SidecarError> {
        Ok(())
    }
}

#[derive(Clone)]
pub struct SidecarProviderSender {
    sidecar: SidecarHandle,
}

impl SidecarProviderSender {
    pub fn new(sidecar: SidecarHandle) -> Self {
        Self { sidecar }
    }
}

impl ProviderSender for SidecarProviderSender {
    fn pause_connectors(&self) -> Result<(), SidecarError> {
        self.sidecar.set_zalo_paused(true)
    }

    fn send(
        &self,
        job: &QueueJob,
        zalo_authorization: Option<&ZaloDispatchAuthorization>,
    ) -> ProviderOutcome {
        let mut payload = json!({
            "group_id": job.destination_group_id,
            "thread_id": job.destination_group_id,
            "text": job.payload_text,
            "idempotency_key": job.id,
        });
        if job.destination_channel == "ZALO_PERSONAL" {
            let Some(authorization) = zalo_authorization else {
                return ProviderOutcome::NotDispatched;
            };
            if current_time_ms() >= authorization.not_after_ms {
                return ProviderOutcome::NotDispatched;
            }
            payload["zalo_authorization"] = json!({
                "expected_user_id": authorization.expected_user_id,
                "not_after_ms": authorization.not_after_ms,
            });
        }
        let response = self.sidecar.request(
            "SEND_MESSAGE",
            Some(&job.destination_account_id),
            Some(&job.destination_channel),
            payload,
            Some(SEND_TIMEOUT),
        );
        match response {
            Ok(response) if response.ok => {
                let Some(result) = response.result else {
                    return ProviderOutcome::Ambiguous;
                };
                if result.get("ok").and_then(Value::as_bool) == Some(false) {
                    let code = result
                        .get("error")
                        .and_then(|error| error.get("code"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    return match code {
                        "ZALO_SEND_NOT_AUTHORIZED" => ProviderOutcome::NotDispatched,
                        "ACCOUNT_WARNING" | "ACCOUNT_RESTRICTED" | "AUTH_EXPIRED" => {
                            ProviderOutcome::AccountWarning
                        }
                        // Provider adapters may have accepted the send before the ACK failed.
                        // Never automatically retry an outcome the provider cannot prove.
                        _ => ProviderOutcome::Ambiguous,
                    };
                }
                let data = result.get("data").unwrap_or(&result);
                let external_message_id = data
                    .get("message_id")
                    .or_else(|| data.get("messageId"))
                    .or_else(|| data.get("external_message_id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                match external_message_id {
                    Some(external_message_id) => ProviderOutcome::Acknowledged {
                        external_message_id: Some(external_message_id),
                    },
                    None => ProviderOutcome::Ambiguous,
                }
            }
            Ok(response) => {
                let code = response.error.map(|error| error.code).unwrap_or_default();
                match code.as_str() {
                    "PROVIDER_429_NOT_SENT" => ProviderOutcome::RateLimitedNotDelivered,
                    "ACCOUNT_WARNING" | "ACCOUNT_RESTRICTED" | "AUTH_EXPIRED" => {
                        ProviderOutcome::AccountWarning
                    }
                    _ => ProviderOutcome::Ambiguous,
                }
            }
            Err(SidecarError::Timeout | SidecarError::Unavailable | SidecarError::Io(_)) => {
                ProviderOutcome::Ambiguous
            }
            Err(
                SidecarError::Backpressure
                | SidecarError::Stopped
                | SidecarError::Protocol(_)
                | SidecarError::Response(_),
            ) => {
                // The transport cannot prove that the provider did not receive a frame.
                ProviderOutcome::Ambiguous
            }
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SendStep {
    GateClosed,
    NoEligibleJob,
    Sent { job_id: String },
    Failed { job_id: String },
    Unknown { job_id: String },
}

#[derive(Clone)]
pub struct SenderWorker {
    stop: watch::Sender<bool>,
    task: Arc<tokio::sync::Mutex<Option<JoinHandle<()>>>>,
}

impl SenderWorker {
    pub fn start(
        pool: SqlitePool,
        provider: Arc<dyn ProviderSender>,
        control: SenderControl,
    ) -> Self {
        let (stop, mut stop_rx) = watch::channel(false);
        let task = tauri::async_runtime::spawn(async move {
            loop {
                if *stop_rx.borrow() {
                    break;
                }
                tokio::select! {
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() { break; }
                    }
                    _ = tokio::time::sleep(POLL_INTERVAL) => {}
                }
                if *stop_rx.borrow() {
                    break;
                }
                match process_next(&pool, &control, provider.clone(), current_time_ms()).await {
                    Err(QueueError::ConnectorPauseUnconfirmed) => {
                        log::warn!("Zalo connector shutdown could not be confirmed; sending remains paused");
                    }
                    Err(_) => {
                        // Do not log provider payloads, credentials, or free-form account errors.
                        log::warn!("queue sender iteration failed; queue remains durable");
                    }
                    Ok(_) => {}
                }
            }
        });
        Self {
            stop,
            task: Arc::new(tokio::sync::Mutex::new(Some(task))),
        }
    }

    pub async fn stop(&self) -> Result<(), String> {
        let _ = self.stop.send(true);
        let task = self.task.lock().await.take();
        if let Some(task) = task {
            task.await
                .map_err(|_| "sender worker task failed to stop".to_owned())?;
        }
        Ok(())
    }
}

pub async fn set_send_gate(
    pool: &SqlitePool,
    control: &SenderControl,
    enabled: bool,
) -> Result<(), QueueError> {
    if !enabled {
        control.enabled.store(false, Ordering::Release);
        control.wait_for_active_send().await;
    }
    store_bool_setting(pool, SETTING_SEND_ENABLED, enabled).await?;
    if enabled {
        control.enabled.store(true, Ordering::Release);
    }
    Ok(())
}

pub async fn set_pause_state(
    pool: &SqlitePool,
    control: &SenderControl,
    paused: bool,
) -> Result<(), QueueError> {
    if paused {
        control.pause_now();
    }
    let write_result = store_pause_state(pool, paused).await;
    if paused {
        control.wait_for_active_send().await;
    }
    write_result?;
    if !paused {
        control.paused.store(false, Ordering::Release);
    }
    Ok(())
}

pub async fn cancel_all_queued(
    pool: &SqlitePool,
    control: &SenderControl,
) -> Result<u64, QueueError> {
    set_pause_state(pool, control, true).await?;
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    let before = sqlx::query("SELECT id,status FROM jobs WHERE status IN ('PENDING_REVIEW','APPROVED','QUEUED') ORDER BY id")
        .fetch_all(&mut *transaction)
        .await?;
    let result = sqlx::query(
        "UPDATE jobs SET status='CANCELLED', lease_until=NULL, lease_until_ms=NULL, lease_token=NULL, updated_at=? \
         WHERE status IN ('PENDING_REVIEW','APPROVED','QUEUED')",
    )
    .bind(&now)
    .execute(&mut *transaction)
    .await?;
    for row in before {
        let job_id: String = row.try_get("id")?;
        let from: String = row.try_get("status")?;
        record_job_transition_tx(
            &mut transaction,
            &job_id,
            &from,
            "CANCELLED",
            &now,
            "cancel_all_requested",
            "operator",
        )
        .await?;
    }
    transaction.commit().await?;
    Ok(result.rows_affected())
}

/// Sends at most one eligible job. The semaphore is held from preflight through durable outcome
/// persistence so a successful pause waits for the active provider result to be recorded.
pub async fn process_next(
    pool: &SqlitePool,
    control: &SenderControl,
    provider: Arc<dyn ProviderSender>,
    now_ms: i64,
) -> Result<SendStep, QueueError> {
    let Some(_slot) = control.enter_send_slot().await else {
        return Ok(SendStep::GateClosed);
    };
    expire_leases(pool, now_ms).await?;
    if !control.can_send() {
        return Ok(SendStep::GateClosed);
    }

    let mut rows = fetch_candidate_page(pool, control.scan_cursor(), now_ms).await?;
    if rows.is_empty() && control.scan_cursor().is_some() {
        // Wrap once the current ordered pass reaches the end. This keeps each poll bounded while
        // allowing candidates skipped for offline accounts, disabled routes, or pacing to be
        // revisited after later queued work has had a chance to run.
        control.reset_scan_cursor();
        rows = fetch_candidate_page(pool, None, now_ms).await?;
    }
    for row in rows {
        let candidate = decode_job(row)?;
        control.advance_scan_cursor(&candidate);
        if !account_is_online(pool, &candidate).await? {
            continue;
        }
        let Some(policy) = route_policy(pool, &candidate).await? else {
            continue;
        };
        if !within_rate_limit(pool, &candidate, policy, now_ms).await? {
            continue;
        }
        let Some(lease) = claim_job(pool, &candidate.id, now_ms).await? else {
            continue;
        };
        if !control.can_send() {
            release_unsent_lease(pool, &lease, now_ms).await?;
            return Ok(SendStep::GateClosed);
        }

        let job_id = lease.job.id.clone();
        let provider_outcome =
            match dispatch_leased_job(pool, control, provider.clone(), &lease.job).await {
                Ok(DispatchOutcome::Provider(outcome)) => outcome,
                Ok(DispatchOutcome::Paused) => {
                    release_unsent_lease(pool, &lease, now_ms).await?;
                    return Ok(SendStep::GateClosed);
                }
                Ok(DispatchOutcome::PermissionDenied) => {
                    mark_confirmed_failure(
                        pool,
                        &lease.job.id,
                        &lease.token,
                        "DESTINATION_PERMISSION_REVOKED",
                        now_ms,
                    )
                    .await?;
                    return Ok(SendStep::Failed { job_id });
                }
                Err(error) => {
                    // A lookup failure occurred before the provider was called.
                    release_unsent_lease(pool, &lease, now_ms).await?;
                    return Err(error.into());
                }
            };

        match provider_outcome {
            ProviderOutcome::Acknowledged {
                external_message_id,
            } => {
                mark_sent(
                    pool,
                    &lease.job.id,
                    &lease.token,
                    external_message_id.as_deref(),
                    now_ms,
                )
                .await?;
                return Ok(SendStep::Sent { job_id });
            }
            ProviderOutcome::NotDispatched => {
                mark_confirmed_failure(
                    pool,
                    &lease.job.id,
                    &lease.token,
                    "ZALO_SEND_NOT_AUTHORIZED",
                    now_ms,
                )
                .await?;
                return Ok(SendStep::Failed { job_id });
            }
            ProviderOutcome::RateLimitedNotDelivered => {
                control.pause_now();
                let recorded = mark_confirmed_failure(
                    pool,
                    &lease.job.id,
                    &lease.token,
                    "PROVIDER_429_NOT_DELIVERED",
                    now_ms,
                )
                .await;
                pause_on_warning(pool, &lease, provider.clone(), "PROVIDER_429").await?;
                recorded?;
                return Ok(SendStep::Failed { job_id });
            }
            ProviderOutcome::AccountWarning => {
                control.pause_now();
                let recorded =
                    mark_unknown(pool, &lease, "ACCOUNT_WARNING_OUTCOME_UNKNOWN", now_ms).await;
                pause_on_warning(pool, &lease, provider.clone(), "ACCOUNT_WARNING").await?;
                recorded?;
                return Ok(SendStep::Unknown { job_id });
            }
            ProviderOutcome::Ambiguous => {
                control.pause_now();
                let recorded = mark_unknown(pool, &lease, "SEND_OUTCOME_UNKNOWN", now_ms).await;
                pause_on_warning(pool, &lease, provider.clone(), "SEND_OUTCOME_UNKNOWN").await?;
                recorded?;
                return Ok(SendStep::Unknown { job_id });
            }
        }
    }
    Ok(SendStep::NoEligibleJob)
}

enum DispatchOutcome {
    Provider(ProviderOutcome),
    Paused,
    PermissionDenied,
}

async fn dispatch_leased_job(
    pool: &SqlitePool,
    control: &SenderControl,
    provider: Arc<dyn ProviderSender>,
    job: &QueueJob,
) -> Result<DispatchOutcome, sqlx::Error> {
    let control = control.clone();
    let job = job.clone();
    if job.destination_channel == "ZALO_PERSONAL" {
        // Keep ownership of admission and its write lock even if the caller is cancelled.
        return tokio::spawn(dispatch_zalo_job(pool.clone(), control, provider, job))
            .await
            .unwrap_or(Ok(DispatchOutcome::Provider(ProviderOutcome::Ambiguous)));
    }
    Ok(tokio::task::spawn_blocking(move || {
        if !control.can_send() {
            return DispatchOutcome::Paused;
        }
        DispatchOutcome::Provider(provider.send(&job, None))
    })
    .await
    .unwrap_or(DispatchOutcome::Provider(ProviderOutcome::Ambiguous)))
}

async fn dispatch_zalo_job(
    pool: SqlitePool,
    control: SenderControl,
    provider: Arc<dyn ProviderSender>,
    job: QueueJob,
) -> Result<DispatchOutcome, sqlx::Error> {
    if !control.can_send() {
        return Ok(DispatchOutcome::Paused);
    }
    // Serialize the final grant check and provider admission with SQLite writes,
    // including revocation from a different connection or process.
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    let Some(authorization) = read_zalo_destination_authorization(&mut transaction, &job).await?
    else {
        return Ok(DispatchOutcome::PermissionDenied);
    };
    let not_after_ms = authorization.not_after_ms;
    let mut dispatch = tokio::task::spawn_blocking(move || {
        if !control.can_send() {
            return DispatchOutcome::Paused;
        }
        if current_time_ms() >= authorization.not_after_ms {
            return DispatchOutcome::Provider(ProviderOutcome::NotDispatched);
        }
        DispatchOutcome::Provider(provider.send(&job, Some(&authorization)))
    });

    let expired = wait_for_zalo_admission_expiry(not_after_ms);
    tokio::pin!(expired);
    let outcome = tokio::select! {
        result = &mut dispatch => {
            let outcome = result.unwrap_or(DispatchOutcome::Provider(ProviderOutcome::Ambiguous));
            if matches!(outcome, DispatchOutcome::Provider(ProviderOutcome::Ambiguous)) {
                // A lost reply may leave a frame queued in the child.
                expired.await;
            }
            outcome
        }
        () = &mut expired => {
            // Late frames can no longer start an SDK call. Release the writer before
            // waiting for the result of any send admitted inside the window.
            drop(transaction);
            return Ok(dispatch.await.unwrap_or(DispatchOutcome::Provider(ProviderOutcome::Ambiguous)));
        }
    };
    drop(transaction);
    Ok(outcome)
}

async fn wait_for_zalo_admission_expiry(not_after_ms: i64) {
    loop {
        let remaining_ms = not_after_ms.saturating_sub(current_time_ms());
        if remaining_ms <= 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(remaining_ms as u64)).await;
    }
}

async fn read_zalo_destination_authorization(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    job: &QueueJob,
) -> Result<Option<ZaloDispatchAuthorization>, sqlx::Error> {
    let grant: Option<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT a.external_account_id, gp.role, gp.authorized_at, gp.expires_at
         FROM accounts AS a
         JOIN group_permissions AS gp ON gp.account_id = a.id AND gp.channel = a.channel
         JOIN routes AS route ON route.id = ? AND route.enabled = 1
           AND route.destination_channel = a.channel AND route.destination_group_id = gp.group_id
         WHERE a.id = ? AND a.channel = 'ZALO_PERSONAL' AND a.status = 'ONLINE'
           AND a.is_test_account = 1 AND length(a.external_account_id) BETWEEN 1 AND 64
           AND a.external_account_id NOT GLOB '*[^0-9]*'
           AND gp.group_id = ? AND gp.role IN ('DESTINATION', 'BIDIRECTIONAL') AND gp.enabled = 1
           AND gp.authorized_at IS NOT NULL AND length(trim(gp.notes)) > 0",
    )
    .bind(&job.route_id)
    .bind(&job.destination_account_id)
    .bind(&job.destination_group_id)
    .fetch_optional(&mut **transaction)
    .await?;
    let Some((expected_user_id, role, granted_at, expires_at)) = grant else {
        return Ok(None);
    };
    let Ok(granted_at) = OffsetDateTime::parse(&granted_at, &Rfc3339) else {
        return Ok(None);
    };
    let approvals: Vec<String> = sqlx::query_scalar(
        "SELECT created_at FROM activity_events WHERE job_id = ?
           AND event_type = 'JOB_STATUS_TRANSITION' AND cause = 'review_approved'",
    )
    .bind(&job.id)
    .fetch_all(&mut **transaction)
    .await?;
    let approved_at = approvals
        .iter()
        .filter_map(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
        .max();
    let now = OffsetDateTime::now_utc();
    if granted_at > now || approved_at.is_none_or(|at| granted_at > at) {
        return Ok(None);
    }

    let mut not_after_ms = current_time_ms().saturating_add(ZALO_DISPATCH_WINDOW_MS);
    if let Some(expires_at) = expires_at {
        let Ok(expires_at) = OffsetDateTime::parse(&expires_at, &Rfc3339) else {
            return Ok(None);
        };
        if expires_at <= now {
            return Ok(None);
        }
        let expires_ms = expires_at.unix_timestamp_nanos().div_euclid(1_000_000);
        if let Ok(expires_ms) = i64::try_from(expires_ms) {
            not_after_ms = not_after_ms.min(expires_ms);
        }
    } else if role == "BIDIRECTIONAL" {
        return Ok(None);
    }
    Ok(Some(ZaloDispatchAuthorization {
        expected_user_id,
        not_after_ms,
    }))
}

async fn pause_on_warning(
    pool: &SqlitePool,
    lease: &QueueLease,
    provider: Arc<dyn ProviderSender>,
    reason: &str,
) -> Result<(), QueueError> {
    let (persisted, notified) = tokio::join!(
        persist_account_warning(pool, lease, reason),
        tokio::task::spawn_blocking(move || provider.pause_connectors()),
    );
    if matches!(notified, Ok(Ok(()))) {
        return persisted;
    }
    if record_unconfirmed_connector_pause(pool, &lease.job.id)
        .await
        .is_err()
    {
        log::warn!("could not record unconfirmed Zalo connector shutdown in activity history");
    }
    Err(QueueError::ConnectorPauseUnconfirmed)
}

async fn record_unconfirmed_connector_pause(
    pool: &SqlitePool,
    job_id: &str,
) -> Result<(), QueueError> {
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    record_job_event_tx(
        &mut transaction,
        job_id,
        "ACCOUNT_WARNING",
        "Zalo shutdown could not be confirmed. Sending remains paused.",
        "connector_pause_unconfirmed",
        "send",
        "WARN",
        &now,
    )
    .await?;
    transaction.commit().await?;
    Ok(())
}

async fn fetch_candidate_page(
    pool: &SqlitePool,
    cursor: Option<CandidateCursor>,
    now_ms: i64,
) -> Result<Vec<sqlx::sqlite::SqliteRow>, QueueError> {
    let now = format_timestamp(now_ms)?;
    let rows = if let Some(cursor) = cursor {
        sqlx::query(
            "SELECT * FROM jobs WHERE status='QUEUED' \
             AND (scheduled_at IS NULL OR scheduled_at <= ?) \
             AND (created_at > ? OR (created_at = ? AND id > ?)) \
             ORDER BY created_at,id LIMIT ?",
        )
        .bind(&now)
        .bind(&cursor.created_at)
        .bind(&cursor.created_at)
        .bind(&cursor.id)
        .bind(MAX_CANDIDATES)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query(
            "SELECT * FROM jobs WHERE status='QUEUED' \
             AND (scheduled_at IS NULL OR scheduled_at <= ?) ORDER BY created_at,id LIMIT ?",
        )
        .bind(&now)
        .bind(MAX_CANDIDATES)
        .fetch_all(pool)
        .await?
    };
    Ok(rows)
}

async fn route_policy(
    pool: &SqlitePool,
    job: &QueueJob,
) -> Result<Option<RateLimitPolicy>, QueueError> {
    let route_exists: Option<String> = sqlx::query_scalar(
        "SELECT id FROM routes WHERE id=? AND enabled=1 AND destination_channel=? AND destination_group_id=?",
    )
    .bind(&job.route_id)
    .bind(&job.destination_channel)
    .bind(&job.destination_group_id)
    .fetch_optional(pool)
    .await?;
    if route_exists.is_none() {
        return Ok(None);
    }
    let row = sqlx::query(
        "SELECT MAX(send_pacing_seconds) AS send_pacing_seconds, \
         MIN(max_posts_per_hour) AS max_posts_per_hour FROM routes \
         WHERE enabled=1 AND destination_channel=? AND destination_group_id=?",
    )
    .bind(&job.destination_channel)
    .bind(&job.destination_group_id)
    .fetch_one(pool)
    .await?;
    Ok(Some(
        RateLimitPolicy::from_route(
            row.try_get("send_pacing_seconds")?,
            row.try_get("max_posts_per_hour")?,
        )
        .ok_or(QueueError::InvalidInput)?,
    ))
}

async fn account_is_online(pool: &SqlitePool, job: &QueueJob) -> Result<bool, QueueError> {
    let status =
        sqlx::query_scalar::<_, String>("SELECT status FROM accounts WHERE id=? AND channel=?")
            .bind(&job.destination_account_id)
            .bind(&job.destination_channel)
            .fetch_optional(pool)
            .await?;
    Ok(status.as_deref() == Some("ONLINE"))
}

async fn within_rate_limit(
    pool: &SqlitePool,
    job: &QueueJob,
    policy: RateLimitPolicy,
    now_ms: i64,
) -> Result<bool, QueueError> {
    let cutoff = format_timestamp(now_ms.saturating_sub(60 * 60 * 1_000))?;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM jobs WHERE destination_account_id=? AND destination_group_id=? \
         AND status='SENT' AND sent_at>=?",
    )
    .bind(&job.destination_account_id)
    .bind(&job.destination_group_id)
    .bind(cutoff)
    .fetch_one(pool)
    .await?;
    if count >= i64::from(policy.posts_per_hour) {
        return Ok(false);
    }
    let latest: Option<String> = sqlx::query_scalar(
        "SELECT MAX(sent_at) FROM jobs WHERE destination_account_id=? AND destination_group_id=? \
         AND status='SENT' AND sent_at IS NOT NULL",
    )
    .bind(&job.destination_account_id)
    .bind(&job.destination_group_id)
    .fetch_one(pool)
    .await?;
    let Some(latest) = latest else {
        return Ok(true);
    };
    let latest = OffsetDateTime::parse(&latest, &Rfc3339)
        .map_err(|_| QueueError::InvalidStoredState)?
        .unix_timestamp_nanos()
        / 1_000_000;
    let jitter = additive_jitter_seconds(&job.id, policy.additive_jitter_max_seconds);
    let delay_ms = i128::from(policy.delay_seconds(jitter)) * 1_000;
    Ok(i128::from(now_ms) >= latest.saturating_add(delay_ms))
}

fn additive_jitter_seconds(job_id: &str, maximum: u64) -> u64 {
    if maximum == 0 {
        return 0;
    }
    // Job IDs are random UUIDs in production. A stable hash keeps retries of the same job from
    // drawing a fresh gap on every poll while retaining deterministic tests.
    let hash = job_id.bytes().fold(2_166_136_261_u64, |hash, byte| {
        hash.wrapping_mul(16_777_619) ^ u64::from(byte)
    });
    hash % maximum.saturating_add(1)
}

async fn claim_job(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<Option<QueueLease>, QueueError> {
    let lease_until_ms = now_ms
        .checked_add(LEASE_TTL_MS)
        .ok_or(QueueError::InvalidInput)?;
    let now = format_timestamp(now_ms)?;
    let lease_until = format_timestamp(lease_until_ms)?;
    let token = Uuid::new_v4().to_string();
    let mut transaction = pool.begin().await?;
    let row = sqlx::query(
        "UPDATE jobs SET status='SENDING',lease_until=?,lease_until_ms=?,lease_token=?, \
         attempts=attempts+1,updated_at=? WHERE id=? AND status='QUEUED' \
           AND (scheduled_at IS NULL OR scheduled_at <= ?) RETURNING *",
    )
    .bind(lease_until)
    .bind(lease_until_ms)
    .bind(&token)
    .bind(&now)
    .bind(id)
    .bind(&now)
    .fetch_optional(&mut *transaction)
    .await?;
    if let Some(row) = row.as_ref() {
        let job_id: String = row.try_get("id")?;
        record_job_transition_tx(
            &mut transaction,
            &job_id,
            "QUEUED",
            "SENDING",
            &now,
            "send_lease_claimed",
            "lease",
        )
        .await?;
    }
    transaction.commit().await?;
    row.map(|row| {
        Ok(QueueLease {
            job: decode_job(row)?,
            token,
        })
    })
    .transpose()
}

async fn release_unsent_lease(
    pool: &SqlitePool,
    lease: &QueueLease,
    now_ms: i64,
) -> Result<(), QueueError> {
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    sqlx::query(
        "UPDATE jobs SET status='QUEUED',lease_until=NULL,lease_until_ms=NULL,lease_token=NULL, \
         attempts=CASE WHEN attempts>0 THEN attempts-1 ELSE 0 END,updated_at=? \
         WHERE id=? AND status='SENDING' AND lease_token=?",
    )
    .bind(&now)
    .bind(&lease.job.id)
    .bind(&lease.token)
    .execute(&mut *transaction)
    .await?;
    let status: Option<String> = sqlx::query_scalar("SELECT status FROM jobs WHERE id=?")
        .bind(&lease.job.id)
        .fetch_optional(&mut *transaction)
        .await?;
    if status.as_deref() == Some("QUEUED") {
        record_job_transition_tx(
            &mut transaction,
            &lease.job.id,
            "SENDING",
            "QUEUED",
            &now,
            "send_not_started",
            "recovery",
        )
        .await?;
    }
    transaction.commit().await?;
    Ok(())
}

async fn mark_unknown(
    pool: &SqlitePool,
    lease: &QueueLease,
    reason: &str,
    now_ms: i64,
) -> Result<(), QueueError> {
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE jobs SET status='UNKNOWN',lease_until=NULL,lease_until_ms=NULL,lease_token=NULL, \
         last_error=?,updated_at=? WHERE id=? AND status='SENDING' AND lease_token=?",
    )
    .bind(reason)
    .bind(now.clone())
    .bind(&lease.job.id)
    .bind(&lease.token)
    .execute(&mut *transaction)
    .await?;
    if result.rows_affected() == 0 {
        return Err(QueueError::StaleLease);
    }
    let _ = reason;
    record_job_transition_tx(
        &mut transaction,
        &lease.job.id,
        "SENDING",
        "UNKNOWN",
        &now,
        "send_outcome_unknown",
        "recovery",
    )
    .await?;
    transaction.commit().await?;
    Ok(())
}

async fn persist_account_warning(
    pool: &SqlitePool,
    lease: &QueueLease,
    reason: &str,
) -> Result<(), QueueError> {
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    sqlx::query("UPDATE accounts SET status='DEGRADED',last_error=?,last_heartbeat=? WHERE id=?")
        .bind(reason)
        .bind(&now)
        .bind(&lease.job.destination_account_id)
        .execute(&mut *transaction)
        .await?;
    write_pause_state_tx(&mut transaction, true, &now).await?;
    record_job_event_tx(
        &mut transaction,
        &lease.job.id,
        "ACCOUNT_WARNING",
        "Sending paused after provider warning",
        "account_warning",
        "send",
        "WARN",
        &now,
    )
    .await?;
    transaction.commit().await?;
    Ok(())
}

#[cfg(test)]
async fn read_bool_setting(
    pool: &SqlitePool,
    key: &str,
    default: bool,
) -> Result<bool, sqlx::Error> {
    let raw = sqlx::query_scalar::<_, String>("SELECT json_value FROM app_settings WHERE key=?")
        .bind(key)
        .fetch_optional(pool)
        .await?;
    Ok(raw
        .as_deref()
        .and_then(|value| serde_json::from_str::<bool>(value).ok())
        .unwrap_or(default))
}

async fn store_pause_state(pool: &SqlitePool, paused: bool) -> Result<(), QueueError> {
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    write_pause_state_tx(&mut transaction, paused, &now).await?;
    transaction.commit().await?;
    Ok(())
}

async fn write_pause_state_tx(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    paused: bool,
    now: &str,
) -> Result<(), QueueError> {
    write_bool_setting_tx(transaction, SETTING_IS_PAUSED, paused, now).await?;
    if paused {
        sqlx::query(
            "UPDATE accounts SET status = 'DISCONNECTED' WHERE channel = 'ZALO_PERSONAL'
             AND status IN ('ONLINE', 'CONNECTING', 'QR_REQUIRED')",
        )
        .execute(&mut **transaction)
        .await?;
    }
    Ok(())
}

async fn store_bool_setting(pool: &SqlitePool, key: &str, value: bool) -> Result<(), QueueError> {
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    write_bool_setting_tx(&mut transaction, key, value, &now).await?;
    transaction.commit().await?;
    Ok(())
}

async fn write_bool_setting_tx(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    key: &str,
    value: bool,
    now: &str,
) -> Result<(), QueueError> {
    sqlx::query(
        "INSERT INTO app_settings(key,json_value,updated_at) VALUES(?,?,?) \
         ON CONFLICT(key) DO UPDATE SET json_value=excluded.json_value,updated_at=excluded.updated_at",
    )
    .bind(key)
    .bind(serde_json::to_string(&value).map_err(|_| QueueError::InvalidInput)?)
    .bind(now)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        fs,
        path::PathBuf,
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc, Mutex,
        },
        time::Duration,
    };

    use sqlx::{query_scalar, SqlitePool};
    use uuid::Uuid;

    use crate::queue::{
        approve_pending_job, create_pending_job, enqueue_approved_job, get_job, NewQueueJob,
        QueueState,
    };

    use super::{
        additive_jitter_seconds, cancel_all_queued, process_next, set_pause_state, set_send_gate,
        within_rate_limit, ProviderOutcome, ProviderSender, RateLimitPolicy, SendStep,
        SenderControl,
    };

    const NOW_MS: i64 = 1_800_000_000_000;

    struct TestDatabase {
        path: PathBuf,
        pool: SqlitePool,
    }

    impl TestDatabase {
        async fn new() -> Self {
            let parent = std::env::temp_dir().join("bonbon-p05-t07-tests");
            fs::create_dir_all(&parent).expect("create isolated sender test directory");
            let path = parent.join(Uuid::new_v4().to_string());
            fs::create_dir(&path).expect("create isolated sender test database");
            let pool = crate::db::open_database_at(&path)
                .await
                .expect("open fully migrated mock database");
            seed_deal(&pool).await;
            Self { path, pool }
        }
    }

    impl Drop for TestDatabase {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    async fn seed_deal(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,created_at,updated_at) \
             VALUES('deal-sender','https://fixture.invalid/item','https://fixture.invalid/item', \
             'shop-fixture','item-fixture','2027-01-01T00:00:00Z','2027-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .expect("insert mock deal for sender jobs");
    }

    async fn seed_destination(
        pool: &SqlitePool,
        account_id: &str,
        group_id: &str,
        route_id: &str,
        cap: i64,
    ) {
        let external_id = format!("external-{account_id}");
        sqlx::query(
            "INSERT OR IGNORE INTO accounts(id,channel,external_account_id,display_name,status, \
             is_test_account,created_at) VALUES(?,'MOCK',?,'Mock sender','ONLINE',1,'2027-01-01T00:00:00Z')",
        )
        .bind(account_id)
        .bind(external_id)
        .execute(pool)
        .await
        .expect("insert online mock account");
        sqlx::query(
            "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel, \
             destination_group_id,mode,enabled,requires_approval,send_pacing_seconds,max_posts_per_hour, \
             created_at,updated_at) VALUES(?, 'Mock sender route','MOCK','source','MOCK',?, \
             'CROSS_GROUP_REPUBLISH',1,1,10,?,'2027-01-01T00:00:00Z','2027-01-01T00:00:00Z')",
        )
        .bind(route_id)
        .bind(group_id)
        .bind(cap)
        .execute(pool)
        .await
        .expect("insert enabled route with explicit limits");
    }

    async fn seed_job(
        pool: &SqlitePool,
        id: &str,
        account_id: &str,
        group_id: &str,
        route_id: &str,
        now_ms: i64,
    ) {
        let input = NewQueueJob {
            id: id.to_owned(),
            deal_id: "deal-sender".to_owned(),
            route_id: route_id.to_owned(),
            destination_channel: "MOCK".to_owned(),
            destination_account_id: account_id.to_owned(),
            destination_group_id: group_id.to_owned(),
            payload_text: format!("fixture message for {id}"),
        };
        create_pending_job(pool, &input, now_ms)
            .await
            .expect("create pending fixture job");
        approve_pending_job(pool, id, now_ms + 1)
            .await
            .expect("approve fixture job");
        enqueue_approved_job(pool, id, now_ms + 2)
            .await
            .expect("queue fixture job");
    }

    async fn seed_sent(
        pool: &SqlitePool,
        id: &str,
        account_id: &str,
        group_id: &str,
        route_id: &str,
        sent_at_ms: i64,
    ) {
        seed_job(pool, id, account_id, group_id, route_id, sent_at_ms - 5).await;
        let sent_at = super::format_timestamp(sent_at_ms).expect("format fixture sent time");
        sqlx::query("UPDATE jobs SET status='SENT',sent_at=? WHERE id=?")
            .bind(sent_at)
            .bind(id)
            .execute(pool)
            .await
            .expect("mark fixture job sent for rate history");
    }

    #[derive(Clone)]
    struct FakeSender {
        outcomes: Arc<Mutex<VecDeque<ProviderOutcome>>>,
        calls: Arc<AtomicUsize>,
        delay: Duration,
    }

    impl FakeSender {
        fn new(outcomes: impl IntoIterator<Item = ProviderOutcome>, delay: Duration) -> Self {
            Self {
                outcomes: Arc::new(Mutex::new(outcomes.into_iter().collect())),
                calls: Arc::new(AtomicUsize::new(0)),
                delay,
            }
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::Acquire)
        }
    }

    impl ProviderSender for FakeSender {
        fn send(
            &self,
            _job: &super::QueueJob,
            _authorization: Option<&super::ZaloDispatchAuthorization>,
        ) -> ProviderOutcome {
            self.calls.fetch_add(1, Ordering::AcqRel);
            std::thread::sleep(self.delay);
            self.outcomes
                .lock()
                .expect("mock outcome queue lock")
                .pop_front()
                .unwrap_or(ProviderOutcome::Ambiguous)
        }
    }

    async fn enable_sender(pool: &SqlitePool, control: &SenderControl) {
        set_pause_state(pool, control, false)
            .await
            .expect("clear mock sender pause");
        set_send_gate(pool, control, true)
            .await
            .expect("explicitly enable mock sender gate");
    }

    async fn seed_zalo_job_and_grant(
        pool: &SqlitePool,
        id: &str,
        created_at_ms: i64,
        options: (&str, &str, bool, &str),
    ) {
        let (external_user, role, enabled, authorized_at) = options;
        let account_id = format!("account-{id}");
        let route_id = format!("route-{id}");
        seed_destination(pool, &account_id, id, &route_id, 10).await;
        seed_job(pool, id, &account_id, id, &route_id, created_at_ms).await;
        sqlx::query("UPDATE accounts SET channel='ZALO_PERSONAL',external_account_id=? WHERE id=?")
            .bind(external_user)
            .bind(&account_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE routes SET destination_channel='ZALO_PERSONAL' WHERE id=?")
            .bind(&route_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE jobs SET destination_channel='ZALO_PERSONAL' WHERE id=?")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO group_permissions
             (id,channel,account_id,group_id,group_name,role,enabled,authorized_at,notes)
             VALUES(?,'ZALO_PERSONAL',?,?, 'Fixture group', ?, ?, ?, 'fixture approval')",
        )
        .bind(format!("grant-{id}"))
        .bind(&account_id)
        .bind(id)
        .bind(role)
        .bind(i64::from(enabled))
        .bind(authorized_at)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn zalo_worker_checks_current_destination_and_the_grant_at_approval() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let now = super::current_time_ms();
        let grant_time = super::format_timestamp(now - 30_000).unwrap();
        for (offset, id) in [
            "revoked",
            "regranted",
            "source-only",
            "other-account",
            "allowed",
        ]
        .into_iter()
        .enumerate()
        {
            let created_at_ms = now - 20_000 + offset as i64 * 1_000;
            let role = if id == "source-only" {
                "SOURCE"
            } else {
                "DESTINATION"
            };
            let external_user = format!("100{offset}");
            // The approval follows job creation by exactly one millisecond in seed_job.
            // A new grant 200 microseconds after that approval must still invalidate it.
            let exact_regrant = time::OffsetDateTime::from_unix_timestamp_nanos(
                i128::from(created_at_ms + 1) * 1_000_000 + 200_000,
            )
            .unwrap()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
            let authorized_at = if id == "regranted" {
                &exact_regrant
            } else {
                &grant_time
            };
            seed_zalo_job_and_grant(
                pool,
                id,
                created_at_ms,
                (&external_user, role, id != "revoked", authorized_at),
            )
            .await;
        }
        sqlx::query("UPDATE group_permissions SET account_id='account-revoked' WHERE id='grant-other-account'")
            .execute(pool).await.unwrap();

        let control = SenderControl::fail_closed();
        enable_sender(pool, &control).await;
        let provider = Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: None,
            }],
            Duration::ZERO,
        ));
        for id in ["revoked", "regranted", "source-only", "other-account"] {
            assert_eq!(
                process_next(pool, &control, provider.clone(), now)
                    .await
                    .unwrap(),
                SendStep::Failed {
                    job_id: id.to_owned()
                },
            );
            assert_eq!(provider.calls(), 0);
            assert_eq!(get_job(pool, id).await.unwrap().status, QueueState::Failed);
        }
        assert_eq!(
            process_next(pool, &control, provider.clone(), now)
                .await
                .unwrap(),
            SendStep::Sent {
                job_id: "allowed".to_owned()
            },
        );
        assert_eq!(provider.calls(), 1);
    }

    struct BlockingZaloSender {
        admitted: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
        complete: Mutex<std::sync::mpsc::Receiver<()>>,
    }

    impl ProviderSender for BlockingZaloSender {
        fn send(
            &self,
            _job: &super::QueueJob,
            authorization: Option<&super::ZaloDispatchAuthorization>,
        ) -> ProviderOutcome {
            let authorization = authorization.expect("Zalo admission is required");
            assert_eq!(authorization.expected_user_id, "123");
            self.admitted
                .lock()
                .unwrap()
                .take()
                .unwrap()
                .send(())
                .unwrap();
            self.complete
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            ProviderOutcome::Acknowledged {
                external_message_id: None,
            }
        }
    }

    #[tokio::test]
    async fn zalo_worker_serializes_committed_revocation_with_inflight_sender_admission() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let now = super::current_time_ms();
        let granted_at = super::format_timestamp(now - 30_000).unwrap();
        seed_zalo_job_and_grant(
            pool,
            "in-flight",
            now - 20_000,
            ("123", "DESTINATION", true, &granted_at),
        )
        .await;
        let control = SenderControl::fail_closed();
        enable_sender(pool, &control).await;
        let mut revoker = pool.acquire().await.unwrap();
        sqlx::query("PRAGMA busy_timeout = 0")
            .execute(&mut *revoker)
            .await
            .unwrap();
        let (admitted, wait_for_admission) = tokio::sync::oneshot::channel();
        let (allow_completion, complete) = std::sync::mpsc::channel();
        let provider = Arc::new(BlockingZaloSender {
            admitted: Mutex::new(Some(admitted)),
            complete: Mutex::new(complete),
        });
        let worker = tokio::spawn({
            let pool = pool.clone();
            let control = control.clone();
            async move { process_next(&pool, &control, provider, now).await }
        });
        tokio::time::timeout(Duration::from_secs(5), wait_for_admission)
            .await
            .unwrap()
            .unwrap();
        let revoke = "UPDATE group_permissions SET enabled=0 WHERE id='grant-in-flight'";
        assert!(sqlx::query(revoke).execute(&mut *revoker).await.is_err());
        // After the admission window expires, the revocation can commit even
        // though the SDK's already-admitted response has not returned.
        sqlx::query("PRAGMA busy_timeout = 2500")
            .execute(&mut *revoker)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query(revoke)
                .execute(&mut *revoker)
                .await
                .unwrap()
                .rows_affected(),
            1
        );
        assert!(!worker.is_finished());
        allow_completion.send(()).unwrap();
        assert_eq!(
            worker.await.unwrap().unwrap(),
            SendStep::Sent {
                job_id: "in-flight".to_owned()
            },
        );
    }

    #[tokio::test]
    async fn global_pause_invalidates_saved_zalo_online_state_and_stays_latched_after_reload() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at)
             VALUES ('zalo-first','ZALO_PERSONAL','123','Fixture','ONLINE',1,'2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        let control = SenderControl::fail_closed();
        control.load_settings(pool).await.unwrap();
        let latch = control.pause_latch();
        assert!(!latch.load(Ordering::Acquire));
        set_pause_state(pool, &control, true).await.unwrap();
        assert!(latch.load(Ordering::Acquire));
        let status: String = query_scalar("SELECT status FROM accounts WHERE id='zalo-first'")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(status, "DISCONNECTED");
        let restarted = SenderControl::fail_closed();
        restarted.load_settings(pool).await.unwrap();
        assert!(restarted.is_paused());
        set_pause_state(pool, &control, false).await.unwrap();
        assert!(!latch.load(Ordering::Acquire));
        assert_eq!(
            query_scalar::<_, String>("SELECT status FROM accounts WHERE id='zalo-first'")
                .fetch_one(pool)
                .await
                .unwrap(),
            "DISCONNECTED",
        );
    }

    #[tokio::test]
    async fn sender_gate_defaults_closed_and_does_not_claim_or_send() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            &database.pool,
            "job-gate-default",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        let control = SenderControl::fail_closed();
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: Some("mock-ack".to_owned()),
            }],
            Duration::ZERO,
        ));

        let result = process_next(&database.pool, &control, fake.clone(), NOW_MS)
            .await
            .expect("closed gate should be a safe no-op");

        assert_eq!(result, SendStep::GateClosed);
        assert_eq!(fake.calls(), 0);
        assert_eq!(
            get_job(&database.pool, "job-gate-default")
                .await
                .unwrap()
                .status,
            QueueState::Queued
        );
    }

    #[tokio::test]
    async fn restarting_resets_the_persisted_sender_gate_to_off() {
        let database = TestDatabase::new().await;
        let first_runtime = SenderControl::fail_closed();
        enable_sender(&database.pool, &first_runtime).await;
        assert!(first_runtime.can_send());

        let restarted_runtime = SenderControl::fail_closed();
        restarted_runtime
            .load_settings(&database.pool)
            .await
            .expect("load settings and reset the runtime gate");

        assert!(!restarted_runtime.can_send());
        let saved_gate: bool =
            super::read_bool_setting(&database.pool, super::SETTING_SEND_ENABLED, true)
                .await
                .expect("read reset send gate");
        assert!(!saved_gate);
    }

    #[tokio::test]
    async fn provider_ack_and_destination_are_logged_atomically() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            &database.pool,
            "job-ack",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: Some("mock-ack-42".to_owned()),
            }],
            Duration::ZERO,
        ));

        let result = process_next(&database.pool, &control, fake.clone(), NOW_MS + 10)
            .await
            .expect("mock provider ACK should persist");

        assert_eq!(
            result,
            SendStep::Sent {
                job_id: "job-ack".to_owned()
            }
        );
        let job = get_job(&database.pool, "job-ack").await.unwrap();
        assert_eq!(job.status, QueueState::Sent);
        assert_eq!(job.external_sent_message_id.as_deref(), Some("mock-ack-42"));
        let transitions: Vec<(String, String)> = sqlx::query_as(
            "SELECT json_extract(details,'$.outcome'),json_extract(details,'$.status') \
             FROM activity_events WHERE event_type='JOB_STATUS_TRANSITION' AND job_id='job-ack' \
             ORDER BY rowid",
        )
        .fetch_all(&database.pool)
        .await
        .expect("read sender state transition timeline");
        assert_eq!(
            transitions,
            [
                ("CREATED".to_owned(), "PENDING_REVIEW".to_owned()),
                ("PENDING_REVIEW".to_owned(), "APPROVED".to_owned()),
                ("APPROVED".to_owned(), "QUEUED".to_owned()),
                ("QUEUED".to_owned(), "SENDING".to_owned()),
                ("SENDING".to_owned(), "SENT".to_owned()),
            ]
        );
        let (event_type, details): (String, String) = sqlx::query_as(
            "SELECT event_type,details FROM activity_events WHERE event_type='DESTINATION_ACK'",
        )
        .fetch_one(&database.pool)
        .await
        .expect("destination ACK activity is committed with SENT state");
        let details: serde_json::Value = serde_json::from_str(&details).unwrap();
        assert_eq!(event_type, "DESTINATION_ACK");
        assert_eq!(details["destination_account_id"], "account-a");
        assert_eq!(details["destination_group_id"], "group-a");
        assert_eq!(details["external_message_id"], "mock-ack-42");
    }

    #[tokio::test]
    async fn confirmed_429_is_failed_once_and_pauses_the_account() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            &database.pool,
            "job-429",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::RateLimitedNotDelivered],
            Duration::ZERO,
        ));

        let result = process_next(&database.pool, &control, fake.clone(), NOW_MS + 10)
            .await
            .expect("confirmed 429 should persist as a definitive failure");

        assert_eq!(
            result,
            SendStep::Failed {
                job_id: "job-429".to_owned()
            }
        );
        assert_eq!(
            get_job(&database.pool, "job-429").await.unwrap().status,
            QueueState::Failed
        );
        let account_status: String =
            sqlx::query_scalar("SELECT status FROM accounts WHERE id='account-a'")
                .fetch_one(&database.pool)
                .await
                .unwrap();
        assert_eq!(account_status, "DEGRADED");
        let transition: (String, String, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT json_extract(details,'$.outcome'),json_extract(details,'$.status'),cause,phase \
             FROM activity_events WHERE event_type='JOB_STATUS_TRANSITION' AND job_id='job-429' \
               AND json_extract(details,'$.status')='FAILED'",
        )
        .fetch_one(&database.pool)
        .await
        .expect("confirmed failure is correlated into job timeline");
        assert_eq!(transition.0, "SENDING");
        assert_eq!(transition.1, "FAILED");
        assert!(transition.2.is_some() && transition.3.is_some());
        assert!(!control.can_send());
        assert_eq!(fake.calls(), 1);
        assert_eq!(
            process_next(&database.pool, &control, fake.clone(), NOW_MS + 20)
                .await
                .unwrap(),
            SendStep::GateClosed
        );
        assert_eq!(fake.calls(), 1, "a 429 must not be retried automatically");
    }

    #[tokio::test]
    async fn provider_warning_keeps_the_pause_persisted_when_connector_shutdown_is_unconfirmed() {
        struct UnconfirmedPauseSender;

        impl ProviderSender for UnconfirmedPauseSender {
            fn send(
                &self,
                _job: &super::QueueJob,
                _authorization: Option<&super::ZaloDispatchAuthorization>,
            ) -> ProviderOutcome {
                ProviderOutcome::AccountWarning
            }

            fn pause_connectors(&self) -> Result<(), super::SidecarError> {
                Err(super::SidecarError::Timeout)
            }
        }

        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            &database.pool,
            "job-warning",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;

        let result = process_next(
            &database.pool,
            &control,
            Arc::new(UnconfirmedPauseSender),
            NOW_MS + 10,
        )
        .await;

        assert!(matches!(
            result,
            Err(super::QueueError::ConnectorPauseUnconfirmed)
        ));
        assert!(control.is_paused());
        assert!(!control.can_send());
        let restarted = SenderControl::fail_closed();
        restarted.load_settings(&database.pool).await.unwrap();
        assert!(restarted.is_paused());
        assert_eq!(
            get_job(&database.pool, "job-warning").await.unwrap().status,
            QueueState::Unknown
        );
        let warning_count: i64 = query_scalar(
            "SELECT COUNT(*) FROM activity_events WHERE job_id = 'job-warning'
             AND cause = 'connector_pause_unconfirmed'",
        )
        .fetch_one(&database.pool)
        .await
        .unwrap();
        assert_eq!(warning_count, 1);
    }

    #[tokio::test]
    async fn reconnect_or_timeout_outcome_becomes_unknown_and_is_never_retried() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            &database.pool,
            "job-reconnect",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::Ambiguous],
            Duration::ZERO,
        ));

        let result = process_next(&database.pool, &control, fake.clone(), NOW_MS + 10)
            .await
            .expect("ambiguous reconnect outcome should become UNKNOWN");

        assert_eq!(
            result,
            SendStep::Unknown {
                job_id: "job-reconnect".to_owned()
            }
        );
        let job = get_job(&database.pool, "job-reconnect").await.unwrap();
        assert_eq!(job.status, QueueState::Unknown);
        assert_eq!(job.attempts, 1);
        let transition: (String, String, String) = sqlx::query_as(
            "SELECT json_extract(details,'$.outcome'),json_extract(details,'$.status'), \
             COALESCE(correlation_id,'') FROM activity_events WHERE event_type='JOB_STATUS_TRANSITION' \
               AND job_id='job-reconnect' AND json_extract(details,'$.status')='UNKNOWN'",
        )
        .fetch_one(&database.pool)
        .await
        .expect("ambiguous send timeline event is correlated");
        assert_eq!(
            transition,
            ("SENDING".into(), "UNKNOWN".into(), "job-reconnect".into())
        );
        assert!(!control.can_send());
        assert_eq!(fake.calls(), 1);
        assert_eq!(
            process_next(&database.pool, &control, fake.clone(), NOW_MS + 20)
                .await
                .unwrap(),
            SendStep::GateClosed
        );
        assert_eq!(
            fake.calls(),
            1,
            "UNKNOWN must never be retried automatically"
        );
    }

    #[tokio::test]
    async fn kill_switch_waits_for_inflight_send_and_prevents_later_sends() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        for index in 0..3 {
            seed_job(
                &database.pool,
                &format!("job-load-{index}"),
                "account-a",
                "group-a",
                "route-a",
                NOW_MS + i64::from(index) * 10,
            )
            .await;
        }
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: Some("mock-load-ack".to_owned()),
            }],
            Duration::from_millis(250),
        ));
        let provider: Arc<dyn ProviderSender> = fake.clone();
        let send_task = tokio::spawn({
            let pool = database.pool.clone();
            let control = control.clone();
            async move { process_next(&pool, &control, provider, NOW_MS + 100).await }
        });
        for _ in 0..100 {
            if fake.calls() > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(fake.calls(), 1, "first mock send should be in flight");
        let pause_task = tokio::spawn({
            let pool = database.pool.clone();
            let control = control.clone();
            async move { set_pause_state(&pool, &control, true).await }
        });
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(
            !pause_task.is_finished(),
            "pause waits for in-flight provider result to persist"
        );

        assert!(matches!(
            send_task.await.unwrap().unwrap(),
            SendStep::Sent { .. }
        ));
        pause_task
            .await
            .unwrap()
            .expect("pause persisted after current send settled");
        assert_eq!(
            process_next(&database.pool, &control, fake.clone(), NOW_MS + 500,)
                .await
                .unwrap(),
            SendStep::GateClosed
        );
        assert_eq!(fake.calls(), 1, "kill switch prevents the next queued send");
        let remaining: i64 = query_scalar("SELECT COUNT(*) FROM jobs WHERE status='QUEUED'")
            .fetch_one(&database.pool)
            .await
            .unwrap();
        assert_eq!(remaining, 2);
    }

    #[tokio::test]
    async fn cancel_all_pauses_before_cancelling_all_not_started_jobs() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 10).await;
        for index in 0..4 {
            seed_job(
                &database.pool,
                &format!("job-cancel-{index}"),
                "account-a",
                "group-a",
                "route-a",
                NOW_MS + i64::from(index) * 10,
            )
            .await;
        }
        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;

        let count = cancel_all_queued(&database.pool, &control)
            .await
            .expect("cancel-all pauses first and cancels durable queued work");

        assert_eq!(count, 4);
        assert!(!control.can_send());
        let cancelled: i64 = query_scalar("SELECT COUNT(*) FROM jobs WHERE status='CANCELLED'")
            .fetch_one(&database.pool)
            .await
            .unwrap();
        assert_eq!(cancelled, 4);
        let cancellation_events: i64 = query_scalar(
            "SELECT COUNT(*) FROM activity_events WHERE event_type='JOB_STATUS_TRANSITION' \
             AND json_extract(details,'$.status')='CANCELLED'",
        )
        .fetch_one(&database.pool)
        .await
        .unwrap();
        assert_eq!(cancellation_events, 4);
    }

    #[tokio::test]
    async fn bounded_candidate_scan_eventually_sends_after_more_than_one_page_of_blocked_jobs() {
        let database = TestDatabase::new().await;
        seed_destination(
            &database.pool,
            "account-blocked",
            "group-blocked",
            "route-blocked",
            1,
        )
        .await;
        seed_sent(
            &database.pool,
            "job-history-blocked",
            "account-blocked",
            "group-blocked",
            "route-blocked",
            NOW_MS - 60_000,
        )
        .await;
        for index in 0..=super::MAX_CANDIDATES {
            seed_job(
                &database.pool,
                &format!("job-blocked-{index:03}"),
                "account-blocked",
                "group-blocked",
                "route-blocked",
                NOW_MS + i64::from(index) * 10,
            )
            .await;
        }
        seed_destination(
            &database.pool,
            "account-eligible",
            "group-eligible",
            "route-eligible",
            10,
        )
        .await;
        seed_job(
            &database.pool,
            "job-eligible-later",
            "account-eligible",
            "group-eligible",
            "route-eligible",
            NOW_MS + 2_000,
        )
        .await;

        let control = SenderControl::fail_closed();
        enable_sender(&database.pool, &control).await;
        let fake = Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: Some("mock-later-ack".to_owned()),
            }],
            Duration::ZERO,
        ));

        let first_pass = process_next(&database.pool, &control, fake.clone(), NOW_MS + 10_000)
            .await
            .expect("first bounded page should safely skip rate-limited jobs");
        assert_eq!(first_pass, SendStep::NoEligibleJob);
        assert_eq!(fake.calls(), 0);

        let next_pass = process_next(&database.pool, &control, fake.clone(), NOW_MS + 10_001)
            .await
            .expect("next page should reach and send the later eligible job");
        assert_eq!(
            next_pass,
            SendStep::Sent {
                job_id: "job-eligible-later".to_owned()
            }
        );
        assert_eq!(fake.calls(), 1);
        assert_eq!(
            get_job(&database.pool, "job-eligible-later")
                .await
                .unwrap()
                .status,
            QueueState::Sent
        );
    }

    #[tokio::test]
    async fn destination_limits_are_scoped_configurable_and_jitter_only_adds_delay() {
        let database = TestDatabase::new().await;
        seed_destination(&database.pool, "account-a", "group-a", "route-a", 1).await;
        seed_destination(&database.pool, "account-a", "group-b", "route-b", 2).await;
        seed_destination(&database.pool, "account-b", "group-a", "route-c", 1).await;
        seed_sent(
            &database.pool,
            "job-history-a",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS - 60_000,
        )
        .await;
        seed_job(
            &database.pool,
            "job-candidate-a",
            "account-a",
            "group-a",
            "route-a",
            NOW_MS,
        )
        .await;
        seed_job(
            &database.pool,
            "job-candidate-b",
            "account-a",
            "group-b",
            "route-b",
            NOW_MS,
        )
        .await;
        seed_job(
            &database.pool,
            "job-candidate-account-b",
            "account-b",
            "group-a",
            "route-c",
            NOW_MS,
        )
        .await;
        let job_a = get_job(&database.pool, "job-candidate-a").await.unwrap();
        let job_b = get_job(&database.pool, "job-candidate-b").await.unwrap();
        let job_account_b = get_job(&database.pool, "job-candidate-account-b")
            .await
            .unwrap();
        let cap_one = RateLimitPolicy::from_route(5, 1).unwrap();
        assert!(!within_rate_limit(&database.pool, &job_a, cap_one, NOW_MS)
            .await
            .unwrap());
        assert!(within_rate_limit(&database.pool, &job_b, cap_one, NOW_MS)
            .await
            .unwrap());
        assert!(
            within_rate_limit(&database.pool, &job_account_b, cap_one, NOW_MS)
                .await
                .unwrap()
        );

        let cap_two = RateLimitPolicy::from_route(5, 2).unwrap();
        assert!(
            within_rate_limit(&database.pool, &job_a, cap_two, NOW_MS)
                .await
                .unwrap(),
            "route config can explicitly raise a destination cap within the safe ceiling"
        );
        assert_eq!(cap_two.minimum_interval_seconds, 10);
        assert!(cap_two.delay_seconds(0) >= cap_two.minimum_interval_seconds);
        assert!(cap_two.delay_seconds(5) > cap_two.minimum_interval_seconds);
        assert!(additive_jitter_seconds(&job_a.id, 5) <= 5);
        assert_eq!(
            RateLimitPolicy::from_route(1, 1_000)
                .unwrap()
                .posts_per_hour,
            20
        );
    }
}
