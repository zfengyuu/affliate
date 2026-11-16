use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use super::{
    AccountListFilter, AccountRepository, AccountStatus, AffiliateProfileListFilter,
    AffiliateProfileRepository, AppSettingsRepository, ChannelType, GroupListFilter,
    GroupRepository, GroupRole, NewAccount, NewAffiliateProfile, NewGroupPermission, PageRequest,
    RepositoryError, SecretReference, UpdateAccount, UpdateAffiliateProfile, UpdateGroupPermission,
    UtcTimestamp,
};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TestDatabase {
    directory: PathBuf,
    pool: sqlx::SqlitePool,
}

impl TestDatabase {
    fn new() -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join("bonbon-p02-t02-repository-tests");
        fs::create_dir_all(&root).expect("create repository test parent directory");
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after Unix epoch")
            .as_nanos();
        let directory = root.join(format!("{}-{nonce}-{id}", std::process::id()));
        fs::create_dir(&directory).expect("create unique repository test directory");
        let pool = tauri::async_runtime::block_on(crate::db::open_database_at(&directory))
            .expect("open isolated migrated repository test database");
        Self { directory, pool }
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        tauri::async_runtime::block_on(self.pool.close());
        fs::remove_dir_all(&self.directory)
            .expect("remove only the unique repository test directory created by this test");
    }
}

fn page(limit: u32, offset: u64) -> PageRequest {
    PageRequest::new(Some(limit), Some(offset)).expect("valid test pagination")
}

fn new_account(id: &str, external_account_id: Option<&str>, display_name: &str) -> NewAccount {
    NewAccount {
        id: id.to_owned(),
        channel: ChannelType::Mock,
        external_account_id: external_account_id.map(str::to_owned),
        display_name: display_name.to_owned(),
        status: AccountStatus::Disconnected,
        is_test_account: true,
        secret_ref: None,
        last_heartbeat: None,
        last_error: None,
    }
}

fn new_group(id: &str, account_id: &str, group_id: &str, group_name: &str) -> NewGroupPermission {
    NewGroupPermission {
        id: id.to_owned(),
        channel: ChannelType::Mock,
        account_id: account_id.to_owned(),
        group_id: group_id.to_owned(),
        group_name: group_name.to_owned(),
        role: GroupRole::Unauthorized,
        enabled: false,
        authorized_at: None,
        notes: None,
    }
}

fn new_profile(id: &str, affiliate_id: &str, is_default: bool) -> NewAffiliateProfile {
    NewAffiliateProfile {
        id: id.to_owned(),
        name: format!("Profile {id}"),
        marketplace: "SHOPEE".to_owned(),
        affiliate_id: affiliate_id.to_owned(),
        default_sub_id: "bonbon_test".to_owned(),
        converter_mode: "DRAFT_AN_REDIR".to_owned(),
        enabled: true,
        is_default,
    }
}

#[test]
fn repository_accounts_crud_pagination_and_secure_store_references() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let repository = AccountRepository::new(database.pool.clone());
        let reference = SecretReference::parse("secure-store://test/accounts/account-a")
            .expect("opaque secure-store reference");
        let mut first = new_account("account-a", Some("mock-external-a"), "Alpha");
        first.secret_ref = Some(reference.clone());
        first.last_heartbeat =
            Some(UtcTimestamp::parse("2026-02-28T12:30:00.000Z").expect("valid UTC timestamp"));
        let first = repository.create(first).await.expect("create account");
        assert_eq!(first.secret_ref, Some(reference.clone()));
        assert!(first.created_at.as_str().ends_with('Z'));
        assert!(first.last_heartbeat.is_some());

        repository
            .create(new_account("account-b", Some("mock-external-b"), "Bravo"))
            .await
            .expect("create second account");
        repository
            .create(new_account("account-c", Some("mock-external-c"), "Charlie"))
            .await
            .expect("create third account");

        let duplicate = repository
            .create(new_account(
                "account-dupe",
                Some("mock-external-a"),
                "Duplicate",
            ))
            .await;
        assert!(matches!(duplicate, Err(RepositoryError::Conflict)));

        let filtered = repository
            .list(
                AccountListFilter {
                    channel: Some(ChannelType::Mock),
                    status: Some(AccountStatus::Disconnected),
                },
                page(1, 1),
            )
            .await
            .expect("list accounts with offset pagination");
        assert_eq!(filtered.total, 3);
        assert_eq!(filtered.items.len(), 1);
        assert_eq!(filtered.offset, 1);
        assert!(filtered.has_more);

        let stored_reference: String =
            sqlx::query_scalar("SELECT secret_ref FROM accounts WHERE id = 'account-a'")
                .fetch_one(&database.pool)
                .await
                .expect("read opaque reference for test assertion");
        assert_eq!(stored_reference, reference.as_str());
        assert!(SecretReference::parse("plain-text-cookie-value").is_err());

        let updated = repository
            .update(
                "account-a",
                UpdateAccount {
                    external_account_id: Some("mock-external-a-updated".to_owned()),
                    display_name: "Alpha Updated".to_owned(),
                    status: AccountStatus::Online,
                    is_test_account: true,
                    secret_ref: Some(reference),
                    last_heartbeat: None,
                    last_error: None,
                },
            )
            .await
            .expect("update account")
            .expect("updated account exists");
        assert_eq!(updated.display_name, "Alpha Updated");
        assert_eq!(updated.status, AccountStatus::Online);
        assert_eq!(
            updated.secret_ref.as_ref().map(SecretReference::as_str),
            Some("secure-store://test/accounts/account-a")
        );
        assert_eq!(
            repository
                .get("account-a")
                .await
                .expect("read account")
                .unwrap(),
            updated
        );
        assert!(
            repository
                .delete("account-a")
                .await
                .expect("delete account")
        );
        assert!(
            repository
                .get("account-a")
                .await
                .expect("read deleted account")
                .is_none()
        );
        assert!(
            !repository
                .delete("account-a")
                .await
                .expect("delete absent account")
        );
    });
}

