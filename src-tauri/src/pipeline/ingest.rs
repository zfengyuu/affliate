//! Durable, idempotent ingestion for inbound channel messages.
//!
//! Every accepted event is normalized before it is written. The acknowledgement callback runs
//! only after the SQLite transaction commits, so a failed ACK can safely be retried as a duplicate.
//! Unsupported content is retained in `source_messages` with a `quarantine:v1:` content-hash marker
//! and a bounded diagnostic excerpt; this reuses the existing durable inbox schema.

use std::{error::Error, fmt, future::Future};

use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

use crate::{
    backup::get_retention_policy,
    db::repositories::ChannelType,
    pipeline::dedupe::{
        DedupePolicy, filter_new_product_candidates, find_duplicate_source_event,
        find_duplicate_source_event_in_transaction, is_own_account_sender,
        is_own_account_sender_in_transaction, lock_event_and_content, window_for_event,
    },
    pipeline::permissions::{
        SourcePermissionReason, check_source_permission, check_source_permission_in_transaction,
    },
    pipeline::processor::{
        MessageProcessingResult, ProcessingStatus, ProcessorError, persist_candidates,
        process_text, source_message_id, unsupported_content_result,
    },
    sidecar::SidecarHandle,
};

const MAX_IDENTIFIER_CHARS: usize = 256;
const MAX_SENDER_NAME_CHARS: usize = 128;
const MAX_CONTENT_BYTES: usize = 256 * 1024;
const MAX_EXCERPT_CHARS: usize = 1_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IncomingMessage {
    pub account_id: String,
    pub channel: ChannelType,
    pub group_id: String,
    pub external_message_id: String,
    pub sender_id: String,
    pub sender_name: Option<String>,
    pub sender_is_self: bool,
    pub sender_is_bot: bool,
    pub received_at: String,
    pub content: MessageContent,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MessageContent {
    Text {
        text: String,
    },
    Unsupported {
        kind: String,
        excerpt: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IngestDisposition {
    Stored,
    Duplicate,
    IgnoredSelf,
    IgnoredBot,
    IgnoredOwnAccount,
    IgnoredPermission(SourcePermissionReason),
    IgnoredRetention,
    Quarantined,
}

#[derive(Debug)]
pub enum IngestError {
    InvalidInput(&'static str),
    Database(sqlx::Error),
    RetentionPolicy(String),
    Processor(ProcessorError),
    Acknowledgement(String),
}

impl fmt::Display for IngestError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(message) => write!(formatter, "invalid inbound message: {message}"),
            Self::Database(_) => formatter.write_str("could not persist inbound message"),
            Self::RetentionPolicy(_) => {
                formatter.write_str("could not read the source-message retention policy")
            }
            Self::Processor(_) => {
                formatter.write_str("could not process the inbound message safely")
            }
            Self::Acknowledgement(_) => {
                formatter.write_str("message was persisted but its acknowledgement failed")
            }
        }
    }
}

impl Error for IngestError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Processor(error) => Some(error),
            Self::InvalidInput(_) | Self::RetentionPolicy(_) | Self::Acknowledgement(_) => None,
        }
    }
}

impl From<ProcessorError> for IngestError {
    fn from(error: ProcessorError) -> Self {
        Self::Processor(error)
    }
}

impl From<sqlx::Error> for IngestError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Debug)]
struct NormalizedMessage {
    account_id: String,
    group_id: String,
    external_message_id: String,
    sender_id: String,
    sender_name: Option<String>,
    received_at: String,
    raw_text_excerpt: String,
    content_hash: String,
    disposition: IngestDisposition,
}

/// Normalize, persist, commit, and only then acknowledge one inbound event.
///
/// If acknowledgement fails, the committed row remains in the inbox. A provider retry is
/// recognized by its account/group/provider key or recent content hash and acknowledged only
/// after the duplicate is rechecked in a short immediate transaction.
pub async fn ingest_then_ack<Ack, AckFuture>(
    pool: &SqlitePool,
    event: IncomingMessage,
    dedupe_policy: DedupePolicy,
    acknowledge: Ack,
) -> Result<IngestDisposition, IngestError>
where
    Ack: FnOnce() -> AckFuture,
    AckFuture: Future<Output = Result<(), String>>,
{
    ingest_then_process_then_ack(
        pool,
        event,
        dedupe_policy,
        |_| async {
            Ok(MessageProcessingResult {
                status: ProcessingStatus::Ready,
                product_candidates: Vec::new(),
                diagnostics: Vec::new(),
                links_seen: 0,
            })
        },
        acknowledge,
    )
    .await
}

