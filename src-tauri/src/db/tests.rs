use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};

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
             'source_messages', 'routes', 'deals', 'jobs', 'activity_events')",
        )
        .fetch_one(&pool)
        .await
        .expect("count tables in initial schema");
        assert_eq!(table_count, 9);

        let migration_version: i64 =
            sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
                .fetch_one(&pool)
                .await
                .expect("read applied SQLx migration version");
        assert_eq!(migration_version, 4);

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
        assert_eq!(migration_count, 4);
        pool.close().await;
    });
}

#[test]
fn migrations_database_can_open_and_close_twice_without_reapplying() {
    let temporary = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        for expected_migration_count in [4_i64, 4_i64] {
            let pool = open_database_at(temporary.path())
                .await
                .expect("open database and apply only pending migrations");
            let migration_count: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success = 1")
                    .fetch_one(&pool)
                    .await
                    .expect("count successful migrations");
            assert_eq!(migration_count, expected_migration_count);
            pool.close().await;
        }
    });
}

#[test]
fn schema_v4_backup_restores_with_dedupe_indexes() {
    let source = TemporaryDatabaseDirectory::new();
    let target = TemporaryDatabaseDirectory::new();

    tauri::async_runtime::block_on(async {
        let source_pool = open_database_at(source.path())
            .await
            .expect("open schema v4 source database");
        sqlx::query(
            "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
             VALUES ('backup-account', 'MOCK', 'Backup fixture', 'DISCONNECTED', 1, \
                     '2026-11-20T00:00:00.000Z')",
        )
        .execute(&source_pool)
        .await
        .expect("insert mock account for backup fixture");
        let artifact = crate::backup::create_backup(&source_pool, source.path())
            .await
            .expect("create validated schema v4 backup");

        let target_pool = open_database_at(target.path())
            .await
            .expect("open schema v4 restore target");
        let restored_accounts =
            crate::backup::restore_backup(&target_pool, source.path(), &artifact.id)
                .await
                .expect("restore version 4 backup into current schema");
        assert_eq!(restored_accounts, 1);

        let dedupe_index_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN \
             ('idx_source_messages_account_group_content_received', 'idx_deals_product_source_message')",
        )
        .fetch_one(&target_pool)
        .await
        .expect("read restored dedupe indexes");
        assert_eq!(dedupe_index_count, 2);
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