#[test]
fn repository_groups_crud_unique_pagination_and_foreign_key_integrity() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let accounts = AccountRepository::new(database.pool.clone());
        let groups = GroupRepository::new(database.pool.clone());
        accounts
            .create(new_account(
                "account-groups",
                Some("group-owner"),
                "Group Owner",
            ))
            .await
            .expect("create group owner account");

        let missing_account = groups
            .create(new_group(
                "group-missing",
                "account-missing",
                "external-missing",
                "Missing",
            ))
            .await;
        assert!(matches!(
            missing_account,
            Err(RepositoryError::ForeignKeyViolation)
        ));

        let mut channel_mismatch = new_group(
            "group-mismatch",
            "account-groups",
            "external-mismatch",
            "Mismatch",
        );
        channel_mismatch.channel = ChannelType::Telegram;
        assert!(matches!(
            groups.create(channel_mismatch).await,
            Err(RepositoryError::InvalidInput(_))
        ));

        let first = groups
            .create(new_group(
                "group-a",
                "account-groups",
                "external-group-a",
                "Alpha Group",
            ))
            .await
            .expect("create group permission");
        assert_eq!(first.role, GroupRole::Unauthorized);
        let second = groups
            .create(new_group(
                "group-b",
                "account-groups",
                "external-group-b",
                "Beta Group",
            ))
            .await
            .expect("create second group permission");
        let duplicate = groups
            .create(new_group(
                "group-duplicate",
                "account-groups",
                "external-group-a",
                "Duplicate",
            ))
            .await;
        assert!(matches!(duplicate, Err(RepositoryError::Conflict)));

        let filtered = groups
            .list(
                GroupListFilter {
                    account_id: Some("account-groups".to_owned()),
                    role: Some(GroupRole::Unauthorized),
                },
                page(1, 0),
            )
            .await
            .expect("list groups with bounded page");
        assert_eq!(filtered.total, 2);
        assert_eq!(filtered.items.len(), 1);
        assert!(filtered.has_more);

        let updated = groups
            .update(
                "group-a",
                UpdateGroupPermission {
                    group_name: "Alpha Authorized".to_owned(),
                    role: GroupRole::Source,
                    enabled: true,
                    authorized_at: Some(
                        UtcTimestamp::parse("2026-11-16T18:00:00+00:00").expect("valid UTC offset"),
                    ),
                    notes: Some("Approved by the operator".to_owned()),
                },
            )
            .await
            .expect("update group permission")
            .expect("updated group exists");
        assert_eq!(updated.group_name, "Alpha Authorized");
        assert_eq!(updated.role, GroupRole::Source);
        assert_eq!(updated.enabled, true);
        assert_eq!(
            groups.get("group-a").await.expect("read group").unwrap(),
            updated
        );
        assert!(groups.delete("group-b").await.expect("delete group"));

        // The repository rejects missing references early, and SQLite independently enforces the FK.
        let fk_error = sqlx::query(
            "INSERT INTO group_permissions (id, channel, account_id, group_id, group_name) \
             VALUES ('raw-orphan', 'MOCK', 'missing-account', 'orphan', 'Orphan')",
        )
        .execute(&database.pool)
        .await
        .expect_err("SQLite must reject an orphan account reference");
        assert_eq!(
            fk_error
                .as_database_error()
                .and_then(|error| error.code())
                .as_deref(),
            Some("787")
        );

        // Account deletion is restricted while source messages still reference it.
        sqlx::query(
            "INSERT INTO source_messages \
             (id, account_id, group_id, external_message_id, sender_id, raw_text_excerpt, \
              content_hash, received_at) \
             VALUES ('message-ref', 'account-groups', 'external-group-a', 'message-1', \
                     'sender-1', 'sample', 'hash-1', '2026-11-16T18:00:00.000Z')",
        )
        .execute(&database.pool)
        .await
        .expect("insert source-message FK fixture");
        let delete_referenced = accounts.delete("account-groups").await;
        assert!(
            matches!(delete_referenced, Err(RepositoryError::ForeignKeyViolation)),
            "expected a mapped FK error, got {delete_referenced:?}"
        );
        assert!(
            accounts
                .get("account-groups")
                .await
                .expect("account remains")
                .is_some()
        );

        sqlx::query("DELETE FROM source_messages WHERE id = 'message-ref'")
            .execute(&database.pool)
            .await
            .expect("remove only the test fixture");
        assert!(
            accounts
                .delete("account-groups")
                .await
                .expect("delete unreferenced account")
        );
        assert!(
            groups
                .get(&second.id)
                .await
                .expect("read cascaded group")
                .is_none()
        );
    });
}

