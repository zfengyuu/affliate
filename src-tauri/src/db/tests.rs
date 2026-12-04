use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use sqlx::{
    Connection, SqliteConnection,
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};

use super::{DATABASE_FILE_NAME, database_path, open_database_at};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TemporaryDatabaseDirectory(PathBuf);

impl TemporaryDatabaseDirectory {
    fn new() -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join("bonbon-p02-t01-tests");
        fs::create_dir_all(&root).expect("create temporary test parent directory");
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos();
        let path = root.join(format!("{}-{nonce}-{id}", std::process::id()));
        fs::create_dir(&path).expect("create unique isolated temporary database directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TemporaryDatabaseDirectory {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove only this test's temporary database directory");
    }
}

#[test]
fn migrations_fresh_database_applies_schema_and_sqlite_pragmas() {
    let temporary = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        let pool = open_database_at(temporary.path())
            .await
            .expect("open fresh temporary database and apply migration");

        assert_eq!(
            database_path(temporary.path()),
            temporary.path().join(DATABASE_FILE_NAME)
        );
        assert!(database_path(temporary.path()).is_file());

        let table_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN \
             ('accounts', 'affiliate_profiles', 'app_settings', 'group_permissions', \
             'source_messages', 'routes', 'deals', 'jobs', 'activity_events', \
             'shopee_report_grants', 'shopee_report_rows')",
        )
        .fetch_one(&pool)
        .await
        .expect("count core and Shopee report tables");
        assert_eq!(table_count, 11);

        let migration_version: i64 =
            sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
                .fetch_one(&pool)
                .await
                .expect("read applied SQLx migration version");
        assert_eq!(migration_version, 9);

        let sub_id_columns: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('deals') WHERE name = 'sub_id'",
        )
        .fetch_one(&pool)
        .await
        .expect("check optional persisted sub_id column");
        assert_eq!(sub_id_columns, 1);

        let sub_id_index: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_deals_sub_id'",
        )
        .fetch_one(&pool)
        .await
        .expect("check sub_id filter index");
        assert_eq!(sub_id_index, 1);

        let valid_sub_id = sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,sub_id,created_at,updated_at) \
             VALUES('deal-sub-valid','https://example.invalid','https://example.invalid','shop','item','campaign_1', \
             strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await;
        assert!(
            valid_sub_id.is_ok(),
            "validated app sub_id values should persist"
        );

        let invalid_sub_id = sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,sub_id,created_at,updated_at) \
             VALUES('deal-sub-invalid','https://example.invalid','https://example.invalid','shop','item','bad value', \
             strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await;
        assert!(
            invalid_sub_id.is_err(),
            "SQL guard should reject malformed sub_id values"
        );

        let queue_lease_columns: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('lease_token', 'lease_until_ms')",
        )
        .fetch_one(&pool)
        .await
        .expect("check durable queue lease columns");
        assert_eq!(queue_lease_columns, 2);

        let schedule_columns: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('scheduled_at', 'schedule_timezone')",
        )
        .fetch_one(&pool)
        .await
        .expect("check durable scheduled delivery columns");
        assert_eq!(schedule_columns, 2);

        let dedupe_index_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN \
             ('idx_source_messages_account_group_content_received', 'idx_deals_product_source_message')",
        )
        .fetch_one(&pool)
        .await
        .expect("check durable dedupe indexes");
        assert_eq!(dedupe_index_count, 2);

        let expires_at_column_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('group_permissions') WHERE name = 'expires_at'",
        )
        .fetch_one(&pool)
        .await
        .expect("check source permission expiry column");
        assert_eq!(expires_at_column_count, 1);

        let foreign_keys: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
            .fetch_one(&pool)
            .await
            .expect("read foreign key pragma");
        assert_eq!(foreign_keys, 1);

        let invalid_foreign_key = sqlx::query(
            "INSERT INTO group_permissions (id, channel, account_id, group_id, group_name) \
             VALUES ('invalid', 'MOCK', 'missing-account', 'group', 'Group')",
        )
        .execute(&pool)
        .await;
        assert!(
            invalid_foreign_key.is_err(),
            "foreign keys must be enforced"
        );

        let busy_timeout_ms: i64 = sqlx::query_scalar("PRAGMA busy_timeout")
            .fetch_one(&pool)
            .await
            .expect("read busy timeout pragma");
        assert_eq!(busy_timeout_ms, 5_000);

        let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(&pool)
            .await
            .expect("read journal mode pragma");
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

        pool.close().await;
    });
}

