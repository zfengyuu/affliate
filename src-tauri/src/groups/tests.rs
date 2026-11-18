use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Deserialize;

use crate::db::repositories::{
    AccountRepository, AccountStatus, ChannelType, DiscoveredGroup, GroupListFilter,
    GroupRepository, GroupRole, NewAccount, NewGroupPermission, PageRequest, RepositoryError,
    UpdateGroupPermission, UtcTimestamp,
};

use super::{GroupPage, GroupSyncError, sync_paginated_groups};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TestDatabase {
    directory: PathBuf,
    pool: sqlx::SqlitePool,
}

impl TestDatabase {
    fn new() -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join("bonbon-p04-t07-group-tests");
        fs::create_dir_all(&root).expect("create group test parent directory");
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after Unix epoch")
            .as_nanos();
        let directory = root.join(format!("{}-{nonce}-{id}", std::process::id()));
        fs::create_dir(&directory).expect("create unique group test directory");
        let pool = tauri::async_runtime::block_on(crate::db::open_database_at(&directory))
            .expect("open isolated migrated group test database");
        Self { directory, pool }
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        tauri::async_runtime::block_on(self.pool.close());
        fs::remove_dir_all(&self.directory)
            .expect("remove only the unique group test directory created by this test");
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SyncFixture {
    account_id: String,
    pages: Vec<FixturePage>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FixturePage {
    request_cursor: Option<String>,
    groups: Vec<FixtureGroup>,
    next_cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FixtureGroup {
    group_id: String,
    group_name: String,
}

impl From<FixtureGroup> for DiscoveredGroup {
    fn from(group: FixtureGroup) -> Self {
        Self {
            group_id: group.group_id,
            group_name: group.group_name,
        }
    }
}

fn mock_account(id: &str) -> NewAccount {
    NewAccount {
        id: id.to_owned(),
        channel: ChannelType::Mock,
        external_account_id: None,
        display_name: "Mock account".to_owned(),
        status: AccountStatus::Disconnected,
        is_test_account: true,
        secret_ref: None,
        last_heartbeat: None,
        last_error: None,
    }
}

fn new_group(id: &str, external_id: &str, name: &str) -> NewGroupPermission {
    NewGroupPermission {
        id: id.to_owned(),
        channel: ChannelType::Mock,
        account_id: "account-group-sync".to_owned(),
        group_id: external_id.to_owned(),
        group_name: name.to_owned(),
        role: GroupRole::Unauthorized,
        enabled: false,
        authorized_at: None,
        notes: None,
    }
}

fn page() -> PageRequest {
    PageRequest::new(Some(200), Some(0)).expect("valid test page request")
}

fn fixture() -> SyncFixture {
    serde_json::from_str(include_str!(
        "../../../tests/fixtures/groups/paginated.json"
    ))
    .expect("valid paginated group fixture")
}

#[test]
fn sync_fetches_all_pages_and_preserves_explicit_roles_and_consent() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let fixture = fixture();
        let accounts = AccountRepository::new(database.pool.clone());
        accounts
            .create(mock_account(&fixture.account_id))
            .await
            .expect("create mock account");
        let repository = GroupRepository::new(database.pool.clone());
        let source_authorized_at = UtcTimestamp::parse("2026-11-18T10:00:00Z")
            .expect("valid source authorization timestamp");
        let destination_authorized_at = UtcTimestamp::parse("2026-11-18T11:00:00Z")
            .expect("valid destination authorization timestamp");
        let mut source = new_group("group-source-row", "group-source", "Support");
        source.role = GroupRole::Source;
        source.enabled = true;
        source.authorized_at = Some(source_authorized_at.clone());
        source.notes = Some("User approved source intake".to_owned());
        repository
            .create(source)
            .await
            .expect("save source consent");
        let mut destination = new_group("group-destination-row", "group-destination", "Campaigns");
        destination.role = GroupRole::Destination;
        destination.enabled = false;
        destination.authorized_at = Some(destination_authorized_at.clone());
        destination.notes = Some("User approved destination role".to_owned());
        repository
            .create(destination)
            .await
            .expect("save destination consent");

        let pages = fixture.pages.clone();
        let mut requested_cursors = Vec::new();
        let synced = sync_paginated_groups(
            &repository,
            &fixture.account_id,
            ChannelType::Mock,
            |cursor| {
                requested_cursors.push(cursor.clone());
                let page = pages
                    .iter()
                    .find(|page| page.request_cursor == cursor)
                    .cloned();
                async move {
                    let page = page.ok_or(GroupSyncError::SourceUnavailable)?;
                    Ok(GroupPage {
                        groups: page.groups.into_iter().map(Into::into).collect(),
                        next_cursor: page.next_cursor,
                    })
                }
            },
        )
        .await
        .expect("sync both cursor pages");

        assert_eq!(requested_cursors, [None, Some("page-2".to_owned())]);
        assert_eq!(synced.len(), 4);

        let source = repository
            .get("group-source-row")
            .await
            .expect("read source group")
            .expect("source group remains");
        assert_eq!(source.group_name, "Support (refreshed)");
        assert_eq!(source.role, GroupRole::Source);
        assert!(source.enabled);
        assert_eq!(source.authorized_at, Some(source_authorized_at));
        assert_eq!(source.notes.as_deref(), Some("User approved source intake"));

        let destination = repository
            .get("group-destination-row")
            .await
            .expect("read destination group")
            .expect("destination group remains");
        assert_eq!(destination.group_name, "Campaigns (refreshed)");
        assert_eq!(destination.role, GroupRole::Destination);
        assert!(!destination.enabled);
        assert_eq!(destination.authorized_at, Some(destination_authorized_at));
        assert_eq!(
            destination.notes.as_deref(),
            Some("User approved destination role")
        );

        let new_groups = repository
            .list(
                GroupListFilter {
                    account_id: Some(fixture.account_id),
                    role: Some(GroupRole::Unauthorized),
                },
                page(),
            )
            .await
            .expect("list newly discovered unauthorized groups");
        assert_eq!(new_groups.total, 2);
        assert!(new_groups.items.iter().all(|group| {
            group.role == GroupRole::Unauthorized
                && !group.enabled
                && group.authorized_at.is_none()
                && group.notes.is_none()
        }));
    });
}

