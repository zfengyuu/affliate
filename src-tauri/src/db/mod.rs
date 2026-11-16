use std::{
    error::Error,
    fmt, fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use sqlx::{
    SqlitePool,
    migrate::{MigrateError, Migrator},
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};
use tauri::{AppHandle, Manager};

pub mod repositories;

// Audit storage shares the single SQLite pool owned by this module. The implementation lives
// under `src/audit/` so callers cannot accidentally create a second database owner.
#[path = "../audit/mod.rs"]
pub mod audit;

pub const DATABASE_FILE_NAME: &str = "bonbon.db";
const BUSY_TIMEOUT: Duration = Duration::from_millis(5_000);
const MAX_CONNECTIONS: u32 = 5;

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

#[derive(Debug)]
pub enum DatabaseError {
    AppDataDirectory(String),
    CreateAppDataDirectory(io::Error),
    Connect(sqlx::Error),
    Migrate(MigrateError),
}

impl fmt::Display for DatabaseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AppDataDirectory(error) => {
                write!(formatter, "could not resolve app data directory: {error}")
            }
            Self::CreateAppDataDirectory(error) => {
                write!(formatter, "could not create app data directory: {error}")
            }
            Self::Connect(error) => write!(formatter, "could not open SQLite database: {error}"),
            Self::Migrate(error) => write!(formatter, "could not migrate SQLite database: {error}"),
        }
    }
}

impl Error for DatabaseError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::AppDataDirectory(_) => None,
            Self::CreateAppDataDirectory(error) => Some(error),
            Self::Connect(error) => Some(error),
            Self::Migrate(error) => Some(error),
        }
    }
}

/// Resolves the app-owned database path. The caller must provide Tauri's app data directory.
pub fn database_path(app_data_dir: impl AsRef<Path>) -> PathBuf {
    app_data_dir.as_ref().join(DATABASE_FILE_NAME)
}

/// Opens the single app database under Tauri's per-application data directory and applies
/// all pending embedded migrations before returning a usable pool.
pub async fn open_app_database(app: &AppHandle) -> Result<SqlitePool, DatabaseError> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| DatabaseError::AppDataDirectory(error.to_string()))?;
    open_database_at(&app_data_dir).await
}

pub(crate) async fn open_database_at(app_data_dir: &Path) -> Result<SqlitePool, DatabaseError> {
    fs::create_dir_all(app_data_dir).map_err(DatabaseError::CreateAppDataDirectory)?;
    let options = SqliteConnectOptions::new()
        .filename(database_path(app_data_dir))
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(BUSY_TIMEOUT);

    let pool = SqlitePoolOptions::new()
        .max_connections(MAX_CONNECTIONS)
        .connect_with(options)
        .await
        .map_err(DatabaseError::Connect)?;

    if let Err(error) = MIGRATOR.run(&pool).await {
        pool.close().await;
        return Err(DatabaseError::Migrate(error));
    }

    Ok(pool)
}

#[cfg(test)]
mod tests;
