use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use sqlx::{Connection, SqliteConnection, SqlitePool, sqlite::SqliteConnectOptions};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::db::{
    audit::{AuditQuery, AuditStore, NewActivityEvent},
    open_database_at,
};

use super::store::{backup_directory, backup_file_name};
use super::*;

static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

struct TestDatabase {
    root: PathBuf,
    pool: SqlitePool,
}

impl TestDatabase {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let serial = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "bonbon-p02-t06-{label}-{}-{nanos}-{serial}",
            std::process::id()
        ));
        fs::create_dir(&root).expect("create isolated temporary app data");
        let pool = tauri::async_runtime::block_on(open_database_at(&root))
            .expect("open isolated database");
        Self { root, pool }
    }

    fn root(&self) -> &Path {
        &self.root
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        tauri::async_runtime::block_on(self.pool.close());
        fs::remove_dir_all(&self.root).expect("remove only isolated test data");
    }
}

async fn insert_account(pool: &SqlitePool, id: &str, secret_ref: Option<&str>) {
    sqlx::query(
        "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,secret_ref,created_at) \
         VALUES (?, 'MOCK', ?, ?, 'ONLINE', 1, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(id)
    .bind(format!("external-{id}"))
    .bind(format!("Account {id}"))
    .bind(secret_ref)
    .execute(pool)
    .await
    .expect("insert test account");
}

async fn insert_route(pool: &SqlitePool, id: &str) {
    sqlx::query(
        "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel,destination_group_id,created_at,updated_at) \
         VALUES (?, 'Test route', 'MOCK', 'source', 'MOCK', 'destination', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(id)
    .execute(pool)
    .await
    .expect("insert test route");
}

async fn insert_deal(pool: &SqlitePool, id: &str) {
    sqlx::query(
        "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,status,created_at,updated_at) \
         VALUES (?, 'https://example.invalid/item', 'https://example.invalid/item', 'shop', ?, 'APPROVED', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(id)
    .bind(id)
    .execute(pool)
    .await
    .expect("insert test deal");
}

#[test]
fn backup_uses_consistent_snapshot_and_excludes_credential_references() {
    let source = TestDatabase::new("snapshot");
    tauri::async_runtime::block_on(async {
        insert_account(&source.pool, "acct-1", Some("keyring:acct-1")).await;
        sqlx::query("INSERT INTO app_settings(key,json_value,updated_at) VALUES('theme','\"dark\"',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('api_token','\"synthetic-token-payload\"',strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
            .execute(&source.pool).await.expect("insert test settings");
        let artifact = create_backup(&source.pool, source.root())
            .await
            .expect("create SQLite snapshot");

        let path = backup_directory(source.root())
            .expect("backup directory")
            .join(backup_file_name(&artifact.id));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(path.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        let options = SqliteConnectOptions::new().filename(&path).read_only(true);
        let mut backup = SqliteConnection::connect_with(&options)
            .await
            .expect("open generated snapshot read-only");
        let (status, reference): (String, Option<String>) =
            sqlx::query_as("SELECT status,secret_ref FROM accounts WHERE id='acct-1'")
                .fetch_one(&mut backup)
                .await
                .expect("read sanitized account");
        assert_eq!(status, "DISCONNECTED");
        assert_eq!(reference, None);
        let secret_setting: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM app_settings WHERE key='api_token' OR json_value LIKE '%synthetic-token-payload%'",
        )
        .fetch_one(&mut backup)
        .await
        .expect("confirm sensitive setting omitted");
        assert_eq!(secret_setting, 0);
        assert_eq!(list_backups(source.root()).await.unwrap().len(), 1);
        backup.close().await.expect("close read-only snapshot");
    });
}

#[test]
fn restore_reopens_with_relationships_and_forces_accounts_disconnected() {
    let source = TestDatabase::new("restore-source");
    let target = TestDatabase::new("restore-target");
    tauri::async_runtime::block_on(async {
        insert_account(&source.pool, "acct-src", Some("keyring:stale-ref")).await;
        insert_route(&source.pool, "route-src").await;
        sqlx::query("INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled) VALUES('group-src','MOCK','acct-src','g-1','Group','DESTINATION',1)")
            .execute(&source.pool).await.expect("insert related group");
        insert_deal(&source.pool, "deal-src").await;
        sqlx::query("INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id,destination_group_id,status,payload_text,created_at,updated_at) VALUES('job-src','deal-src','route-src','MOCK','acct-src','g-1','QUEUED','sample payload',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
            .execute(&source.pool).await.expect("insert related job");
        let artifact = create_backup(&source.pool, source.root())
            .await
            .expect("create restore fixture backup");

        insert_account(&target.pool, "acct-old", None).await;
        let disconnected_count = restore_backup(&target.pool, source.root(), &artifact.id)
            .await
            .expect("restore validated backup transactionally");
        assert_eq!(disconnected_count, 1);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM accounts WHERE id='acct-old'")
                .fetch_one(&target.pool)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM group_permissions WHERE account_id='acct-src'"
            )
            .fetch_one(&target.pool)
            .await
            .unwrap(),
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM jobs WHERE deal_id='deal-src' AND route_id='route-src'"
            )
            .fetch_one(&target.pool)
            .await
            .unwrap(),
            1
        );
        let (status, reference): (String, Option<String>) =
            sqlx::query_as("SELECT status,secret_ref FROM accounts WHERE id='acct-src'")
                .fetch_one(&target.pool)
                .await
                .unwrap();
        assert_eq!((status.as_str(), reference), ("DISCONNECTED", None));
        assert!(
            sqlx::query("PRAGMA foreign_key_check")
                .fetch_optional(&target.pool)
                .await
                .unwrap()
                .is_none()
        );

        target.pool.close().await;
        let reopened = open_database_at(target.root())
            .await
            .expect("reopen fresh restored application database");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM jobs WHERE id='job-src'")
                .fetch_one(&reopened)
                .await
                .unwrap(),
            1
        );
        reopened.close().await;
    });
}

#[test]
fn v6_backup_restores_into_current_database_with_unconverted_sub_id_unavailable() {
    let source = TestDatabase::new("v6-source");
    let target = TestDatabase::new("current-target");
    tauri::async_runtime::block_on(async {
        insert_account(&source.pool, "acct-v6", None).await;
        insert_route(&source.pool, "route-v6").await;
        insert_deal(&source.pool, "deal-v6").await;
        sqlx::query("INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id,destination_group_id,status,payload_text,created_at,updated_at) VALUES('job-v6','deal-v6','route-v6','MOCK','acct-v6','group-v6','PENDING_REVIEW','fixture',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
            .execute(&source.pool).await.expect("insert v6-compatible job fixture");
        let artifact = create_backup(&source.pool, source.root())
            .await
            .expect("create current fixture backup before downgrading it to v6 shape");
        let path = backup_directory(source.root())
            .expect("backup directory")
            .join(backup_file_name(&artifact.id));
        let mut v6_backup =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path))
                .await
                .expect("open fixture backup for v6 shape conversion");
        sqlx::query("DROP INDEX idx_deals_sub_id")
            .execute(&mut v6_backup)
            .await
            .expect("remove v7-only sub_id index");
        sqlx::query("ALTER TABLE deals DROP COLUMN sub_id")
            .execute(&mut v6_backup)
            .await
            .expect("remove v7-only sub_id column");
        sqlx::query("DELETE FROM _sqlx_migrations WHERE version>=7")
            .execute(&mut v6_backup)
            .await
            .expect("mark fixture as a v6 backup");
        let version: i64 =
            sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success=1")
                .fetch_one(&mut v6_backup)
                .await
                .expect("read downgraded backup migration version");
        assert_eq!(version, 6);
        v6_backup.close().await.expect("close v6 fixture backup");

        restore_backup(&target.pool, source.root(), &artifact.id)
            .await
            .expect("restore v6-compatible backup into current database");
        let (sub_id, affiliate_url): (Option<String>, Option<String>) =
            sqlx::query_as("SELECT sub_id,affiliate_url FROM deals WHERE id='deal-v6'")
                .fetch_one(&target.pool)
                .await
                .expect("read restored legacy deal");
        assert_eq!((sub_id, affiliate_url), (None, None));
        assert!(
            sqlx::query("PRAGMA foreign_key_check")
                .fetch_optional(&target.pool)
                .await
                .unwrap()
                .is_none()
        );
    });
}

