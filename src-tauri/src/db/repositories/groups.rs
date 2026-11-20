use std::str::FromStr;

use sqlx::{Row, SqlitePool, sqlite::SqliteRow};

use super::types::{
    ChannelType, GroupRole, Page, PageRequest, RepositoryError, RepositoryResult, UtcTimestamp,
    map_sqlx_error, to_i64, validate_optional_text, validate_record_id, validate_required_text,
};

const GROUP_COLUMNS: &str = "id, channel, account_id, group_id, group_name, role, enabled, \
    authorized_at, expires_at, notes, CASE \
      WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE accounts.id = group_permissions.account_id) THEN 'ACCOUNT_MISSING' \
      WHEN (SELECT channel FROM accounts WHERE accounts.id = group_permissions.account_id) IS NOT group_permissions.channel THEN 'CHANNEL_MISMATCH' \
      WHEN role = 'UNAUTHORIZED' THEN 'SOURCE_PERMISSION_REVOKED' \
      WHEN role NOT IN ('SOURCE', 'BIDIRECTIONAL') THEN 'SOURCE_ROLE_REQUIRED' \
      WHEN enabled != 1 THEN 'SOURCE_PERMISSION_DISABLED' \
      WHEN expires_at IS NULL THEN 'SOURCE_EXPIRY_REQUIRED' \
      WHEN julianday(expires_at) IS NULL THEN 'SOURCE_EXPIRY_INVALID' \
      WHEN julianday(expires_at) <= julianday('now') THEN 'SOURCE_CONSENT_EXPIRED' \
      ELSE NULL END AS source_access_reason";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GroupPermission {
    pub id: String,
    pub channel: ChannelType,
    pub account_id: String,
    pub group_id: String,
    pub group_name: String,
    pub role: GroupRole,
    pub enabled: bool,
    pub authorized_at: Option<UtcTimestamp>,
    pub expires_at: Option<UtcTimestamp>,
    pub notes: Option<String>,
    pub source_access_reason: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DiscoveredGroup {
    pub group_id: String,
    pub group_name: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewGroupPermission {
    pub id: String,
    pub channel: ChannelType,
    pub account_id: String,
    pub group_id: String,
    pub group_name: String,
    pub role: GroupRole,
    pub enabled: bool,
    pub authorized_at: Option<UtcTimestamp>,
    pub notes: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateGroupPermission {
    pub group_name: String,
    pub role: GroupRole,
    pub enabled: bool,
    pub authorized_at: Option<UtcTimestamp>,
    pub notes: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct GroupListFilter {
    pub account_id: Option<String>,
    pub role: Option<GroupRole>,
}

#[derive(Clone)]
pub struct GroupRepository {
    pool: SqlitePool,
}

impl GroupRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn create(&self, group: NewGroupPermission) -> RepositoryResult<GroupPermission> {
        validate_new_group(&group)?;
        let account_channel: Option<String> =
            sqlx::query_scalar("SELECT channel FROM accounts WHERE id = ?")
                .bind(&group.account_id)
                .fetch_optional(&self.pool)
                .await
                .map_err(map_sqlx_error)?;
        let Some(account_channel) = account_channel else {
            return Err(RepositoryError::ForeignKeyViolation);
        };
        if ChannelType::from_str(&account_channel)? != group.channel {
            return Err(RepositoryError::InvalidInput(
                "group channel must match the linked account channel",
            ));
        }

        let sql = format!(
            "INSERT INTO group_permissions \
             (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at, notes) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?) RETURNING {GROUP_COLUMNS}"
        );
        let row = sqlx::query(&sql)
            .bind(&group.id)
            .bind(group.channel.as_db_value())
            .bind(&group.account_id)
            .bind(&group.group_id)
            .bind(&group.group_name)
            .bind(group.role.as_db_value())
            .bind(i64::from(group.enabled))
            .bind(group.authorized_at.as_ref().map(UtcTimestamp::as_str))
            .bind(&group.notes)
            .fetch_one(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        group_from_row(&row)
    }

    pub async fn get(&self, id: &str) -> RepositoryResult<Option<GroupPermission>> {
        validate_record_id(id)?;
        let sql = format!("SELECT {GROUP_COLUMNS} FROM group_permissions WHERE id = ?");
        let row = sqlx::query(&sql)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| group_from_row(&row)).transpose()
    }

    pub async fn list(
        &self,
        filter: GroupListFilter,
        page: PageRequest,
    ) -> RepositoryResult<Page<GroupPermission>> {
        if let Some(account_id) = filter.account_id.as_deref() {
            validate_record_id(account_id)?;
        }
        let role = filter.role.map(GroupRole::as_db_value);
        let account_id = filter.account_id.as_deref();
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM group_permissions \
             WHERE (? IS NULL OR account_id = ?) AND (? IS NULL OR role = ?)",
        )
        .bind(account_id)
        .bind(account_id)
        .bind(role)
        .bind(role)
        .fetch_one(&mut *transaction)
        .await
        .map_err(map_sqlx_error)?;
        let sql = format!(
            "SELECT {GROUP_COLUMNS} FROM group_permissions \
             WHERE (? IS NULL OR account_id = ?) AND (? IS NULL OR role = ?) \
             ORDER BY group_name COLLATE NOCASE, id LIMIT ? OFFSET ?"
        );
        let rows = sqlx::query(&sql)
            .bind(account_id)
            .bind(account_id)
            .bind(role)
            .bind(role)
            .bind(i64::from(page.limit()))
            .bind(to_i64(page.offset(), "page offset")?)
            .fetch_all(&mut *transaction)
            .await
            .map_err(map_sqlx_error)?;
        let items = rows
            .iter()
            .map(group_from_row)
            .collect::<RepositoryResult<Vec<_>>>()?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        let total =
            u64::try_from(total).map_err(|_| RepositoryError::InvalidStoredValue("group count"))?;
        Ok(Page::new(items, total, page))
    }

    pub async fn update(
        &self,
        id: &str,
        update: UpdateGroupPermission,
    ) -> RepositoryResult<Option<GroupPermission>> {
        // Compatibility path for older internal callers: without an explicit expiry this always
        // clears source consent. The source permission guard rejects the resulting NULL expiry.
        self.update_inner(id, update, None, false).await
    }

    /// Update a group permission with an explicit source-consent expiry.
    pub async fn update_with_expiry(
        &self,
        id: &str,
        update: UpdateGroupPermission,
        expires_at: Option<UtcTimestamp>,
    ) -> RepositoryResult<Option<GroupPermission>> {
        self.update_inner(id, update, expires_at, true).await
    }

    async fn update_inner(
        &self,
        id: &str,
        update: UpdateGroupPermission,
        expires_at: Option<UtcTimestamp>,
        require_explicit_expiry: bool,
    ) -> RepositoryResult<Option<GroupPermission>> {
        validate_record_id(id)?;
        validate_required_text(&update.group_name, "group name", 200)?;
        validate_optional_text(update.notes.as_deref(), "group notes", 2_000)?;
        validate_permission(
            update.role,
            update.enabled,
            update.authorized_at.as_ref(),
            update.notes.as_deref(),
        )?;
        if matches!(update.role, GroupRole::Source | GroupRole::Bidirectional) {
            if require_explicit_expiry {
                let Some(expiry) = expires_at.as_ref() else {
                    return Err(RepositoryError::InvalidInput(
                        "source consent requires an explicit future expiry",
                    ));
                };
                let is_future: i64 = sqlx::query_scalar(
                    "SELECT CASE WHEN julianday(?) > julianday('now') THEN 1 ELSE 0 END",
                )
                .bind(expiry.as_str())
                .fetch_one(&self.pool)
                .await
                .map_err(map_sqlx_error)?;
                if is_future != 1 {
                    return Err(RepositoryError::InvalidInput(
                        "source consent expiry must be in the future",
                    ));
                }
            }
        } else if expires_at.is_some() {
            return Err(RepositoryError::InvalidInput(
                "only source roles may have a source-consent expiry",
            ));
        }
        let sql = format!(
            "UPDATE group_permissions SET group_name = ?, role = ?, enabled = ?, \
             authorized_at = ?, expires_at = ?, notes = ? WHERE id = ? RETURNING {GROUP_COLUMNS}"
        );
        let row = sqlx::query(&sql)
            .bind(&update.group_name)
            .bind(update.role.as_db_value())
            .bind(i64::from(update.enabled))
            .bind(update.authorized_at.as_ref().map(UtcTimestamp::as_str))
            .bind(expires_at.as_ref().map(UtcTimestamp::as_str))
            .bind(&update.notes)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| group_from_row(&row)).transpose()
    }

    pub async fn delete(&self, id: &str) -> RepositoryResult<bool> {
        validate_record_id(id)?;
        let result = sqlx::query("DELETE FROM group_permissions WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }

    /// Persist a fully fetched discovery result atomically. Existing role, enabled state,
    /// authorization timestamp, and justification are deliberately left untouched.
    pub async fn sync_discovered(
        &self,
        account_id: &str,
        channel: ChannelType,
        discovered: &[DiscoveredGroup],
    ) -> RepositoryResult<Vec<GroupPermission>> {
        validate_record_id(account_id)?;
        for group in discovered {
            validate_required_text(&group.group_id, "group ID", 512)?;
            validate_required_text(&group.group_name, "group name", 200)?;
        }

        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        let account_channel: Option<String> =
            sqlx::query_scalar("SELECT channel FROM accounts WHERE id = ?")
                .bind(account_id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(map_sqlx_error)?;
        let Some(account_channel) = account_channel else {
            return Err(RepositoryError::ForeignKeyViolation);
        };
        if ChannelType::from_str(&account_channel)? != channel {
            return Err(RepositoryError::InvalidInput(
                "group channel must match the linked account channel",
            ));
        }

        let sql = format!(
            "INSERT INTO group_permissions \
             (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at, notes) \
             VALUES (?, ?, ?, ?, ?, 'UNAUTHORIZED', 0, NULL, NULL, NULL) \
             ON CONFLICT(channel, account_id, group_id) DO UPDATE \
             SET group_name = excluded.group_name RETURNING {GROUP_COLUMNS}"
        );
        let mut synced = Vec::with_capacity(discovered.len());
        for group in discovered {
            let row = sqlx::query(&sql)
                .bind(uuid::Uuid::new_v4().to_string())
                .bind(channel.as_db_value())
                .bind(account_id)
                .bind(&group.group_id)
                .bind(&group.group_name)
                .fetch_one(&mut *transaction)
                .await
                .map_err(map_sqlx_error)?;
            synced.push(group_from_row(&row)?);
        }
        transaction.commit().await.map_err(map_sqlx_error)?;
        Ok(synced)
    }
}

fn validate_new_group(group: &NewGroupPermission) -> RepositoryResult<()> {
    validate_record_id(&group.id)?;
    validate_record_id(&group.account_id)?;
    validate_required_text(&group.group_id, "group ID", 512)?;
    validate_required_text(&group.group_name, "group name", 200)?;
    validate_optional_text(group.notes.as_deref(), "group notes", 2_000)?;
    validate_permission(
        group.role,
        group.enabled,
        group.authorized_at.as_ref(),
        group.notes.as_deref(),
    )?;
    Ok(())
}

fn validate_permission(
    role: GroupRole,
    enabled: bool,
    authorized_at: Option<&UtcTimestamp>,
    notes: Option<&str>,
) -> RepositoryResult<()> {
    if role == GroupRole::Unauthorized {
        if enabled || authorized_at.is_some() {
            return Err(RepositoryError::InvalidInput(
                "unauthorized groups cannot be enabled or authorized",
            ));
        }
        return Ok(());
    }

    if authorized_at.is_none() || notes.is_none_or(|reason| reason.trim().is_empty()) {
        return Err(RepositoryError::InvalidInput(
            "group permission requires a timestamp and non-empty justification",
        ));
    }
    Ok(())
}

fn group_from_row(row: &SqliteRow) -> RepositoryResult<GroupPermission> {
    let authorized_at: Option<String> = row.try_get("authorized_at").map_err(map_sqlx_error)?;
    let expires_at: Option<String> = row.try_get("expires_at").map_err(map_sqlx_error)?;
    Ok(GroupPermission {
        id: row.try_get("id").map_err(map_sqlx_error)?,
        channel: ChannelType::from_str(
            &row.try_get::<String, _>("channel")
                .map_err(map_sqlx_error)?,
        )?,
        account_id: row.try_get("account_id").map_err(map_sqlx_error)?,
        group_id: row.try_get("group_id").map_err(map_sqlx_error)?,
        group_name: row.try_get("group_name").map_err(map_sqlx_error)?,
        role: GroupRole::from_str(&row.try_get::<String, _>("role").map_err(map_sqlx_error)?)?,
        enabled: row.try_get::<i64, _>("enabled").map_err(map_sqlx_error)? != 0,
        authorized_at: authorized_at.map(UtcTimestamp::from_database).transpose()?,
        // An invalid stored expiry is surfaced as a blocked reason by the SQL projection and
        // omitted here so the rest of the group list remains available to the UI.
        expires_at: expires_at.and_then(|value| UtcTimestamp::from_database(value).ok()),
        notes: row.try_get("notes").map_err(map_sqlx_error)?,
        source_access_reason: row
            .try_get("source_access_reason")
            .map_err(map_sqlx_error)?,
    })
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    use super::{GroupRepository, NewGroupPermission, UpdateGroupPermission};
    use crate::db::repositories::{ChannelType, GroupRole, RepositoryError, UtcTimestamp};

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn migration_and_repository_keep_source_consent_explicit_and_fail_closed() {
        tauri::async_runtime::block_on(async {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after Unix epoch")
                .as_nanos();
            let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
            let directory = std::env::temp_dir()
                .join("bonbon-p05-t02-groups-tests")
                .join(format!("{}-{nonce}-{id}", std::process::id()));
            fs::create_dir_all(&directory).expect("create temporary DB directory");
            let pool = crate::db::open_database_at(&directory)
                .await
                .expect("migrate temporary database");

            let expiry_column: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('group_permissions') WHERE name = 'expires_at'",
            )
            .fetch_one(&pool)
            .await
            .expect("read migrated group permission columns");
            assert_eq!(expiry_column, 1);

            sqlx::query(
                "INSERT INTO accounts (id, channel, display_name, status, is_test_account, created_at) \
                 VALUES ('permission-account', 'MOCK', 'P05-T02 fixture', 'DISCONNECTED', 1, \
                         '2026-11-20T00:00:00.000Z')",
            )
            .execute(&pool)
            .await
            .expect("insert mock account");
            let repository = GroupRepository::new(pool.clone());
            let group = repository
                .create(NewGroupPermission {
                    id: "permission-group-row".to_owned(),
                    channel: ChannelType::Mock,
                    account_id: "permission-account".to_owned(),
                    group_id: "external-group".to_owned(),
                    group_name: "Mock group".to_owned(),
                    role: GroupRole::Unauthorized,
                    enabled: false,
                    authorized_at: None,
                    notes: None,
                })
                .await
                .expect("create unprivileged discovered group");

            assert_eq!(
                group.source_access_reason.as_deref(),
                Some("SOURCE_PERMISSION_REVOKED")
            );

            let update = UpdateGroupPermission {
                group_name: "Mock group".to_owned(),
                role: GroupRole::Source,
                enabled: true,
                authorized_at: Some(
                    UtcTimestamp::parse("2026-11-20T00:00:00Z")
                        .expect("valid UTC authorization time"),
                ),
                notes: Some("fixture consent".to_owned()),
            };
            let missing_expiry = repository
                .update_with_expiry("permission-group-row", update.clone(), None)
                .await
                .expect_err("source role must not be granted without an expiry");
            assert!(matches!(missing_expiry, RepositoryError::InvalidInput(_)));

            let authorized = repository
                .update_with_expiry(
                    "permission-group-row",
                    update.clone(),
                    Some(UtcTimestamp::parse("2099-01-01T00:00:00Z").expect("future expiry")),
                )
                .await
                .expect("store explicit source expiry")
                .expect("group row remains present");
            assert_eq!(
                authorized.expires_at.as_ref().map(UtcTimestamp::as_str),
                Some("2099-01-01T00:00:00Z")
            );
            assert_eq!(authorized.source_access_reason, None);

            sqlx::query(
                "UPDATE accounts SET channel = 'ZALO_PERSONAL' WHERE id = 'permission-account'",
            )
            .execute(&pool)
            .await
            .expect("simulate a legacy account-channel mismatch");
            let channel_mismatch = repository
                .get("permission-group-row")
                .await
                .expect("read mismatched group");
            assert_eq!(
                channel_mismatch.and_then(|row| row.source_access_reason),
                Some("CHANNEL_MISMATCH".to_owned())
            );
            sqlx::query("UPDATE accounts SET channel = 'MOCK' WHERE id = 'permission-account'")
                .execute(&pool)
                .await
                .expect("restore mock account channel");

            let expired = repository
                .update_with_expiry(
                    "permission-group-row",
                    update.clone(),
                    Some(UtcTimestamp::parse("2000-01-01T00:00:00Z").expect("past expiry")),
                )
                .await
                .expect_err("source expiry in the past must fail");
            assert!(matches!(expired, RepositoryError::InvalidInput(_)));

            let legacy = repository
                .update("permission-group-row", update)
                .await
                .expect("compatibility update stores no expiry")
                .expect("group row remains present");
            assert_eq!(legacy.expires_at, None);
            assert_eq!(
                legacy.source_access_reason.as_deref(),
                Some("SOURCE_EXPIRY_REQUIRED")
            );

            pool.close().await;
            fs::remove_dir_all(PathBuf::from(directory)).expect("remove temporary DB directory");
        });
    }
}
