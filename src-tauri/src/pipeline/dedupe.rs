//! Account- and group-scoped inbound deduplication using durable inbox and deal history.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::{Arc, Mutex as StdMutex, OnceLock, Weak},
    time::Duration,
};

use sqlx::{Sqlite, SqlitePool, Transaction};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use super::processor::ProductCandidate;

const MAX_DEDUPE_WINDOW_SECONDS: u64 = 365 * 24 * 60 * 60;

/// A validated, explicit lookback window. There is intentionally no default policy.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DedupePolicy {
    window_seconds: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DedupePolicyError {
    WindowOutOfRange,
}

impl fmt::Display for DedupePolicyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("dedupe window must be whole seconds between 1 and 365 days")
    }
}

impl std::error::Error for DedupePolicyError {}

impl DedupePolicy {
    pub fn new(window: Duration) -> Result<Self, DedupePolicyError> {
        let window_seconds = window.as_secs();
        if window_seconds == 0
            || window_seconds > MAX_DEDUPE_WINDOW_SECONDS
            || window.subsec_nanos() != 0
        {
            return Err(DedupePolicyError::WindowOutOfRange);
        }
        Ok(Self { window_seconds })
    }

    pub fn window_seconds(self) -> u64 {
        self.window_seconds
    }
}

/// Inclusive UTC bounds derived from the event timestamp and explicit policy.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DedupeWindow {
    start_at: String,
    end_at: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DuplicateSource {
    ProviderEvent,
    RecentContent,
}

pub async fn window_for_event(
    pool: &SqlitePool,
    received_at: &str,
    policy: DedupePolicy,
) -> Result<Option<DedupeWindow>, sqlx::Error> {
    let lookback = format!("-{} seconds", policy.window_seconds());
    let lookahead = format!("+{} seconds", policy.window_seconds());
    let (start_at, end_at): (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?, ?), \
                strftime('%Y-%m-%dT%H:%M:%fZ', ?, ?)",
    )
    .bind(received_at)
    .bind(lookback)
    .bind(received_at)
    .bind(lookahead)
    .fetch_one(pool)
    .await?;
    Ok(start_at
        .zip(end_at)
        .map(|(start_at, end_at)| DedupeWindow { start_at, end_at }))
}

pub async fn is_own_account_sender(
    pool: &SqlitePool,
    account_id: &str,
    sender_id: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM accounts \
         WHERE id = ? AND external_account_id IS NOT NULL AND external_account_id = ?)",
    )
    .bind(account_id)
    .bind(sender_id)
    .fetch_one(pool)
    .await
}

pub async fn is_own_account_sender_in_transaction(
    transaction: &mut Transaction<'_, Sqlite>,
    account_id: &str,
    sender_id: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM accounts \
         WHERE id = ? AND external_account_id IS NOT NULL AND external_account_id = ?)",
    )
    .bind(account_id)
    .bind(sender_id)
    .fetch_one(&mut **transaction)
    .await
}

pub async fn find_duplicate_source_event(
    pool: &SqlitePool,
    account_id: &str,
    group_id: &str,
    external_message_id: &str,
    content_hash: &str,
    window: &DedupeWindow,
) -> Result<Option<DuplicateSource>, sqlx::Error> {
    let provider_event_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM source_messages \
         WHERE account_id = ? AND group_id = ? AND external_message_id = ?)",
    )
    .bind(account_id)
    .bind(group_id)
    .bind(external_message_id)
    .fetch_one(pool)
    .await?;
    if provider_event_exists {
        return Ok(Some(DuplicateSource::ProviderEvent));
    }

    let content_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM source_messages \
         WHERE account_id = ? AND group_id = ? AND content_hash = ? \
           AND received_at >= ? AND received_at <= ?)",
    )
    .bind(account_id)
    .bind(group_id)
    .bind(content_hash)
    .bind(&window.start_at)
    .bind(&window.end_at)
    .fetch_one(pool)
    .await?;
    Ok(content_exists.then_some(DuplicateSource::RecentContent))
}