#[test]
fn failed_restore_rolls_back_without_replacing_active_data() {
    let source = TestDatabase::new("rollback-source");
    let target = TestDatabase::new("rollback-target");
    tauri::async_runtime::block_on(async {
        insert_account(&source.pool, "acct-new", None).await;
        let artifact = create_backup(&source.pool, source.root()).await.unwrap();
        insert_account(&target.pool, "acct-existing", None).await;
        sqlx::query("CREATE TRIGGER reject_restored_account BEFORE INSERT ON accounts BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
            .execute(&target.pool).await.unwrap();

        assert!(
            restore_backup(&target.pool, source.root(), &artifact.id)
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM accounts WHERE id='acct-existing'")
                .fetch_one(&target.pool)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM accounts WHERE id='acct-new'")
                .fetch_one(&target.pool)
                .await
                .unwrap(),
            0
        );
    });
}

#[test]
fn restore_rejects_invalid_backup_before_touching_database() {
    let source = TestDatabase::new("invalid-source");
    let target = TestDatabase::new("invalid-target");
    tauri::async_runtime::block_on(async {
        insert_account(&target.pool, "acct-safe", None).await;
        let directory = backup_directory(source.root()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        fs::write(
            directory.join(backup_file_name(&id)),
            b"not a SQLite database",
        )
        .unwrap();
        assert!(
            restore_backup(&target.pool, source.root(), &id)
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM accounts WHERE id='acct-safe'")
                .fetch_one(&target.pool)
                .await
                .unwrap(),
            1
        );
    });
}

#[test]
fn csv_cells_quote_and_neutralize_formula_prefixes() {
    for input in [
        "=1+1",
        "+SUM(A1:A2)",
        "-cmd|' /C calc'!A0",
        "@SUM(1,1)",
        " \t=HYPERLINK(1)",
    ] {
        let sanitized = sanitize_csv_cell(input);
        assert!(
            sanitized.starts_with("\"'"),
            "unsafe formula should be guarded: {sanitized}"
        );
        assert!(sanitized.ends_with('"'));
    }
    assert_eq!(sanitize_csv_cell("a\"b"), "\"a\"\"b\"");
}

#[test]
fn activity_csv_export_uses_redaction_and_formula_neutralization() {
    let database = TestDatabase::new("csv");
    tauri::async_runtime::block_on(async {
        AuditStore::new(database.pool.clone())
            .append(NewActivityEvent {
                id: "evt-csv".into(),
                severity: "INFO".into(),
                component: "settings".into(),
                event_type: "export_test".into(),
                message: "=HYPERLINK(1) alice@example.invalid token=synthetic-value https://example.invalid/?session=abc".into(),
                cause: Some("user@example.invalid +84912345678".into()),
                phase: Some("finished".into()),
                route_id: None,
                job_id: None,
                correlation_id: Some("corr-1".into()),
                trace_id: Some("trace-1".into()),
                details: None,
                created_at: "2026-11-17T00:00:00Z".into(),
            })
            .await
            .expect("append redacted test activity");
        let (path, count) = export_activity_csv(
            &database.pool,
            database.root(),
            "2026-11-16T00:00:00Z",
            "2026-11-18T00:00:00Z",
        )
        .await
        .expect("write CSV export");
        assert_eq!(count, 1);
        let csv = fs::read_to_string(&path).unwrap();
        assert!(csv.contains("\"'=HYPERLINK(1)"));
        assert!(!csv.contains("alice@example.invalid"));
        assert!(!csv.contains("synthetic-value"));
        assert!(!csv.contains("session=abc"));
        assert!(csv.contains("[PII]"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let export_path = database.root().join("exports");
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(export_path).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
    });
}

#[test]
fn retention_defaults_are_explicit_configurable_and_delete_only_expired_records() {
    let database = TestDatabase::new("retention");
    tauri::async_runtime::block_on(async {
        let defaults = get_retention_policy(&database.pool).await.unwrap();
        assert!(defaults.is_default);
        assert_eq!(defaults.source_messages_days, 7);
        assert_eq!(defaults.deals_days, 30);
        assert_eq!(defaults.completed_jobs_days, 14);
        assert_eq!(defaults.activity_events_days, 30);

        insert_account(&database.pool, "acct-ret", None).await;
        insert_route(&database.pool, "route-ret").await;
        sqlx::query("INSERT INTO source_messages(id,account_id,group_id,external_message_id,sender_id,raw_text_excerpt,content_hash,received_at) VALUES('msg-old','acct-ret','g','m','s','old','h',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days')),('msg-new','acct-ret','g','m2','s','new','h2',strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
            .execute(&database.pool).await.unwrap();
        sqlx::query("INSERT INTO deals(id,source_message_id,raw_url,canonical_url,shop_id,item_id,status,created_at,updated_at) VALUES('deal-old','msg-old','https://e.invalid','https://e.invalid','s','old','APPROVED',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days')),('deal-recent',NULL,'https://e.invalid','https://e.invalid','s','recent','APPROVED',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),('deal-held',NULL,'https://e.invalid','https://e.invalid','s','held','APPROVED',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'))")
            .execute(&database.pool).await.unwrap();
        sqlx::query("INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id,destination_group_id,status,payload_text,created_at,updated_at) VALUES('job-old','deal-old','route-ret','MOCK','acct-ret','g','SENT','old',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days')),('job-active','deal-held','route-ret','MOCK','acct-ret','g','QUEUED','active',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days'))")
            .execute(&database.pool).await.unwrap();
        sqlx::query("INSERT INTO activity_events(id,severity,component,event_type,message,created_at) VALUES('evt-old','INFO','settings','old','old',strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days')),('evt-new','INFO','settings','new','new',strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
            .execute(&database.pool).await.unwrap();

        let policy = set_retention_policy(
            &database.pool,
            RetentionPolicy {
                source_messages_days: 10,
                deals_days: 20,
                completed_jobs_days: 30,
                activity_events_days: 15,
                schedule: CleanupSchedule::Manual,
                is_default: false,
                last_cleanup_at: None,
            },
        )
        .await
        .unwrap();
        assert!(!policy.is_default);
        let result = run_retention_cleanup(&database.pool).await.unwrap();
        assert_eq!(result.jobs_deleted, 1);
        assert_eq!(result.deals_deleted, 1);
        assert_eq!(result.source_messages_deleted, 1);
        assert_eq!(result.activity_events_deleted, 1);
        assert!(result.policy.last_cleanup_at.is_some());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM jobs WHERE id='job-active'")
                .fetch_one(&database.pool)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM deals WHERE id='deal-recent'")
                .fetch_one(&database.pool)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM deals WHERE id='deal-held'")
                .fetch_one(&database.pool)
                .await
                .unwrap(),
            1,
            "an old deal with an active job remains eligible for recovery",
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM source_messages WHERE id='msg-new'")
                .fetch_one(&database.pool)
                .await
                .unwrap(),
            1
        );

        let invalid = set_retention_policy(
            &database.pool,
            RetentionPolicy {
                source_messages_days: 0,
                schedule: CleanupSchedule::Manual,
                ..RetentionPolicy::defaults()
            },
        )
        .await;
        assert!(matches!(invalid, Err(BackupError::InvalidRetention)));
        let filtered = AuditStore::new(database.pool.clone())
            .list(AuditQuery::new(None, None, None, None, Some(10), Some(0)).unwrap())
            .await
            .unwrap();
        assert_eq!(filtered.total, 1);
    });
}

#[test]
fn scheduled_retention_defaults_off_and_runs_only_when_due() {
    let database = TestDatabase::new("retention-schedule");
    tauri::async_runtime::block_on(async {
        let now = OffsetDateTime::parse("2026-11-17T12:00:00Z", &Rfc3339).unwrap();
        let stale_received_at = (now - time::Duration::days(40)).format(&Rfc3339).unwrap();
        let defaults = get_retention_policy(&database.pool).await.unwrap();
        assert_eq!(defaults.schedule, CleanupSchedule::Manual);
        insert_account(&database.pool, "acct-schedule", None).await;
        sqlx::query("INSERT INTO source_messages(id,account_id,group_id,external_message_id,sender_id,raw_text_excerpt,content_hash,received_at) VALUES('msg-scheduled','acct-schedule','g','m','s','old','h',?)")
            .bind(stale_received_at)
            .execute(&database.pool).await.unwrap();

        assert!(
            run_retention_cleanup_if_due_at(&database.pool, now)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM source_messages WHERE id='msg-scheduled'"
            )
            .fetch_one(&database.pool)
            .await
            .unwrap(),
            1
        );

        let opted_in = RetentionPolicy {
            schedule: CleanupSchedule::Daily,
            ..RetentionPolicy::defaults()
        };
        let saved = set_retention_policy(&database.pool, opted_in)
            .await
            .unwrap();
        assert_eq!(saved.schedule, CleanupSchedule::Daily);
        let first_run = run_retention_cleanup_if_due_at(&database.pool, now)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            first_run.source_messages_deleted, 1,
            "first opt-in run is due immediately"
        );
        let second_stale_at = (now - time::Duration::days(41)).format(&Rfc3339).unwrap();
        sqlx::query("INSERT INTO source_messages(id,account_id,group_id,external_message_id,sender_id,raw_text_excerpt,content_hash,received_at) VALUES('msg-scheduled-second','acct-schedule','g','m2','s','old','h2',?)")
            .bind(second_stale_at)
            .execute(&database.pool).await.unwrap();
        let not_due_yet = now + time::Duration::hours(23);
        assert!(
            run_retention_cleanup_if_due_at(&database.pool, not_due_yet)
                .await
                .unwrap()
                .is_none(),
            "23-hour-old run is not due for daily cadence"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM source_messages WHERE id='msg-scheduled'"
            )
            .fetch_one(&database.pool)
            .await
            .unwrap(),
            0,
            "the record removed in the first due run stays removed"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM source_messages WHERE id='msg-scheduled-second'"
            )
            .fetch_one(&database.pool)
            .await
            .unwrap(),
            1,
            "not-due polling must not delete records"
        );

        let daily_due_at = now + time::Duration::hours(25);
        let result = run_retention_cleanup_if_due_at(&database.pool, daily_due_at)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result.source_messages_deleted, 1);
        assert_eq!(result.policy.schedule, CleanupSchedule::Daily);
        let daily_due_at_text = daily_due_at.format(&Rfc3339).unwrap();
        assert_eq!(
            result.policy.last_cleanup_at.as_deref(),
            Some(daily_due_at_text.as_str())
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM source_messages WHERE id='msg-scheduled-second'"
            )
            .fetch_one(&database.pool)
            .await
            .unwrap(),
            0
        );

        let mut weekly = get_retention_policy(&database.pool).await.unwrap();
        weekly.schedule = CleanupSchedule::Weekly;
        set_retention_policy(&database.pool, weekly).await.unwrap();
        let six_days_twenty_three_hours_later =
            daily_due_at + time::Duration::days(6) + time::Duration::hours(23);
        assert!(
            run_retention_cleanup_if_due_at(&database.pool, six_days_twenty_three_hours_later)
                .await
                .unwrap()
                .is_none()
        );
        let one_week_later = daily_due_at + time::Duration::days(7);
        assert!(
            run_retention_cleanup_if_due_at(&database.pool, one_week_later)
                .await
                .unwrap()
                .is_some()
        );
    });
}