#[test]
fn migrations_existing_database_preserves_data_and_applies_schema() {
    let temporary = TemporaryDatabaseDirectory::new();
    let path = database_path(temporary.path());

    tauri::async_runtime::block_on(async {
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut existing = SqliteConnection::connect_with(&options)
            .await
            .expect("create existing temporary database");
        sqlx::query("CREATE TABLE legacy_marker (value TEXT NOT NULL)")
            .execute(&mut existing)
            .await
            .expect("prepare pre-migration data");
        sqlx::query("INSERT INTO legacy_marker (value) VALUES ('preserved')")
            .execute(&mut existing)
            .await
            .expect("insert pre-migration marker");
        existing
            .close()
            .await
            .expect("close existing temporary database before opening app pool");

        let pool = open_database_at(temporary.path())
            .await
            .expect("open existing database and apply pending migration");
        let marker: String = sqlx::query_scalar("SELECT value FROM legacy_marker")
            .fetch_one(&pool)
            .await
            .expect("read existing data after migration");
        assert_eq!(marker, "preserved");

        let migration_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success = 1")
                .fetch_one(&pool)
                .await
                .expect("count applied migrations");
        assert_eq!(migration_count, 9);
        pool.close().await;
    });
}

#[test]
fn migrations_database_can_open_and_close_twice_without_reapplying() {
    let temporary = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        for _ in 0..2 {
            let pool = open_database_at(temporary.path())
                .await
                .expect("open database and apply only pending migrations");
            let migration_count: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success = 1")
                    .fetch_one(&pool)
                    .await
                    .expect("count successful migrations");
            assert_eq!(migration_count, 9);
            pool.close().await;
        }
    });
}

#[test]
fn queue_v5_migration_maps_inflight_jobs_to_manual_unknown_reconciliation() {
    tauri::async_runtime::block_on(async {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("open isolated in-memory migration fixture");
        sqlx::raw_sql(
            "CREATE TABLE deals (id TEXT PRIMARY KEY NOT NULL); \
             CREATE TABLE routes (id TEXT PRIMARY KEY NOT NULL); \
             CREATE TABLE jobs ( \
               id TEXT PRIMARY KEY NOT NULL, deal_id TEXT NOT NULL, route_id TEXT NOT NULL, \
               destination_channel TEXT NOT NULL, destination_account_id TEXT NOT NULL, \
               destination_group_id TEXT NOT NULL, status TEXT NOT NULL, payload_text TEXT NOT NULL, \
               lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, sent_at TEXT, \
               external_sent_message_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, \
               FOREIGN KEY (deal_id) REFERENCES deals(id), FOREIGN KEY (route_id) REFERENCES routes(id) \
             ); \
             CREATE INDEX idx_jobs_status_lease ON jobs(status, lease_until); \
             INSERT INTO deals(id) VALUES ('migration-deal'); \
             INSERT INTO routes(id) VALUES ('migration-route'); \
             INSERT INTO jobs(id, deal_id, route_id, destination_channel, destination_account_id, \
               destination_group_id, status, payload_text, lease_until, attempts, created_at, updated_at) \
             VALUES ('legacy-sending', 'migration-deal', 'migration-route', 'MOCK', 'account', \
               'group', 'SENDING', 'payload', '2030-01-01T00:00:30.000Z', 3, \
               '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z'), \
               ('legacy-review', 'migration-deal', 'migration-route', 'MOCK', 'account', \
               'group', 'NEEDS_REVIEW', 'payload', NULL, 0, \
               '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z');",
        )
        .execute(&pool)
        .await
        .expect("prepare pre-queue schema with an in-flight send");

        sqlx::raw_sql(include_str!("../../migrations/0005_queue.sql"))
            .execute(&pool)
            .await
            .expect("apply queue migration to legacy jobs table");

        let status: String =
            sqlx::query_scalar("SELECT status FROM jobs WHERE id='legacy-sending'")
                .fetch_one(&pool)
                .await
                .expect("read migrated in-flight job");
        assert_eq!(status, "UNKNOWN");
        let lease_fields: (Option<String>, Option<String>, Option<i64>, i64) = sqlx::query_as(
            "SELECT lease_until, lease_token, lease_until_ms, attempts FROM jobs WHERE id='legacy-sending'",
        )
        .fetch_one(&pool)
        .await
        .expect("read migrated lease fields");
        assert_eq!(lease_fields.0, None);
        assert_eq!(lease_fields.1, None);
        assert_eq!(lease_fields.2, None);
        assert_eq!(lease_fields.3, 3);

        let review_status: String =
            sqlx::query_scalar("SELECT status FROM jobs WHERE id='legacy-review'")
                .fetch_one(&pool)
                .await
                .expect("read migrated review job");
        assert_eq!(review_status, "PENDING_REVIEW");
        pool.close().await;
    });
}

