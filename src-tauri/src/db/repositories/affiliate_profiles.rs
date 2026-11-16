use sqlx::{Row, SqlitePool, sqlite::SqliteRow};

use super::types::{
    Page, PageRequest, RepositoryError, RepositoryResult, UtcTimestamp, map_sqlx_error, to_i64,
    validate_optional_text, validate_record_id, validate_required_text,
};

const PROFILE_COLUMNS: &str = "id, name, marketplace, affiliate_id, default_sub_id, \
    converter_mode, enabled, is_default, created_at";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AffiliateProfile {
    pub id: String,
    pub name: String,
    pub marketplace: String,
    pub affiliate_id: String,
    pub default_sub_id: String,
    pub converter_mode: String,
    pub enabled: bool,
    pub is_default: bool,
    pub created_at: UtcTimestamp,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewAffiliateProfile {
    pub id: String,
    pub name: String,
    pub marketplace: String,
    pub affiliate_id: String,
    pub default_sub_id: String,
    pub converter_mode: String,
    pub enabled: bool,
    pub is_default: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateAffiliateProfile {
    pub name: String,
    pub marketplace: String,
    pub affiliate_id: String,
    pub default_sub_id: String,
    pub converter_mode: String,
    pub enabled: bool,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AffiliateProfileListFilter {
    pub marketplace: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Clone)]
pub struct AffiliateProfileRepository {
    pool: SqlitePool,
}

impl AffiliateProfileRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn create(&self, profile: NewAffiliateProfile) -> RepositoryResult<AffiliateProfile> {
        validate_new_profile(&profile)?;
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        if profile.is_default {
            sqlx::query("UPDATE affiliate_profiles SET is_default = 0 WHERE is_default = 1")
                .execute(&mut *transaction)
                .await
                .map_err(map_sqlx_error)?;
        }
        let sql = format!(
            "INSERT INTO affiliate_profiles \
             (id, name, marketplace, affiliate_id, default_sub_id, converter_mode, enabled, \
              is_default, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
             RETURNING {PROFILE_COLUMNS}"
        );
        let row = match sqlx::query(&sql)
            .bind(&profile.id)
            .bind(&profile.name)
            .bind(&profile.marketplace)
            .bind(&profile.affiliate_id)
            .bind(&profile.default_sub_id)
            .bind(&profile.converter_mode)
            .bind(i64::from(profile.enabled))
            .bind(i64::from(profile.is_default))
            .fetch_one(&mut *transaction)
            .await
        {
            Ok(row) => row,
            Err(error) => {
                let _ = transaction.rollback().await;
                return Err(map_sqlx_error(error));
            }
        };
        let profile = profile_from_row(&row)?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        Ok(profile)
    }

    pub async fn get(&self, id: &str) -> RepositoryResult<Option<AffiliateProfile>> {
        validate_record_id(id)?;
        let sql = format!("SELECT {PROFILE_COLUMNS} FROM affiliate_profiles WHERE id = ?");
        let row = sqlx::query(&sql)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        row.map(|row| profile_from_row(&row)).transpose()
    }

    pub async fn list(
        &self,
        filter: AffiliateProfileListFilter,
        page: PageRequest,
    ) -> RepositoryResult<Page<AffiliateProfile>> {
        validate_optional_text(filter.marketplace.as_deref(), "marketplace", 64)?;
        let marketplace = filter.marketplace.as_deref();
        let enabled = filter.enabled.map(i64::from);
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM affiliate_profiles \
             WHERE (? IS NULL OR marketplace = ?) AND (? IS NULL OR enabled = ?)",
        )
        .bind(marketplace)
        .bind(marketplace)
        .bind(enabled)
        .bind(enabled)
        .fetch_one(&mut *transaction)
        .await
        .map_err(map_sqlx_error)?;
        let sql = format!(
            "SELECT {PROFILE_COLUMNS} FROM affiliate_profiles \
             WHERE (? IS NULL OR marketplace = ?) AND (? IS NULL OR enabled = ?) \
             ORDER BY is_default DESC, created_at DESC, id LIMIT ? OFFSET ?"
        );
        let rows = sqlx::query(&sql)
            .bind(marketplace)
            .bind(marketplace)
            .bind(enabled)
            .bind(enabled)
            .bind(i64::from(page.limit()))
            .bind(to_i64(page.offset(), "page offset")?)
            .fetch_all(&mut *transaction)
            .await
            .map_err(map_sqlx_error)?;
        let items = rows
            .iter()
            .map(profile_from_row)
            .collect::<RepositoryResult<Vec<_>>>()?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        let total = u64::try_from(total)
            .map_err(|_| RepositoryError::InvalidStoredValue("affiliate profile count"))?;
        Ok(Page::new(items, total, page))
    }

    pub async fn update(
        &self,
        id: &str,
        update: UpdateAffiliateProfile,
    ) -> RepositoryResult<Option<AffiliateProfile>> {
        validate_record_id(id)?;
        validate_profile_fields(
            &update.name,
            &update.marketplace,
            &update.affiliate_id,
            &update.default_sub_id,
            &update.converter_mode,
        )?;
        let mut transaction = self.pool.begin().await.map_err(map_sqlx_error)?;
        if update.is_default {
            sqlx::query(
                "UPDATE affiliate_profiles SET is_default = 0 WHERE is_default = 1 AND id <> ?",
            )
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(map_sqlx_error)?;
        }
        let sql = format!(
            "UPDATE affiliate_profiles SET name = ?, marketplace = ?, affiliate_id = ?, \
             default_sub_id = ?, converter_mode = ?, enabled = ?, is_default = ? \
             WHERE id = ? RETURNING {PROFILE_COLUMNS}"
        );
        let row = match sqlx::query(&sql)
            .bind(&update.name)
            .bind(&update.marketplace)
            .bind(&update.affiliate_id)
            .bind(&update.default_sub_id)
            .bind(&update.converter_mode)
            .bind(i64::from(update.enabled))
            .bind(i64::from(update.is_default))
            .bind(id)
            .fetch_optional(&mut *transaction)
            .await
        {
            Ok(row) => row,
            Err(error) => {
                let _ = transaction.rollback().await;
                return Err(map_sqlx_error(error));
            }
        };
        let Some(row) = row else {
            transaction.rollback().await.map_err(map_sqlx_error)?;
            return Ok(None);
        };
        let profile = profile_from_row(&row)?;
        transaction.commit().await.map_err(map_sqlx_error)?;
        Ok(Some(profile))
    }

    pub async fn delete(&self, id: &str) -> RepositoryResult<bool> {
        validate_record_id(id)?;
        let result = sqlx::query("DELETE FROM affiliate_profiles WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        Ok(result.rows_affected() == 1)
    }
}

fn validate_new_profile(profile: &NewAffiliateProfile) -> RepositoryResult<()> {
    validate_record_id(&profile.id)?;
    validate_profile_fields(
        &profile.name,
        &profile.marketplace,
        &profile.affiliate_id,
        &profile.default_sub_id,
        &profile.converter_mode,
    )
}

fn validate_profile_fields(
    name: &str,
    marketplace: &str,
    affiliate_id: &str,
    default_sub_id: &str,
    converter_mode: &str,
) -> RepositoryResult<()> {
    validate_required_text(name, "profile name", 200)?;
    validate_required_text(marketplace, "marketplace", 64)?;
    validate_required_text(affiliate_id, "affiliate ID", 256)?;
    validate_required_text(default_sub_id, "default sub ID", 256)?;
    validate_required_text(converter_mode, "converter mode", 64)
}

fn profile_from_row(row: &SqliteRow) -> RepositoryResult<AffiliateProfile> {
    Ok(AffiliateProfile {
        id: row.try_get("id").map_err(map_sqlx_error)?,
        name: row.try_get("name").map_err(map_sqlx_error)?,
        marketplace: row.try_get("marketplace").map_err(map_sqlx_error)?,
        affiliate_id: row.try_get("affiliate_id").map_err(map_sqlx_error)?,
        default_sub_id: row.try_get("default_sub_id").map_err(map_sqlx_error)?,
        converter_mode: row.try_get("converter_mode").map_err(map_sqlx_error)?,
        enabled: row.try_get::<i64, _>("enabled").map_err(map_sqlx_error)? != 0,
        is_default: row
            .try_get::<i64, _>("is_default")
            .map_err(map_sqlx_error)?
            != 0,
        created_at: UtcTimestamp::from_database(
            row.try_get("created_at").map_err(map_sqlx_error)?,
        )?,
    })
}