#[test]
fn current_backup_restores_manual_broadcast_without_deal_or_route() {
    let source = TestDatabase::new("broadcast-source");
    let target = TestDatabase::new("broadcast-target");
    tauri::async_runtime::block_on(async {
        insert_account(&source.pool, "broadcast-mock", None).await;
        sqlx::query(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at,notes) \
             VALUES ('confirmed-permission','MOCK','broadcast-mock','confirmed-group','Confirmed group','DESTINATION',1,'2026-01-01T00:00:00Z','Offline grant'), \
                    ('legacy-permission','MOCK','broadcast-mock','legacy-group','Legacy group','DESTINATION',1,NULL,NULL)",
        )
        .execute(&source.pool)
        .await
        .unwrap();
        let jobs = crate::queue::create_broadcast_jobs(
            &source.pool,
            "broadcast-batch",
            "Offline backup fixture",
            "2099-05-01T12:00:00Z",
            crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE,
            &[crate::queue::BroadcastTarget {
                permission_id: "confirmed-permission".to_owned(),
                channel: "MOCK".to_owned(),
                account_id: "broadcast-mock".to_owned(),
                group_id: "confirmed-group".to_owned(),
            }],
            1_900_000_000_000,
        )
        .await
        .unwrap();
        let artifact = create_backup(&source.pool, source.root()).await.unwrap();
        restore_backup(&target.pool, source.root(), &artifact.id)
            .await
            .unwrap();
        let restored = crate::queue::get_job(&target.pool, &jobs[0].id)
            .await
            .unwrap();
        assert_eq!(restored, jobs[0]);
        assert!(restored.deal_id.is_none() && restored.route_id.is_none());

        let legacy_grant: (Option<String>, Option<String>) = sqlx::query_as(
            "SELECT authorized_at, notes FROM group_permissions WHERE id='legacy-permission'",
        )
        .fetch_one(&target.pool)
        .await
        .unwrap();
        assert_eq!(legacy_grant, (None, None));
        assert!(matches!(
            crate::queue::create_broadcast_jobs(
                &target.pool,
                "legacy-broadcast",
                "Offline backup fixture",
                "2099-05-01T12:00:00Z",
                crate::scheduler::DEFAULT_SCHEDULE_TIMEZONE,
                &[crate::queue::BroadcastTarget {
                    permission_id: "legacy-permission".to_owned(),
                    channel: "MOCK".to_owned(),
                    account_id: "broadcast-mock".to_owned(),
                    group_id: "legacy-group".to_owned(),
                }],
                1_900_000_000_000,
            )
            .await,
            Err(crate::queue::QueueError::UnauthorizedDestination),
        ));
    });
}