#[test]
fn schema_v5_backup_restores_with_dedupe_indexes_and_queue_leases() {
    let source = TemporaryDatabaseDirectory::new();
    let target = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        let v5_migrations = source.path().join("v5-migrations");
        fs::create_dir(&v5_migrations).expect("create temporary v5 migration directory");
        let checked_in_migrations = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        for migration in [
            "0001_init.sql",
            "0002_audit_health.sql",
            "0003_group_permissions_expires_at.sql",
            "0004_dedupe_indexes.sql",
            "0005_queue.sql",
        ] {
            fs::copy(
                checked_in_migrations.join(migration),
                v5_migrations.join(migration),
            )
            .expect("copy checked-in v5 migration fixture");
        }
        let source_pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(database_path(source.path()))
                    .create_if_missing(true),
            )
            .await
            .expect("open simulated v5 source database");
        Migrator::new(v5_migrations)
            .await
            .expect("load v5 migrations")
            .run(&source_pool)
            .await
            .expect("migrate simulated source through v5");
        sqlx::query(
            "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
             VALUES ('backup-account', 'MOCK', 'Backup fixture', 'DISCONNECTED', 1, \
                     '2026-11-20T00:00:00.000Z')",
        )
        .execute(&source_pool)
        .await
        .expect("insert mock account for backup fixture");
        sqlx::query(
            "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel, \
             destination_group_id,created_at,updated_at) VALUES \
             ('backup-route','Backup route','MOCK','source','MOCK','destination', \
              '2026-11-20T00:00:00.000Z','2026-11-20T00:00:00.000Z')",
        )
        .execute(&source_pool)
        .await
        .expect("insert v5 backup route");
        sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,status,created_at,updated_at) \
             VALUES ('backup-deal','https://example.invalid','https://example.invalid','shop','item', \
                     'APPROVED','2026-11-20T00:00:00.000Z','2026-11-20T00:00:00.000Z')",
        )
        .execute(&source_pool)
        .await
        .expect("insert v5 backup deal");
        sqlx::query(
            "INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id, \
             destination_group_id,status,payload_text,created_at,updated_at) VALUES \
             ('backup-job','backup-deal','backup-route','MOCK','backup-account','destination', \
              'QUEUED','Prepared caption','2026-11-20T00:00:00.000Z','2026-11-20T00:00:00.000Z')",
        )
        .execute(&source_pool)
        .await
        .expect("insert v5 backup job");
        let artifact = crate::backup::create_backup(&source_pool, source.path())
            .await
            .expect("create validated schema v5 backup");

        let target_pool = open_database_at(target.path())
            .await
            .expect("open schema v5 restore target");
        let restored_accounts =
            crate::backup::restore_backup(&target_pool, source.path(), &artifact.id)
                .await
                .expect("restore version 5 backup into current schema");
        assert_eq!(restored_accounts, 1);

        let dedupe_index_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN \
             ('idx_source_messages_account_group_content_received', 'idx_deals_product_source_message')",
        )
        .fetch_one(&target_pool)
        .await
        .expect("read restored dedupe indexes");
        assert_eq!(dedupe_index_count, 2);
        let queue_lease_columns: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('jobs') WHERE name IN ('lease_token', 'lease_until_ms')",
        )
        .fetch_one(&target_pool)
        .await
        .expect("read restored queue lease columns");
        assert_eq!(queue_lease_columns, 2);
        let restored_schedule_fields: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT scheduled_at,schedule_timezone FROM jobs WHERE id='backup-job'")
                .fetch_one(&target_pool)
                .await
                .expect("read schedule defaults after v5 restore");
        assert_eq!(restored_schedule_fields, (None, None));
        let restored_account: String =
            sqlx::query_scalar("SELECT id FROM accounts WHERE id='backup-account'")
                .fetch_one(&target_pool)
                .await
                .expect("read restored mock account");
        assert_eq!(restored_account, "backup-account");

        source_pool.close().await;
        target_pool.close().await;
    });
}

