use serde::Serialize;
use sqlx::{Row, SqlitePool};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::db::repositories::SecretReference;

use super::{PAGE_SIZE, Range, ReportError, SyncSelection, client::Conversion, now_utc};

#[derive(PartialEq, Eq)]
pub(super) struct Grant {
    pub reference: SecretReference,
    affiliate_id: String,
}

#[derive(Serialize)]
pub struct Status {
    grant: &'static str,
    rows: Vec<ReportRow>,
    has_more: bool,
}

#[derive(Serialize)]
struct ReportRow {
    source: String,
    affiliate_id: String,
    conversion_id: String,
    purchase_at: String,
    net_commission: String,
    imported_at: String,
    range_from: String,
    range_to: String,
    validation_id: Option<String>,
}

pub(crate) async fn has_report_credential(db: &SqlitePool, id: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM shopee_report_grants WHERE profile_id = ?)")
        .bind(id)
        .fetch_one(db)
        .await
}

pub(crate) async fn has_report_credentials<'c>(
    executor: impl sqlx::Executor<'c, Database = sqlx::Sqlite>,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM shopee_report_grants)")
        .fetch_one(executor)
        .await
}

pub(super) async fn reserve(
    db: &SqlitePool,
    id: &str,
    reference: &SecretReference,
) -> Result<(), ReportError> {
    let result = sqlx::query(
        "INSERT INTO shopee_report_grants (profile_id,affiliate_id,credential_ref,granted_at,enabled)
         SELECT id,affiliate_id,?,?,0 FROM affiliate_profiles
         WHERE id=? AND marketplace='SHOPEE' AND enabled=1
           AND NOT EXISTS (SELECT 1 FROM shopee_report_rows r
                           WHERE r.profile_id=affiliate_profiles.id AND r.affiliate_id<>affiliate_profiles.affiliate_id)
         ON CONFLICT(profile_id) DO NOTHING",
    ).bind(reference.as_str()).bind(now_utc()).bind(id).execute(db).await?;
    if result.rows_affected() == 1 {
        return Ok(());
    }
    if has_report_credential(db, id).await? {
        return Err(ReportError::AlreadyGranted);
    }
    Err(ReportError::Permission)
}

pub(super) async fn enable(
    db: &SqlitePool,
    id: &str,
    reference: &SecretReference,
) -> Result<(), ReportError> {
    let result = sqlx::query(
        "UPDATE shopee_report_grants SET enabled=1
         WHERE profile_id=? AND credential_ref=? AND EXISTS (
            SELECT 1 FROM affiliate_profiles p WHERE p.id=profile_id AND p.enabled=1
              AND p.marketplace='SHOPEE' AND p.affiliate_id=shopee_report_grants.affiliate_id)",
    )
    .bind(id)
    .bind(reference.as_str())
    .execute(db)
    .await?;
    (result.rows_affected() == 1)
        .then_some(())
        .ok_or(ReportError::Permission)
}

pub(super) async fn disable(
    db: &SqlitePool,
    id: &str,
) -> Result<Option<SecretReference>, ReportError> {
    sqlx::query_scalar::<_, String>(
        "UPDATE shopee_report_grants SET enabled=0 WHERE profile_id=? RETURNING credential_ref",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .map(|value| SecretReference::parse(value).map_err(|_| ReportError::Credential))
    .transpose()
}

pub(super) async fn remove_grant(
    db: &SqlitePool,
    id: &str,
    reference: &SecretReference,
) -> Result<(), ReportError> {
    sqlx::query(
        "DELETE FROM shopee_report_grants WHERE profile_id=? AND credential_ref=? AND enabled=0",
    )
    .bind(id)
    .bind(reference.as_str())
    .execute(db)
    .await?;
    Ok(())
}

const ACTIVE_GRANT_SQL: &str = "SELECT g.affiliate_id,g.credential_ref FROM shopee_report_grants g
     JOIN affiliate_profiles p ON p.id=g.profile_id AND p.affiliate_id=g.affiliate_id
     WHERE g.profile_id=? AND g.enabled=1 AND p.enabled=1 AND p.marketplace='SHOPEE'";

pub(super) async fn active_grant(db: &SqlitePool, id: &str) -> Result<Grant, ReportError> {
    let row = sqlx::query(ACTIVE_GRANT_SQL)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ReportError::Permission)?;
    Ok(Grant {
        reference: SecretReference::parse(row.try_get::<String, _>("credential_ref")?)
            .map_err(|_| ReportError::Credential)?,
        affiliate_id: row.try_get("affiliate_id")?,
    })
}