pub async fn find_duplicate_source_event_in_transaction(
    transaction: &mut Transaction<'_, Sqlite>,
    account_id: &str,
    group_id: &str,
    external_message_id: &str,
    content_hash: &str,
    window: &DedupeWindow,
) -> Result<Option<DuplicateSource>, sqlx::Error> {
    let provider_event_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM source_messages \
         WHERE account_id = ? AND group_id = ? AND external_message_id = ?)",
    )
    .bind(account_id)
    .bind(group_id)
    .bind(external_message_id)
    .fetch_one(&mut **transaction)
    .await?;
    if provider_event_exists {
        return Ok(Some(DuplicateSource::ProviderEvent));
    }

    let content_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM source_messages \
         WHERE account_id = ? AND group_id = ? AND content_hash = ? \
           AND received_at >= ? AND received_at <= ?)",
    )
    .bind(account_id)
    .bind(group_id)
    .bind(content_hash)
    .bind(&window.start_at)
    .bind(&window.end_at)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(content_exists.then_some(DuplicateSource::RecentContent))
}

/// Keep only product keys that have not appeared in a deal from this account/group window.
/// Duplicate keys within one processor response are collapsed as well.
pub async fn filter_new_product_candidates(
    transaction: &mut Transaction<'_, Sqlite>,
    account_id: &str,
    group_id: &str,
    window: &DedupeWindow,
    candidates: &[ProductCandidate],
) -> Result<Vec<ProductCandidate>, sqlx::Error> {
    let mut seen = HashSet::new();
    let mut new_candidates = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        let key = (
            candidate.shop_id.as_str(),
            candidate.item_id.as_str(),
            candidate.model_id.as_deref(),
        );
        if !seen.insert(key) {
            continue;
        }

        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM deals AS d \
             INNER JOIN source_messages AS sm ON sm.id = d.source_message_id \
             WHERE sm.account_id = ? AND sm.group_id = ? \
               AND sm.received_at >= ? AND sm.received_at <= ? \
               AND d.shop_id = ? AND d.item_id = ? AND d.display_model_id IS ?)",
        )
        .bind(account_id)
        .bind(group_id)
        .bind(&window.start_at)
        .bind(&window.end_at)
        .bind(&candidate.shop_id)
        .bind(&candidate.item_id)
        .bind(&candidate.model_id)
        .fetch_one(&mut **transaction)
        .await?;
        if !exists {
            new_candidates.push(candidate.clone());
        }
    }
    Ok(new_candidates)
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
enum LockKey {
    ProviderEvent(String, String, String),
    ContentHash(String, String, String),
}

static DEDUPE_LOCKS: OnceLock<StdMutex<HashMap<LockKey, Weak<AsyncMutex<()>>>>> = OnceLock::new();

/// Serialize duplicate work for the same provider event and account/group/content key in-process.
/// Durable source history handles retries after a process restart.
pub struct DedupeGuard {
    _provider_event: OwnedMutexGuard<()>,
    _content_hash: OwnedMutexGuard<()>,
}

pub async fn lock_event_and_content(
    account_id: &str,
    group_id: &str,
    external_message_id: &str,
    content_hash: &str,
) -> DedupeGuard {
    let provider_event = owned_lock(LockKey::ProviderEvent(
        account_id.to_owned(),
        group_id.to_owned(),
        external_message_id.to_owned(),
    ))
    .await;
    let content_hash = owned_lock(LockKey::ContentHash(
        account_id.to_owned(),
        group_id.to_owned(),
        content_hash.to_owned(),
    ))
    .await;
    DedupeGuard {
        _provider_event: provider_event,
        _content_hash: content_hash,
    }
}

async fn owned_lock(key: LockKey) -> OwnedMutexGuard<()> {
    let lock = {
        let registry = DEDUPE_LOCKS.get_or_init(|| StdMutex::new(HashMap::new()));
        let mut locks = registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        locks.retain(|_, value| value.strong_count() > 0);
        if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
            lock
        } else {
            let lock = Arc::new(AsyncMutex::new(()));
            locks.insert(key, Arc::downgrade(&lock));
            lock
        }
    };
    lock.lock_owned().await
}

#[cfg(test)]
mod tests {
    use super::{DedupePolicy, DedupePolicyError};
    use std::time::Duration;

    #[test]
    fn policy_requires_an_explicit_bounded_whole_second_window() {
        assert_eq!(
            DedupePolicy::new(Duration::ZERO),
            Err(DedupePolicyError::WindowOutOfRange)
        );
        assert_eq!(
            DedupePolicy::new(Duration::from_millis(1)),
            Err(DedupePolicyError::WindowOutOfRange)
        );
        assert_eq!(
            DedupePolicy::new(Duration::from_secs(365 * 24 * 60 * 60 + 1)),
            Err(DedupePolicyError::WindowOutOfRange)
        );
        assert_eq!(
            DedupePolicy::new(Duration::from_secs(75))
                .expect("custom explicit policy is valid")
                .window_seconds(),
            75
        );
    }
}
