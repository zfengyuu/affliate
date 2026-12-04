//! Provider-neutral group discovery and consent policy.
//!
//! The sidecar transport is wired by P04-T04. This module accepts complete cursor pages so that
//! pagination and persistence rules can be tested without a live provider or network account.

use std::{
    collections::{BTreeMap, HashSet},
    future::Future,
};

use crate::db::repositories::{
    ChannelType, DiscoveredGroup, GroupPermission, GroupRepository, RepositoryError,
};

#[cfg(test)]
mod tests;

pub const MAX_GROUPS_PER_PAGE: usize = 200;
const MAX_SYNC_PAGES: usize = 100;
const MAX_SYNC_GROUPS: usize = MAX_GROUPS_PER_PAGE * MAX_SYNC_PAGES;
const MAX_CURSOR_LENGTH: usize = 512;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GroupPage {
    pub groups: Vec<DiscoveredGroup>,
    pub next_cursor: Option<String>,
}

#[derive(Debug)]
pub enum GroupSyncError {
    SourceUnavailable,
    InvalidPage,
    CursorCycle,
    SyncLimitExceeded,
    Repository(RepositoryError),
}

impl From<RepositoryError> for GroupSyncError {
    fn from(error: RepositoryError) -> Self {
        Self::Repository(error)
    }
}

/// Fetch all provider pages before persisting anything. A failed or cyclic refresh therefore
/// cannot leave a partially refreshed account, and discovered records never grant permission.
pub async fn sync_paginated_groups<F, Fut>(
    repository: &GroupRepository,
    account_id: &str,
    channel: ChannelType,
    mut fetch_page: F,
) -> Result<Vec<GroupPermission>, GroupSyncError>
where
    F: FnMut(Option<String>) -> Fut,
    Fut: Future<Output = Result<GroupPage, GroupSyncError>>,
{
    let mut cursor = None;
    let mut seen_cursors = HashSet::new();
    let mut discovered = BTreeMap::<String, String>::new();

    for _ in 0..MAX_SYNC_PAGES {
        let page = fetch_page(cursor.clone()).await?;
        if page.groups.len() > MAX_GROUPS_PER_PAGE {
            return Err(GroupSyncError::InvalidPage);
        }
        for group in page.groups {
            if group.group_id.trim().is_empty()
                || group.group_id.trim() != group.group_id
                || group.group_id.chars().count() > 512
                || group.group_name.trim().is_empty()
                || group.group_name.trim() != group.group_name
                || group.group_name.chars().count() > 200
            {
                return Err(GroupSyncError::InvalidPage);
            }
            discovered.insert(group.group_id, group.group_name);
            if discovered.len() > MAX_SYNC_GROUPS {
                return Err(GroupSyncError::SyncLimitExceeded);
            }
        }

        match page.next_cursor {
            Some(next) => {
                if next.trim().is_empty()
                    || next.trim() != next
                    || next.chars().count() > MAX_CURSOR_LENGTH
                {
                    return Err(GroupSyncError::InvalidPage);
                }
                if !seen_cursors.insert(next.clone()) {
                    return Err(GroupSyncError::CursorCycle);
                }
                cursor = Some(next);
            }
            None => {
                let discovered = discovered
                    .into_iter()
                    .map(|(group_id, group_name)| DiscoveredGroup {
                        group_id,
                        group_name,
                    })
                    .collect::<Vec<_>>();
                return repository
                    .sync_discovered(account_id, channel, &discovered)
                    .await
                    .map_err(GroupSyncError::Repository);
            }
        }
    }

    Err(GroupSyncError::SyncLimitExceeded)
}

