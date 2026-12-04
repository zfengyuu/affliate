use std::{
    error::Error,
    fmt, fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use serde::Serialize;
use sqlx::{Connection, SqliteConnection, SqlitePool, sqlite::SqliteConnectOptions};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

use crate::{
    db::audit::{AuditQuery, AuditStore},
    db::repositories::PageRequest,
};

const BACKUP_DIRECTORY: &str = "backups";
const EXPORT_DIRECTORY: &str = "exports";
const BACKUP_PREFIX: &str = "bonbon-backup-";
const BACKUP_SUFFIX: &str = ".sqlite";
const LEGACY_MIGRATION_VERSION: i64 = 4;
const QUEUE_MIGRATION_VERSION: i64 = 5;
const SCHEDULE_MIGRATION_VERSION: i64 = 6;
const SUB_ID_MIGRATION_VERSION: i64 = 7;
const BROADCAST_MIGRATION_VERSION: i64 = 8;
const CURRENT_MIGRATION_VERSION: i64 = 9;
const MAX_BACKUP_BYTES: u64 = 2 * 1024 * 1024 * 1024;

const RESTORE_V4_JOBS_SQL: &str = r#"
INSERT INTO jobs (
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    status, payload_text, lease_until, lease_until_ms, lease_token, attempts, last_error,
    sent_at, external_sent_message_id, created_at, updated_at
)
SELECT
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    CASE status
        WHEN 'DETECTED' THEN 'PENDING_REVIEW'
        WHEN 'PARSED' THEN 'PENDING_REVIEW'
        WHEN 'NEEDS_REVIEW' THEN 'PENDING_REVIEW'
        WHEN 'RETRYABLE_FAILED' THEN 'FAILED'
        WHEN 'FATAL_FAILED' THEN 'FAILED'
        WHEN 'UNKNOWN_RESULT' THEN 'UNKNOWN'
        WHEN 'SENDING' THEN 'UNKNOWN'
        ELSE status
    END,
    payload_text, NULL, NULL, NULL, attempts,
    CASE WHEN status = 'SENDING' THEN COALESCE(last_error, 'Legacy SENDING outcome requires manual reconciliation') ELSE last_error END,
    sent_at, external_sent_message_id, created_at, updated_at
FROM restore_source.jobs
"#;

#[derive(Debug)]
pub enum BackupError {
    InvalidBackupId,
    InvalidDatabase,
    InvalidRetention,
    ShopeeReportCredentialsPresent,
    Export,
    Database(sqlx::Error),
    Io(io::Error),
}

impl fmt::Display for BackupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBackupId => formatter.write_str("backup identifier is invalid"),
            Self::InvalidDatabase => formatter.write_str("backup database failed validation"),
            Self::InvalidRetention => formatter.write_str("retention policy is invalid"),
            Self::ShopeeReportCredentialsPresent => {
                formatter.write_str("revoke Shopee report credentials before restoring")
            }
            Self::Export => formatter.write_str("activity export could not be completed"),
            Self::Database(_) => formatter.write_str("backup database operation failed"),
            Self::Io(_) => formatter.write_str("backup file operation failed"),
        }
    }
}

impl Error for BackupError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<sqlx::Error> for BackupError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl From<io::Error> for BackupError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct BackupArtifact {
    pub id: String,
    pub created_at: String,
    pub size_bytes: u64,
}

pub async fn create_backup(
    pool: &SqlitePool,
    app_data_dir: &Path,
) -> Result<BackupArtifact, BackupError> {
    let directory = backup_directory(app_data_dir)?;
    let id = Uuid::new_v4().to_string();
    let path = directory.join(backup_file_name(&id));
    let staging = directory.join(format!(".{id}.pending"));
    let path_for_sql = staging.to_string_lossy().into_owned();

    let result = async {
        // VACUUM INTO is SQLite's online snapshot operation; copying the live .db file would
        // omit committed WAL pages and is intentionally not used.
        sqlx::query("VACUUM INTO ?")
            .bind(path_for_sql)
            .execute(pool)
            .await?;
        set_private_file_permissions(&staging)?;
        sanitize_snapshot(&staging).await?;
        validate_backup_database(&staging).await?;
        let artifact = backup_artifact(&staging, &id)?;
        fs::rename(&staging, &path)?;
        Ok(artifact)
    }
    .await;

    if result.is_err() {
        let _ = fs::remove_file(&staging);
    }
    result
}

