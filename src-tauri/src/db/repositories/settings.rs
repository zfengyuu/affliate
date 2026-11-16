use sqlx::{Row, SqlitePool, sqlite::SqliteRow};

use super::types::{
    Page, PageRequest, RepositoryError, RepositoryResult, UtcTimestamp, map_sqlx_error, to_i64,
    validate_json_no_secret_keys, validate_required_text, validate_secret_key,
};

#[derive(Clone, Debug, PartialEq)]
pub struct AppSetting {
    pub key: String,
    pub value: serde_json::Value,
    pub updated_at: UtcTimestamp,
}

#[derive(Clone)]
pub struct AppSettingsRepository {
    pool: SqlitePool,
}

impl AppSettingsRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn get(&self, key: &str) -> RepositoryResult<Option<AppSetting>> {
        validate_setting_key(key)?;
        let row = sqlx::query("SELECT key, json_value, updated_at FROM app_settings WHERE key = ?")
            .bind(key)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| setting_from_row(&row)).transpose()
    }

    /// Inserts or replaces a JSON setting. Keys that could hold credentials are rejected.
    pub async fn set(&self, key: &str, value: &serde_json::Value) -> RepositoryResult<AppSetting> {
        validate_setting_key(key)?;
        validate_json_no_secret_keys(value)?;
        let json = serde_json::to_string(value)
            .map_err(|_| RepositoryError::InvalidInput("setting must be valid JSON"))?;
        let row = sqlx::query(
            "INSERT INTO app_settings (key, json_value, updated_at) \
             VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
             ON CONFLICT(key) DO UPDATE SET json_value = excluded.json_value, \
             updated_at = excluded.updated_at \
             RETURNING key, json_value, updated_at",
        )
        .bind(key)
        .bind(json)
        .fetch_one(&self.pool)
        .await
        .map_err(map_sqlx_error)?;
        setting_from_row(&row)
    }

    pub async fn list(&self, page: PageRequest) -> RepositoryResult<Page<AppSetting>> {
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings")
            .fetch_one(&mut *transaction)
            .await
            .map_err(map_sqlx_error)?;
        let rows = sqlx::query(
            "SELECT key, json_value, updated_at FROM app_settings \
             ORDER BY key COLLATE NOCASE LIMIT ? OFFSET ?",
        )
        .bind(i64::from(page.limit()))
        .bind(to_i64(page.offset(), "page offset")?)
        .fetch_all(&mut *transaction)
        .await
        .map_err(map_sqlx_error)?;
        let items = rows
            .iter()
            .map(setting_from_row)
            .collect::<RepositoryResult<Vec<_>>>()?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        let total = u64::try_from(total)
            .map_err(|_| RepositoryError::InvalidStoredValue("settings count"))?;
        Ok(Page::new(items, total, page))
    }

    pub async fn delete(&self, key: &str) -> RepositoryResult<bool> {
        validate_setting_key(key)?;
        let result = sqlx::query("DELETE FROM app_settings WHERE key = ?")
            .bind(key)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }
}

fn validate_setting_key(key: &str) -> RepositoryResult<()> {
    validate_required_text(key, "setting key", 128)?;
    if !key
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err(RepositoryError::InvalidInput(
            "setting key may contain only letters, numbers, dot, underscore, and hyphen",
        ));
    }
    validate_secret_key(key)
}

fn setting_from_row(row: &SqliteRow) -> RepositoryResult<AppSetting> {
    let key: String = row.try_get("key").map_err(map_sqlx_error)?;
    validate_secret_key(&key).map_err(|_| RepositoryError::InvalidStoredValue("setting key"))?;
    let json: String = row.try_get("json_value").map_err(map_sqlx_error)?;
    let value: serde_json::Value = serde_json::from_str(&json)
        .map_err(|_| RepositoryError::InvalidStoredValue("setting JSON"))?;
    validate_json_no_secret_keys(&value)
        .map_err(|_| RepositoryError::InvalidStoredValue("setting JSON secret field"))?;
    Ok(AppSetting {
        key,
        value,
        updated_at: UtcTimestamp::from_database(
            row.try_get("updated_at").map_err(map_sqlx_error)?,
        )?,
    })
}
