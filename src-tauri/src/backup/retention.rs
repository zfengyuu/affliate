use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::store::BackupError;

const RETENTION_POLICY_KEY: &str = "retention_policy";
const RETENTION_LAST_CLEANUP_KEY: &str = "retention_last_cleanup_at";
const DAILY_CADENCE: time::Duration = time::Duration::days(1);
const WEEKLY_CADENCE: time::Duration = time::Duration::days(7);

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CleanupSchedule {
    #[default]
    Manual,
    Daily,
    Weekly,
}

impl CleanupSchedule {
    fn cadence(self) -> Option<time::Duration> {
        match self {
            Self::Manual => None,
            Self::Daily => Some(DAILY_CADENCE),
            Self::Weekly => Some(WEEKLY_CADENCE),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct RetentionPolicy {
    pub source_messages_days: u32,
    pub deals_days: u32,
    pub completed_jobs_days: u32,
    pub activity_events_days: u32,
    #[serde(default)]
    pub schedule: CleanupSchedule,
    pub is_default: bool,
    pub last_cleanup_at: Option<String>,
}

impl RetentionPolicy {
    pub const DEFAULT_SOURCE_MESSAGES_DAYS: u32 = 7;
    pub const DEFAULT_DEALS_DAYS: u32 = 30;
    pub const DEFAULT_COMPLETED_JOBS_DAYS: u32 = 14;
    pub const DEFAULT_ACTIVITY_EVENTS_DAYS: u32 = 30;

    pub fn defaults() -> Self {
        Self {
            source_messages_days: Self::DEFAULT_SOURCE_MESSAGES_DAYS,
            deals_days: Self::DEFAULT_DEALS_DAYS,
            completed_jobs_days: Self::DEFAULT_COMPLETED_JOBS_DAYS,
            activity_events_days: Self::DEFAULT_ACTIVITY_EVENTS_DAYS,
            schedule: CleanupSchedule::Manual,
            is_default: true,
            last_cleanup_at: None,
        }
    }

    fn validate(&self) -> Result<(), BackupError> {
        if [
            self.source_messages_days,
            self.deals_days,
            self.completed_jobs_days,
            self.activity_events_days,
        ]
        .iter()
        .any(|days| !(1..=3_650).contains(days))
        {
            return Err(BackupError::InvalidRetention);
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct RetentionCleanup {
    pub policy: RetentionPolicy,
    pub completed_at: String,
    pub jobs_deleted: u64,
    pub deals_deleted: u64,
    pub source_messages_deleted: u64,
    pub activity_events_deleted: u64,
}

pub async fn get_retention_policy(pool: &SqlitePool) -> Result<RetentionPolicy, BackupError> {
    let policy_json: Option<String> =
        sqlx::query_scalar("SELECT json_value FROM app_settings WHERE key = ?")
            .bind(RETENTION_POLICY_KEY)
            .fetch_optional(pool)
            .await?;
    let mut policy = match policy_json {
        Some(json) => {
            let mut policy: RetentionPolicy =
                serde_json::from_str(&json).map_err(|_| BackupError::InvalidRetention)?;
            policy.is_default = false;
            policy.last_cleanup_at = None;
            policy
        }
        None => RetentionPolicy::defaults(),
    };
    policy.validate()?;
    let last_cleanup_at: Option<String> =
        sqlx::query_scalar("SELECT json_value FROM app_settings WHERE key = ?")
            .bind(RETENTION_LAST_CLEANUP_KEY)
            .fetch_optional(pool)
            .await?;
    policy.last_cleanup_at =
        last_cleanup_at.and_then(|value| serde_json::from_str::<String>(&value).ok());
    Ok(policy)
}

pub async fn set_retention_policy(
    pool: &SqlitePool,
    mut policy: RetentionPolicy,
) -> Result<RetentionPolicy, BackupError> {
    policy.validate()?;
    policy.is_default = false;
    policy.last_cleanup_at = None;
    let json = serde_json::to_string(&policy).map_err(|_| BackupError::InvalidRetention)?;
    sqlx::query(
        "INSERT INTO app_settings (key,json_value,updated_at) \
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
         ON CONFLICT(key) DO UPDATE SET json_value=excluded.json_value,updated_at=excluded.updated_at",
    )
    .bind(RETENTION_POLICY_KEY)
    .bind(json)
    .execute(pool)
    .await?;
    get_retention_policy(pool).await
}

pub async fn run_retention_cleanup(pool: &SqlitePool) -> Result<RetentionCleanup, BackupError> {
    let policy = get_retention_policy(pool).await?;
    run_retention_cleanup_with_policy(pool, policy, OffsetDateTime::now_utc()).await
}

/// Runs automatic cleanup only when an opted-in cadence is due. The timestamp
/// argument makes schedule boundaries deterministic in tests.
pub async fn run_retention_cleanup_if_due_at(
    pool: &SqlitePool,
    now: OffsetDateTime,
) -> Result<Option<RetentionCleanup>, BackupError> {
    let policy = get_retention_policy(pool).await?;
    let Some(cadence) = policy.schedule.cadence() else {
        return Ok(None);
    };
    let due = match policy.last_cleanup_at.as_deref() {
        None => true,
        Some(last_cleanup_at) => {
            let previous = OffsetDateTime::parse(last_cleanup_at, &Rfc3339)
                .map_err(|_| BackupError::InvalidRetention)?;
            now - previous >= cadence
        }
    };
    if !due {
        return Ok(None);
    }
    run_retention_cleanup_with_policy(pool, policy, now)
        .await
        .map(Some)
}

pub async fn run_retention_cleanup_if_due(
    pool: &SqlitePool,
) -> Result<Option<RetentionCleanup>, BackupError> {
    run_retention_cleanup_if_due_at(pool, OffsetDateTime::now_utc()).await
}

/// Polls while the desktop process is alive. The scheduler never deletes data
/// for MANUAL policies; due checks are repeated after errors on the next poll.
pub fn start_retention_scheduler(pool: SqlitePool) {
    tauri::async_runtime::spawn(async move {
        let mut poll = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            poll.tick().await;
            if run_retention_cleanup_if_due(&pool).await.is_err() {
                // Do not log database errors that may contain paths or values.
                log::warn!("Scheduled retention cleanup could not complete.");
            }
        }
    });
}

async fn run_retention_cleanup_with_policy(
    pool: &SqlitePool,
    policy: RetentionPolicy,
    now: OffsetDateTime,
) -> Result<RetentionCleanup, BackupError> {
    let completed_at = now
        .format(&Rfc3339)
        .map_err(|_| BackupError::InvalidRetention)?;
    let mut transaction = pool.begin().await?;

    let result = async {
        let jobs_deleted = sqlx::query(
            "DELETE FROM jobs WHERE status IN ('SENT','CANCELLED','FATAL_FAILED') \
             AND julianday(created_at) < julianday('now', ?)",
        )
        .bind(format!("-{} days", policy.completed_jobs_days))
        .execute(&mut *transaction)
        .await?
        .rows_affected();

        let deals_deleted = sqlx::query(
            "DELETE FROM deals WHERE julianday(created_at) < julianday('now', ?) \
             AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.deal_id=deals.id)",
        )
        .bind(format!("-{} days", policy.deals_days))
        .execute(&mut *transaction)
        .await?
        .rows_affected();

        let source_messages_deleted = sqlx::query(
            "DELETE FROM source_messages WHERE julianday(received_at) < julianday('now', ?)",
        )
        .bind(format!("-{} days", policy.source_messages_days))
        .execute(&mut *transaction)
        .await?
        .rows_affected();

        let activity_events_deleted = sqlx::query(
            "DELETE FROM activity_events WHERE julianday(created_at) < julianday('now', ?)",
        )
        .bind(format!("-{} days", policy.activity_events_days))
        .execute(&mut *transaction)
        .await?
        .rows_affected();

        sqlx::query(
            "INSERT INTO app_settings(key,json_value,updated_at) \
             VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
             ON CONFLICT(key) DO UPDATE SET json_value=excluded.json_value,updated_at=excluded.updated_at",
        )
        .bind(RETENTION_LAST_CLEANUP_KEY)
        .bind(serde_json::to_string(&completed_at).map_err(|_| BackupError::InvalidRetention)?)
        .execute(&mut *transaction)
        .await?;

        Ok::<_, BackupError>((jobs_deleted, deals_deleted, source_messages_deleted, activity_events_deleted))
    }
    .await;

    let (jobs_deleted, deals_deleted, source_messages_deleted, activity_events_deleted) =
        match result {
            Ok(counts) => {
                transaction.commit().await?;
                counts
            }
            Err(error) => {
                transaction.rollback().await?;
                return Err(error);
            }
        };

    let mut policy = policy;
    policy.last_cleanup_at = Some(completed_at.clone());
    Ok(RetentionCleanup {
        policy,
        completed_at,
        jobs_deleted,
        deals_deleted,
        source_messages_deleted,
        activity_events_deleted,
    })
}