async fn insert_report_fixture(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO affiliate_profiles (id,name,affiliate_id,default_sub_id,created_at)
                 VALUES ('profile','Fixture','9001','default','2026-01-01T00:00:00Z')",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO shopee_report_rows VALUES
                 ('profile','9001','VALIDATED','9223372036854775807',1700000000,'1.123456789012',
                  '2026-01-01T00:00:00Z',1699999999,1700000001,'19')",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[test]
fn shopee_report_backup_strips_grants_and_retains_provenance() {
    let source = TestDatabase::new("shopee-report-source");
    let target = TestDatabase::new("shopee-report-target");
    tauri::async_runtime::block_on(async {
        insert_report_fixture(&source.pool).await;
        let reference = "secure-store://shopee-fixture-ref";
        sqlx::query(
            "INSERT INTO shopee_report_grants VALUES ('profile','9001',?,'2026-01-01T00:00:00Z',1)",
        )
        .bind(reference)
        .execute(&source.pool)
        .await
        .unwrap();
        let artifact = create_backup(&source.pool, source.root()).await.unwrap();
        let path = backup_directory(source.root())
            .unwrap()
            .join(backup_file_name(&artifact.id));
        let bytes = fs::read(path).unwrap();
        assert!(
            !bytes
                .windows(reference.len())
                .any(|window| window == reference.as_bytes())
        );
        assert_eq!(list_backups(source.root()).await.unwrap().len(), 1);

        insert_report_fixture(&target.pool).await;
        sqlx::query("UPDATE shopee_report_rows SET net_commission='99'")
            .execute(&target.pool)
            .await
            .unwrap();
        let local_reference = "secure-store://local-fixture";
        sqlx::query(
            "INSERT INTO shopee_report_grants VALUES ('profile','9001',?,'2026-01-01T00:00:00Z',1)",
        )
        .bind(local_reference)
        .execute(&target.pool)
        .await
        .unwrap();
        // Active grants and disabled entries awaiting keychain cleanup both block restore.
        for enabled in [1_i64, 0_i64] {
            sqlx::query("UPDATE shopee_report_grants SET enabled=?")
                .bind(enabled)
                .execute(&target.pool)
                .await
                .unwrap();
            let error = restore_backup(&target.pool, source.root(), &artifact.id)
                .await
                .unwrap_err();
            assert!(matches!(error, BackupError::ShopeeReportCredentialsPresent));
            let before: String =
                sqlx::query_scalar("SELECT net_commission FROM shopee_report_rows")
                    .fetch_one(&target.pool)
                    .await
                    .unwrap();
            assert_eq!(before, "99");
            let grant: (String, i64) =
                sqlx::query_as("SELECT credential_ref,enabled FROM shopee_report_grants")
                    .fetch_one(&target.pool)
                    .await
                    .unwrap();
            assert_eq!(grant, (local_reference.to_owned(), enabled));
        }

        // Model the database state after successful keychain revocation.
        sqlx::query("DELETE FROM shopee_report_grants")
            .execute(&target.pool)
            .await
            .unwrap();
        restore_backup(&target.pool, source.root(), &artifact.id)
            .await
            .unwrap();
        let row: (String,String,String,String,i64,i64) = sqlx::query_as(
            "SELECT report_source,net_commission,imported_at,validation_id,range_from,range_to FROM shopee_report_rows"
        ).fetch_one(&target.pool).await.unwrap();
        assert_eq!(
            row,
            (
                "VALIDATED".into(),
                "1.123456789012".into(),
                "2026-01-01T00:00:00Z".into(),
                "19".into(),
                1699999999,
                1700000001
            )
        );
        let grant_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shopee_report_grants")
            .fetch_one(&target.pool)
            .await
            .unwrap();
        assert_eq!(grant_count, 0);
    });
}

#[test]
fn v8_backup_without_shopee_tables_restores_as_off() {
    let source = TestDatabase::new("shopee-report-v8");
    let target = TestDatabase::new("shopee-report-current");
    tauri::async_runtime::block_on(async {
        insert_report_fixture(&source.pool).await;
        insert_report_fixture(&target.pool).await;
        let artifact = create_backup(&source.pool, source.root()).await.unwrap();
        let path = backup_directory(source.root())
            .unwrap()
            .join(backup_file_name(&artifact.id));
        let mut legacy =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
        sqlx::raw_sql("DROP TABLE shopee_report_rows; DROP TABLE shopee_report_grants; DELETE FROM _sqlx_migrations WHERE version=9;")
            .execute(&mut legacy).await.unwrap();
        legacy.close().await.unwrap();

        restore_backup(&target.pool, source.root(), &artifact.id)
            .await
            .unwrap();
        let (profiles, rows, grants): (i64, i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM affiliate_profiles),
                    (SELECT COUNT(*) FROM shopee_report_rows),
                    (SELECT COUNT(*) FROM shopee_report_grants)",
        )
        .fetch_one(&target.pool)
        .await
        .unwrap();
        assert_eq!((profiles, rows, grants), (1, 0, 0));
    });
}
