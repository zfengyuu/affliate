//! Fail-closed queue sender with account/group pacing and explicit outcome handling.
//!
//! Route limits are read from the existing route configuration and applied to a composite
//! `(destination_account_id, destination_group_id)` key. The fixed ceiling and randomized
//! additive delay are safety controls; jitter can only make the wait longer.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use tauri::async_runtime::JoinHandle;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use tokio::sync::{Semaphore, watch};
use uuid::Uuid;

use super::{
    DestinationConsent, QueueError, QueueJob, QueueLease, broadcast_consent, current_time_ms,
    decode_job, expire_leases, format_timestamp, mark_confirmed_failure, mark_sent, parse_utc,
    record_job_event_tx, record_job_transition_tx,
};
use crate::{
    pipeline::permissions::{TelegramSendPermission, telegram_send_permission},
    scheduler::DispatchSchedule,
    sidecar::{SidecarError, SidecarHandle},
};

const POLL_INTERVAL: Duration = Duration::from_millis(250);
const SEND_TIMEOUT: Duration = Duration::from_secs(15);
// A delayed Telegram RPC must stop accepting new sends before Rust can time out and release its permission lock.
const TELEGRAM_DISPATCH_WINDOW_MS: i64 = 10_000;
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
    slot: Arc<Semaphore>,
    destination_permissions: Arc<tokio::sync::Mutex<()>>,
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
            slot: Arc::new(Semaphore::new(1)),
            destination_permissions: Arc::new(tokio::sync::Mutex::new(())),
            scan_cursor: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn load_settings(&self, pool: &SqlitePool) -> Result<(), QueueError> {
        self.load_settings_at(pool, current_time_ms()).await
    }

    async fn load_settings_at(&self, pool: &SqlitePool, now_ms: i64) -> Result<(), QueueError> {
        self.enabled.store(false, Ordering::Release);
        self.paused.store(true, Ordering::Release);
        self.reset_scan_cursor();
        let paused = read_bool_setting(pool, SETTING_IS_PAUSED, false).await?;
        // The gate is an explicit per-run arm. A restart can never resume sending merely
        // because the previous process had enabled the persisted setting.
        store_bool_setting(pool, SETTING_SEND_ENABLED, false).await?;
        // Recover expired in-flight sends even while this run's dispatch gate is off.
        expire_leases(pool, now_ms).await?;
        self.paused.store(paused, Ordering::Release);
        Ok(())
    }

    pub fn can_send(&self) -> bool {
        self.enabled.load(Ordering::Acquire) && !self.paused.load(Ordering::Acquire)
    }

    fn pause_now(&self) {
        self.paused.store(true, Ordering::Release);
    }

    async fn wait_for_active_send(&self) {
        if let Ok(permit) = self.slot.clone().acquire_owned().await {
            drop(permit);
        }
    }

    pub(crate) async fn quiesce_dispatch(
        &self,
    ) -> Result<tokio::sync::OwnedSemaphorePermit, QueueError> {
        self.slot
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| QueueError::InvalidInput)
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

    /// Serialize consent mutations with broadcast and Telegram dispatch.
    pub(crate) async fn lock_destination_permissions(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.destination_permissions.lock().await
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
    /// The adapter deferred the job before calling Telegram sendMessage.
    TelegramPollNotReady,
    /// Telegram could not confirm that the bot may send to this destination.
    TelegramMembershipRequired,
    /// The exact Telegram consent expired or was absent before sending.
    TelegramConsentRequired,
    /// The account returned a warning, with no reliable delivery disposition.
    AccountWarning,
    /// Timeout, reconnect, or any response that cannot prove delivery or non-delivery.
    Ambiguous,
}

