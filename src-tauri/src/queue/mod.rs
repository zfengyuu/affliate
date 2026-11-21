//! Durable per-destination publish queue.
//!
//! A queue row is moved to SENDING before a worker can call a provider. If the worker
//! disappears while that lease is active, the row becomes UNKNOWN and is never claimed
//! again until an operator explicitly reconciles it.

use std::{error::Error, fmt};

use sqlx::{Row, Sqlite, SqlitePool, sqlite::SqliteRow};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

const MAX_LEASE_TTL_MS: i64 = 15 * 60 * 1_000;

pub mod sender;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QueueState {
    PendingReview,
    Approved,
    Queued,
    Sending,
    Sent,
    Failed,
    Unknown,
    Skipped,
    Cancelled,
}

impl QueueState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PendingReview => "PENDING_REVIEW",
            Self::Approved => "APPROVED",
            Self::Queued => "QUEUED",
            Self::Sending => "SENDING",
            Self::Sent => "SENT",
            Self::Failed => "FAILED",
            Self::Unknown => "UNKNOWN",
            Self::Skipped => "SKIPPED",
            Self::Cancelled => "CANCELLED",
        }
    }

    fn parse(value: &str) -> Result<Self, QueueError> {
        match value {
            "PENDING_REVIEW" => Ok(Self::PendingReview),
            "APPROVED" => Ok(Self::Approved),
            "QUEUED" => Ok(Self::Queued),
            "SENDING" => Ok(Self::Sending),
            "SENT" => Ok(Self::Sent),
            "FAILED" => Ok(Self::Failed),
            "UNKNOWN" => Ok(Self::Unknown),
            "SKIPPED" => Ok(Self::Skipped),
            "CANCELLED" => Ok(Self::Cancelled),
            _ => Err(QueueError::InvalidStoredState),
        }
    }
}

#[derive(Debug)]
pub enum QueueError {
    Database(sqlx::Error),
    Conflict,
    InvalidInput,
    InvalidStoredState,
    NotFound,
    InvalidTransition { current: QueueState },
    StaleLease,
}

impl fmt::Display for QueueError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(_) => formatter.write_str("queue database operation failed"),
            Self::Conflict => formatter.write_str("queue item conflicts with an existing item"),
            Self::InvalidInput => formatter.write_str("queue input is invalid"),
            Self::InvalidStoredState => formatter.write_str("stored queue state is invalid"),
            Self::NotFound => formatter.write_str("queue item was not found"),
            Self::InvalidTransition { current } => {
                write!(
                    formatter,
                    "queue item cannot transition from {}",
                    current.as_str()
                )
            }
            Self::StaleLease => formatter.write_str("queue lease is stale or no longer owned"),
        }
    }
}

impl Error for QueueError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}