pub async fn list_backups(app_data_dir: &Path) -> Result<Vec<BackupArtifact>, BackupError> {
    let directory = backup_directory(app_data_dir)?;
    let mut results = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if !file_type.is_file() {
            continue;
        }
        let Some(id) = backup_id_from_filename(&entry.file_name().to_string_lossy()) else {
            continue;
        };
        if let Ok(artifact) = backup_artifact(&entry.path(), &id) {
            results.push(artifact);
        }
    }
    results.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(results)
}

pub async fn restore_backup(
    pool: &SqlitePool,
    app_data_dir: &Path,
    backup_id: &str,
) -> Result<u64, BackupError> {
    validate_backup_id(backup_id)?;
    let directory = backup_directory(app_data_dir)?;
    let path = directory.join(backup_file_name(backup_id));
    let metadata = fs::symlink_metadata(&path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > MAX_BACKUP_BYTES
    {
        return Err(BackupError::InvalidDatabase);
    }
    validate_backup_database(&path).await?;
    restore_from_validated_path(pool, &path).await
}

async fn restore_from_validated_path(
    pool: &SqlitePool,
    backup_path: &Path,
) -> Result<u64, BackupError> {
    let canonical_path = backup_path.canonicalize()?;
    let mut connection = pool.acquire().await?;
    sqlx::query("ATTACH DATABASE ? AS restore_source")
        .bind(canonical_path.to_string_lossy().as_ref())
        .execute(&mut *connection)
        .await?;

    let restore_result = restore_transaction(&mut connection).await;
    let detach_result = sqlx::query("DETACH DATABASE restore_source")
        .execute(&mut *connection)
        .await;

    match restore_result {
        Ok(disconnected_accounts) => {
            detach_result?;
            Ok(disconnected_accounts)
        }
        Err(error) => {
            // A failed copy must release the attached source before returning this connection
            // to the pool. The transaction helper has already rolled back before this point.
            let _ = detach_result;
            Err(error)
        }
    }
}

async fn restore_transaction(connection: &mut SqliteConnection) -> Result<u64, BackupError> {
    let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
    let result = async {
        let has_shopee_credentials: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM shopee_report_grants)")
                .fetch_one(&mut *transaction)
                .await?;
        if has_shopee_credentials {
            return Err(BackupError::ShopeeReportCredentialsPresent);
        }
        sqlx::query("PRAGMA defer_foreign_keys = ON")
            .execute(&mut *transaction)
            .await?;
        let account_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM restore_source.accounts")
                .fetch_one(&mut *transaction)
                .await?;
        let source_migration_version: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(version), 0) FROM restore_source._sqlx_migrations WHERE success = 1",
        )
        .fetch_one(&mut *transaction)
        .await?;

        for sql in [
            "DELETE FROM shopee_report_rows",
            "DELETE FROM jobs",
            "DELETE FROM deals",
            "DELETE FROM source_messages",
            "DELETE FROM group_permissions",
            "DELETE FROM activity_events",
            "DELETE FROM health_store",
            "DELETE FROM affiliate_profiles",
            "DELETE FROM app_settings",
            "DELETE FROM routes",
            "DELETE FROM accounts",
        ] {
            sqlx::query(sql).execute(&mut *transaction).await?;
        }

        // OS credential store items are never inside the SQLite backup. Opaque references may
        // be stale on another install, so restored accounts must always start disconnected.
        for sql in [
            "INSERT INTO accounts (id,channel,external_account_id,display_name,status,is_test_account,secret_ref,last_heartbeat,last_error,created_at) \
             SELECT id,channel,external_account_id,display_name,'DISCONNECTED',is_test_account,NULL,NULL,NULL,created_at FROM restore_source.accounts",
            "INSERT INTO affiliate_profiles SELECT * FROM restore_source.affiliate_profiles",
            "INSERT INTO app_settings SELECT * FROM restore_source.app_settings \
             WHERE lower(key) NOT LIKE '%secret%' AND lower(key) NOT LIKE '%token%' \
             AND lower(key) NOT LIKE '%cookie%' AND lower(key) NOT LIKE '%password%' \
             AND lower(key) NOT LIKE '%credential%' AND lower(key) NOT LIKE '%authorization%' \
             AND lower(key) NOT LIKE '%qr%'",
            "INSERT INTO routes SELECT * FROM restore_source.routes",
            "INSERT INTO group_permissions SELECT * FROM restore_source.group_permissions",
            "INSERT INTO source_messages SELECT * FROM restore_source.source_messages",
            "INSERT INTO activity_events (id,severity,component,event_type,message,details,created_at,cause,phase,correlation_id,trace_id,route_id,job_id) \
             SELECT id,severity,component,event_type,message,details,created_at,cause,phase,correlation_id,trace_id,route_id,job_id FROM restore_source.activity_events",
        ] {
            sqlx::query(sql).execute(&mut *transaction).await?;
        }

        if source_migration_version >= SUB_ID_MIGRATION_VERSION {
            sqlx::query("INSERT INTO deals SELECT * FROM restore_source.deals")
                .execute(&mut *transaction)
                .await?;
        } else {
            sqlx::query(
                "INSERT INTO deals (id,source_message_id,raw_url,canonical_url,affiliate_url, \
                 shop_id,item_id,display_model_id,title,price_amount,price_currency,original_caption, \
                 edited_caption,variant_warning,attribution,status,created_at,updated_at) \
                 SELECT id,source_message_id,raw_url,canonical_url,affiliate_url,shop_id,item_id, \
                 display_model_id,title,price_amount,price_currency,original_caption,edited_caption, \
                 variant_warning,attribution,status,created_at,updated_at FROM restore_source.deals",
            )
            .execute(&mut *transaction)
            .await?;
        }

        if source_migration_version == LEGACY_MIGRATION_VERSION {
            sqlx::query(RESTORE_V4_JOBS_SQL)
                .execute(&mut *transaction)
                .await?;
        } else if source_migration_version == QUEUE_MIGRATION_VERSION {
            sqlx::query(
                "INSERT INTO jobs (id,deal_id,route_id,destination_channel,destination_account_id, \
                 destination_group_id,status,payload_text,lease_until,lease_until_ms,lease_token, \
                 attempts,last_error,sent_at,external_sent_message_id,created_at,updated_at, \
                 scheduled_at,schedule_timezone) \
                 SELECT id,deal_id,route_id,destination_channel,destination_account_id, \
                 destination_group_id,status,payload_text,lease_until,lease_until_ms,lease_token, \
                 attempts,last_error,sent_at,external_sent_message_id,created_at,updated_at,NULL,NULL \
                 FROM restore_source.jobs",
            )
            .execute(&mut *transaction)
            .await?;
        } else if matches!(source_migration_version, SCHEDULE_MIGRATION_VERSION | SUB_ID_MIGRATION_VERSION) {
            sqlx::query(
                "INSERT INTO jobs (id,deal_id,route_id,destination_channel,destination_account_id, \
                 destination_group_id,status,payload_text,lease_until,lease_until_ms,lease_token, \
                 attempts,last_error,sent_at,external_sent_message_id,created_at,updated_at, \
                 scheduled_at,schedule_timezone) \
                 SELECT id,deal_id,route_id,destination_channel,destination_account_id, \
                 destination_group_id,status,payload_text,lease_until,lease_until_ms,lease_token, \
                 attempts,last_error,sent_at,external_sent_message_id,created_at,updated_at, \
                 scheduled_at,schedule_timezone FROM restore_source.jobs",
            )
            .execute(&mut *transaction)
            .await?;
        } else if source_migration_version >= BROADCAST_MIGRATION_VERSION {
            sqlx::query("INSERT INTO jobs SELECT * FROM restore_source.jobs")
                .execute(&mut *transaction)
                .await?;
        } else {
            return Err(BackupError::InvalidDatabase);
        }

        if source_migration_version == CURRENT_MIGRATION_VERSION {
            sqlx::query(
                "INSERT INTO shopee_report_rows (
                    profile_id,affiliate_id,report_source,conversion_id,purchase_time,net_commission,imported_at,range_from,range_to,validation_id
                 )
                 SELECT profile_id,affiliate_id,report_source,conversion_id,purchase_time,net_commission,imported_at,range_from,range_to,validation_id
                 FROM restore_source.shopee_report_rows",
            )
            .execute(&mut *transaction)
            .await?;
        }

        let violation = sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut *transaction)
            .await?;
        if violation.is_some() {
            return Err(BackupError::InvalidDatabase);
        }
        u64::try_from(account_count).map_err(|_| BackupError::InvalidDatabase)
    }
    .await;

    match result {
        Ok(accounts) => {
            transaction.commit().await?;
            Ok(accounts)
        }
        Err(error) => {
            transaction.rollback().await?;
            Err(error)
        }
    }
}