pub trait ProviderSender: Send + Sync + 'static {
    fn send(
        &self,
        job: &QueueJob,
        telegram: Option<(TelegramSendPermission, i64)>,
    ) -> ProviderOutcome;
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
    fn send(
        &self,
        job: &QueueJob,
        telegram: Option<(TelegramSendPermission, i64)>,
    ) -> ProviderOutcome {
        let mut payload = json!({
            "group_id": job.destination_group_id,
            "thread_id": job.destination_group_id,
            "text": job.payload_text,
            "idempotency_key": job.id,
        });
        if let Some((permission, dispatch_before_ms)) = telegram {
            payload["consent_expires_at_ms"] = json!(permission.expires_at_ms);
            payload["dispatch_before_ms"] = json!(dispatch_before_ms);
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
                let external_message_id = response.result.and_then(|result| {
                    result
                        .get("message_id")
                        .or_else(|| result.get("messageId"))
                        .or_else(|| result.get("external_message_id"))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
                if job.destination_channel == "TELEGRAM"
                    && !external_message_id
                        .as_deref()
                        .is_some_and(|id| id.parse::<u64>().is_ok_and(|value| value > 0))
                {
                    return ProviderOutcome::Ambiguous;
                }
                ProviderOutcome::Acknowledged {
                    external_message_id,
                }
            }
            Ok(response) => {
                let code = response.error.map(|error| error.code).unwrap_or_default();
                match code.as_str() {
                    "PROVIDER_429_NOT_SENT" => ProviderOutcome::RateLimitedNotDelivered,
                    "NOT_CONNECTED" | "TELEGRAM_POLL_NOT_READY"
                        if job.destination_channel == "TELEGRAM" =>
                    {
                        ProviderOutcome::TelegramPollNotReady
                    }
                    "TELEGRAM_CONSENT_REQUIRED" if job.destination_channel == "TELEGRAM" => {
                        ProviderOutcome::TelegramConsentRequired
                    }
                    "TELEGRAM_MEMBERSHIP_REQUIRED" if job.destination_channel == "TELEGRAM" => {
                        ProviderOutcome::TelegramMembershipRequired
                    }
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
    Deferred { job_id: String },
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
                if let Err(_error) = process_next_with_clock(
                    &pool,
                    &control,
                    provider.clone(),
                    OffsetDateTime::now_utc,
                )
                .await
                {
                    // Do not log provider payloads, credentials, or free-form account errors.
                    log::warn!("queue sender iteration failed; queue remains durable");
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
    let write_result = store_bool_setting(pool, SETTING_IS_PAUSED, paused).await;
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
pub(super) async fn process_next_with_clock(
    pool: &SqlitePool,
    control: &SenderControl,
    provider: Arc<dyn ProviderSender>,
    clock: impl Fn() -> OffsetDateTime + Clone + Send + 'static,
) -> Result<SendStep, QueueError> {
    let Some(_slot) = control.enter_send_slot().await else {
        return Ok(SendStep::GateClosed);
    };
    let instant = clock();
    let now_ms = unix_millis(instant);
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
        let Some(schedule) = dispatch_schedule(pool, &candidate).await? else {
            continue;
        };
        if !schedule.allows_dispatch(instant) {
            continue;
        }
        let policy = destination_rate_limit(pool, &candidate).await?;
        if !within_rate_limit(pool, &candidate, policy, now_ms).await? {
            continue;
        }
        let Some(claim) = claim_job(pool, &candidate.id, &clock).await? else {
            continue;
        };
        let lease = &claim.lease;
        if !control.can_send() {
            release_unsent_lease(pool, lease, unix_millis(clock())).await?;
            return Ok(SendStep::GateClosed);
        }

        let job_id = lease.job.id.clone();
        let (provider_outcome, now_ms) = match tokio::task::spawn_blocking({
            let provider = provider.clone();
            let control = control.clone();
            let claim = claim.clone();
            let clock = clock.clone();
            let pool = pool.clone();
            let runtime = tokio::runtime::Handle::current();
            move || {
                let ready_at = clock();
                if !control.can_send() || !claim.allows_dispatch(ready_at) {
                    return Ok(None);
                }
                let job = &claim.lease.job;
                let is_broadcast = job.broadcast_id.is_some();
                let is_telegram = job.destination_channel == "TELEGRAM";
                // Permission mutations and provider calls are mutually exclusive.
                // Lock here so a revoke can finish while this task waits to start.
                let _permissions = (is_broadcast || is_telegram)
                    .then(|| control.destination_permissions.blocking_lock());
                let Some((schedule, consent, telegram_permission)) = runtime.block_on(async {
                    let Some(schedule) = dispatch_schedule(&pool, job).await? else {
                        return Ok::<_, QueueError>(None);
                    };
                    let consent = if is_broadcast {
                        let Some(consent) = current_broadcast_consent(&pool, &claim.lease).await?
                        else {
                            return Ok(None);
                        };
                        Some(consent)
                    } else {
                        None
                    };
                    let telegram_permission = if is_telegram {
                        telegram_send_permission(
                            &pool,
                            &job.destination_account_id,
                            &job.destination_group_id,
                        )
                        .await?
                    } else {
                        None
                    };
                    Ok(Some((schedule, consent, telegram_permission)))
                })?
                else {
                    return Ok(None);
                };
                let dispatch_at = clock();
                if !control.can_send()
                    || !claim.allows_dispatch(dispatch_at)
                    || !schedule.allows_dispatch(dispatch_at)
                    || consent.is_some_and(|consent| !consent.permits_at(dispatch_at))
                {
                    return Ok(None);
                }

                let dispatch_ms = unix_millis(dispatch_at);
                let telegram = if is_telegram {
                    let Some(permission) =
                        telegram_permission.filter(|permission| permission.permits_at(dispatch_at))
                    else {
                        if is_broadcast {
                            return Ok(None);
                        }
                        return Ok(Some((
                            ProviderOutcome::TelegramConsentRequired,
                            dispatch_ms,
                        )));
                    };
                    let deadline = schedule.limit_dispatch_window(
                        dispatch_at,
                        dispatch_ms.saturating_add(TELEGRAM_DISPATCH_WINDOW_MS),
                    );
                    Some((permission, deadline))
                } else {
                    None
                };
                Ok(Some((provider.send(job, telegram), dispatch_ms)))
            }
        })
        .await
        {
            Ok(Ok(Some(result))) => result,
            Ok(Ok(None)) => {
                release_unsent_lease(pool, lease, unix_millis(clock())).await?;
                if !control.can_send() {
                    return Ok(SendStep::GateClosed);
                }
                continue;
            }
            Ok(Err(error)) => {
                release_unsent_lease(pool, lease, unix_millis(clock())).await?;
                return Err(error);
            }
            Err(_) => (ProviderOutcome::Ambiguous, unix_millis(clock())),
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
            ProviderOutcome::TelegramPollNotReady => {
                release_unsent_lease(pool, lease, now_ms).await?;
                // Let a pending membership change acquire the send slot before the next attempt.
                return Ok(SendStep::Deferred { job_id });
            }
            ProviderOutcome::TelegramMembershipRequired
            | ProviderOutcome::TelegramConsentRequired => {
                let reason = match provider_outcome {
                    ProviderOutcome::TelegramConsentRequired => "TELEGRAM_CONSENT_REQUIRED",
                    _ => "TELEGRAM_MEMBERSHIP_REQUIRED",
                };
                mark_confirmed_failure(pool, &lease.job.id, &lease.token, reason, now_ms).await?;
                return Ok(SendStep::Failed { job_id });
            }
            ProviderOutcome::RateLimitedNotDelivered => {
                mark_confirmed_failure(
                    pool,
                    &lease.job.id,
                    &lease.token,
                    "PROVIDER_429_NOT_DELIVERED",
                    now_ms,
                )
                .await?;
                persist_account_warning(pool, control, lease, "PROVIDER_429").await?;
                return Ok(SendStep::Failed { job_id });
            }
            ProviderOutcome::AccountWarning => {
                mark_unknown(pool, lease, "ACCOUNT_WARNING_OUTCOME_UNKNOWN", now_ms).await?;
                persist_account_warning(pool, control, lease, "ACCOUNT_WARNING").await?;
                return Ok(SendStep::Unknown { job_id });
            }
            ProviderOutcome::Ambiguous => {
                mark_unknown(pool, lease, "SEND_OUTCOME_UNKNOWN", now_ms).await?;
                persist_account_warning(pool, control, lease, "SEND_OUTCOME_UNKNOWN").await?;
                return Ok(SendStep::Unknown { job_id });
            }
        }
    }
    Ok(SendStep::NoEligibleJob)
}

#[cfg(test)]
pub(crate) async fn process_next(
    pool: &SqlitePool,
    control: &SenderControl,
    provider: Arc<dyn ProviderSender>,
    now_ms: i64,
) -> Result<SendStep, QueueError> {
    let instant = OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms) * 1_000_000)
        .map_err(|_| QueueError::InvalidInput)?;
    process_next_with_clock(pool, control, provider, move || instant).await
}

fn unix_millis(instant: OffsetDateTime) -> i64 {
    (instant.unix_timestamp_nanos() / 1_000_000) as i64
}

async fn fetch_candidate_page(
    pool: &SqlitePool,
    cursor: Option<CandidateCursor>,
    now_ms: i64,
) -> Result<Vec<sqlx::sqlite::SqliteRow>, QueueError> {
    // SQLite rounds to milliseconds. Include its next millisecond bucket so an exact
    // due instant is visible even when it rounds up. Rust checks the exact timestamp.
    let candidate_bound = format_timestamp(now_ms.saturating_add(1))?;
    let rows = if let Some(cursor) = cursor {
        sqlx::query(
            "SELECT * FROM jobs WHERE status='QUEUED' \
             AND (scheduled_at IS NULL OR julianday(scheduled_at) <= julianday(?)) \
             AND (created_at > ? OR (created_at = ? AND id > ?)) \
             ORDER BY created_at,id LIMIT ?",
        )
        .bind(&candidate_bound)
        .bind(&cursor.created_at)
        .bind(&cursor.created_at)
        .bind(&cursor.id)
        .bind(MAX_CANDIDATES)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query(
            "SELECT * FROM jobs WHERE status='QUEUED' \
             AND (scheduled_at IS NULL OR julianday(scheduled_at) <= julianday(?)) \
             ORDER BY created_at,id LIMIT ?",
        )
        .bind(&candidate_bound)
        .bind(MAX_CANDIDATES)
        .fetch_all(pool)
        .await?
    };
    Ok(rows)
}

async fn dispatch_schedule(
    pool: &SqlitePool,
    job: &QueueJob,
) -> Result<Option<DispatchSchedule>, QueueError> {
    let (quiet_start, quiet_end): (Option<String>, Option<String>) = match job.route_id.as_deref() {
        Some(route_id) if job.broadcast_id.is_none() => {
            let Some(hours) = sqlx::query_as(
                "SELECT quiet_hours_start, quiet_hours_end FROM routes
                 WHERE id=? AND enabled=1 AND destination_channel=? AND destination_group_id=?",
            )
            .bind(route_id)
            .bind(&job.destination_channel)
            .bind(&job.destination_group_id)
            .fetch_optional(pool)
            .await?
            else {
                return Ok(None);
            };
            hours
        }
        None if job.broadcast_id.is_some() && job.scheduled_at.is_some() => (None, None),
        _ => return Ok(None),
    };
    Ok(DispatchSchedule::from_stored(
        job.scheduled_at.as_deref(),
        job.schedule_timezone.as_deref(),
        quiet_start.as_deref(),
        quiet_end.as_deref(),
    ))
}

async fn destination_rate_limit(
    pool: &SqlitePool,
    job: &QueueJob,
) -> Result<RateLimitPolicy, QueueError> {
    let row = sqlx::query(
        "SELECT MAX(send_pacing_seconds) AS send_pacing_seconds, \
         MIN(max_posts_per_hour) AS max_posts_per_hour FROM routes \
         WHERE enabled=1 AND destination_channel=? AND destination_group_id=?",
    )
    .bind(&job.destination_channel)
    .bind(&job.destination_group_id)
    .fetch_one(pool)
    .await?;
    RateLimitPolicy::from_route(
        row.try_get::<Option<i64>, _>("send_pacing_seconds")?
            .unwrap_or(MIN_PACING_SECONDS as i64),
        row.try_get::<Option<i64>, _>("max_posts_per_hour")?
            .unwrap_or(i64::from(MAX_POSTS_PER_HOUR)),
    )
    .ok_or(QueueError::InvalidInput)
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

#[derive(Clone)]
pub(super) struct DispatchLease {
    lease: QueueLease,
    claimed_at: OffsetDateTime,
    scheduled_for: Option<OffsetDateTime>,
}

impl DispatchLease {
    fn allows_dispatch(&self, now: OffsetDateTime) -> bool {
        now >= self.claimed_at
            && unix_millis(now) < unix_millis(self.claimed_at).saturating_add(LEASE_TTL_MS)
            && self.scheduled_for.is_none_or(|due| now >= due)
    }
}

pub(super) async fn claim_job(
    pool: &SqlitePool,
    id: &str,
    clock: &impl Fn() -> OffsetDateTime,
) -> Result<Option<DispatchLease>, QueueError> {
    // Take the write lock before sampling the time used to grant the lease.
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    let claimed_at = clock();
    let now_ms = unix_millis(claimed_at);
    let lease_until_ms = now_ms
        .checked_add(LEASE_TTL_MS)
        .ok_or(QueueError::InvalidInput)?;
    let now = format_timestamp(now_ms)?;
    let lease_until = format_timestamp(lease_until_ms)?;
    let token = Uuid::new_v4().to_string();
    let row = sqlx::query(
        "UPDATE jobs SET status='SENDING',lease_until=?,lease_until_ms=?,lease_token=?, \
         attempts=attempts+1,updated_at=? WHERE id=? AND status='QUEUED' RETURNING *",
    )
    .bind(lease_until)
    .bind(lease_until_ms)
    .bind(&token)
    .bind(&now)
    .bind(id)
    .fetch_optional(&mut *transaction)
    .await?;
    let Some(job) = row.map(decode_job).transpose()? else {
        transaction.commit().await?;
        return Ok(None);
    };
    let consent = if job.broadcast_id.is_some() {
        let Some(consent) = broadcast_consent(&mut transaction, &job).await? else {
            transaction.rollback().await?;
            return Ok(None);
        };
        Some(consent)
    } else {
        None
    };
    // SQLite's candidate filter rounds fractional milliseconds. The exact
    // timestamp from the leased row is authoritative for dispatch.
    let scheduled_for = match job.scheduled_at.as_deref() {
        Some(value) => {
            let Some(due) = parse_utc(value) else {
                transaction.rollback().await?;
                return Ok(None);
            };
            Some(due)
        }
        None => None,
    };
    let claim = DispatchLease {
        lease: QueueLease { job, token },
        claimed_at,
        scheduled_for,
    };
    let check_at = clock();
    if !claim.allows_dispatch(check_at) || consent.is_some_and(|grant| !grant.permits_at(check_at))
    {
        transaction.rollback().await?;
        return Ok(None);
    }
    record_job_transition_tx(
        &mut transaction,
        &claim.lease.job.id,
        "QUEUED",
        "SENDING",
        &now,
        "send_lease_claimed",
        "lease",
    )
    .await?;
    transaction.commit().await?;
    Ok(Some(claim))
}

async fn current_broadcast_consent(
    pool: &SqlitePool,
    lease: &QueueLease,
) -> Result<Option<DestinationConsent>, QueueError> {
    let mut conn = pool.acquire().await?;
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND status='SENDING' AND lease_token=?)",
    )
    .bind(&lease.job.id)
    .bind(&lease.token)
    .fetch_one(&mut *conn)
    .await?;
    if !active {
        return Ok(None);
    }
    broadcast_consent(&mut conn, &lease.job).await
}

async fn release_unsent_lease(
    pool: &SqlitePool,
    lease: &QueueLease,
    now_ms: i64,
) -> Result<(), QueueError> {
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE jobs SET status='QUEUED',lease_until=NULL,lease_until_ms=NULL,lease_token=NULL, \
         attempts=CASE WHEN attempts>0 THEN attempts-1 ELSE 0 END,updated_at=? \
         WHERE id=? AND status='SENDING' AND lease_token=?",
    )
    .bind(&now)
    .bind(&lease.job.id)
    .bind(&lease.token)
    .execute(&mut *transaction)
    .await?;
    if result.rows_affected() == 1 {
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
    control: &SenderControl,
    lease: &QueueLease,
    reason: &str,
) -> Result<(), QueueError> {
    control.pause_now();
    let now = format_timestamp(current_time_ms())?;
    let mut transaction = pool.begin().await?;
    sqlx::query("UPDATE accounts SET status='DEGRADED',last_error=?,last_heartbeat=? WHERE id=?")
        .bind(reason)
        .bind(&now)
        .bind(&lease.job.destination_account_id)
        .execute(&mut *transaction)
        .await?;
    write_bool_setting_tx(&mut transaction, SETTING_IS_PAUSED, true, &now).await?;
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
            Arc, Mutex,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use sqlx::{SqlitePool, query_scalar};
    use uuid::Uuid;

    use crate::queue::{
        NewQueueJob, QueueState, approve_pending_job, create_pending_job, enqueue_approved_job,
        get_job,
    };

    use super::{
        ProviderOutcome, ProviderSender, RateLimitPolicy, SendStep, SenderControl,
        additive_jitter_seconds, cancel_all_queued, process_next, set_pause_state, set_send_gate,
        within_rate_limit,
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
            _telegram: Option<(super::TelegramSendPermission, i64)>,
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

    fn utc_ms(value: &str) -> i64 {
        value.parse::<jiff::Timestamp>().unwrap().as_millisecond()
    }

    async fn set_quiet_hours(pool: &SqlitePool, start: &str, end: &str) {
        sqlx::query("UPDATE routes SET quiet_hours_start=?, quiet_hours_end=? WHERE id='route-a'")
            .bind(start)
            .bind(end)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn set_stored_schedule(pool: &SqlitePool, id: &str, at: &str, zone: &str) {
        sqlx::query("UPDATE jobs SET scheduled_at=?, schedule_timezone=? WHERE id=?")
            .bind(at)
            .bind(zone)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }

    fn acknowledging_sender() -> Arc<FakeSender> {
        Arc::new(FakeSender::new(
            [ProviderOutcome::Acknowledged {
                external_message_id: Some("mock-ack".into()),
            }],
            Duration::ZERO,
        ))
    }

    #[tokio::test]
    async fn approved_utc_deadline_and_iana_zone_persist_and_fractional_job_never_sends_early() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let now = utc_ms("2026-12-03T10:30:00Z");
        seed_destination(pool, "account-a", "group-a", "route-a", 10).await;
        create_pending_job(
            pool,
            &NewQueueJob {
                id: "job-fractional".into(),
                deal_id: "deal-sender".into(),
                route_id: "route-a".into(),
                destination_channel: "MOCK".into(),
                destination_account_id: "account-a".into(),
                destination_group_id: "group-a".into(),
                payload_text: "offline fixture".into(),
            },
            now - 2_000,
        )
        .await
        .unwrap();
        let schedule = crate::scheduler::validate_schedule(
            "2026-12-03T10:30:00.500001+00:00",
            "Asia/Kathmandu",
            now - 1_000,
        )
        .unwrap();
        crate::queue::approve_deal_jobs(pool, "deal-sender", Some(&schedule), now - 1_000)
            .await
            .unwrap();
        let queued = get_job(pool, "job-fractional").await.unwrap();
        assert_eq!(
            queued.scheduled_at.as_deref(),
            Some("2026-12-03T10:30:00.500001Z")
        );
        assert_eq!(queued.schedule_timezone.as_deref(), Some("Asia/Kathmandu"));

        let control = SenderControl::fail_closed();
        enable_sender(pool, &control).await;
        let fake = acknowledging_sender();
        for before_due in [now, now + 500] {
            assert_eq!(
                process_next(pool, &control, fake.clone(), before_due)
                    .await
                    .unwrap(),
                SendStep::NoEligibleJob
            );
        }
        assert_eq!(fake.calls(), 0);
        assert_eq!(get_job(pool, "job-fractional").await.unwrap().attempts, 0);
        assert_eq!(
            process_next(pool, &control, fake.clone(), now + 501)
                .await
                .unwrap(),
            SendStep::Sent {
                job_id: "job-fractional".into()
            },
        );
        assert_eq!(fake.calls(), 1);
    }

    #[tokio::test]
    async fn sender_defers_both_dst_folds_and_resumes_at_the_local_quiet_end() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let created = utc_ms("2026-11-01T04:00:00Z");
        seed_destination(pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(pool, "job-fold", "account-a", "group-a", "route-a", created).await;
        set_stored_schedule(pool, "job-fold", "2026-11-01T05:00:00Z", "America/New_York").await;
        set_quiet_hours(pool, "01:15", "01:45").await;
        let control = SenderControl::fail_closed();
        enable_sender(pool, &control).await;
        let fake = acknowledging_sender();
        for instant in ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"] {
            assert_eq!(
                process_next(pool, &control, fake.clone(), utc_ms(instant))
                    .await
                    .unwrap(),
                SendStep::NoEligibleJob
            );
        }
        assert_eq!(fake.calls(), 0);
        let deferred = get_job(pool, "job-fold").await.unwrap();
        assert_eq!(deferred.status, QueueState::Queued);
        assert_eq!(deferred.attempts, 0);
        let end = utc_ms("2026-11-01T06:45:00Z");
        assert_eq!(
            process_next(pool, &control, fake.clone(), end)
                .await
                .unwrap(),
            SendStep::Sent {
                job_id: "job-fold".into()
            }
        );
        assert_eq!(fake.calls(), 1);
    }

    #[tokio::test]
    async fn dispatch_clock_recheck_releases_an_unsent_lease_at_the_quiet_boundary() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let boundary = utc_ms("2026-12-03T16:00:00Z");
        seed_destination(pool, "account-a", "group-a", "route-a", 10).await;
        seed_job(
            pool,
            "job-boundary",
            "account-a",
            "group-a",
            "route-a",
            boundary - 10_000,
        )
        .await;
        set_quiet_hours(pool, "23:00", "07:00").await;
        let control = SenderControl::fail_closed();
        enable_sender(pool, &control).await;
        let fake = acknowledging_sender();

        let reads = Arc::new(AtomicUsize::new(0));
        let clock = {
            let reads = reads.clone();
            move || {
                // Cross the boundary after the lease and the blocking task's initial check.
                let now_ms = if reads.fetch_add(1, Ordering::AcqRel) < 4 {
                    boundary - 1
                } else {
                    boundary
                };
                time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms) * 1_000_000)
                    .unwrap()
            }
        };
        assert_eq!(
            super::process_next_with_clock(pool, &control, fake.clone(), clock)
                .await
                .unwrap(),
            SendStep::NoEligibleJob
        );
        assert_eq!(reads.load(Ordering::Acquire), 6);
        assert_eq!(fake.calls(), 0);
        let deferred = get_job(pool, "job-boundary").await.unwrap();
        assert_eq!(deferred.status, QueueState::Queued);
        assert!(deferred.lease_until.is_none());
        assert_eq!(deferred.attempts, 0);
        let released_count: i64 = query_scalar(
            "SELECT COUNT(*) FROM activity_events WHERE event_type='JOB_STATUS_TRANSITION' \
             AND job_id='job-boundary' AND cause='send_not_started'",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(released_count, 1);
        let end = utc_ms("2026-12-04T00:00:00Z");
        assert_eq!(
            process_next(pool, &control, fake.clone(), end)
                .await
                .unwrap(),
            SendStep::Sent {
                job_id: "job-boundary".into()
            }
        );
        assert_eq!(fake.calls(), 1);
    }

    #[tokio::test]
    async fn restart_recovers_only_missed_queued_jobs_after_rearming_and_never_retries_uncertain_sends()
     {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let before_shutdown = utc_ms("2026-12-03T15:50:00Z");
        let restart = utc_ms("2026-12-03T18:00:00Z");
        let quiet_end = utc_ms("2026-12-04T00:00:00Z");
        seed_destination(pool, "account-a", "group-a", "route-a", 10).await;
        set_quiet_hours(pool, "23:00", "07:00").await;
        seed_job(
            pool,
            "job-missed",
            "account-a",
            "group-a",
            "route-a",
            before_shutdown,
        )
        .await;
        set_stored_schedule(
            pool,
            "job-missed",
            "2026-12-03T16:10:00Z",
            "Asia/Ho_Chi_Minh",
        )
        .await;
        seed_job(
            pool,
            "job-future",
            "account-a",
            "group-a",
            "route-a",
            before_shutdown,
        )
        .await;
        set_stored_schedule(
            pool,
            "job-future",
            "2026-12-04T02:00:00Z",
            "Asia/Ho_Chi_Minh",
        )
        .await;
        seed_sent(
            pool,
            "job-already-sent",
            "account-a",
            "group-a",
            "route-a",
            before_shutdown - 30_000,
        )
        .await;
        seed_job(
            pool,
            "job-inflight",
            "account-a",
            "group-a",
            "route-a",
            before_shutdown,
        )
        .await;
        let prior_run = SenderControl::fail_closed();
        enable_sender(pool, &prior_run).await;
        super::claim_job(pool, "job-inflight", &|| {
            time::OffsetDateTime::from_unix_timestamp_nanos(
                i128::from(before_shutdown + 1_000) * 1_000_000,
            )
            .unwrap()
        })
        .await
        .unwrap()
        .unwrap();
        pool.close().await;

        let reopened = crate::db::open_database_at(&database.path).await.unwrap();
        let control = SenderControl::fail_closed();
        control.load_settings_at(&reopened, restart).await.unwrap();
        let fake = acknowledging_sender();
        assert_eq!(
            get_job(&reopened, "job-inflight").await.unwrap().status,
            QueueState::Unknown
        );
        assert_eq!(
            process_next(&reopened, &control, fake.clone(), restart)
                .await
                .unwrap(),
            SendStep::GateClosed
        );
        set_send_gate(&reopened, &control, true).await.unwrap();
        assert_eq!(
            process_next(&reopened, &control, fake.clone(), quiet_end - 1)
                .await
                .unwrap(),
            SendStep::NoEligibleJob
        );
        assert_eq!(fake.calls(), 0);
        assert_eq!(
            process_next(&reopened, &control, fake.clone(), quiet_end)
                .await
                .unwrap(),
            SendStep::Sent {
                job_id: "job-missed".into()
            }
        );
        reopened.close().await;

        let reopened_again = crate::db::open_database_at(&database.path).await.unwrap();
        let control = SenderControl::fail_closed();
        control
            .load_settings_at(&reopened_again, quiet_end + 60_000)
            .await
            .unwrap();
        set_send_gate(&reopened_again, &control, true)
            .await
            .unwrap();
        assert_eq!(
            process_next(&reopened_again, &control, fake.clone(), quiet_end + 60_000)
                .await
                .unwrap(),
            SendStep::NoEligibleJob
        );
        assert_eq!(fake.calls(), 1);
        for (id, state) in [
            ("job-missed", QueueState::Sent),
            ("job-already-sent", QueueState::Sent),
            ("job-inflight", QueueState::Unknown),
            ("job-future", QueueState::Queued),
        ] {
            assert_eq!(get_job(&reopened_again, id).await.unwrap().status, state);
        }
        reopened_again.close().await;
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

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn telegram_route_caps_delayed_dispatch_at_quiet_hours_and_rechecks_revoked_consent() {
        let database = TestDatabase::new().await;
        let pool = &database.pool;
        let control = SenderControl::fail_closed();
        struct QuietBoundaryProvider {
            boundary_ms: i64,
            calls: AtomicUsize,
        }

        impl ProviderSender for QuietBoundaryProvider {
            fn send(
                &self,
                _job: &super::QueueJob,
                telegram: Option<(super::TelegramSendPermission, i64)>,
            ) -> ProviderOutcome {
                let (grant, dispatch_before_ms) = telegram.unwrap();
                assert_eq!(grant.expires_at_ms, None);
                assert_eq!(dispatch_before_ms, self.boundary_ms);
                self.calls.fetch_add(1, Ordering::AcqRel);
                // Sidecar regression covers a membership lookup returning at this cutoff.
                ProviderOutcome::TelegramPollNotReady
            }
        }

        let boundary = utc_ms("2026-12-03T16:00:00Z");
        let fake = Arc::new(QuietBoundaryProvider {
            boundary_ms: boundary,
            calls: AtomicUsize::new(0),
        });
        let account = "telegram:42";
        let group = "-101";
        let route = "route-a";
        let job = "job-telegram";
        seed_destination(pool, account, group, route, 10).await;
        set_quiet_hours(pool, "23:00", "07:00").await;
        sqlx::query("UPDATE accounts SET channel='TELEGRAM', secret_ref='secure-store://fixture' WHERE id=?")
            .bind(account)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE routes SET destination_channel='TELEGRAM' WHERE id=?")
            .bind(route)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO group_permissions(id, channel, account_id, group_id, group_name,
             role, enabled, authorized_at, notes) VALUES ('perm-telegram','TELEGRAM',?,?,'Fixture',
             'DESTINATION',1,'2026-01-01T00:00:00Z','Offline grant')",
        )
        .bind(account)
        .bind(group)
        .execute(pool)
        .await
        .unwrap();
        create_pending_job(
            pool,
            &NewQueueJob {
                id: job.to_owned(),
                deal_id: "deal-sender".to_owned(),
                route_id: route.to_owned(),
                destination_channel: "TELEGRAM".to_owned(),
                destination_account_id: account.to_owned(),
                destination_group_id: group.to_owned(),
                payload_text: "Fixture".to_owned(),
            },
            boundary - 2_000,
        )
        .await
        .unwrap();
        approve_pending_job(pool, job, boundary - 1_000)
            .await
            .unwrap();
        enqueue_approved_job(pool, job, boundary - 500)
            .await
            .unwrap();
        enable_sender(pool, &control).await;

        assert_eq!(
            process_next(pool, &control, fake.clone(), boundary - 1)
                .await
                .unwrap(),
            SendStep::Deferred {
                job_id: job.to_owned(),
            }
        );
        let queued = get_job(pool, job).await.unwrap();
        assert_eq!(queued.status, QueueState::Queued);
        assert_eq!(queued.attempts, 0);
        assert_eq!(
            process_next(pool, &control, fake.clone(), boundary)
                .await
                .unwrap(),
            SendStep::NoEligibleJob,
        );

        {
            let _permissions = control.lock_destination_permissions().await;
            crate::groups::revoke_departed_telegram_group(pool, account, group)
                .await
                .unwrap();
        }
        assert_eq!(
            process_next(pool, &control, fake.clone(), utc_ms("2026-12-04T00:00:00Z"))
                .await
                .unwrap(),
            SendStep::Failed {
                job_id: job.to_owned(),
            }
        );
        let reason: String = query_scalar("SELECT last_error FROM jobs WHERE id=?")
            .bind(job)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(reason, "TELEGRAM_CONSENT_REQUIRED");
        assert_eq!(fake.calls.load(Ordering::Acquire), 1);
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
        assert!(
            !within_rate_limit(&database.pool, &job_a, cap_one, NOW_MS)
                .await
                .unwrap()
        );
        assert!(
            within_rate_limit(&database.pool, &job_b, cap_one, NOW_MS)
                .await
                .unwrap()
        );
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