#[test]
fn schema_v4_backup_restores_into_v5_and_reconciles_inflight_jobs() {
    let source = TemporaryDatabaseDirectory::new();
    let target = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        let v4_migrations = source.path().join("v4-migrations");
        fs::create_dir(&v4_migrations).expect("create temporary v4 migration directory");
        let checked_in_migrations = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        for migration in [
            "0001_init.sql",
            "0002_audit_health.sql",
            "0003_group_permissions_expires_at.sql",
            "0004_dedupe_indexes.sql",
        ] {
            fs::copy(
                checked_in_migrations.join(migration),
                v4_migrations.join(migration),
            )
            .expect("copy checked-in v4 migration fixture");
        }

        let v4_database = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(database_path(source.path()))
                    .create_if_missing(true),
            )
            .await
            .expect("open simulated v4 database");
        Migrator::new(v4_migrations)
            .await
            .expect("load v4 migrations")
            .run(&v4_database)
            .await
            .expect("migrate simulated old app database through v4");

        sqlx::query(
            "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
             VALUES ('legacy-backup-account', 'MOCK', 'Legacy backup fixture', 'DISCONNECTED', 1, \
                     '2026-11-20T00:00:00.000Z')",
        )
        .execute(&v4_database)
        .await
        .expect("insert fixture account");
        sqlx::query(
            "INSERT INTO routes (id, name, source_channel, source_group_id, destination_channel, \
             destination_group_id, created_at, updated_at) VALUES \
             ('legacy-backup-route', 'Legacy fixture route', 'MOCK', 'source', 'MOCK', 'destination', \
              '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')",
        )
        .execute(&v4_database)
        .await
        .expect("insert fixture route");
        sqlx::query(
            "INSERT INTO deals (id, raw_url, canonical_url, shop_id, item_id, created_at, updated_at) \
             VALUES ('legacy-backup-deal', 'https://example.invalid', 'https://example.invalid', \
                     'shop', 'item', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')",
        )
        .execute(&v4_database)
        .await
        .expect("insert fixture deal");
        sqlx::query(
            "INSERT INTO jobs (id, deal_id, route_id, destination_channel, destination_account_id, \
             destination_group_id, status, payload_text, lease_until, attempts, created_at, updated_at) \
             VALUES ('legacy-sending-job', 'legacy-backup-deal', 'legacy-backup-route', 'MOCK', \
                     'legacy-backup-account', 'destination', 'SENDING', 'ambiguous send', \
                     '2030-01-01T00:00:30.000Z', 2, '2026-11-20T00:00:00.000Z', \
                     '2026-11-20T00:00:00.000Z'), \
                    ('legacy-review-job', 'legacy-backup-deal', 'legacy-backup-route', 'MOCK', \
                     'legacy-backup-account', 'destination', 'NEEDS_REVIEW', 'review me', NULL, 0, \
                     '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')",
        )
        .execute(&v4_database)
        .await
        .expect("insert legacy queue state fixtures");

        let legacy_backup = crate::backup::create_backup(&v4_database, source.path())
            .await
            .expect("create and validate a real schema v4 backup");
        let current_database = open_database_at(target.path())
            .await
            .expect("open schema v5 restore target");
        let restored_accounts =
            crate::backup::restore_backup(&current_database, source.path(), &legacy_backup.id)
                .await
                .expect("restore v4 backup into current v5 schema");
        assert_eq!(restored_accounts, 1);

        let sending_status: String =
            sqlx::query_scalar("SELECT status FROM jobs WHERE id='legacy-sending-job'")
                .fetch_one(&current_database)
                .await
                .expect("read restored ambiguous send");
        assert_eq!(sending_status, "UNKNOWN");
        let sending_fields: (
            Option<String>,
            Option<String>,
            Option<i64>,
            i64,
            Option<String>,
        ) = sqlx::query_as(
            "SELECT lease_until, lease_token, lease_until_ms, attempts, last_error \
                 FROM jobs WHERE id='legacy-sending-job'",
        )
        .fetch_one(&current_database)
        .await
        .expect("read restored legacy send fields");
        assert_eq!(sending_fields.0, None);
        assert_eq!(sending_fields.1, None);
        assert_eq!(sending_fields.2, None);
        assert_eq!(sending_fields.3, 2);
        assert!(sending_fields.4.unwrap().contains("manual reconciliation"));

        let review_status: String =
            sqlx::query_scalar("SELECT status FROM jobs WHERE id='legacy-review-job'")
                .fetch_one(&current_database)
                .await
                .expect("read restored review job");
        assert_eq!(review_status, "PENDING_REVIEW");

        v4_database.close().await;
        current_database.close().await;
    });
}