/// The permission precheck and retention cutoff complete before the processor RPC. The write
/// transaction opens only after that bounded work, rechecks permission, and commits the inbox
/// row plus all idempotent deal candidates before provider acknowledgement.
pub async fn ingest_then_process_then_ack<Ack, AckFuture, Process, ProcessFuture>(
    pool: &SqlitePool,
    event: IncomingMessage,
    dedupe_policy: DedupePolicy,
    process: Process,
    acknowledge: Ack,
) -> Result<IngestDisposition, IngestError>
where
    Ack: FnOnce() -> AckFuture,
    AckFuture: Future<Output = Result<(), String>>,
    Process: FnOnce(IncomingMessage) -> ProcessFuture,
    ProcessFuture: Future<Output = Result<MessageProcessingResult, ProcessorError>>,
{
    let ignored = if event.sender_is_self {
        Some(IngestDisposition::IgnoredSelf)
    } else if event.sender_is_bot {
        Some(IngestDisposition::IgnoredBot)
    } else {
        None
    };
    if let Some(disposition) = ignored {
        commit_noop_then_ack(pool, acknowledge).await?;
        return Ok(disposition);
    }

    let account_id = normalize_identifier(&event.account_id, "account_id")?;
    let group_id = normalize_identifier(&event.group_id, "group_id")?;
    let sender_id = normalize_identifier(&event.sender_id, "sender_id")?;
    if is_own_account_sender(pool, &account_id, &sender_id).await? {
        commit_noop_then_ack(pool, acknowledge).await?;
        return Ok(IngestDisposition::IgnoredOwnAccount);
    }

    if event.received_at.trim().is_empty() || event.received_at.trim().len() > 64 {
        return Err(IngestError::InvalidInput(
            "received_at is missing or too long",
        ));
    }

    let permission = check_source_permission(pool, &account_id, event.channel, &group_id).await?;
    if !permission.allowed {
        commit_noop_then_ack(pool, acknowledge).await?;
        return Ok(IngestDisposition::IgnoredPermission(
            permission
                .reason
                .unwrap_or(SourcePermissionReason::PermissionMissing),
        ));
    }

    // Read pool-backed settings before opening the write transaction. A permission check is
    // repeated inside the transaction below to close the revocation race without holding one
    // pooled connection while waiting for another.
    let retention_days = get_retention_policy(pool)
        .await
        .map_err(|error| IngestError::RetentionPolicy(error.to_string()))?
        .source_messages_days;
    let within_retention: Option<i64> = sqlx::query_scalar(
        "SELECT CASE WHEN julianday(?) IS NULL THEN NULL \
                WHEN julianday(?) >= julianday('now', ?) THEN 1 ELSE 0 END",
    )
    .bind(event.received_at.trim())
    .bind(event.received_at.trim())
    .bind(format!("-{retention_days} days"))
    .fetch_one(pool)
    .await?;
    match within_retention {
        None => {
            return Err(IngestError::InvalidInput(
                "received_at must be a valid RFC 3339 timestamp",
            ));
        }
        Some(0) => {
            commit_noop_then_ack(pool, acknowledge).await?;
            return Ok(IngestDisposition::IgnoredRetention);
        }
        Some(1) => {}
        Some(_) => {
            return Err(IngestError::InvalidInput(
                "received_at must be a valid RFC 3339 timestamp",
            ));
        }
    }

    // Normalize and make a bounded event-key check before invoking the URL resolver. The
    // per-key async guard suppresses concurrent same-process work; the immediate SQLite
    // transaction below closes races across processes and after the resolver returns.
    let normalized = normalize(event.clone())?;
    let window = window_for_event(pool, &normalized.received_at, dedupe_policy)
        .await?
        .ok_or(IngestError::InvalidInput(
            "received_at must be a valid RFC 3339 timestamp",
        ))?;
    let _dedupe_guard = lock_event_and_content(
        &normalized.account_id,
        &normalized.group_id,
        &normalized.external_message_id,
        &normalized.content_hash,
    )
    .await;
    if find_duplicate_source_event(
        pool,
        &normalized.account_id,
        &normalized.group_id,
        &normalized.external_message_id,
        &normalized.content_hash,
        &window,
    )
    .await?
    .is_some()
    {
        let mut duplicate_transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
        if find_duplicate_source_event_in_transaction(
            &mut duplicate_transaction,
            &normalized.account_id,
            &normalized.group_id,
            &normalized.external_message_id,
            &normalized.content_hash,
            &window,
        )
        .await?
        .is_some()
        {
            commit_then_ack(duplicate_transaction, acknowledge).await?;
            return Ok(IngestDisposition::Duplicate);
        }
        duplicate_transaction.rollback().await?;
    }

    // URL processing stays outside the SQLite write transaction.
    let mut processed = process(event.clone()).await?;

    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    let permission = check_source_permission_in_transaction(
        &mut transaction,
        &account_id,
        event.channel,
        &group_id,
    )
    .await?;
    if !permission.allowed {
        commit_then_ack(transaction, acknowledge).await?;
        return Ok(IngestDisposition::IgnoredPermission(
            permission
                .reason
                .unwrap_or(SourcePermissionReason::PermissionMissing),
        ));
    }

    if is_own_account_sender_in_transaction(&mut transaction, &account_id, &sender_id).await? {
        commit_then_ack(transaction, acknowledge).await?;
        return Ok(IngestDisposition::IgnoredOwnAccount);
    }

    if find_duplicate_source_event_in_transaction(
        &mut transaction,
        &normalized.account_id,
        &normalized.group_id,
        &normalized.external_message_id,
        &normalized.content_hash,
        &window,
    )
    .await?
    .is_some()
    {
        commit_then_ack(transaction, acknowledge).await?;
        return Ok(IngestDisposition::Duplicate);
    }

    let received_at: Option<String> =
        sqlx::query_scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?)")
            .bind(&normalized.received_at)
            .fetch_one(&mut *transaction)
            .await?;
    let received_at = received_at.ok_or(IngestError::InvalidInput(
        "received_at must be a valid RFC 3339 timestamp",
    ))?;

    let new_source_message_id = Uuid::new_v4().to_string();
    let result = sqlx::query(
        "INSERT INTO source_messages \
         (id, account_id, group_id, external_message_id, sender_id, sender_name, \
          sender_is_self, raw_text_excerpt, content_hash, received_at) \
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?) \
         ON CONFLICT(account_id, group_id, external_message_id) DO NOTHING",
    )
    .bind(&new_source_message_id)
    .bind(&normalized.account_id)
    .bind(&normalized.group_id)
    .bind(&normalized.external_message_id)
    .bind(&normalized.sender_id)
    .bind(&normalized.sender_name)
    .bind(&normalized.raw_text_excerpt)
    .bind(&normalized.content_hash)
    .bind(received_at)
    .execute(&mut *transaction)
    .await?;

    let source_id = if result.rows_affected() == 0 {
        source_message_id(
            &mut transaction,
            &normalized.account_id,
            &normalized.group_id,
            &normalized.external_message_id,
        )
        .await?
    } else {
        new_source_message_id
    };
    processed.product_candidates = filter_new_product_candidates(
        &mut transaction,
        &normalized.account_id,
        &normalized.group_id,
        &window,
        &processed.product_candidates,
    )
    .await?;
    persist_candidates(&mut transaction, &source_id, &processed).await?;

    let disposition = if result.rows_affected() == 0 {
        IngestDisposition::Duplicate
    } else {
        normalized.disposition
    };

    transaction.commit().await?;
    acknowledge().await.map_err(IngestError::Acknowledgement)?;
    Ok(disposition)
}

/// Production wrapper that routes text through the shared parser/resolver and emits a stable
/// diagnostic for unsupported media without invoking the sidecar.
pub async fn ingest_with_sidecar_then_ack<Ack, AckFuture>(
    pool: &SqlitePool,
    event: IncomingMessage,
    dedupe_policy: DedupePolicy,
    sidecar: &SidecarHandle,
    acknowledge: Ack,
) -> Result<IngestDisposition, IngestError>
where
    Ack: FnOnce() -> AckFuture,
    AckFuture: Future<Output = Result<(), String>>,
{
    let sidecar = sidecar.clone();
    ingest_then_process_then_ack(
        pool,
        event,
        dedupe_policy,
        move |event| async move {
            match event.content {
                MessageContent::Text { text } => {
                    process_text(&sidecar, &event.account_id, event.channel, &text).await
                }
                MessageContent::Unsupported { .. } => Ok(unsupported_content_result()),
            }
        },
        acknowledge,
    )
    .await
}

async fn commit_noop_then_ack<Ack, AckFuture>(
    pool: &SqlitePool,
    acknowledge: Ack,
) -> Result<(), IngestError>
where
    Ack: FnOnce() -> AckFuture,
    AckFuture: Future<Output = Result<(), String>>,
{
    let transaction = pool.begin().await?;
    commit_then_ack(transaction, acknowledge).await
}

async fn commit_then_ack<Ack, AckFuture>(
    transaction: Transaction<'_, Sqlite>,
    acknowledge: Ack,
) -> Result<(), IngestError>
where
    Ack: FnOnce() -> AckFuture,
    AckFuture: Future<Output = Result<(), String>>,
{
    transaction.commit().await?;
    acknowledge().await.map_err(IngestError::Acknowledgement)
}

fn normalize(event: IncomingMessage) -> Result<NormalizedMessage, IngestError> {
    let account_id = normalize_identifier(&event.account_id, "account_id")?;
    let group_id = normalize_identifier(&event.group_id, "group_id")?;
    let external_message_id = normalize_identifier(&event.external_message_id, "message_id")?;
    let sender_id = normalize_identifier(&event.sender_id, "sender_id")?;
    let received_at = event.received_at.trim().to_owned();
    if received_at.is_empty() || received_at.len() > 64 {
        return Err(IngestError::InvalidInput(
            "received_at is missing or too long",
        ));
    }
    let sender_name = event
        .sender_name
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .map(|name| truncate_chars(&name, MAX_SENDER_NAME_CHARS));

    let (raw_text_excerpt, content_hash, disposition) = match event.content {
        MessageContent::Text { text } => {
            let text = normalize_text(&text)?;
            if text.is_empty() {
                return Err(IngestError::InvalidInput("text content is empty"));
            }
            let hash = stable_hash(text.as_bytes());
            (
                truncate_chars(&text, MAX_EXCERPT_CHARS),
                format!("text:v1:{hash:016x}"),
                IngestDisposition::Stored,
            )
        }
        MessageContent::Unsupported { kind, excerpt } => {
            let kind = normalize_content_kind(&kind)?;
            let excerpt = excerpt
                .as_deref()
                .map(normalize_text)
                .transpose()?
                .unwrap_or_default();
            let fingerprint = stable_hash(format!("{kind}\0{excerpt}").as_bytes());
            let diagnostic = if excerpt.is_empty() {
                format!("[QUARANTINED:{kind}]")
            } else {
                format!("[QUARANTINED:{kind}] {excerpt}")
            };
            (
                truncate_chars(&diagnostic, MAX_EXCERPT_CHARS),
                format!("quarantine:v1:{kind}:{fingerprint:016x}"),
                IngestDisposition::Quarantined,
            )
        }
    };

    Ok(NormalizedMessage {
        account_id,
        group_id,
        external_message_id,
        sender_id,
        sender_name,
        received_at,
        raw_text_excerpt,
        content_hash,
        disposition,
    })
}