pub(super) async fn persist(
    db: &SqlitePool,
    id: &str,
    grant: &Grant,
    selection: &SyncSelection,
    rows: &[Conversion],
) -> Result<u64, ReportError> {
    // BEGIN IMMEDIATE makes the authorization check and every upsert atomic with profile changes.
    let mut transaction = db.begin_with("BEGIN IMMEDIATE").await?;
    let current = sqlx::query(ACTIVE_GRANT_SQL)
        .bind(id)
        .fetch_optional(&mut *transaction)
        .await?
        .ok_or(ReportError::Permission)?;
    if current.try_get::<String, _>("credential_ref")? != grant.reference.as_str() {
        return Err(ReportError::Permission);
    }
    let imported_at = now_utc();
    let validation_id = selection.validation_id.map(|id| id.to_string());
    let mut changed = 0;
    for row in rows {
        changed += sqlx::query(
            "INSERT INTO shopee_report_rows (
                profile_id,affiliate_id,report_source,conversion_id,purchase_time,net_commission,imported_at,range_from,range_to,validation_id
             ) VALUES (?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(profile_id,report_source,conversion_id) DO UPDATE SET
                purchase_time=excluded.purchase_time,net_commission=excluded.net_commission,imported_at=excluded.imported_at,
                range_from=excluded.range_from,range_to=excluded.range_to,validation_id=excluded.validation_id
             WHERE purchase_time<>excluded.purchase_time OR net_commission<>excluded.net_commission OR validation_id IS NOT excluded.validation_id",
        ).bind(id).bind(&grant.affiliate_id).bind(selection.source.as_str()).bind(&row.id).bind(row.purchase_time)
          .bind(&row.net_commission).bind(&imported_at).bind(selection.range.from).bind(selection.range.to).bind(&validation_id)
          .execute(&mut *transaction).await?.rows_affected();
    }
    transaction.commit().await?;
    Ok(changed)
}

fn timestamp(seconds: i64) -> Result<String, ReportError> {
    OffsetDateTime::from_unix_timestamp(seconds)
        .ok()
        .and_then(|t| t.format(&Rfc3339).ok())
        .ok_or(ReportError::Storage)
}

pub(super) async fn status(
    db: &SqlitePool,
    id: &str,
    range: Range,
    page: u32,
) -> Result<Status, ReportError> {
    if page > 100_000 {
        return Err(ReportError::InvalidInput);
    }
    let mut transaction = db.begin().await?;
    let grant = sqlx::query_scalar::<_, String>(
        "SELECT CASE WHEN g.profile_id IS NULL THEN 'OFF'
                     WHEN g.enabled=1 AND p.enabled=1 AND g.affiliate_id=p.affiliate_id THEN 'ACTIVE'
                     ELSE 'REVOCATION_REQUIRED' END
         FROM affiliate_profiles p LEFT JOIN shopee_report_grants g ON g.profile_id=p.id
         WHERE p.id=? AND p.marketplace='SHOPEE'",
    ).bind(id).fetch_optional(&mut *transaction).await?.ok_or(ReportError::Permission)?;
    let rows = sqlx::query(
        "SELECT report_source,affiliate_id,conversion_id,purchase_time,net_commission,imported_at,range_from,range_to,validation_id
         FROM shopee_report_rows WHERE profile_id=? AND purchase_time>=? AND purchase_time<?
         ORDER BY purchase_time DESC,report_source,conversion_id LIMIT ? OFFSET ?",
    ).bind(id).bind(range.from).bind(range.to).bind(PAGE_SIZE+1).bind(i64::from(page)*i64::from(PAGE_SIZE))
      .fetch_all(&mut *transaction).await?;
    transaction.commit().await?;
    let has_more = rows.len() > PAGE_SIZE as usize;
    let rows = rows
        .into_iter()
        .take(PAGE_SIZE as usize)
        .map(|row| {
            Ok(ReportRow {
                source: row.try_get("report_source")?,
                affiliate_id: row.try_get("affiliate_id")?,
                conversion_id: row.try_get("conversion_id")?,
                purchase_at: timestamp(row.try_get("purchase_time")?)?,
                net_commission: super::client::decimal(row.try_get("net_commission")?)?,
                imported_at: row.try_get("imported_at")?,
                range_from: timestamp(row.try_get("range_from")?)?,
                range_to: timestamp(row.try_get("range_to")?)?,
                validation_id: row.try_get("validation_id")?,
            })
        })
        .collect::<Result<_, ReportError>>()?;
    let grant = match grant.as_str() {
        "ACTIVE" => "ACTIVE",
        "REVOCATION_REQUIRED" => "REVOCATION_REQUIRED",
        _ => "OFF",
    };
    Ok(Status {
        grant,
        rows,
        has_more,
    })
}
