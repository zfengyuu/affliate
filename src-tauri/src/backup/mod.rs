//! App-data backup, restore, CSV export and retention services.

pub mod cleanup;
pub mod commands;
mod retention;
mod store;

pub use cleanup::{
    CleanupError, CleanupResult, cleanup_exported_activity_csv, is_activity_export_filename,
};
pub use retention::{
    CleanupSchedule, RetentionCleanup, RetentionPolicy, get_retention_policy,
    run_retention_cleanup, run_retention_cleanup_if_due, run_retention_cleanup_if_due_at,
    set_retention_policy, start_retention_scheduler,
};
pub use store::{
    BackupArtifact, BackupError, create_backup, export_activity_csv, list_backups, restore_backup,
    sanitize_csv_cell,
};

#[cfg(test)]
mod tests;