async fn sanitize_snapshot(path: &Path) -> Result<(), BackupError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(5));
    let mut connection = SqliteConnection::connect_with(&options).await?;
    let result = async {
        // Publish only a sanitized snapshot, and erase values from freed pages before renaming.
        sqlx::query("PRAGMA secure_delete=ON").execute(&mut connection).await?;
        let mut transaction = connection.begin().await?;
        let has_report_grants: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='shopee_report_grants')",
        ).fetch_one(&mut *transaction).await?;
        if has_report_grants {
            sqlx::query("DELETE FROM shopee_report_grants").execute(&mut *transaction).await?;
        }
        sqlx::query(
            "UPDATE accounts SET status='DISCONNECTED', secret_ref=NULL, last_heartbeat=NULL, last_error=NULL",
        )
        .execute(&mut *transaction)
        .await?;
        sqlx::query("DELETE FROM health_store")
            .execute(&mut *transaction)
            .await?;
        sqlx::query(
            "DELETE FROM app_settings WHERE lower(key) LIKE '%secret%' OR lower(key) LIKE '%token%' \
             OR lower(key) LIKE '%cookie%' OR lower(key) LIKE '%password%' OR lower(key) LIKE '%credential%' \
             OR lower(key) LIKE '%authorization%' OR lower(key) LIKE '%qr%'",
        )
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        sqlx::query("VACUUM").execute(&mut connection).await?;
        Ok::<(), BackupError>(())
    }
    .await;
    let close = connection.close().await;
    result?;
    close?;
    Ok(())
}