fn normalize_identifier(value: &str, field: &'static str) -> Result<String, IngestError> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > MAX_IDENTIFIER_CHARS
        || value.chars().any(char::is_control)
    {
        return Err(IngestError::InvalidInput(field));
    }
    Ok(value.to_owned())
}

fn normalize_text(value: &str) -> Result<String, IngestError> {
    if value.len() > MAX_CONTENT_BYTES {
        return Err(IngestError::InvalidInput(
            "content exceeds the 256 KiB limit",
        ));
    }
    Ok(value
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_owned())
}

fn normalize_content_kind(value: &str) -> Result<String, IngestError> {
    let value = value.trim().to_ascii_lowercase();
    if value.is_empty()
        || value.len() > 96
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._/-+".contains(&byte))
    {
        return Err(IngestError::InvalidInput(
            "unsupported content kind is invalid",
        ));
    }
    Ok(value)
}

fn truncate_chars(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

/// Stable non-cryptographic fingerprint. It is used for deterministic metadata, not security.
fn stable_hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        future::Future,
        path::{Path, PathBuf},
        sync::atomic::{AtomicU64, AtomicUsize, Ordering},
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    use sqlx::{
        Row, SqlitePool,
        sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    };
    use time::{OffsetDateTime, format_description::well_known::Rfc3339};

    use super::{
        IncomingMessage, IngestDisposition, IngestError, MessageContent,
        ingest_then_ack as ingest_then_ack_with_policy,
        ingest_then_process_then_ack as ingest_then_process_then_ack_with_policy,
        ingest_with_sidecar_then_ack as ingest_with_sidecar_then_ack_with_policy,
    };
    use crate::{
        db::repositories::ChannelType,
        pipeline::{
            dedupe::DedupePolicy,
            permissions::SourcePermissionReason,
            processor::{
                CandidateStatus, MessageProcessingResult, ProcessingStatus, ProcessingWarning,
                ProcessorError, ProductCandidate, WarningCode,
            },
        },
        sidecar::{SidecarConfig, SidecarHandle, SidecarManager},
    };

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

    fn test_dedupe_policy() -> DedupePolicy {
        DedupePolicy::new(Duration::from_secs(60)).expect("valid explicit fixture policy")
    }

    async fn ingest_then_ack<Ack, AckFuture>(
        pool: &SqlitePool,
        event: IncomingMessage,
        acknowledge: Ack,
    ) -> Result<IngestDisposition, IngestError>
    where
        Ack: FnOnce() -> AckFuture,
        AckFuture: Future<Output = Result<(), String>>,
    {
        ingest_then_ack_with_policy(pool, event, test_dedupe_policy(), acknowledge).await
    }

    async fn ingest_then_process_then_ack<Ack, AckFuture, Process, ProcessFuture>(
        pool: &SqlitePool,
        event: IncomingMessage,
        process: Process,
        acknowledge: Ack,
    ) -> Result<IngestDisposition, IngestError>
    where
        Ack: FnOnce() -> AckFuture,
        AckFuture: Future<Output = Result<(), String>>,
        Process: FnOnce(IncomingMessage) -> ProcessFuture,
        ProcessFuture: Future<Output = Result<MessageProcessingResult, ProcessorError>>,
    {
        ingest_then_process_then_ack_with_policy(
            pool,
            event,
            test_dedupe_policy(),
            process,
            acknowledge,
        )
        .await
    }

    async fn ingest_with_sidecar_then_ack<Ack, AckFuture>(
        pool: &SqlitePool,
        event: IncomingMessage,
        sidecar: &SidecarHandle,
        acknowledge: Ack,
    ) -> Result<IngestDisposition, IngestError>
    where
        Ack: FnOnce() -> AckFuture,
        AckFuture: Future<Output = Result<(), String>>,
    {
        ingest_with_sidecar_then_ack_with_policy(
            pool,
            event,
            test_dedupe_policy(),
            sidecar,
            acknowledge,
        )
        .await
    }

    struct TemporaryDirectory(PathBuf);

    impl TemporaryDirectory {
        fn new() -> Self {
            let parent = std::env::temp_dir().join("bonbon-p05-t01-tests");
            fs::create_dir_all(&parent).expect("create isolated test parent directory");
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos();
            let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
            let path = parent.join(format!("{}-{nonce}-{id}", std::process::id()));
            fs::create_dir(&path).expect("create unique test database directory");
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

    struct TestDatabase {
        pool: SqlitePool,
        _directory: TemporaryDirectory,
    }

    impl TestDatabase {
        async fn new() -> Self {
            let directory = TemporaryDirectory::new();
            let pool = crate::db::open_database_at(directory.path())
                .await
                .expect("open migrated temporary SQLite database");
            sqlx::query(
                "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
                 VALUES ('account-1', 'MOCK', 'P05-T01 test', 'DISCONNECTED', 1, \
                 '2026-11-20T00:00:00.000Z')",
            )
            .execute(&pool)
            .await
            .expect("seed mock account for source-message foreign key");
            sqlx::query(
                "INSERT INTO group_permissions \
                 (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at, notes) \
                 VALUES ('permission-1', 'MOCK', 'account-1', 'group-1', 'Mock group', \
                         'BIDIRECTIONAL', 1, '2026-11-20T00:00:00Z', '2035-01-01T00:00:00Z', \
                         'fixture consent')",
            )
            .execute(&pool)
            .await
            .expect("seed explicit mock source consent");
            Self {
                pool,
                _directory: directory,
            }
        }

        async fn restart(&mut self) {
            let directory = self._directory.path().to_path_buf();
            self.pool.close().await;
            self.pool = crate::db::open_database_at(&directory)
                .await
                .expect("reopen same durable test database after simulated app restart");
        }

        async fn restrict_to_one_connection(&mut self) {
            let path = crate::db::database_path(self._directory.path());
            self.pool.close().await;
            self.pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(path)
                        .create_if_missing(false)
                        .foreign_keys(true)
                        .journal_mode(SqliteJournalMode::Wal)
                        .busy_timeout(Duration::from_secs(5)),
                )
                .await
                .expect("reopen migrated test database with a one-connection pool");
        }
    }

    fn message(id: impl Into<String>) -> IncomingMessage {
        IncomingMessage {
            account_id: "account-1".to_owned(),
            channel: ChannelType::Mock,
            group_id: "group-1".to_owned(),
            external_message_id: id.into(),
            sender_id: "sender-1".to_owned(),
            sender_name: Some("Mock sender".to_owned()),
            sender_is_self: false,
            sender_is_bot: false,
            received_at: OffsetDateTime::now_utc()
                .format(&Rfc3339)
                .expect("format current fixture timestamp"),
            content: MessageContent::Text {
                text: "hello from fixture".to_owned(),
            },
        }
    }

    async fn message_count(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM source_messages WHERE account_id = 'account-1'")
            .fetch_one(pool)
            .await
            .expect("count durable inbox rows")
    }

    fn product_candidate(shop_id: &str, item_id: &str) -> ProductCandidate {
        ProductCandidate {
            canonical_url: format!("https://shopee.vn/product-i.{shop_id}.{item_id}"),
            shop_id: shop_id.to_owned(),
            item_id: item_id.to_owned(),
            model_id: None,
            attribution_status: "UNVERIFIED".to_owned(),
            status: CandidateStatus::Ready,
            warnings: Vec::new(),
        }
    }

    fn needs_review_candidate() -> ProductCandidate {
        ProductCandidate {
            canonical_url: "https://shopee.vn/product-i.12.34".to_owned(),
            shop_id: "12".to_owned(),
            item_id: "34".to_owned(),
            model_id: Some("5".to_owned()),
            attribution_status: "UNVERIFIED".to_owned(),
            status: CandidateStatus::NeedsReview,
            warnings: vec![ProcessingWarning {
                code: WarningCode::VariantSelectionNotPreserved,
                message: "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn.".to_owned(),
            }],
        }
    }

    fn processing_result(product_candidates: Vec<ProductCandidate>) -> MessageProcessingResult {
        let review = product_candidates
            .iter()
            .any(|candidate| candidate.status == CandidateStatus::NeedsReview);
        MessageProcessingResult {
            status: if review {
                ProcessingStatus::NeedsReview
            } else {
                ProcessingStatus::Ready
            },
            product_candidates,
            diagnostics: Vec::new(),
            links_seen: 1,
        }
    }

    async fn deal_count(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM deals WHERE source_message_id IN (SELECT id FROM source_messages WHERE account_id = 'account-1')")
            .fetch_one(pool)
            .await
            .expect("count persisted fixture deals")
    }

    #[test]
    fn normalization_is_persisted_before_ack_and_duplicate_is_ignored() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let mut event = message(" message-1 ");
            event.account_id = " account-1 ".to_owned();
            event.group_id = " group-1 ".to_owned();
            event.sender_id = " sender-1 ".to_owned();
            event.received_at = format!(" {} ", event.received_at);
            event.content = MessageContent::Text {
                text: "  hello\r\nworld  ".to_owned(),
            };

            let expected_received_at: String =
                sqlx::query_scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?)")
                    .bind(event.received_at.trim())
                    .fetch_one(&database.pool)
                    .await
                    .expect("normalize RFC 3339 fixture timestamp");
            let result = ingest_then_ack(&database.pool, event.clone(), || async {
                let row = sqlx::query(
                    "SELECT external_message_id, raw_text_excerpt, received_at, content_hash \
                     FROM source_messages WHERE account_id = 'account-1'",
                )
                .fetch_one(&database.pool)
                .await
                .map_err(|error| error.to_string())?;
                assert_eq!(row.get::<String, _>("external_message_id"), "message-1");
                assert_eq!(row.get::<String, _>("raw_text_excerpt"), "hello\nworld");
                assert_eq!(row.get::<String, _>("received_at"), expected_received_at);
                assert!(row.get::<String, _>("content_hash").starts_with("text:v1:"));
                Ok(())
            })
            .await
            .expect("commit normalized row before acknowledging");
            assert_eq!(result, IngestDisposition::Stored);

            let duplicate = ingest_then_ack(&database.pool, event, || async { Ok(()) })
                .await
                .expect("duplicate event should be acknowledged after no-op commit");
            assert_eq!(duplicate, IngestDisposition::Duplicate);
            assert_eq!(message_count(&database.pool).await, 1);
        });
    }

    #[test]
    fn ingest_does_not_reenter_a_one_connection_pool_while_holding_a_transaction() {
        tauri::async_runtime::block_on(async {
            let mut database = TestDatabase::new().await;
            database.restrict_to_one_connection().await;

            let result = tokio::time::timeout(
                Duration::from_secs(2),
                ingest_then_ack(
                    &database.pool,
                    message("single-connection-pool"),
                    || async { Ok(()) },
                ),
            )
            .await
            .expect("ingestion must not wait for a second pooled connection")
            .expect("fixture event should be persisted and acknowledged");

            assert_eq!(result, IngestDisposition::Stored);
            assert_eq!(message_count(&database.pool).await, 1);
        });
    }

    #[test]
    fn self_and_bot_messages_are_acknowledged_but_never_persisted() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let acknowledged = AtomicUsize::new(0);
            let mut self_message = message("self-1");
            self_message.sender_is_self = true;
            self_message.received_at = "not-a-timestamp".to_owned();
            self_message.content = MessageContent::Text {
                text: "x".repeat(256 * 1024 + 1),
            };
            let disposition = ingest_then_ack(&database.pool, self_message, || async {
                acknowledged.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .expect("self message should be safely ignored");
            assert_eq!(disposition, IngestDisposition::IgnoredSelf);

            let mut bot_message = message("bot-1");
            bot_message.sender_is_bot = true;
            bot_message.group_id.clear();
            let disposition = ingest_then_ack(&database.pool, bot_message, || async {
                acknowledged.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .expect("bot message should be safely ignored");
            assert_eq!(disposition, IngestDisposition::IgnoredBot);
            assert_eq!(acknowledged.load(Ordering::SeqCst), 2);
            assert_eq!(message_count(&database.pool).await, 0);
        });
    }

    #[test]
    fn unsupported_content_is_quarantined_durably() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let mut event = message("unsupported-1");
            event.content = MessageContent::Unsupported {
                kind: " Image/JPEG ".to_owned(),
                excerpt: Some("mock image payload description".to_owned()),
            };
            let disposition = ingest_then_ack(&database.pool, event, || async { Ok(()) })
                .await
                .expect("unsupported content should be durably quarantined");
            assert_eq!(disposition, IngestDisposition::Quarantined);

            let row = sqlx::query(
                "SELECT raw_text_excerpt, content_hash FROM source_messages \
                 WHERE external_message_id = 'unsupported-1'",
            )
            .fetch_one(&database.pool)
            .await
            .expect("read quarantined fixture");
            assert_eq!(
                row.get::<String, _>("raw_text_excerpt"),
                "[QUARANTINED:image/jpeg] mock image payload description"
            );
            assert!(
                row.get::<String, _>("content_hash")
                    .starts_with("quarantine:v1:image/jpeg:")
            );
        });
    }

    #[test]
    fn replay_of_one_thousand_events_keeps_exactly_one_row_per_key() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let acknowledgements = AtomicUsize::new(0);
            for index in 0..1_000 {
                let mut event = message(format!("message-{index}"));
                event.content = MessageContent::Text {
                    text: format!("fixture event {index}"),
                };
                let disposition = ingest_then_ack(&database.pool, event, || async {
                    acknowledgements.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
                .expect("persist and acknowledge fixture event");
                assert_eq!(disposition, IngestDisposition::Stored);
            }
            assert_eq!(message_count(&database.pool).await, 1_000);

            for index in 0..1_000 {
                let mut event = message(format!("message-{index}"));
                event.content = MessageContent::Text {
                    text: format!("fixture event {index}"),
                };
                let disposition = ingest_then_ack(&database.pool, event, || async {
                    acknowledgements.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
                .expect("replayed duplicate should be acknowledged");
                assert_eq!(disposition, IngestDisposition::Duplicate);
            }
            assert_eq!(message_count(&database.pool).await, 1_000);
            assert_eq!(acknowledgements.load(Ordering::SeqCst), 2_000);
        });
    }

    #[test]
    fn restart_after_insert_before_ack_preserves_row_and_replay_is_duplicate() {
        tauri::async_runtime::block_on(async {
            let mut database = TestDatabase::new().await;
            let event = message("restart-boundary-1");
            let error = ingest_then_ack(&database.pool, event.clone(), || async {
                Err("simulated process loss before provider ACK".to_owned())
            })
            .await
            .expect_err("failed ACK must be reported after commit");
            assert!(matches!(error, IngestError::Acknowledgement(_)));
            assert_eq!(message_count(&database.pool).await, 1);

            database.restart().await;
            let disposition = ingest_then_ack(&database.pool, event, || async {
                assert_eq!(message_count(&database.pool).await, 1);
                Ok(())
            })
            .await
            .expect("replayed event is acknowledged after restart");
            assert_eq!(disposition, IngestDisposition::Duplicate);
            assert_eq!(message_count(&database.pool).await, 1);
        });
    }

    #[test]
    fn account_channel_and_group_permissions_fail_closed_with_stable_ack_reasons() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let cases = [
                (
                    "UNAUTHORIZED",
                    0,
                    None,
                    SourcePermissionReason::PermissionRevoked,
                ),
                (
                    "DESTINATION",
                    1,
                    Some("2035-01-01T00:00:00Z"),
                    SourcePermissionReason::SourceRoleRequired,
                ),
                (
                    "SOURCE",
                    0,
                    Some("2035-01-01T00:00:00Z"),
                    SourcePermissionReason::PermissionDisabled,
                ),
                ("SOURCE", 1, None, SourcePermissionReason::ExpiryRequired),
                (
                    "SOURCE",
                    1,
                    Some("2000-01-01T00:00:00Z"),
                    SourcePermissionReason::ConsentExpired,
                ),
                (
                    "SOURCE",
                    1,
                    Some("not-a-timestamp"),
                    SourcePermissionReason::ExpiryInvalid,
                ),
            ];
            let acknowledged = AtomicUsize::new(0);

            for (index, (role, enabled, expires_at, expected_reason)) in
                cases.into_iter().enumerate()
            {
                sqlx::query(
                    "UPDATE group_permissions SET role = ?, enabled = ?, expires_at = ? \
                     WHERE account_id = 'account-1' AND channel = 'MOCK' AND group_id = 'group-1'",
                )
                .bind(role)
                .bind(enabled)
                .bind(expires_at)
                .execute(&database.pool)
                .await
                .expect("set permission fixture state");
                let disposition = ingest_then_ack(
                    &database.pool,
                    message(format!("blocked-{index}")),
                    || async {
                        acknowledged.fetch_add(1, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
                .expect("denied source messages should ACK after no-op commit");
                assert_eq!(
                    disposition,
                    IngestDisposition::IgnoredPermission(expected_reason)
                );
            }

            sqlx::query(
                "UPDATE group_permissions SET role = 'BIDIRECTIONAL', enabled = 1, \
                 expires_at = '2035-01-01T00:00:00Z' WHERE id = 'permission-1'",
            )
            .execute(&database.pool)
            .await
            .expect("restore valid source consent");
            let mut channel_mismatch = message("wrong-channel");
            channel_mismatch.channel = ChannelType::Telegram;
            let mismatch = ingest_then_ack(&database.pool, channel_mismatch, || async {
                acknowledged.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .expect("channel mismatch should be dropped and acknowledged");
            assert_eq!(
                mismatch,
                IngestDisposition::IgnoredPermission(SourcePermissionReason::ChannelMismatch)
            );

            sqlx::query(
                "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
                 VALUES ('account-2', 'MOCK', 'Second mock account', 'DISCONNECTED', 1, \
                         '2026-11-20T00:00:00.000Z')",
            )
            .execute(&database.pool)
            .await
            .expect("seed second mock account with no group authorization");
            let mut wrong_account = message("wrong-account");
            wrong_account.account_id = "account-2".to_owned();
            let missing = ingest_then_ack(&database.pool, wrong_account, || async {
                acknowledged.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .expect("permission on another account must not authorize this group");
            assert_eq!(
                missing,
                IngestDisposition::IgnoredPermission(SourcePermissionReason::PermissionMissing)
            );

            assert_eq!(acknowledged.load(Ordering::SeqCst), cases.len() + 2);
            assert_eq!(message_count(&database.pool).await, 0);
        });
    }

    #[test]
    fn configured_source_retention_cutoff_drops_old_messages_before_content_persistence() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let policy = r#"{"source_messages_days":3,"deals_days":30,"completed_jobs_days":14,"activity_events_days":30,"schedule":"MANUAL","is_default":false,"last_cleanup_at":null}"#;
            sqlx::query(
                "INSERT INTO app_settings (key, json_value, updated_at) VALUES \
                 ('retention_policy', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            )
            .bind(policy)
            .execute(&database.pool)
            .await
            .expect("configure a three-day mock retention policy");
            let old_timestamp: String =
                sqlx::query_scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 days')")
                    .fetch_one(&database.pool)
                    .await
                    .expect("create deterministic old fixture timestamp");
            let mut old_message = message("retention-old");
            old_message.received_at = old_timestamp;
            let acknowledged = AtomicUsize::new(0);
            let disposition = ingest_then_ack(&database.pool, old_message, || async {
                acknowledged.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .expect("old source event should be dropped and acknowledged");
            assert_eq!(disposition, IngestDisposition::IgnoredRetention);
            assert_eq!(acknowledged.load(Ordering::SeqCst), 1);
            assert_eq!(message_count(&database.pool).await, 0);
        });
    }

    #[test]
    fn processor_rpc_runs_after_permission_precheck_without_a_transaction_and_ack_sees_atomic_deal()
    {
        tauri::async_runtime::block_on(async {
            let mut database = TestDatabase::new().await;
            database.restrict_to_one_connection().await;
            let process_pool = database.pool.clone();
            let ack_pool = database.pool.clone();
            let result = tokio::time::timeout(
                Duration::from_secs(2),
                ingest_then_process_then_ack(
                    &database.pool,
                    message("processor-boundary"),
                    move |event| async move {
                        let role: String = sqlx::query_scalar(
                            "SELECT role FROM group_permissions WHERE account_id = ? AND channel = ? AND group_id = ?",
                        )
                        .bind(event.account_id)
                        .bind(event.channel.as_db_value())
                        .bind(event.group_id)
                        .fetch_one(&process_pool)
                        .await?;
                        assert_eq!(role, "BIDIRECTIONAL");
                        Ok(processing_result(vec![needs_review_candidate()]))
                    },
                    move || async move {
                        assert_eq!(message_count(&ack_pool).await, 1);
                        assert_eq!(deal_count(&ack_pool).await, 1);
                        Ok(())
                    },
                ),
            )
            .await
            .expect("processing must not hold the only SQLite connection while awaiting RPC")
            .expect("persist source and candidate before ACK");

            assert_eq!(result, IngestDisposition::Stored);
            assert_eq!(message_count(&database.pool).await, 1);
            assert_eq!(deal_count(&database.pool).await, 1);
            let row = sqlx::query("SELECT status, variant_warning, affiliate_url FROM deals")
                .fetch_one(&database.pool)
                .await
                .expect("read persisted review candidate");
            assert_eq!(row.get::<String, _>("status"), "NEEDS_REVIEW");
            assert!(row.get::<String, _>("variant_warning").contains("SKU"));
            assert!(row.get::<Option<String>, _>("affiliate_url").is_none());
        });
    }

    #[test]
    fn nul_heavy_content_is_acknowledged_and_duplicate_delivery_does_not_retry_forever() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../sidecar/src/transport/test-fixtures/fake-sidecar.mjs");
            let mut config = SidecarConfig::new("node");
            config.args = vec![fixture.into_os_string(), "normal".into()];
            config.heartbeat_interval = Duration::from_secs(60);
            let manager = SidecarManager::spawn(config).expect("spawn local fake sidecar");
            let sidecar = manager.handle();

            let mut event = message("nul-heavy-ipc-frame");
            event.content = MessageContent::Text {
                text: "\0".repeat(44 * 1024),
            };
            let acknowledged = AtomicUsize::new(0);

            for expected in [IngestDisposition::Stored, IngestDisposition::Duplicate] {
                let disposition = ingest_with_sidecar_then_ack(
                    &database.pool,
                    event.clone(),
                    &sidecar,
                    || async {
                        acknowledged.fetch_add(1, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
                .expect("oversized serialized content must persist a diagnostic and ACK");
                assert_eq!(disposition, expected);
            }

            assert_eq!(acknowledged.load(Ordering::SeqCst), 2);
            assert_eq!(message_count(&database.pool).await, 1);
            assert_eq!(deal_count(&database.pool).await, 0);
            assert!(
                sidecar
                    .heartbeat()
                    .expect("fake sidecar remains healthy")
                    .ok
            );
            manager.stop().expect("stop local fake sidecar");
        });
    }

    #[test]
    fn failed_ack_retry_uses_the_committed_event_without_reprocessing() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let event = message("processor-ack-retry");
            let retry_process_calls = AtomicUsize::new(0);
            let first = ingest_then_process_then_ack(
                &database.pool,
                event.clone(),
                |_| async { Ok(processing_result(vec![product_candidate("12", "34")])) },
                || async { Err("simulated ACK loss".to_owned()) },
            )
            .await
            .expect_err("failed provider ACK leaves the committed inbox and first deal");
            assert!(matches!(first, IngestError::Acknowledgement(_)));
            assert_eq!(message_count(&database.pool).await, 1);
            assert_eq!(deal_count(&database.pool).await, 1);

            let ack_pool = database.pool.clone();
            let retry_process_calls_ref = &retry_process_calls;
            let retry = ingest_then_process_then_ack(
                &database.pool,
                event,
                move |_| async move {
                    retry_process_calls_ref.fetch_add(1, Ordering::SeqCst);
                    Ok(processing_result(vec![product_candidate("56", "78")]))
                },
                move || async move {
                    assert_eq!(message_count(&ack_pool).await, 1);
                    assert_eq!(deal_count(&ack_pool).await, 1);
                    Ok(())
                },
            )
            .await
            .expect("durably committed retry is deduplicated before processing");

            assert_eq!(retry, IngestDisposition::Duplicate);
            assert_eq!(message_count(&database.pool).await, 1);
            assert_eq!(deal_count(&database.pool).await, 1);
            assert_eq!(retry_process_calls.load(Ordering::SeqCst), 0);
            let same_product_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM deals WHERE canonical_url = 'https://shopee.vn/product-i.12.34'",
            )
            .fetch_one(&database.pool)
            .await
            .expect("count retry-safe product candidates");
            assert_eq!(same_product_count, 1);
        });
    }

    #[test]
    fn revocation_during_sidecar_processing_fails_closed_before_inbox_and_deal_commit() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let process_pool = database.pool.clone();
            let acknowledged = AtomicUsize::new(0);
            let result = ingest_then_process_then_ack(
                &database.pool,
                message("revoked-during-processing"),
                move |_| async move {
                    sqlx::query(
                        "UPDATE group_permissions SET enabled = 0 WHERE id = 'permission-1'",
                    )
                    .execute(&process_pool)
                    .await?;
                    Ok(processing_result(vec![product_candidate("12", "34")]))
                },
                || async {
                    acknowledged.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                },
            )
            .await
            .expect("revoked event is safely dropped and acknowledged");

            assert_eq!(
                result,
                IngestDisposition::IgnoredPermission(SourcePermissionReason::PermissionDisabled)
            );
            assert_eq!(acknowledged.load(Ordering::SeqCst), 1);
            assert_eq!(message_count(&database.pool).await, 0);
            assert_eq!(deal_count(&database.pool).await, 0);
        });
    }

    #[test]
    fn failed_deal_persistence_rolls_back_inbox_and_never_acknowledges() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            sqlx::query(
                "CREATE TRIGGER fail_deal_insert BEFORE INSERT ON deals \
                 BEGIN SELECT RAISE(ABORT, 'mock deal persistence failure'); END",
            )
            .execute(&database.pool)
            .await
            .expect("install a temporary persistence failure fixture");
            let acknowledged = AtomicUsize::new(0);
            let error = ingest_then_process_then_ack(
                &database.pool,
                message("atomic-rollback"),
                |_| async { Ok(processing_result(vec![product_candidate("12", "34")])) },
                || async {
                    acknowledged.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                },
            )
            .await
            .expect_err("failed deal persistence must roll back the source row");

            assert!(matches!(
                error,
                IngestError::Processor(ProcessorError::Database(_))
            ));
            assert_eq!(acknowledged.load(Ordering::SeqCst), 0);
            assert_eq!(message_count(&database.pool).await, 0);
            assert_eq!(deal_count(&database.pool).await, 0);
        });
    }

    #[test]
    fn ten_distinct_provider_ids_for_recent_content_process_once_and_a_b_a_is_scoped() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let process_calls = AtomicUsize::new(0);
            let acknowledged = AtomicUsize::new(0);

            for index in 0..10 {
                let mut event = message(format!("provider-{index}"));
                event.content = MessageContent::Text {
                    text: "same message content".to_owned(),
                };
                let disposition = ingest_then_process_then_ack(
                    &database.pool,
                    event,
                    |_| {
                        process_calls.fetch_add(1, Ordering::SeqCst);
                        async { Ok(processing_result(Vec::new())) }
                    },
                    || async {
                        acknowledged.fetch_add(1, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
                .expect("duplicate content should ACK after a durable prior outcome");
                assert_eq!(
                    disposition,
                    if index == 0 {
                        IngestDisposition::Stored
                    } else {
                        IngestDisposition::Duplicate
                    }
                );
            }
            assert_eq!(process_calls.load(Ordering::SeqCst), 1);
            assert_eq!(acknowledged.load(Ordering::SeqCst), 10);
            assert_eq!(message_count(&database.pool).await, 1);

            let mut group_b = message("group-b-a");
            group_b.group_id = "group-b".to_owned();
            sqlx::query(
                "INSERT INTO group_permissions \
                 (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at) \
                 VALUES ('permission-group-b', 'MOCK', 'account-1', 'group-b', 'Group B', \
                         'SOURCE', 1, '2026-11-20T00:00:00Z', '2035-01-01T00:00:00Z')",
            )
            .execute(&database.pool)
            .await
            .expect("authorize separate mock group");
            for (event, expected) in [
                (message("group-a-first"), IngestDisposition::Stored),
                (group_b.clone(), IngestDisposition::Stored),
                (message("group-a-return"), IngestDisposition::Duplicate),
            ] {
                assert_eq!(
                    ingest_then_ack(&database.pool, event, || async { Ok(()) })
                        .await
                        .expect("A to B to A should remain group-scoped"),
                    expected
                );
            }
            let group_counts: (i64, i64) = sqlx::query_as(
                "SELECT \
                   (SELECT COUNT(*) FROM source_messages WHERE group_id='group-1'), \
                   (SELECT COUNT(*) FROM source_messages WHERE group_id='group-b')",
            )
            .fetch_one(&database.pool)
            .await
            .expect("count rows per source group");
            assert_eq!(group_counts, (2, 1));
        });
    }

    #[test]
    fn account_echo_and_dedupe_are_isolated_by_account_and_product_history() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            sqlx::query(
                "UPDATE accounts SET external_account_id='external-self-1' WHERE id='account-1'",
            )
            .execute(&database.pool)
            .await
            .expect("configure mock provider account identity");
            sqlx::query(
                "INSERT INTO accounts (id, channel, external_account_id, display_name, status, is_test_account, created_at) \
                 VALUES ('account-2', 'MOCK', 'external-self-2', 'Second mock account', 'DISCONNECTED', 1, \
                         '2026-11-20T00:00:00.000Z')",
            )
            .execute(&database.pool)
            .await
            .expect("seed second mock account");
            sqlx::query(
                "INSERT INTO group_permissions \
                 (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at) \
                 VALUES ('permission-account-2', 'MOCK', 'account-2', 'group-1', 'Mock group', \
                         'BIDIRECTIONAL', 1, '2026-11-20T00:00:00Z', '2035-01-01T00:00:00Z')",
            )
            .execute(&database.pool)
            .await
            .expect("authorize same group on second account");

            let process_calls = AtomicUsize::new(0);
            let mut own_echo = message("own-echo");
            own_echo.sender_id = "external-self-1".to_owned();
            let own_result = ingest_then_process_then_ack(
                &database.pool,
                own_echo,
                |_| {
                    process_calls.fetch_add(1, Ordering::SeqCst);
                    async { Ok(processing_result(vec![product_candidate("12", "34")])) }
                },
                || async { Ok(()) },
            )
            .await
            .expect("own provider account echo should be ignored");
            assert_eq!(own_result, IngestDisposition::IgnoredOwnAccount);
            assert_eq!(process_calls.load(Ordering::SeqCst), 0);

            for account_id in ["account-1", "account-2"] {
                let mut event = message(format!("same-product-{account_id}"));
                event.account_id = account_id.to_owned();
                event.content = MessageContent::Text {
                    text: "same content across accounts".to_owned(),
                };
                let disposition = ingest_then_process_then_ack(
                    &database.pool,
                    event,
                    |_| async { Ok(processing_result(vec![product_candidate("12", "34")])) },
                    || async { Ok(()) },
                )
                .await
                .expect("same product must be independently processable by each account");
                assert_eq!(disposition, IngestDisposition::Stored);
            }

            let account_deal_counts: (i64, i64) = sqlx::query_as(
                "SELECT \
                   (SELECT COUNT(*) FROM deals WHERE source_message_id IN \
                     (SELECT id FROM source_messages WHERE account_id='account-1')), \
                   (SELECT COUNT(*) FROM deals WHERE source_message_id IN \
                     (SELECT id FROM source_messages WHERE account_id='account-2'))",
            )
            .fetch_one(&database.pool)
            .await
            .expect("count deal dedupe by account");
            assert_eq!(account_deal_counts, (1, 1));

            let mut bot = message("flagged-bot");
            bot.sender_is_bot = true;
            assert_eq!(
                ingest_then_ack(&database.pool, bot, || async { Ok(()) })
                    .await
                    .expect("bot event should be ignored"),
                IngestDisposition::IgnoredBot
            );
            let all_source_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM source_messages")
                .fetch_one(&database.pool)
                .await
                .expect("count source rows across both authorized accounts");
            assert_eq!(all_source_rows, 2);
        });
    }

    #[test]
    fn explicit_custom_window_suppresses_inside_and_allows_outside_boundary() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let policy = DedupePolicy::new(Duration::from_secs(90))
                .expect("caller supplied bounded custom dedupe window");
            let timestamps: (String, String, String) = sqlx::query_as(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'), \
                        strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds'), \
                        strftime('%Y-%m-%dT%H:%M:%fZ','now','+91 seconds')",
            )
            .fetch_one(&database.pool)
            .await
            .expect("make deterministic timestamp boundary fixtures");
            let mut process_calls = 0;

            for (id, timestamp, expected) in [
                ("window-first", timestamps.0, IngestDisposition::Stored),
                ("window-inside", timestamps.1, IngestDisposition::Duplicate),
                ("window-outside", timestamps.2, IngestDisposition::Stored),
            ] {
                let mut event = message(id);
                event.received_at = timestamp;
                event.content = MessageContent::Text {
                    text: "custom window content".to_owned(),
                };
                let calls = &mut process_calls;
                let disposition = ingest_then_process_then_ack_with_policy(
                    &database.pool,
                    event,
                    policy,
                    move |_| {
                        *calls += 1;
                        async { Ok(processing_result(Vec::new())) }
                    },
                    || async { Ok(()) },
                )
                .await
                .expect("event should honor custom window boundary");
                assert_eq!(disposition, expected);
            }

            assert_eq!(process_calls, 2);
            assert_eq!(message_count(&database.pool).await, 2);
        });
    }

    #[test]
    fn recent_product_dedupe_is_scoped_to_account_group_and_custom_window() {
        tauri::async_runtime::block_on(async {
            let database = TestDatabase::new().await;
            let policy = DedupePolicy::new(Duration::from_secs(90))
                .expect("caller supplied bounded custom product window");
            let timestamps: (String, String, String) = sqlx::query_as(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'), \
                        strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds'), \
                        strftime('%Y-%m-%dT%H:%M:%fZ','now','+91 seconds')",
            )
            .fetch_one(&database.pool)
            .await
            .expect("make deterministic product dedupe timestamps");
            for (index, (timestamp, text, expected_deals)) in [
                (timestamps.0, "first product mention", 1),
                (timestamps.1, "different caption same product", 1),
                (timestamps.2, "outside product window", 2),
            ]
            .into_iter()
            .enumerate()
            {
                let mut event = message(format!("product-window-{index}"));
                event.received_at = timestamp;
                event.content = MessageContent::Text {
                    text: text.to_owned(),
                };
                assert_eq!(
                    ingest_then_process_then_ack_with_policy(
                        &database.pool,
                        event,
                        policy,
                        |_| async { Ok(processing_result(vec![product_candidate("12", "34")])) },
                        || async { Ok(()) },
                    )
                    .await
                    .expect("message and product candidate should persist atomically"),
                    IngestDisposition::Stored
                );
                assert_eq!(deal_count(&database.pool).await, expected_deals);
            }
        });
    }
}

