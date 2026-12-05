use std::str::FromStr;

use sqlx::{Row, SqlitePool, sqlite::SqliteRow};

use super::types::{
    AccountStatus, ChannelType, Page, PageRequest, RepositoryError, RepositoryResult,
    SecretReference, UtcTimestamp, map_sqlx_error, to_i64, validate_optional_text,
    validate_record_id, validate_required_text,
};

const ACCOUNT_COLUMNS: &str = "id, channel, external_account_id, display_name, status, \
    is_test_account, secret_ref, last_heartbeat, last_error, created_at";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Account {
    pub id: String,
    pub channel: ChannelType,
    pub external_account_id: Option<String>,
    pub display_name: String,
    pub status: AccountStatus,
    pub is_test_account: bool,
    /// Opaque secure-store pointer only; credential bytes are not accepted by this repository.
    pub secret_ref: Option<SecretReference>,
    pub last_heartbeat: Option<UtcTimestamp>,
    pub last_error: Option<String>,
    pub created_at: UtcTimestamp,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewAccount {
    pub id: String,
    pub channel: ChannelType,
    pub external_account_id: Option<String>,
    pub display_name: String,
    pub status: AccountStatus,
    pub is_test_account: bool,
    pub secret_ref: Option<SecretReference>,
    pub last_heartbeat: Option<UtcTimestamp>,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateAccount {
    pub external_account_id: Option<String>,
    pub display_name: String,
    pub status: AccountStatus,
    pub is_test_account: bool,
    pub secret_ref: Option<SecretReference>,
    pub last_heartbeat: Option<UtcTimestamp>,
    pub last_error: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AccountListFilter {
    pub channel: Option<ChannelType>,
    pub status: Option<AccountStatus>,
}

#[derive(Clone)]
pub struct AccountRepository {
    pool: SqlitePool,
}

impl AccountRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn create(&self, account: NewAccount) -> RepositoryResult<Account> {
        validate_new_account(&account)?;
        let sql = format!(
            "INSERT INTO accounts \
             (id, channel, external_account_id, display_name, status, is_test_account, \
              secret_ref, last_heartbeat, last_error, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
             RETURNING {ACCOUNT_COLUMNS}"
        );
        let row = sqlx::query(&sql)
            .bind(&account.id)
            .bind(account.channel.as_db_value())
            .bind(&account.external_account_id)
            .bind(&account.display_name)
            .bind(account.status.as_db_value())
            .bind(i64::from(account.is_test_account))
            .bind(account.secret_ref.as_ref().map(SecretReference::as_str))
            .bind(account.last_heartbeat.as_ref().map(UtcTimestamp::as_str))
            .bind(&account.last_error)
            .fetch_one(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        account_from_row(&row)
    }

    pub async fn get(&self, id: &str) -> RepositoryResult<Option<Account>> {
        validate_record_id(id)?;
        let sql = format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = ?");
        let row = sqlx::query(&sql)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| account_from_row(&row)).transpose()
    }

    pub async fn list(
        &self,
        filter: AccountListFilter,
        page: PageRequest,
    ) -> RepositoryResult<Page<Account>> {
        let channel = filter.channel.map(ChannelType::as_db_value);
        let status = filter.status.map(AccountStatus::as_db_value);
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM accounts \
             WHERE (? IS NULL OR channel = ?) AND (? IS NULL OR status = ?)",
        )
        .bind(channel)
        .bind(channel)
        .bind(status)
        .bind(status)
        .fetch_one(&mut *transaction)
        .await
        .map_err(map_sqlx_error)?;
        let sql = format!(
            "SELECT {ACCOUNT_COLUMNS} FROM accounts \
             WHERE (? IS NULL OR channel = ?) AND (? IS NULL OR status = ?) \
             ORDER BY display_name COLLATE NOCASE, id LIMIT ? OFFSET ?"
        );
        let rows = sqlx::query(&sql)
            .bind(channel)
            .bind(channel)
            .bind(status)
            .bind(status)
            .bind(i64::from(page.limit()))
            .bind(to_i64(page.offset(), "page offset")?)
            .fetch_all(&mut *transaction)
            .await
            .map_err(map_sqlx_error)?;
        let items = rows
            .iter()
            .map(account_from_row)
            .collect::<RepositoryResult<Vec<_>>>()?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        let total = u64::try_from(total)
            .map_err(|_| RepositoryError::InvalidStoredValue("account count"))?;
        Ok(Page::new(items, total, page))
    }

    pub async fn update(
        &self,
        id: &str,
        update: UpdateAccount,
    ) -> RepositoryResult<Option<Account>> {
        validate_record_id(id)?;
        validate_required_text(&update.display_name, "display name", 200)?;
        validate_optional_text(
            update.external_account_id.as_deref(),
            "external account ID",
            512,
        )?;
        validate_optional_text(update.last_error.as_deref(), "last error", 2_000)?;
        let sql = format!(
            "UPDATE accounts SET external_account_id = ?, display_name = ?, status = ?, \
             is_test_account = ?, secret_ref = ?, last_heartbeat = ?, last_error = ? \
             WHERE id = ? RETURNING {ACCOUNT_COLUMNS}"
        );
        let row = sqlx::query(&sql)
            .bind(&update.external_account_id)
            .bind(&update.display_name)
            .bind(update.status.as_db_value())
            .bind(i64::from(update.is_test_account))
            .bind(update.secret_ref.as_ref().map(SecretReference::as_str))
            .bind(update.last_heartbeat.as_ref().map(UtcTimestamp::as_str))
            .bind(&update.last_error)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| account_from_row(&row)).transpose()
    }

    /// Apply a response only while the account still has the identity used for the request.
    pub(crate) async fn update_connection_status(
        &self,
        account: &Account,
        status: AccountStatus,
        last_error: Option<&str>,
    ) -> RepositoryResult<bool> {
        validate_optional_text(last_error, "last error", 2_000)?;
        let result = sqlx::query(
            "UPDATE accounts SET status = ?, last_error = ? \
             WHERE id = ? AND channel = ? AND external_account_id IS ? AND secret_ref IS ?",
        )
        .bind(status.as_db_value())
        .bind(last_error)
        .bind(&account.id)
        .bind(account.channel.as_db_value())
        .bind(&account.external_account_id)
        .bind(account.secret_ref.as_ref().map(SecretReference::as_str))
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub(crate) async fn clear_connection_credentials(
        &self,
        account: &Account,
    ) -> RepositoryResult<bool> {
        let result = sqlx::query(
            "UPDATE accounts SET status = 'DISCONNECTED', secret_ref = NULL, \
             last_heartbeat = NULL, last_error = NULL \
             WHERE id = ? AND channel = ? AND external_account_id IS ? AND secret_ref IS ?",
        )
        .bind(&account.id)
        .bind(account.channel.as_db_value())
        .bind(&account.external_account_id)
        .bind(account.secret_ref.as_ref().map(SecretReference::as_str))
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn delete(&self, id: &str) -> RepositoryResult<bool> {
        validate_record_id(id)?;
        let result = sqlx::query("DELETE FROM accounts WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }
}

fn validate_new_account(account: &NewAccount) -> RepositoryResult<()> {
    validate_record_id(&account.id)?;
    validate_required_text(&account.display_name, "display name", 200)?;
    validate_optional_text(
        account.external_account_id.as_deref(),
        "external account ID",
        512,
    )?;
    validate_optional_text(account.last_error.as_deref(), "last error", 2_000)?;
    Ok(())
}

fn account_from_row(row: &SqliteRow) -> RepositoryResult<Account> {
    let secret_ref: Option<String> = row.try_get("secret_ref").map_err(map_sqlx_error)?;
    let last_heartbeat: Option<String> = row.try_get("last_heartbeat").map_err(map_sqlx_error)?;
    Ok(Account {
        id: row.try_get("id").map_err(map_sqlx_error)?,
        channel: ChannelType::from_str(
            &row.try_get::<String, _>("channel")
                .map_err(map_sqlx_error)?,
        )?,
        external_account_id: row.try_get("external_account_id").map_err(map_sqlx_error)?,
        display_name: row.try_get("display_name").map_err(map_sqlx_error)?,
        status: AccountStatus::from_str(
            &row.try_get::<String, _>("status").map_err(map_sqlx_error)?,
        )?,
        is_test_account: row
            .try_get::<i64, _>("is_test_account")
            .map_err(map_sqlx_error)?
            != 0,
        secret_ref: secret_ref
            .map(|value| SecretReference::parse(value))
            .transpose()
            .map_err(|_| RepositoryError::InvalidStoredValue("account secure-store reference"))?,
        last_heartbeat: last_heartbeat
            .map(UtcTimestamp::from_database)
            .transpose()?,
        last_error: row.try_get("last_error").map_err(map_sqlx_error)?,
        created_at: UtcTimestamp::from_database(
            row.try_get("created_at").map_err(map_sqlx_error)?,
        )?,
    })
}