#[test]
fn failed_refresh_does_not_persist_partial_pages() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let fixture = fixture();
        AccountRepository::new(database.pool.clone())
            .create(mock_account(&fixture.account_id))
            .await
            .expect("create mock account");
        let repository = GroupRepository::new(database.pool.clone());
        let first_page = fixture.pages[0].clone();
        let result = sync_paginated_groups(
            &repository,
            &fixture.account_id,
            ChannelType::Mock,
            move |cursor| {
                let first_page = first_page.clone();
                async move {
                    if cursor.is_none() {
                        Ok(GroupPage {
                            groups: first_page.groups.into_iter().map(Into::into).collect(),
                            next_cursor: first_page.next_cursor,
                        })
                    } else {
                        Err(GroupSyncError::SourceUnavailable)
                    }
                }
            },
        )
        .await;
        assert!(matches!(result, Err(GroupSyncError::SourceUnavailable)));
        let groups = repository
            .list(GroupListFilter::default(), page())
            .await
            .expect("list groups after failed refresh");
        assert_eq!(groups.total, 0);
    });
}

#[test]
fn permission_regression_requires_justification_before_role_use() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        AccountRepository::new(database.pool.clone())
            .create(mock_account("account-group-sync"))
            .await
            .expect("create mock account");
        let repository = GroupRepository::new(database.pool.clone());
        let group = repository
            .create(new_group("group-row", "external-group", "Group"))
            .await
            .expect("newly discovered group defaults to unauthorized");
        assert_eq!(group.role, GroupRole::Unauthorized);
        assert!(!group.enabled);
        assert!(group.authorized_at.is_none());

        let missing_reason = repository
            .update(
                "group-row",
                UpdateGroupPermission {
                    group_name: "Group".to_owned(),
                    role: GroupRole::Source,
                    enabled: true,
                    authorized_at: Some(
                        UtcTimestamp::parse("2026-11-18T10:00:00Z")
                            .expect("valid authorization timestamp"),
                    ),
                    notes: Some("   ".to_owned()),
                },
            )
            .await;
        assert!(matches!(
            missing_reason,
            Err(RepositoryError::InvalidInput(_))
        ));

        let unauthorized_enabled = repository
            .update(
                "group-row",
                UpdateGroupPermission {
                    group_name: "Group".to_owned(),
                    role: GroupRole::Unauthorized,
                    enabled: true,
                    authorized_at: None,
                    notes: None,
                },
            )
            .await;
        assert!(matches!(
            unauthorized_enabled,
            Err(RepositoryError::InvalidInput(_))
        ));
        assert_eq!(
            repository
                .get("group-row")
                .await
                .expect("read unchanged group"),
            Some(group)
        );

        let authorized = repository
            .update(
                "group-row",
                UpdateGroupPermission {
                    group_name: "Group".to_owned(),
                    role: GroupRole::Source,
                    enabled: true,
                    authorized_at: Some(
                        UtcTimestamp::parse("2026-11-18T10:00:00Z")
                            .expect("valid authorization timestamp"),
                    ),
                    notes: Some("The owner approved source intake".to_owned()),
                },
            )
            .await
            .expect("save with justification")
            .expect("group exists");
        assert_eq!(authorized.role, GroupRole::Source);
        assert!(authorized.enabled);

        let revoked = repository
            .update(
                "group-row",
                UpdateGroupPermission {
                    group_name: authorized.group_name,
                    role: GroupRole::Unauthorized,
                    enabled: false,
                    authorized_at: None,
                    notes: None,
                },
            )
            .await
            .expect("revoke permission")
            .expect("group exists");
        assert_eq!(revoked.role, GroupRole::Unauthorized);
        assert!(!revoked.enabled);
        assert!(revoked.authorized_at.is_none());
        assert!(revoked.notes.is_none());
    });
}

#[test]
fn pagination_cursor_cycles_fail_closed_without_writing() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        AccountRepository::new(database.pool.clone())
            .create(mock_account("account-group-sync"))
            .await
            .expect("create mock account");
        let repository = GroupRepository::new(database.pool.clone());
        let result = sync_paginated_groups(
            &repository,
            "account-group-sync",
            ChannelType::Mock,
            |cursor| async move {
                Ok(GroupPage {
                    groups: vec![DiscoveredGroup {
                        group_id: "group-cycle".to_owned(),
                        group_name: "Cycle".to_owned(),
                    }],
                    next_cursor: Some(cursor.unwrap_or_else(|| "page-loop".to_owned())),
                })
            },
        )
        .await;
        assert!(matches!(result, Err(GroupSyncError::CursorCycle)));
        assert_eq!(
            repository
                .list(GroupListFilter::default(), page())
                .await
                .expect("list groups after cursor cycle")
                .total,
            0
        );
    });
}