#[cfg(target_os = "macos")]
pub(crate) async fn revoke_departed_telegram_group(
    pool: &sqlx::SqlitePool,
    account_id: &str,
    group_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE group_permissions
                 SET role='UNAUTHORIZED', enabled=0, authorized_at=NULL, expires_at=NULL, notes=NULL
                 WHERE channel='TELEGRAM' AND account_id=? AND group_id=?",
    )
    .bind(account_id)
    .bind(group_id)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) async fn check_telegram_poll_continuity(
    pool: &sqlx::SqlitePool,
    account_id: &str,
    now_ms: i64,
) -> Result<(), sqlx::Error> {
    // Keep an hour of margin inside Telegram's 24-hour update retention window.
    const MAX_GAP_MS: i64 = 23 * 60 * 60 * 1000;
    let mut tx = pool.begin().await?;
    let checkpoint: Option<String> =
        sqlx::query_scalar("SELECT heartbeat_at FROM health_store WHERE component = ?")
            .bind(telegram_poll_checkpoint_key(account_id))
            .fetch_optional(&mut *tx)
            .await?;
    let continuous = checkpoint
        .and_then(|value| {
            time::OffsetDateTime::parse(&value, &time::format_description::well_known::Rfc3339).ok()
        })
        .and_then(|value| i64::try_from(value.unix_timestamp_nanos() / 1_000_000).ok())
        .and_then(|at| now_ms.checked_sub(at))
        .is_some_and(|age| (0..MAX_GAP_MS).contains(&age));
    if !continuous {
        sqlx::query(
            "UPDATE group_permissions
             SET role='UNAUTHORIZED', enabled=0, authorized_at=NULL, expires_at=NULL, notes=NULL
             WHERE channel='TELEGRAM' AND account_id=? AND role != 'UNAUTHORIZED'",
        )
        .bind(account_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

#[cfg(target_os = "macos")]
pub(crate) async fn record_telegram_poll_checkpoint(
    pool: &sqlx::SqlitePool,
    account_id: &str,
    started_at_ms: i64,
) -> Result<(), sqlx::Error> {
    let started_at =
        time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(started_at_ms) * 1_000_000)
            .ok()
            .and_then(|date| {
                date.format(&time::format_description::well_known::Rfc3339)
                    .ok()
            })
            .ok_or_else(|| sqlx::Error::Protocol("invalid Telegram poll timestamp".into()))?;
    // Operational poll observations are cleared by backup and restore with the health store.
    sqlx::query(
        "INSERT INTO health_store(component,status,heartbeat_at) VALUES(?,'HEALTHY',?)
         ON CONFLICT(component) DO UPDATE SET heartbeat_at=excluded.heartbeat_at",
    )
    .bind(telegram_poll_checkpoint_key(account_id))
    .bind(started_at)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn telegram_poll_checkpoint_key(account_id: &str) -> String {
    format!("telegram.poll_checkpoint.{account_id}")
}

#[cfg(all(test, target_os = "macos"))]
#[tokio::test]
async fn missing_or_stale_telegram_checkpoint_requires_consent_again() {
    use crate::pipeline::permissions::telegram_send_permission;

    let scratch =
        std::env::temp_dir().join(format!("bonbon-telegram-gap-{}", uuid::Uuid::new_v4()));
    let pool = crate::db::open_database_at(&scratch).await.unwrap();
    for (account, role) in [
        ("telegram:42", "DESTINATION"),
        ("telegram:43", "BIDIRECTIONAL"),
    ] {
        sqlx::query(
            "INSERT INTO accounts (id, channel, display_name, status, secret_ref, created_at)
             VALUES (?, 'TELEGRAM', 'Fixture', 'ONLINE', 'secure-store://fixture', datetime('now'))",
        )
        .bind(account)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO group_permissions
             (id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at,notes)
             VALUES (?,'TELEGRAM',?,'-101','Fixture',?,1,
                     '2026-01-01T00:00:00Z',?,'Offline grant')",
        )
        .bind(account)
        .bind(account)
        .bind(role)
        .bind((role == "BIDIRECTIONAL").then_some("2099-01-01T00:00:00Z"))
        .execute(&pool)
        .await
        .unwrap();
    }
    let started_at_ms = 1_800_000_000_000;
    record_telegram_poll_checkpoint(&pool, "telegram:42", started_at_ms)
        .await
        .unwrap();
    check_telegram_poll_continuity(&pool, "telegram:42", started_at_ms + 60 * 60 * 1000)
        .await
        .unwrap();
    check_telegram_poll_continuity(&pool, "telegram:43", started_at_ms)
        .await
        .unwrap();
    let enabled_accounts: Vec<String> = sqlx::query_scalar(
        "SELECT account_id FROM group_permissions WHERE enabled=1 ORDER BY account_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(enabled_accounts, ["telegram:42"]);
    let recovered_at_ms = started_at_ms + 24 * 60 * 60 * 1000;
    check_telegram_poll_continuity(&pool, "telegram:42", recovered_at_ms)
        .await
        .unwrap();
    let remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM group_permissions WHERE role != 'UNAUTHORIZED'
         OR enabled != 0 OR authorized_at IS NOT NULL OR expires_at IS NOT NULL OR notes IS NOT NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining, 0);
    record_telegram_poll_checkpoint(&pool, "telegram:42", recovered_at_ms)
        .await
        .unwrap();
    assert!(
        telegram_send_permission(&pool, "telegram:42", "-101")
            .await
            .unwrap()
            .is_none()
    );
    sqlx::query(
        "UPDATE group_permissions SET role='DESTINATION',enabled=1,
         authorized_at='2027-01-16T08:00:00Z',notes='Renewed offline grant'
         WHERE account_id='telegram:42' AND group_id='-101'",
    )
    .execute(&pool)
    .await
    .unwrap();
    check_telegram_poll_continuity(&pool, "telegram:42", recovered_at_ms + 1000)
        .await
        .unwrap();
    assert_eq!(
        telegram_send_permission(&pool, "telegram:42", "-101")
            .await
            .unwrap()
            .unwrap()
            .expires_at_ms,
        None
    );
    assert!(
        telegram_send_permission(&pool, "telegram:43", "-101")
            .await
            .unwrap()
            .is_none()
    );
    pool.close().await;
    std::fs::remove_dir_all(scratch).unwrap();
}