pub(crate) mod sidecar_events {
    use std::{sync::Arc, time::Duration};

    use serde::Deserialize;
    use serde_json::Value;
    use sqlx::SqlitePool;
    use tokio::sync::{Mutex, watch};

    use super::{DedupePolicy, IncomingMessage, MessageContent, ingest_with_sidecar_then_ack};
    use crate::{
        db::repositories::{ChannelType, DiscoveredGroup, GroupRepository},
        groups::{
            check_telegram_poll_continuity, record_telegram_poll_checkpoint,
            revoke_departed_telegram_group,
        },
        queue::{current_time_ms, sender::SenderControl},
        sidecar::{SidecarError, SidecarHandle},
    };

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Event {
        event_id: String,
        account_id: String,
        channel: String,
        #[serde(flatten)]
        kind: Kind,
    }

    #[derive(Deserialize)]
    #[serde(tag = "kind", content = "payload", rename_all = "SCREAMING_SNAKE_CASE")]
    enum Kind {
        GroupUpserted {
            group_id: String,
            name: String,
            is_direct: bool,
        },
        GroupRemoved {
            group_id: String,
        },
        TelegramPollCheckpoint {
            phase: CheckpointPhase,
            started_at_ms: i64,
        },
        Message {
            group_id: String,
            message_id: String,
            sender_id: String,
            text: String,
            sent_at: String,
            is_from_self: bool,
            sender_name: Option<String>,
        },
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "SCREAMING_SNAKE_CASE")]
    enum CheckpointPhase {
        Check,
        Record,
    }

    fn group_id_is_valid(group_id: &str) -> bool {
        let Some(number) = group_id.strip_prefix('-') else {
            return false;
        };
        !number.starts_with('0') && number.len() <= 16 && number.parse::<u64>().is_ok()
    }

    async fn handle_telegram_event(
        pool: &SqlitePool,
        sender: &SenderControl,
        handle: &SidecarHandle,
        generation: u64,
        event: Event,
    ) -> Result<(), ()> {
        let Event {
            event_id,
            account_id,
            channel,
            kind,
        } = event;
        if channel != "TELEGRAM"
            || !handle.is_current_generation(generation)
            || !account_id.starts_with("telegram:")
            || event_id.len() > 256
        {
            return Err(());
        }
        let scope = account_id.clone();
        let ipc = handle.clone();
        let acknowledge = move || async move {
            tauri::async_runtime::spawn_blocking(move || {
                ipc.acknowledge_telegram_event(generation, &scope, &event_id)
            })
            .await
            .map_err(|_| "Telegram event acknowledgement failed.".to_owned())?
            .map_err(|_| "Telegram event acknowledgement failed.".to_owned())
        };
        match kind {
            Kind::TelegramPollCheckpoint {
                phase,
                started_at_ms,
            } => {
                {
                    let _permissions = sender.lock_destination_permissions().await;
                    let now_ms = current_time_ms();
                    let fresh = now_ms
                        .checked_sub(started_at_ms)
                        .is_some_and(|age| (0..45_000).contains(&age));
                    if !handle.is_current_generation(generation) || !fresh {
                        return Err(());
                    }
                    match phase {
                        CheckpointPhase::Check => {
                            check_telegram_poll_continuity(pool, &account_id, now_ms).await
                        }
                        CheckpointPhase::Record => {
                            record_telegram_poll_checkpoint(pool, &account_id, started_at_ms).await
                        }
                    }
                    .map_err(|_| ())?;
                }
                acknowledge().await.map_err(|_| ())
            }
            Kind::GroupUpserted {
                group_id,
                name,
                is_direct,
            } => {
                if !group_id_is_valid(&group_id) || is_direct {
                    return Err(());
                }
                let group = DiscoveredGroup {
                    group_id,
                    group_name: crate::security::redact_log_message(name.trim()),
                };
                GroupRepository::new(pool.clone())
                    .sync_discovered(&account_id, ChannelType::Telegram, &[group])
                    .await
                    .map_err(|_| ())?;
                acknowledge().await.map_err(|_| ())
            }
            Kind::GroupRemoved { group_id } => {
                if !group_id_is_valid(&group_id) {
                    return Err(());
                }
                {
                    let _permissions = sender.lock_destination_permissions().await;
                    revoke_departed_telegram_group(pool, &account_id, &group_id)
                        .await
                        .map_err(|_| ())?;
                }
                acknowledge().await.map_err(|_| ())
            }
            Kind::Message {
                group_id,
                message_id,
                sender_id,
                text,
                sent_at,
                is_from_self,
                sender_name,
            } => {
                if !group_id_is_valid(&group_id)
                    || !message_id.parse::<u64>().is_ok_and(|id| id > 0)
                    || !sender_id.parse::<u64>().is_ok_and(|id| id > 0)
                {
                    return Err(());
                }
                let event = IncomingMessage {
                    account_id,
                    group_id,
                    external_message_id: message_id,
                    sender_id,
                    sender_name,
                    sender_is_self: is_from_self,
                    sender_is_bot: false,
                    channel: ChannelType::Telegram,
                    received_at: sent_at,
                    content: MessageContent::Text {
                        text: crate::security::redact_log_message(&text),
                    },
                };
                let policy = DedupePolicy::new(Duration::from_secs(60))
                    .expect("valid Telegram dedupe policy");
                ingest_with_sidecar_then_ack(pool, event, policy, handle, acknowledge)
                    .await
                    .map(|_| ())
                    .map_err(|_| ())
            }
        }
    }

    async fn handle_event(
        pool: &SqlitePool,
        sender: &SenderControl,
        handle: &SidecarHandle,
        generation: u64,
        value: Value,
    ) {
        if !handle.is_current_generation(generation) {
            return;
        }
        match value.get("channel").and_then(Value::as_str) {
            Some("TELEGRAM") => {
                if let Ok(event) = serde_json::from_value::<Event>(value) {
                    let _ = handle_telegram_event(pool, sender, handle, generation, event).await;
                }
            }
            Some("ZALO_PERSONAL") => {
                let _ = crate::sidecar::events::ingest_personal_zalo_event(
                    pool, sender, handle, generation, &value,
                )
                .await;
            }
            _ => (),
        }
    }

    #[derive(Clone)]
    pub(crate) struct Worker {
        stop: watch::Sender<bool>,
        task: Arc<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>>,
        ingest: Arc<Mutex<()>>,
    }

    impl Worker {
        pub(crate) fn start(
            pool: SqlitePool,
            handle: SidecarHandle,
            sender: SenderControl,
        ) -> Self {
            let (stop, stopped) = watch::channel(false);
            let ingest = Arc::new(Mutex::new(()));
            let event_slot = ingest.clone();
            let task = tauri::async_runtime::spawn(async move {
                while !*stopped.borrow() {
                    let ipc = handle.clone();
                    let result = tauri::async_runtime::spawn_blocking(move || {
                        ipc.recv_scoped_event(Duration::from_millis(250))
                    })
                    .await;
                    match result {
                        Ok(Ok((generation, raw))) => {
                            let _slot = event_slot.lock().await;
                            if *stopped.borrow() {
                                break;
                            }
                            // Replays after a failed ingest or ACK retain their provider ID.
                            handle_event(&pool, &sender, &handle, generation, raw).await;
                        }
                        Ok(Err(SidecarError::Timeout)) => (),
                        _ => break,
                    }
                }
            });
            Self {
                stop,
                task: Arc::new(Mutex::new(Some(task))),
                ingest,
            }
        }

        pub(crate) async fn exclusive_ingest(&self) -> tokio::sync::MutexGuard<'_, ()> {
            self.ingest.lock().await
        }

        pub(crate) async fn stop(&self) -> Result<(), String> {
            let _ = self.stop.send(true);
            if let Some(task) = self.task.lock().await.take() {
                task.await
                    .map_err(|_| "Sidecar event worker did not stop.".to_owned())?;
            }
            Ok(())
        }
    }
}