async fn validate_backup_database(path: &Path) -> Result<(), BackupError> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() == 0
        || metadata.len() > MAX_BACKUP_BYTES
    {
        return Err(BackupError::InvalidDatabase);
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .read_only(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|_| BackupError::InvalidDatabase)?;
    let result = async {
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
        if integrity != "ok" {
            return Err(BackupError::InvalidDatabase);
        }
        let migration_version: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1",
        )
        .fetch_one(&mut connection)
        .await
        .map_err(|_| BackupError::InvalidDatabase)?;
        if migration_version != LEGACY_MIGRATION_VERSION
            && migration_version != QUEUE_MIGRATION_VERSION
            && migration_version != SCHEDULE_MIGRATION_VERSION
            && migration_version != SUB_ID_MIGRATION_VERSION
            && migration_version != BROADCAST_MIGRATION_VERSION
            && migration_version != CURRENT_MIGRATION_VERSION
        {
            return Err(BackupError::InvalidDatabase);
        }
        let required_tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN \
             ('accounts','affiliate_profiles','app_settings','group_permissions','source_messages', \
              'routes','deals','jobs','activity_events','health_store')",
        )
        .fetch_one(&mut connection)
        .await
        .map_err(|_| BackupError::InvalidDatabase)?;
        if required_tables != 10 {
            return Err(BackupError::InvalidDatabase);
        }
        if migration_version >= QUEUE_MIGRATION_VERSION {
            let required_queue_lease_columns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('lease_token','lease_until_ms')",
            )
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
            if required_queue_lease_columns != 2 {
                return Err(BackupError::InvalidDatabase);
            }
        }
        if migration_version >= SCHEDULE_MIGRATION_VERSION {
            let required_schedule_columns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('scheduled_at','schedule_timezone')",
            )
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
            if required_schedule_columns != 2 {
                return Err(BackupError::InvalidDatabase);
            }
        }
        if migration_version >= SUB_ID_MIGRATION_VERSION {
            let required_sub_id_column: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('deals') WHERE name = 'sub_id'",
            )
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
            if required_sub_id_column != 1 {
                return Err(BackupError::InvalidDatabase);
            }
        }
        if migration_version >= BROADCAST_MIGRATION_VERSION {
            let broadcast_columns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('broadcast_id','broadcast_permission_id')",
            )
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
            if broadcast_columns != 2 {
                return Err(BackupError::InvalidDatabase);
            }
        }
        if migration_version == CURRENT_MIGRATION_VERSION {
            let report_tables: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'
                 AND name IN ('shopee_report_grants','shopee_report_rows')",
            )
            .fetch_one(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
            if report_tables != 2 {
                return Err(BackupError::InvalidDatabase);
            }
        }
        let violation = sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut connection)
            .await
            .map_err(|_| BackupError::InvalidDatabase)?;
        if violation.is_some() {
            return Err(BackupError::InvalidDatabase);
        }
        Ok(())
    }
    .await;
    let close = connection.close().await;
    result?;
    close?;
    Ok(())
}

