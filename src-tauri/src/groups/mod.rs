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