impl From<sqlx::Error> for QueueError {
    fn from(error: sqlx::Error) -> Self {
        let is_conflict = match &error {
            sqlx::Error::Database(database_error) => {
                database_error.is_unique_violation()
                    || database_error.is_foreign_key_violation()
                    || database_error.is_check_violation()
            }
            _ => false,
        };
        if is_conflict {
            Self::Conflict
        } else {
            Self::Database(error)
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueueJob {
    pub id: String,
    pub deal_id: String,
    pub route_id: String,
    pub destination_channel: String,
    pub destination_account_id: String,
    pub destination_group_id: String,
    pub status: QueueState,
    pub payload_text: String,
    pub scheduled_at: Option<String>,
    pub schedule_timezone: Option<String>,
    pub lease_until: Option<String>,
    pub attempts: i64,
    pub sent_at: Option<String>,
    pub external_sent_message_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug)]
pub struct NewQueueJob {
    pub id: String,
    pub deal_id: String,
    pub route_id: String,
    pub destination_channel: String,
    pub destination_account_id: String,
    pub destination_group_id: String,
    pub payload_text: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueueLease {
    pub job: QueueJob,
    /// Opaque capability required to complete or fail this exact lease.
    pub token: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ManualResolution {
    ConfirmedSent { external_message_id: Option<String> },
    ConfirmedNotSent { reason: String },
}

/// Inserts a review item durably. The primary key is caller supplied so retries can reuse the
/// same ID and fail closed instead of silently creating a second destination send.
pub async fn create_pending_job(
    pool: &SqlitePool,
    input: &NewQueueJob,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(&input.id)?;
    validate_id(&input.deal_id)?;
    validate_id(&input.route_id)?;
    validate_id(&input.destination_channel)?;
    validate_id(&input.destination_account_id)?;
    validate_id(&input.destination_group_id)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    sqlx::query(
        "INSERT INTO jobs (id, deal_id, route_id, destination_channel, destination_account_id, \
         destination_group_id, status, payload_text, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?)",
    )
    .bind(&input.id)
    .bind(&input.deal_id)
    .bind(&input.route_id)
    .bind(&input.destination_channel)
    .bind(&input.destination_account_id)
    .bind(&input.destination_group_id)
    .bind(&input.payload_text)
    .bind(&now)
    .bind(&now)
    .execute(&mut *transaction)
    .await?;
    let job = load_job_tx(&mut transaction, &input.id).await?;
    transaction.commit().await?;
    Ok(job)
}

pub async fn get_job(pool: &SqlitePool, id: &str) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    let row = sqlx::query("SELECT * FROM jobs WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or(QueueError::NotFound)?;
    decode_job(row)
}

pub async fn approve_pending_job(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    transition(
        pool,
        id,
        QueueState::PendingReview,
        QueueState::Approved,
        now_ms,
    )
    .await
}

pub async fn enqueue_approved_job(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    transition(pool, id, QueueState::Approved, QueueState::Queued, now_ms).await
}

/// Approves and queues every pending destination for a deal in one transaction.
/// The caller must supply an explicit allow decision before reaching this function.
pub async fn approve_deal_jobs(
    pool: &SqlitePool,
    deal_id: &str,
    schedule: Option<&crate::scheduler::ScheduleDetails>,
    now_ms: i64,
) -> Result<u64, QueueError> {
    validate_id(deal_id)?;
    let validated_schedule = schedule
        .map(|value| {
            crate::scheduler::validate_schedule(
                &value.scheduled_at,
                &value.schedule_timezone,
                now_ms,
            )
        })
        .transpose()?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;

    let deal_status = sqlx::query_scalar::<_, String>("SELECT status FROM deals WHERE id = ?")
        .bind(deal_id)
        .fetch_optional(&mut *transaction)
        .await?
        .ok_or(QueueError::NotFound)?;
    if !matches!(deal_status.as_str(), "NEEDS_REVIEW" | "APPROVED") {
        return Err(QueueError::InvalidTransition {
            current: QueueState::parse(&deal_status)?,
        });
    }
    let job_ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM jobs WHERE deal_id = ? AND status = 'PENDING_REVIEW' ORDER BY id",
    )
    .bind(deal_id)
    .fetch_all(&mut *transaction)
    .await?;
    if job_ids.is_empty() {
        return Err(QueueError::NotFound);
    }

    for job_id in &job_ids {
        let approved = sqlx::query(
            "UPDATE jobs SET status = 'APPROVED', updated_at = ? WHERE id = ? AND status = 'PENDING_REVIEW'",
        )
        .bind(&now)
        .bind(job_id)
        .execute(&mut *transaction)
        .await?;
        if approved.rows_affected() != 1 {
            return Err(QueueError::Conflict);
        }

        let queued = sqlx::query(
            "UPDATE jobs SET status = 'QUEUED', scheduled_at = ?, schedule_timezone = ?, updated_at = ? \
             WHERE id = ? AND status = 'APPROVED'",
        )
        .bind(validated_schedule.as_ref().map(|value| value.scheduled_at.as_str()))
        .bind(validated_schedule.as_ref().map(|value| value.schedule_timezone.as_str()))
        .bind(&now)
        .bind(job_id)
        .execute(&mut *transaction)
        .await?;
        if queued.rows_affected() != 1 {
            return Err(QueueError::Conflict);
        }
    }

    let deal_update = sqlx::query(
        "UPDATE deals SET status = 'QUEUED', updated_at = ? WHERE id = ? AND status IN ('NEEDS_REVIEW','APPROVED')",
    )
    .bind(&now)
    .bind(deal_id)
    .execute(&mut *transaction)
    .await?;
    if deal_update.rows_affected() != 1 {
        return Err(QueueError::Conflict);
    }
    transaction.commit().await?;
    Ok(job_ids.len() as u64)
}

pub async fn skip_deal_jobs(
    pool: &SqlitePool,
    deal_id: &str,
    now_ms: i64,
) -> Result<(), QueueError> {
    validate_id(deal_id)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE jobs SET status = 'SKIPPED', updated_at = ? WHERE deal_id = ? AND status = 'PENDING_REVIEW'",
    )
    .bind(&now)
    .bind(deal_id)
    .execute(&mut *transaction)
    .await?;
    if result.rows_affected() == 0 {
        return Err(QueueError::NotFound);
    }
    let deal = sqlx::query(
        "UPDATE deals SET status = 'SKIPPED', updated_at = ? WHERE id = ? AND status IN ('NEEDS_REVIEW','APPROVED')",
    )
    .bind(&now)
    .bind(deal_id)
    .execute(&mut *transaction)
    .await?;
    if deal.rows_affected() != 1 {
        return Err(QueueError::Conflict);
    }
    transaction.commit().await?;
    Ok(())
}

pub async fn undo_skipped_deal(
    pool: &SqlitePool,
    deal_id: &str,
    expected_updated_at: &str,
    now_ms: i64,
) -> Result<(), QueueError> {
    validate_id(deal_id)?;
    validate_id(expected_updated_at)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let deal = sqlx::query(
        "UPDATE deals SET status = 'NEEDS_REVIEW', updated_at = ? \
         WHERE id = ? AND status = 'SKIPPED' AND updated_at = ?",
    )
    .bind(&now)
    .bind(deal_id)
    .bind(expected_updated_at)
    .execute(&mut *transaction)
    .await?;
    if deal.rows_affected() != 1 {
        return Err(QueueError::Conflict);
    }
    let jobs = sqlx::query(
        "UPDATE jobs SET status = 'PENDING_REVIEW', updated_at = ? \
         WHERE deal_id = ? AND status = 'SKIPPED' AND updated_at = ?",
    )
    .bind(&now)
    .bind(deal_id)
    .bind(expected_updated_at)
    .execute(&mut *transaction)
    .await?;
    if jobs.rows_affected() == 0 {
        return Err(QueueError::Conflict);
    }
    transaction.commit().await?;
    Ok(())
}

/// Simulates a completed send only for an opted-in local MOCK test account. No provider is called.
pub async fn simulate_mock_send(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let destination = sqlx::query(
        "SELECT j.destination_channel, j.destination_account_id, a.is_test_account \
         FROM jobs AS j LEFT JOIN accounts AS a ON a.id = j.destination_account_id WHERE j.id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(QueueError::NotFound)?;
    let channel: String = destination.try_get("destination_channel")?;
    let is_test_account: Option<i64> = destination.try_get("is_test_account")?;
    if channel != "MOCK" || is_test_account != Some(1) {
        return Err(QueueError::InvalidInput);
    }
    let result = sqlx::query(
        "UPDATE jobs SET status = 'SENT', sent_at = ?, updated_at = ? \
         WHERE id = ? AND destination_channel = 'MOCK' AND status = 'QUEUED' \
           AND (scheduled_at IS NULL OR scheduled_at <= ?)",
    )
    .bind(&now)
    .bind(&now)
    .bind(id)
    .bind(&now)
    .execute(&mut *transaction)
    .await?;
    if result.rows_affected() == 0 {
        return Err(current_transition_error(&mut transaction, id).await?);
    }
    let job = load_job_tx(&mut transaction, id).await?;
    transaction.commit().await?;
    Ok(job)
}

/// Cancellation is deliberately restricted to items that have not left review.
pub async fn cancel_pending_job(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    transition(
        pool,
        id,
        QueueState::PendingReview,
        QueueState::Cancelled,
        now_ms,
    )
    .await
}

/// Atomically leases exactly one QUEUED job. A single UPDATE ... RETURNING statement serializes
/// concurrent SQLite workers; there is no read-then-write window where two workers can claim it.
pub async fn claim_next(
    pool: &SqlitePool,
    now_ms: i64,
    lease_ttl_ms: i64,
) -> Result<Option<QueueLease>, QueueError> {
    if lease_ttl_ms <= 0 || lease_ttl_ms > MAX_LEASE_TTL_MS {
        return Err(QueueError::InvalidInput);
    }
    let lease_until_ms = now_ms
        .checked_add(lease_ttl_ms)
        .ok_or(QueueError::InvalidInput)?;
    let now = format_timestamp(now_ms)?;
    let lease_until = format_timestamp(lease_until_ms)?;
    let token = Uuid::new_v4().to_string();
    let mut transaction = pool.begin().await?;
    let row = sqlx::query(
        "UPDATE jobs SET status = 'SENDING', lease_until = ?, lease_until_ms = ?, lease_token = ?, \
         attempts = attempts + 1, updated_at = ? \
         WHERE id = (SELECT id FROM jobs WHERE status = 'QUEUED' \
             AND (scheduled_at IS NULL OR scheduled_at <= ?) ORDER BY created_at, id LIMIT 1) \
         AND status = 'QUEUED' RETURNING *",
    )
    .bind(&lease_until)
    .bind(lease_until_ms)
    .bind(&token)
    .bind(&now)
    .bind(&now)
    .fetch_optional(&mut *transaction)
    .await?;
    transaction.commit().await?;
    row.map(|row| {
        Ok(QueueLease {
            job: decode_job(row)?,
            token,
        })
    })
    .transpose()
}

pub async fn mark_sent(
    pool: &SqlitePool,
    id: &str,
    lease_token: &str,
    external_message_id: Option<&str>,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    validate_id(lease_token)?;
    if let Some(message_id) = external_message_id {
        validate_id(message_id)?;
    }
    update_leased_job(
        pool,
        id,
        lease_token,
        LeaseCompletion::Sent(external_message_id),
        now_ms,
    )
    .await
}

/// Records a provider rejection only when it confirms that no message was delivered.
pub async fn mark_confirmed_failure(
    pool: &SqlitePool,
    id: &str,
    lease_token: &str,
    reason: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    validate_id(lease_token)?;
    if reason.trim().is_empty() || reason.len() > 1_000 {
        return Err(QueueError::InvalidInput);
    }
    update_leased_job(
        pool,
        id,
        lease_token,
        LeaseCompletion::Failed(reason),
        now_ms,
    )
    .await
}

/// A confirmed failure can be deliberately retried. UNKNOWN and SENDING are not retryable.
pub async fn retry_confirmed_failure(
    pool: &SqlitePool,
    id: &str,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    transition(pool, id, QueueState::Failed, QueueState::Queued, now_ms).await
}

/// Converts expired sends to UNKNOWN and discards the expired lease token. Nothing in UNKNOWN
/// is eligible for claim/retry until a human records a definitive result.
pub async fn expire_leases(pool: &SqlitePool, now_ms: i64) -> Result<u64, QueueError> {
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE jobs SET status = 'UNKNOWN', lease_until = NULL, lease_until_ms = NULL, lease_token = NULL, \
         last_error = 'Lease expired; delivery outcome requires manual reconciliation', updated_at = ? \
         WHERE status = 'SENDING' AND lease_until_ms <= ?",
    )
    .bind(&now)
    .bind(now_ms)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(result.rows_affected())
}

/// Records an operator's definitive reconciliation of UNKNOWN. No automatic retry path exists
/// for UNKNOWN; a confirmed-not-sent result becomes FAILED and can then be explicitly retried.
pub async fn reconcile_unknown(
    pool: &SqlitePool,
    id: &str,
    resolution: &ManualResolution,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result = match resolution {
        ManualResolution::ConfirmedSent {
            external_message_id,
        } => {
            if let Some(message_id) = external_message_id.as_deref() {
                validate_id(message_id)?;
            }
            sqlx::query(
                "UPDATE jobs SET status = 'SENT', sent_at = ?, external_sent_message_id = ?, \
                 last_error = NULL, updated_at = ? WHERE id = ? AND status = 'UNKNOWN'",
            )
            .bind(&now)
            .bind(external_message_id)
            .bind(&now)
            .bind(id)
            .execute(&mut *transaction)
            .await?
        }
        ManualResolution::ConfirmedNotSent { reason } => {
            if reason.trim().is_empty() || reason.len() > 1_000 {
                return Err(QueueError::InvalidInput);
            }
            sqlx::query(
                "UPDATE jobs SET status = 'FAILED', last_error = ?, updated_at = ? \
                 WHERE id = ? AND status = 'UNKNOWN'",
            )
            .bind(reason)
            .bind(&now)
            .bind(id)
            .execute(&mut *transaction)
            .await?
        }
    };
    if result.rows_affected() == 0 {
        return Err(current_transition_error(&mut transaction, id).await?);
    }
    let job = load_job_tx(&mut transaction, id).await?;
    transaction.commit().await?;
    Ok(job)
}

enum LeaseCompletion<'a> {
    Sent(Option<&'a str>),
    Failed(&'a str),
}

async fn update_leased_job(
    pool: &SqlitePool,
    id: &str,
    lease_token: &str,
    completion: LeaseCompletion<'_>,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let is_sent = matches!(&completion, LeaseCompletion::Sent(_));
    let result = match completion {
        LeaseCompletion::Sent(external_message_id) => {
            sqlx::query(
                "UPDATE jobs SET status = 'SENT', lease_until = NULL, lease_until_ms = NULL, lease_token = NULL, \
                 sent_at = ?, external_sent_message_id = ?, last_error = NULL, updated_at = ? \
                 WHERE id = ? AND status = 'SENDING' AND lease_token = ?",
            )
            .bind(&now)
            .bind(external_message_id)
            .bind(&now)
            .bind(id)
            .bind(lease_token)
            .execute(&mut *transaction)
            .await?
        }
        LeaseCompletion::Failed(reason) => {
            sqlx::query(
                "UPDATE jobs SET status = 'FAILED', lease_until = NULL, lease_until_ms = NULL, lease_token = NULL, \
                 last_error = ?, updated_at = ? WHERE id = ? AND status = 'SENDING' AND lease_token = ?",
            )
            .bind(reason)
            .bind(&now)
            .bind(id)
            .bind(lease_token)
            .execute(&mut *transaction)
            .await?
        }
    };
    if result.rows_affected() == 0 {
        let exists: Option<String> = sqlx::query_scalar("SELECT id FROM jobs WHERE id = ?")
            .bind(id)
            .fetch_optional(&mut *transaction)
            .await?;
        transaction.rollback().await?;
        return Err(if exists.is_some() {
            QueueError::StaleLease
        } else {
            QueueError::NotFound
        });
    }
    let job = load_job_tx(&mut transaction, id).await?;
    if is_sent {
        let details = serde_json::json!({
            "job_id": job.id,
            "destination_channel": job.destination_channel,
            "destination_account_id": job.destination_account_id,
            "destination_group_id": job.destination_group_id,
            "external_message_id": job.external_sent_message_id,
        });
        sqlx::query(
            "INSERT INTO activity_events(id, severity, component, event_type, message, details, created_at) \
             VALUES(?, 'INFO', 'queue.sender', 'DESTINATION_ACK', 'Provider acknowledged destination send', ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(serde_json::to_string(&details).map_err(|_| QueueError::InvalidInput)?)
        .bind(&now)
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    Ok(job)
}

async fn transition(
    pool: &SqlitePool,
    id: &str,
    expected: QueueState,
    next: QueueState,
    now_ms: i64,
) -> Result<QueueJob, QueueError> {
    validate_id(id)?;
    let now = format_timestamp(now_ms)?;
    let mut transaction = pool.begin().await?;
    let result =
        sqlx::query("UPDATE jobs SET status = ?, updated_at = ? WHERE id = ? AND status = ?")
            .bind(next.as_str())
            .bind(&now)
            .bind(id)
            .bind(expected.as_str())
            .execute(&mut *transaction)
            .await?;
    if result.rows_affected() == 0 {
        return Err(current_transition_error(&mut transaction, id).await?);
    }
    let job = load_job_tx(&mut transaction, id).await?;
    transaction.commit().await?;
    Ok(job)
}

async fn current_transition_error(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    id: &str,
) -> Result<QueueError, QueueError> {
    let current = sqlx::query_scalar::<_, String>("SELECT status FROM jobs WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut **transaction)
        .await?;
    match current {
        Some(value) => Ok(QueueError::InvalidTransition {
            current: QueueState::parse(&value)?,
        }),
        None => Ok(QueueError::NotFound),
    }
}

async fn load_job_tx(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    id: &str,
) -> Result<QueueJob, QueueError> {
    let row = sqlx::query("SELECT * FROM jobs WHERE id = ?")
        .bind(id)
        .fetch_one(&mut **transaction)
        .await?;
    decode_job(row)
}

fn decode_job(row: SqliteRow) -> Result<QueueJob, QueueError> {
    Ok(QueueJob {
        id: row.try_get("id")?,
        deal_id: row.try_get("deal_id")?,
        route_id: row.try_get("route_id")?,
        destination_channel: row.try_get("destination_channel")?,
        destination_account_id: row.try_get("destination_account_id")?,
        destination_group_id: row.try_get("destination_group_id")?,
        status: QueueState::parse(&row.try_get::<String, _>("status")?)?,
        payload_text: row.try_get("payload_text")?,
        scheduled_at: row.try_get("scheduled_at")?,
        schedule_timezone: row.try_get("schedule_timezone")?,
        lease_until: row.try_get("lease_until")?,
        attempts: row.try_get("attempts")?,
        sent_at: row.try_get("sent_at")?,
        external_sent_message_id: row.try_get("external_sent_message_id")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn validate_id(value: &str) -> Result<(), QueueError> {
    if value.trim().is_empty() || value.len() > 512 || value.chars().any(char::is_control) {
        Err(QueueError::InvalidInput)
    } else {
        Ok(())
    }
}

fn format_timestamp(timestamp_ms: i64) -> Result<String, QueueError> {
    if timestamp_ms < 0 {
        return Err(QueueError::InvalidInput);
    }
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(timestamp_ms) * 1_000_000)
        .map_err(|_| QueueError::InvalidInput)?
        .format(&Rfc3339)
        .map_err(|_| QueueError::InvalidInput)
}

pub fn current_time_ms() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod p06_t05_queue_tests {
    use std::{fs, path::PathBuf};

    use sqlx::{SqlitePool, query_scalar};
    use uuid::Uuid;

    use super::{
        QueueError, QueueState, approve_deal_jobs, create_pending_job, get_job, simulate_mock_send,
        skip_deal_jobs, undo_skipped_deal,
    };

    struct Fixture {
        path: PathBuf,
        pool: SqlitePool,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    async fn fixture() -> Fixture {
        let path = std::env::temp_dir()
            .join("bonbon-p06-t05-queue-tests")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&path).expect("create isolated P06-T05 fixture directory");
        let pool = crate::db::open_database_at(&path)
            .await
            .expect("open P06-T05 fixture database");
        sqlx::query(
            "INSERT INTO accounts(id,channel,display_name,status,is_test_account,created_at) \
             VALUES('mock-account','MOCK','Local test target','ONLINE',1,'2026-11-21T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("insert explicit mock test account");
        sqlx::query(
            "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel, \
             destination_group_id,enabled,created_at,updated_at) \
             VALUES('route-fixture','Mock route','MOCK','source','MOCK','destination',1, \
             '2026-11-21T00:00:00Z','2026-11-21T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("insert mock route");
        sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,original_caption, \
             status,created_at,updated_at) VALUES('deal-fixture','https://shop.invalid/p/1', \
             'https://shop.invalid/p/1','shop','1','Prepared fixture caption','NEEDS_REVIEW', \
             '2026-11-21T00:00:00Z','2026-11-21T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("insert review deal");
        let fixture = Fixture { path, pool };
        for (id, group) in [("job-a", "destination-a"), ("job-b", "destination-b")] {
            let job = super::NewQueueJob {
                id: id.to_owned(),
                deal_id: "deal-fixture".to_owned(),
                route_id: "route-fixture".to_owned(),
                destination_channel: "MOCK".to_owned(),
                destination_account_id: "mock-account".to_owned(),
                destination_group_id: group.to_owned(),
                payload_text: "Prepared fixture caption".to_owned(),
            };
            create_pending_job(&fixture.pool, &job, 1_000)
                .await
                .expect("create pending mock destination");
        }
        fixture
    }

    #[tokio::test]
    async fn explicit_review_queue_is_atomic_and_mock_send_never_calls_a_provider() {
        let fixture = fixture().await;
        let queued = approve_deal_jobs(&fixture.pool, "deal-fixture", None, 2_000)
            .await
            .expect("approve and enqueue every pending destination");
        assert_eq!(queued, 2);
        let status: String = query_scalar("SELECT status FROM deals WHERE id='deal-fixture'")
            .fetch_one(&fixture.pool)
            .await
            .expect("read deal state");
        assert_eq!(status, "QUEUED");

        let sent = simulate_mock_send(&fixture.pool, "job-a", 3_000)
            .await
            .expect("simulate one opted-in local MOCK send");
        assert_eq!(sent.status, QueueState::Sent);
        assert_eq!(sent.external_sent_message_id, None);
    }

    #[tokio::test]
    async fn scheduled_jobs_are_persisted_and_not_claimable_before_their_due_time() {
        let fixture = fixture().await;
        let schedule = crate::scheduler::validate_schedule(
            "2099-05-01T12:00:00Z",
            crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE,
            2_000,
        )
        .expect("validate future UTC time");
        approve_deal_jobs(&fixture.pool, "deal-fixture", Some(&schedule), 2_000)
            .await
            .expect("queue scheduled destinations");

        let job = get_job(&fixture.pool, "job-a")
            .await
            .expect("load scheduled job");
        assert_eq!(job.status, QueueState::Queued);
        assert_eq!(job.scheduled_at.as_deref(), Some("2099-05-01T12:00:00Z"));
        assert_eq!(
            job.schedule_timezone.as_deref(),
            Some(crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE)
        );
        let invalid_pair =
            sqlx::query("UPDATE jobs SET schedule_timezone = NULL WHERE id = 'job-a'")
                .execute(&fixture.pool)
                .await;
        assert!(
            invalid_pair.is_err(),
            "schedule timestamp and timezone stay paired"
        );
        let lease = super::claim_next(&fixture.pool, 3_000, 5_000)
            .await
            .expect("claim check should succeed");
        assert!(lease.is_none(), "future job must remain unclaimed");
    }

    #[tokio::test]
    async fn skip_and_undo_restore_only_the_current_review_decision() {
        let fixture = fixture().await;
        skip_deal_jobs(&fixture.pool, "deal-fixture", 2_000)
            .await
            .expect("skip pending review destinations");
        let skipped_at: String =
            query_scalar("SELECT updated_at FROM deals WHERE id='deal-fixture'")
                .fetch_one(&fixture.pool)
                .await
                .expect("read skip timestamp");
        undo_skipped_deal(&fixture.pool, "deal-fixture", &skipped_at, 3_000)
            .await
            .expect("undo the matching skip decision");
        assert_eq!(
            get_job(&fixture.pool, "job-a")
                .await
                .expect("load restored review job")
                .status,
            QueueState::PendingReview
        );
        assert!(matches!(
            undo_skipped_deal(&fixture.pool, "deal-fixture", &skipped_at, 4_000).await,
            Err(QueueError::Conflict)
        ));
    }

    #[tokio::test]
    async fn mock_send_rejects_non_mock_or_unflagged_test_destinations() {
        let fixture = fixture().await;
        approve_deal_jobs(&fixture.pool, "deal-fixture", None, 2_000)
            .await
            .expect("queue mock jobs");
        sqlx::query("UPDATE jobs SET destination_channel='TELEGRAM' WHERE id='job-a'")
            .execute(&fixture.pool)
            .await
            .expect("change fixture channel to prove the mock gate");
        assert!(matches!(
            simulate_mock_send(&fixture.pool, "job-a", 3_000).await,
            Err(QueueError::InvalidInput)
        ));
    }
}