#[test]
fn repository_affiliate_profiles_crud_unique_and_transaction_rollback() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let repository = AffiliateProfileRepository::new(database.pool.clone());
        let first = repository
            .create(new_profile("profile-a", "affiliate-a", true))
            .await
            .expect("create default affiliate profile");
        assert!(first.is_default);

        let conflicting_default = repository
            .create(new_profile("profile-conflict", "affiliate-a", true))
            .await;
        assert!(matches!(
            conflicting_default,
            Err(RepositoryError::Conflict)
        ));
        let still_default = repository
            .get("profile-a")
            .await
            .expect("read previous default")
            .expect("previous default remains");
        assert!(
            still_default.is_default,
            "failed insert must roll back cleared default flag"
        );

        let second = repository
            .create(new_profile("profile-b", "affiliate-b", false))
            .await
            .expect("create second profile");
        assert!(!second.is_default);
        let page_result = repository
            .list(
                AffiliateProfileListFilter {
                    marketplace: Some("SHOPEE".to_owned()),
                    enabled: Some(true),
                },
                page(1, 0),
            )
            .await
            .expect("list affiliate profiles with pagination");
        assert_eq!(page_result.total, 2);
        assert_eq!(page_result.items[0].id, "profile-a");
        assert!(page_result.has_more);

        let updated = repository
            .update(
                "profile-b",
                UpdateAffiliateProfile {
                    name: "Profile B Updated".to_owned(),
                    marketplace: "SHOPEE".to_owned(),
                    affiliate_id: "affiliate-b".to_owned(),
                    default_sub_id: "bonbon_updated".to_owned(),
                    converter_mode: "DRAFT_AN_REDIR".to_owned(),
                    enabled: true,
                    is_default: true,
                },
            )
            .await
            .expect("update affiliate profile")
            .expect("profile exists");
        assert!(updated.is_default);
        assert!(
            !repository
                .get("profile-a")
                .await
                .expect("read former default")
                .unwrap()
                .is_default
        );
        assert_eq!(updated.default_sub_id, "bonbon_updated");
        assert!(
            repository
                .delete("profile-a")
                .await
                .expect("delete profile")
        );
        assert!(
            repository
                .get("profile-a")
                .await
                .expect("read deleted profile")
                .is_none()
        );
    });
}

#[test]
fn repository_settings_crud_and_rejects_secret_fields_and_invalid_timestamps() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let repository = AppSettingsRepository::new(database.pool.clone());
        let initial = serde_json::json!({"theme":"dark", "compact_mode":true});
        let setting = repository
            .set("ui.preferences", &initial)
            .await
            .expect("create app setting");
        assert_eq!(setting.value, initial);
        assert!(setting.updated_at.as_str().ends_with('Z'));

        let updated_value = serde_json::json!({"theme":"light", "compact_mode":false});
        let updated = repository
            .set("ui.preferences", &updated_value)
            .await
            .expect("update app setting with upsert");
        assert_eq!(updated.value, updated_value);
        assert_eq!(
            repository
                .get("ui.preferences")
                .await
                .expect("read setting")
                .unwrap(),
            updated
        );

        let secret_key = repository
            .set("apiToken", &serde_json::json!("plaintext-token"))
            .await;
        assert!(matches!(secret_key, Err(RepositoryError::InvalidInput(_))));
        let nested_secret = repository
            .set(
                "ui.preferences",
                &serde_json::json!({"nested":{"password":"not-allowed"}}),
            )
            .await;
        assert!(matches!(
            nested_secret,
            Err(RepositoryError::InvalidInput(_))
        ));

        let listed = repository
            .list(page(1, 0))
            .await
            .expect("list app settings");
        assert_eq!(listed.total, 1);
        assert_eq!(listed.items[0].key, "ui.preferences");
        assert!(!listed.has_more);
        assert!(
            repository
                .delete("ui.preferences")
                .await
                .expect("delete setting")
        );
        assert!(
            repository
                .get("ui.preferences")
                .await
                .expect("read deleted setting")
                .is_none()
        );

        assert!(UtcTimestamp::parse("2026-02-31T00:00:00Z").is_err());
        assert!(UtcTimestamp::parse("2025-02-29T00:00:00Z").is_err());
        assert!(UtcTimestamp::parse("2024-02-29T00:00:00.123Z").is_ok());
        assert!(UtcTimestamp::parse("2026-11-16T18:00:00+00:00").is_ok());
        assert!(UtcTimestamp::parse("2026-11-16T18:00:00+07:00").is_err());
        assert!(PageRequest::new(Some(0), None).is_err());
        assert!(PageRequest::new(Some(201), None).is_err());
    });
}