pub async fn export_activity_csv(
    pool: &SqlitePool,
    app_data_dir: &Path,
    from: &str,
    to: &str,
) -> Result<(PathBuf, usize), BackupError> {
    let query = AuditQuery::new(
        None,
        None,
        Some(from.to_owned()),
        Some(to.to_owned()),
        Some(PageRequest::MAX_LIMIT),
        Some(0),
    )
    .map_err(|_| BackupError::InvalidRetention)?;
    let events = AuditStore::new(pool.clone())
        .export(query)
        .await
        .map_err(|_| BackupError::Export)?;
    let count = events.len();
    let mut csv = String::from(
        "id,severity,component,event_type,message,cause,phase,route_id,job_id,correlation_id,trace_id,details,created_at\r\n",
    );
    for event in events {
        let fields = [
            event.id,
            event.severity,
            event.component,
            event.event_type,
            event.message,
            event.cause.unwrap_or_default(),
            event.phase.unwrap_or_default(),
            event.route_id.unwrap_or_default(),
            event.job_id.unwrap_or_default(),
            event.correlation_id.unwrap_or_default(),
            event.trace_id.unwrap_or_default(),
            event
                .details
                .map(|value| value.to_string())
                .unwrap_or_default(),
            event.created_at,
        ];
        csv.push_str(
            &fields
                .iter()
                .map(|field| sanitize_csv_cell(field))
                .collect::<Vec<_>>()
                .join(","),
        );
        csv.push_str("\r\n");
    }

    let directory = ensure_private_directory(app_data_dir, EXPORT_DIRECTORY)?;
    let path = directory.join(format!("activity-{}.csv", Uuid::new_v4()));
    fs::write(&path, csv)?;
    set_private_file_permissions(&path)?;
    Ok((path, count))
}

/// Quotes a CSV field and prefixes spreadsheet formula-leading values with an apostrophe.
pub fn sanitize_csv_cell(value: &str) -> String {
    let first_non_space = value
        .trim_start_matches(|character: char| character.is_whitespace() || character.is_control())
        .chars()
        .next();
    let needs_formula_guard = matches!(first_non_space, Some('=' | '+' | '-' | '@'));
    let safe = if needs_formula_guard {
        format!("'{value}")
    } else {
        value.to_owned()
    };
    format!("\"{}\"", safe.replace('"', "\"\""))
}

pub(super) fn backup_directory(app_data_dir: &Path) -> Result<PathBuf, BackupError> {
    ensure_private_directory(app_data_dir, BACKUP_DIRECTORY)
}

fn ensure_private_directory(app_data_dir: &Path, name: &str) -> Result<PathBuf, BackupError> {
    let directory = app_data_dir.join(name);
    fs::create_dir_all(&directory)?;
    if fs::symlink_metadata(&directory)?.file_type().is_symlink() {
        return Err(BackupError::InvalidDatabase);
    }
    set_private_directory_permissions(&directory)?;
    Ok(directory)
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> Result<(), BackupError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_private_directory_permissions(_path: &Path) -> Result<(), BackupError> {
    // Windows ACLs are inherited from Tauri's per-user app data directory.
    Ok(())
}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> Result<(), BackupError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_private_file_permissions(_path: &Path) -> Result<(), BackupError> {
    Ok(())
}

pub(super) fn backup_file_name(id: &str) -> String {
    format!("{BACKUP_PREFIX}{id}{BACKUP_SUFFIX}")
}

fn backup_id_from_filename(name: &str) -> Option<String> {
    let id = name
        .strip_prefix(BACKUP_PREFIX)?
        .strip_suffix(BACKUP_SUFFIX)?;
    validate_backup_id(id).ok()?;
    Some(id.to_owned())
}

fn validate_backup_id(id: &str) -> Result<(), BackupError> {
    let parsed = Uuid::parse_str(id).map_err(|_| BackupError::InvalidBackupId)?;
    if parsed.to_string() != id.to_ascii_lowercase() {
        return Err(BackupError::InvalidBackupId);
    }
    Ok(())
}

fn backup_artifact(path: &Path, id: &str) -> Result<BackupArtifact, BackupError> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > MAX_BACKUP_BYTES
    {
        return Err(BackupError::InvalidDatabase);
    }
    let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let created_at = OffsetDateTime::from(modified)
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned());
    Ok(BackupArtifact {
        id: id.to_owned(),
        created_at,
        size_bytes: metadata.len(),
    })
}
