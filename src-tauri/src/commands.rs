//! Typed, allowlisted UI-to-core command boundary (IPC B1).
//!
//! Commands return DTOs or structured `AppError` rejections. Database access stays inside this
//! module/repositories; request values are bounded before they reach SQL. Provider connectors
//! remain fail-closed until concrete adapter implementations are available.

use std::{
    fs::{self, OpenOptions},
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

pub mod automation;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use tauri::{AppHandle, Manager, State};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

use crate::{
    accounts::ACCOUNT_OPERATIONS,
    channels::{ConnectionSnapshot, ConnectionState},
    db::audit::{AuditError, AuditQuery, AuditStore, HistoryFilters, HistoryQuery},
    db::repositories::{
        Account, AccountListFilter, AccountRepository, AccountStatus, AffiliateProfile,
        AffiliateProfileListFilter, AffiliateProfileRepository, ChannelType, DiscoveredGroup,
        GroupListFilter, GroupRepository, GroupRole, NewAccount, NewAffiliateProfile, PageRequest,
        RepositoryError,
        UpdateAffiliateProfile, UpdateGroupPermission, UtcTimestamp,
    },
    queue::{self, ManualResolution, QueueError},
    security::SecretService,
    sidecar::{SidecarHandle, SidecarState, ZaloSourceRevision},
};

const MAX_TEXT: usize = 4_000;
const MAX_HISTORY_CSV_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
    pub details: Option<Value>,
    pub retryable: bool,
    pub timestamp: String,
}

impl AppError {
    fn new(code: &'static str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
            retryable,
            timestamp: OffsetDateTime::now_utc()
                .format(&Rfc3339)
                .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned()),
        }
    }

    fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_FAILED", message, false)
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new("CONNECTOR_UNAVAILABLE", message, true)
    }
}

type IpcResult<T> = Result<T, AppError>;

fn repo_error(error: RepositoryError) -> AppError {
    match error {
        RepositoryError::InvalidInput(_) | RepositoryError::InvalidStoredValue(_) => {
            AppError::validation("Dữ liệu không hợp lệ. Vui lòng kiểm tra lại.")
        }
        RepositoryError::NotFound => AppError::validation("Không tìm thấy dữ liệu yêu cầu."),
        RepositoryError::Conflict => AppError::validation("Dữ liệu bị trùng với bản ghi hiện có."),
        RepositoryError::ForeignKeyViolation => {
            AppError::validation("Tài khoản hoặc nhóm liên kết không còn hợp lệ.")
        }
        RepositoryError::ConstraintViolation => {
            AppError::validation("Dữ liệu không đáp ứng điều kiện lưu trữ.")
        }
        RepositoryError::Database(_) => AppError::new(
            "INTERNAL_ERROR",
            "Không thể hoàn tất thao tác dữ liệu.",
            false,
        ),
    }
}

fn queue_error(error: QueueError) -> AppError {
    match error {
        QueueError::Database(_) | QueueError::InvalidStoredState => AppError::new(
            "INTERNAL_ERROR",
            "Không thể cập nhật trạng thái công việc.",
            false,
        ),
        QueueError::Conflict => {
            AppError::validation("ID công việc đã tồn tại hoặc dữ liệu liên kết không hợp lệ.")
        }
        QueueError::ConnectorPauseUnconfirmed => {
            AppError::unavailable("Không thể xác nhận dừng kết nối Zalo thử.")
        }
        QueueError::InvalidInput => AppError::validation("Dữ liệu công việc không hợp lệ."),
        QueueError::UnauthorizedDestination => {
            AppError::validation("Nhóm đích thiếu quyền gửi tại thời điểm đã hẹn.")
        }
        QueueError::NotFound => AppError::validation("Không tìm thấy công việc."),
        QueueError::InvalidTransition { .. } | QueueError::StaleLease => {
            AppError::validation("Công việc đã đổi trạng thái hoặc không còn lease hợp lệ.")
        }
    }
}

fn validate_id(id: &str) -> IpcResult<()> {
    if id.is_empty()
        || id.len() > 128
        || id.trim() != id
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.:".contains(&b))
    {
        return Err(AppError::validation("Mã định danh không hợp lệ."));
    }
    Ok(())
}

fn validate_text(value: &str, max: usize, field: &str) -> IpcResult<()> {
    if value.trim() != value || value.chars().count() > max {
        return Err(AppError::validation(format!(
            "Trường {field} vượt giới hạn cho phép."
        )));
    }
    Ok(())
}

fn page(limit: Option<u32>, offset: Option<u64>) -> IpcResult<PageRequest> {
    PageRequest::new(limit, offset).map_err(repo_error)
}

fn account_json(row: crate::db::repositories::Account) -> Value {
    json!({"id": row.id, "channel": row.channel.as_db_value(), "display_name": crate::security::redact_log_message(&row.display_name),
        "status": row.status.as_db_value(), "is_test_account": row.is_test_account,
        "last_heartbeat": row.last_heartbeat.map(|v| v.as_str().to_owned()),
        "last_error": row.last_error.map(|value| crate::security::redact_log_message(&value)),
        "created_at": row.created_at.as_str()})
}

fn group_json(row: crate::db::repositories::GroupPermission) -> Value {
    json!({"id": row.id, "channel": row.channel.as_db_value(), "account_id": row.account_id,
        "group_id": row.group_id, "group_name": crate::security::redact_log_message(&row.group_name), "role": row.role.as_db_value(),
        "enabled": row.enabled, "authorized_at": row.authorized_at.map(|v| v.as_str().to_owned()),
        "expires_at": row.expires_at.map(|v| v.as_str().to_owned()),
        "source_access_reason": row.source_access_reason,
        "notes": row.notes.map(|value| crate::security::redact_log_message(&value))})
}

fn affiliate_profile_json(profile: AffiliateProfile) -> Value {
    json!({
        "id": profile.id,
        "name": profile.name,
        "marketplace": profile.marketplace,
        "affiliate_id": profile.affiliate_id,
        "default_sub_id": profile.default_sub_id,
        "converter_mode": profile.converter_mode,
        "enabled": profile.enabled,
        "is_default": profile.is_default,
        "created_at": profile.created_at.as_str(),
    })
}

#[derive(Clone, Debug)]
struct ConversionSnapshot {
    id: String,
    canonical_url: String,
    shop_id: String,
    item_id: String,
    status: String,
    affiliate_url: Option<String>,
    sub_id: Option<String>,
    has_pending_review_job: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ValidatedAffiliateLink {
    affiliate_url: String,
    sub_id: String,
}

async fn conversion_snapshot(db: &SqlitePool, id: &str) -> IpcResult<ConversionSnapshot> {
    let row = sqlx::query(
        "SELECT d.id,d.canonical_url,d.shop_id,d.item_id,d.status,d.affiliate_url,d.sub_id, \
         EXISTS(SELECT 1 FROM jobs j WHERE j.deal_id=d.id AND j.status='PENDING_REVIEW') \
         AS has_pending_review_job FROM deals d WHERE d.id=?",
    )
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal để chuyển đổi.", false))?
    .ok_or_else(|| AppError::validation("Không tìm thấy deal."))?;
    Ok(ConversionSnapshot {
        id: row
            .try_get("id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        canonical_url: row
            .try_get("canonical_url")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        shop_id: row
            .try_get("shop_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        item_id: row
            .try_get("item_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        affiliate_url: row
            .try_get("affiliate_url")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        sub_id: row
            .try_get("sub_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        has_pending_review_job: row
            .try_get::<i64, _>("has_pending_review_job")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?
            != 0,
    })
}

fn validate_conversion_source(snapshot: &ConversionSnapshot) -> IpcResult<()> {
    let numeric_id = |value: &str| {
        !value.is_empty() && value.len() <= 32 && value.bytes().all(|byte| byte.is_ascii_digit())
    };
    if !numeric_id(&snapshot.shop_id) || !numeric_id(&snapshot.item_id) {
        return Err(AppError::validation(
            "Deal không chứa mã sản phẩm Shopee hợp lệ.",
        ));
    }
    let expected = format!(
        "https://shopee.vn/product-i.{}.{}",
        snapshot.shop_id, snapshot.item_id
    );
    if snapshot.canonical_url != expected {
        return Err(AppError::validation(
            "URL chuẩn của deal không khớp mã sản phẩm đã lưu.",
        ));
    }
    if snapshot.status != "NEEDS_REVIEW" || !snapshot.has_pending_review_job {
        return Err(AppError::validation(
            "Chỉ deal đang chờ duyệt mới được chuyển đổi.",
        ));
    }
    Ok(())
}

fn form_url_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'*' | b'-' | b'.' | b'_') {
            encoded.push(char::from(byte));
        } else if byte == b' ' {
            encoded.push('+');
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn validate_generated_conversion(
    result: &Value,
    snapshot: &ConversionSnapshot,
    profile: &AffiliateProfile,
) -> IpcResult<ValidatedAffiliateLink> {
    let generated = result
        .get("data")
        .filter(|_| result.get("ok").and_then(Value::as_bool) == Some(true))
        .filter(|data| data.get("mode").and_then(Value::as_str) == Some("DRAFT_AN_REDIR"))
        .filter(|data| data.get("status").and_then(Value::as_str) == Some("READY"))
        .and_then(|data| data.get("generated"))
        .ok_or_else(|| AppError::validation("Bộ chuyển đổi không trả về kết quả draft hợp lệ."))?;
    if generated.get("originalUrl").and_then(Value::as_str) != Some(snapshot.canonical_url.as_str())
        || generated.get("canonicalUrl").and_then(Value::as_str)
            != Some(snapshot.canonical_url.as_str())
        || generated.get("attribution").and_then(Value::as_str) != Some("UNVERIFIED")
        || generated.get("variantWarning").is_some()
    {
        return Err(AppError::validation(
            "Kết quả chuyển đổi không khớp URL chuẩn của deal.",
        ));
    }
    let affiliate_url = generated
        .get("affiliateUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::validation("URL affiliate được tạo không hợp lệ."))?;
    let expected = format!(
        "https://s.shopee.vn/an_redir?origin_link={}&affiliate_id={}&sub_id={}",
        form_url_encode(&snapshot.canonical_url),
        profile.affiliate_id,
        profile.default_sub_id,
    );
    if affiliate_url != expected {
        return Err(AppError::validation(
            "URL affiliate không khớp endpoint hoặc nguồn đã cho phép.",
        ));
    }
    let generated_sub_id = affiliate_url
        .rsplit_once("&sub_id=")
        .map(|(_, value)| value)
        .ok_or_else(|| AppError::validation("Sub ID không có trong URL affiliate đã xác minh."))?;
    if generated_sub_id != profile.default_sub_id
        || !(1..=64).contains(&generated_sub_id.len())
        || !generated_sub_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(AppError::validation(
            "Sub ID trong URL affiliate không hợp lệ.",
        ));
    }
    Ok(ValidatedAffiliateLink {
        affiliate_url: affiliate_url.to_owned(),
        sub_id: generated_sub_id.to_owned(),
    })
}

async fn persist_generated_conversion(
    db: &SqlitePool,
    snapshot: &ConversionSnapshot,
    profile: &AffiliateProfile,
    generated: &ValidatedAffiliateLink,
) -> IpcResult<Value> {
    let mut transaction = db
        .begin()
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể lưu kết quả chuyển đổi.", false))?;
    let current = sqlx::query("SELECT * FROM deals WHERE id=?")
        .bind(&snapshot.id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể xác nhận deal.", false))?
        .ok_or_else(|| AppError::validation("Deal đã bị xóa trước khi lưu kết quả."))?;
    let current_affiliate: Option<String> = current
        .try_get("affiliate_url")
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?;
    let current_sub_id: Option<String> = current
        .try_get("sub_id")
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?;
    if current_affiliate.is_some() || current_sub_id.is_some() {
        if current_affiliate.as_deref() == Some(generated.affiliate_url.as_str())
            && current_sub_id.as_deref() == Some(generated.sub_id.as_str())
        {
            let deal = deal_json(&current)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false))?;
            transaction
                .commit()
                .await
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể xác인 deal.", false))?;
            return Ok(deal);
        }
        return Err(AppError::validation(
            "Deal đã có attribution khác; không thể ghi đè.",
        ));
    }

    let current_snapshot =
        conversion_snapshot_in_transaction(&mut transaction, &snapshot.id).await?;
    if current_snapshot.canonical_url != snapshot.canonical_url
        || current_snapshot.shop_id != snapshot.shop_id
        || current_snapshot.item_id != snapshot.item_id
    {
        return Err(AppError::validation(
            "Deal đã thay đổi trong lúc chuyển đổi.",
        ));
    }
    validate_conversion_source(&current_snapshot)?;
    let current_profile: Option<(String, String, String, String, i64)> = sqlx::query_as(
        "SELECT marketplace,affiliate_id,default_sub_id,converter_mode,enabled \
         FROM affiliate_profiles WHERE id=?",
    )
    .bind(&profile.id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể xác nhận hồ sơ affiliate.",
            false,
        )
    })?;
    if current_profile
        != Some((
            profile.marketplace.clone(),
            profile.affiliate_id.clone(),
            profile.default_sub_id.clone(),
            profile.converter_mode.clone(),
            1,
        ))
    {
        return Err(AppError::validation(
            "Hồ sơ affiliate đã đổi hoặc bị tắt trong lúc chuyển đổi.",
        ));
    }

    let updated = sqlx::query(
        "UPDATE deals SET affiliate_url=?,sub_id=?,attribution='UNVERIFIED',updated_at=? \
         WHERE id=? AND status='NEEDS_REVIEW' AND canonical_url=? AND shop_id=? AND item_id=? \
         AND affiliate_url IS NULL AND sub_id IS NULL \
         AND EXISTS(SELECT 1 FROM jobs j WHERE j.deal_id=deals.id AND j.status='PENDING_REVIEW') \
         AND EXISTS(SELECT 1 FROM affiliate_profiles p WHERE p.id=? AND p.marketplace='SHOPEE' \
           AND p.affiliate_id=? AND p.default_sub_id=? AND p.converter_mode='DRAFT_AN_REDIR' AND p.enabled=1)",
    )
    .bind(&generated.affiliate_url)
    .bind(&generated.sub_id)
    .bind(now_utc())
    .bind(&snapshot.id)
    .bind(&snapshot.canonical_url)
    .bind(&snapshot.shop_id)
    .bind(&snapshot.item_id)
    .bind(&profile.id)
    .bind(&profile.affiliate_id)
    .bind(&profile.default_sub_id)
    .execute(&mut *transaction)
    .await
    .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể lưu kết quả chuyển đổi.", false))?;
    if updated.rows_affected() != 1 {
        return Err(AppError::validation(
            "Deal hoặc hồ sơ affiliate đã đổi trước khi lưu.",
        ));
    }
    let row = sqlx::query("SELECT * FROM deals WHERE id=?")
        .bind(&snapshot.id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|_| {
            AppError::new(
                "INTERNAL_ERROR",
                "Không thể đọc deal sau chuyển đổi.",
                false,
            )
        })?;
    let deal = deal_json(&row).map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể đọc deal sau chuyển đổi.",
            false,
        )
    })?;
    transaction
        .commit()
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể lưu kết quả chuyển đổi.", false))?;
    Ok(deal)
}

async fn conversion_snapshot_in_transaction(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: &str,
) -> IpcResult<ConversionSnapshot> {
    let row = sqlx::query(
        "SELECT d.id,d.canonical_url,d.shop_id,d.item_id,d.status,d.affiliate_url,d.sub_id, \
         EXISTS(SELECT 1 FROM jobs j WHERE j.deal_id=d.id AND j.status='PENDING_REVIEW') \
         AS has_pending_review_job FROM deals d WHERE d.id=?",
    )
    .bind(id)
    .fetch_one(&mut **transaction)
    .await
    .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể xác nhận deal.", false))?;
    Ok(ConversionSnapshot {
        id: row
            .try_get("id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        canonical_url: row
            .try_get("canonical_url")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        shop_id: row
            .try_get("shop_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        item_id: row
            .try_get("item_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        affiliate_url: row
            .try_get("affiliate_url")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        sub_id: row
            .try_get("sub_id")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?,
        has_pending_review_job: row
            .try_get::<i64, _>("has_pending_review_job")
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Dữ liệu deal không hợp lệ.", false))?
            != 0,
    })
}

async fn convert_deal_inner<F, Fut>(
    db: &SqlitePool,
    deal_id: &str,
    profile_id: &str,
    converter: F,
) -> IpcResult<Value>
where
    F: FnOnce(Value) -> Fut,
    Fut: Future<Output = IpcResult<Value>>,
{
    let snapshot = conversion_snapshot(db, deal_id).await?;
    if snapshot.affiliate_url.is_some() || snapshot.sub_id.is_some() {
        if snapshot.affiliate_url.is_some() && snapshot.sub_id.is_some() {
            let row = sqlx::query("SELECT * FROM deals WHERE id=?")
                .bind(deal_id)
                .fetch_one(db)
                .await
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false))?;
            return deal_json(&row)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false));
        }
        return Err(AppError::validation("Deal có attribution chưa hoàn chỉnh."));
    }
    validate_conversion_source(&snapshot)?;
    validate_id(profile_id)?;
    let profile = AffiliateProfileRepository::new(db.clone())
        .get(profile_id)
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy hồ sơ affiliate."))?;
    validate_draft_profile(&profile)?;
    let payload = json!({
        "mode": "DRAFT_AN_REDIR",
        "originalUrl": snapshot.canonical_url,
        "affiliateId": profile.affiliate_id,
        "subId": profile.default_sub_id,
    });
    let result = converter(payload).await?;
    let generated = validate_generated_conversion(&result, &snapshot, &profile)?;
    persist_generated_conversion(db, &snapshot, &profile, &generated).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConvertDealRequest {
    id: String,
    profile_id: String,
}

#[tauri::command]
pub async fn convert_deal(
    request: ConvertDealRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    validate_id(&request.profile_id)?;
    let handle = sidecar.0.clone();
    convert_deal_inner(
        &db,
        &request.id,
        &request.profile_id,
        move |payload| async move {
            let response = tauri::async_runtime::spawn_blocking(move || {
                handle.request(
                    "CONVERT_AFFILIATE",
                    None,
                    None,
                    payload,
                    Some(Duration::from_secs(5)),
                )
            })
            .await
            .map_err(|_| AppError::unavailable("Bộ chuyển đổi cục bộ không phản hồi."))?
            .map_err(|_| AppError::unavailable("Không thể gọi bộ chuyển đổi cục bộ."))?;
            if !response.ok {
                return Err(AppError::validation(
                    "Bộ chuyển đổi cục bộ từ chối dữ liệu deal.",
                ));
            }
            response
                .result
                .ok_or_else(|| AppError::validation("Bộ chuyển đổi cục bộ không trả về kết quả."))
        },
    )
    .await
}

fn validate_affiliate_profile_fields(
    name: &str,
    marketplace: &str,
    affiliate_id: &str,
    default_sub_id: &str,
    converter_mode: &str,
) -> IpcResult<()> {
    if name.trim().is_empty() {
        return Err(AppError::validation(
            "Tên hồ sơ affiliate không được để trống.",
        ));
    }
    validate_text(name, 200, "name")?;
    if marketplace != "SHOPEE" {
        return Err(AppError::validation("Sàn affiliate chưa được hỗ trợ."));
    }
    validate_enum(
        converter_mode,
        &["DRAFT_AN_REDIR", "OFFICIAL_API", "DISABLED"],
        "converter_mode",
    )?;
    if !(1..=20).contains(&affiliate_id.len())
        || !affiliate_id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(AppError::validation(
            "Affiliate ID phải gồm 1 đến 20 chữ số.",
        ));
    }
    if !(1..=64).contains(&default_sub_id.len())
        || !default_sub_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(AppError::validation(
            "Sub ID chỉ được gồm chữ, số, gạch dưới hoặc gạch ngang.",
        ));
    }
    Ok(())
}

fn validate_draft_profile(profile: &AffiliateProfile) -> IpcResult<()> {
    if !profile.enabled {
        return Err(AppError::validation("Hồ sơ affiliate đang tắt."));
    }
    if profile.converter_mode != "DRAFT_AN_REDIR" {
        return Err(AppError::validation(
            "Chỉ hồ sơ chuyển đổi draft mới được sử dụng.",
        ));
    }
    validate_affiliate_profile_fields(
        &profile.name,
        &profile.marketplace,
        &profile.affiliate_id,
        &profile.default_sub_id,
        &profile.converter_mode,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListAffiliateProfilesRequest {
    limit: Option<u32>,
    offset: Option<u64>,
    marketplace: Option<String>,
    enabled: Option<bool>,
}

#[tauri::command]
pub async fn list_affiliate_profiles(
    request: ListAffiliateProfilesRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    if request
        .marketplace
        .as_deref()
        .is_some_and(|value| value != "SHOPEE")
    {
        return Err(AppError::validation("Sàn affiliate chưa được hỗ trợ."));
    }
    let page_request = page(request.limit, request.offset)?;
    let result = AffiliateProfileRepository::new(db.inner().clone())
        .list(
            AffiliateProfileListFilter {
                marketplace: request.marketplace,
                enabled: request.enabled,
            },
            page_request,
        )
        .await
        .map_err(repo_error)?;
    Ok(json!({
        "items": result.items.into_iter().map(affiliate_profile_json).collect::<Vec<_>>(),
        "total": result.total,
        "limit": result.limit,
        "offset": result.offset,
        "has_more": result.has_more,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateAffiliateProfileRequest {
    id: Option<String>,
    name: String,
    marketplace: String,
    affiliate_id: String,
    default_sub_id: String,
    converter_mode: String,
    enabled: bool,
    is_default: bool,
}

#[tauri::command]
pub async fn create_affiliate_profile(
    request: CreateAffiliateProfileRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    if let Some(id) = request.id.as_deref() {
        validate_id(id)?;
    }
    validate_affiliate_profile_fields(
        &request.name,
        &request.marketplace,
        &request.affiliate_id,
        &request.default_sub_id,
        &request.converter_mode,
    )?;
    let profile = AffiliateProfileRepository::new(db.inner().clone())
        .create(NewAffiliateProfile {
            id: request.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            name: request.name,
            marketplace: request.marketplace,
            affiliate_id: request.affiliate_id,
            default_sub_id: request.default_sub_id,
            converter_mode: request.converter_mode,
            enabled: request.enabled,
            is_default: request.is_default,
        })
        .await
        .map_err(repo_error)?;
    Ok(affiliate_profile_json(profile))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateAffiliateProfileRequest {
    id: String,
    name: String,
    marketplace: String,
    affiliate_id: String,
    default_sub_id: String,
    converter_mode: String,
    enabled: bool,
    is_default: bool,
}

#[tauri::command]
pub async fn update_affiliate_profile(
    request: UpdateAffiliateProfileRequest,
    db: State<'_, SqlitePool>,
    reports: State<'_, crate::reports::ReportOperations>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    validate_affiliate_profile_fields(
        &request.name,
        &request.marketplace,
        &request.affiliate_id,
        &request.default_sub_id,
        &request.converter_mode,
    )?;
    let _report_profile = reports.lock_profile_changes().await;
    let profile = AffiliateProfileRepository::new(db.inner().clone())
        .update(
            &request.id,
            UpdateAffiliateProfile {
                name: request.name,
                marketplace: request.marketplace,
                affiliate_id: request.affiliate_id,
                default_sub_id: request.default_sub_id,
                converter_mode: request.converter_mode,
                enabled: request.enabled,
                is_default: request.is_default,
            },
        )
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy hồ sơ affiliate."))?;
    Ok(affiliate_profile_json(profile))
}

#[tauri::command]
pub async fn delete_affiliate_profile(
    request: IdRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let removed = delete_affiliate_profile_without_report_credential(&db, &request.id).await?;
    if !removed {
        return Err(AppError::validation("Không tìm thấy hồ sơ affiliate."));
    }
    Ok(json!({"success": true}))
}

async fn delete_affiliate_profile_without_report_credential(
    db: &SqlitePool,
    id: &str,
) -> IpcResult<bool> {
    let result = AffiliateProfileRepository::new(db.clone()).delete(id).await;
    if result.is_err() {
        // SQLite RESTRICT is atomic with the delete, even if a grant is being reserved.
        let has_credential = crate::reports::has_report_credential(db, id)
            .await
            .map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không kiểm tra được quyền báo cáo Shopee.",
                    true,
                )
            })?;
        if has_credential {
            return Err(AppError::new(
                "SHOPEE_REPORT_GRANT_EXISTS",
                "Hãy thu hồi quyền đọc báo cáo Shopee thành công trước khi xóa hồ sơ.",
                false,
            ));
        }
    }
    result.map_err(repo_error)
}

fn validate_enum(value: &str, options: &[&str], field: &str) -> IpcResult<()> {
    if options.contains(&value) {
        Ok(())
    } else {
        Err(AppError::validation(format!(
            "Giá trị {field} không được hỗ trợ."
        )))
    }
}

fn require_explicit_publish_allow(allow_publish: bool) -> IpcResult<()> {
    if allow_publish {
        Ok(())
    } else {
        Err(AppError::validation(
            "Cần xác nhận rõ ràng trước khi đưa công việc vào hàng chờ gửi.",
        ))
    }
}

fn row_value(row: &sqlx::sqlite::SqliteRow, name: &str) -> Result<String, sqlx::Error> {
    row.try_get(name)
}

fn deal_json(row: &sqlx::sqlite::SqliteRow) -> Result<Value, sqlx::Error> {
    Ok(json!({
        "id": row_value(row, "id")?, "source_message_id": row.try_get::<Option<String>, _>("source_message_id")?,
        "raw_url": crate::security::redact_log_message(&row_value(row, "raw_url")?),
        "canonical_url": crate::security::redact_log_message(&row_value(row, "canonical_url")?),
        "affiliate_url": row.try_get::<Option<String>, _>("affiliate_url")?.map(|v| crate::security::redact_log_message(&v)),
        "sub_id": row.try_get::<Option<String>, _>("sub_id")?,
        "shop_id": row_value(row, "shop_id")?, "item_id": row_value(row, "item_id")?,
        "display_model_id": row.try_get::<Option<String>, _>("display_model_id")?,
        "title": row.try_get::<Option<String>, _>("title")?.map(|v| crate::security::redact_log_message(&v)),
        "price_amount": row.try_get::<Option<f64>, _>("price_amount")?,
        "price_currency": row.try_get::<Option<String>, _>("price_currency")?,
        "original_caption": row.try_get::<Option<String>, _>("original_caption")?.map(|v| crate::security::redact_log_message(&v)),
        "edited_caption": row.try_get::<Option<String>, _>("edited_caption")?.map(|v| crate::security::redact_log_message(&v)),
        "variant_warning": row.try_get::<Option<String>, _>("variant_warning")?.map(|v| crate::security::redact_log_message(&v)),
        "attribution": row_value(row, "attribution")?, "status": row_value(row, "status")?,
        "created_at": row_value(row, "created_at")?, "updated_at": row_value(row, "updated_at")?
    }))
}

fn job_json(row: &sqlx::sqlite::SqliteRow) -> Result<Value, sqlx::Error> {
    // last_error is deliberately omitted: legacy error text may contain unredacted user data.
    Ok(json!({
        "id": row_value(row, "id")?, "deal_id": row_value(row, "deal_id")?,
        "route_id": row_value(row, "route_id")?, "destination_channel": row_value(row, "destination_channel")?,
        "destination_account_id": row_value(row, "destination_account_id")?,
        "destination_group_id": row_value(row, "destination_group_id")?,
        "status": row_value(row, "status")?, "payload_text": crate::security::redact_log_message(&row_value(row, "payload_text")?),
        "scheduled_at": row.try_get::<Option<String>, _>("scheduled_at")?,
        "schedule_timezone": row.try_get::<Option<String>, _>("schedule_timezone")?,
        "lease_until": row.try_get::<Option<String>, _>("lease_until")?,
        "attempts": row.try_get::<i64, _>("attempts")?, "last_error": Option::<Value>::None,
        "sent_at": row.try_get::<Option<String>, _>("sent_at")?,
        "external_sent_message_id": row.try_get::<Option<String>, _>("external_sent_message_id")?.map(|v| crate::security::redact_log_message(&v)),
        "created_at": row_value(row, "created_at")?, "updated_at": row_value(row, "updated_at")?
    }))
}

#[tauri::command]
pub async fn get_app_status(db: State<'_, SqlitePool>) -> IpcResult<Value> {
    let is_paused: bool = sqlx::query_scalar::<_, Option<String>>(
        "SELECT json_value FROM app_settings WHERE key = 'is_paused'",
    )
    .fetch_optional(&*db)
    .await
    .map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể đọc trạng thái ứng dụng.",
            false,
        )
    })?
    .flatten()
    .and_then(|raw| serde_json::from_str::<bool>(&raw).ok())
    .unwrap_or(false);
    let active: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts WHERE status = 'ONLINE'")
        .fetch_one(&*db)
        .await
        .map_err(|_| {
            AppError::new(
                "INTERNAL_ERROR",
                "Không thể đọc trạng thái ứng dụng.",
                false,
            )
        })?;
    let queued: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM jobs WHERE status IN ('APPROVED','QUEUED')")
            .fetch_one(&*db)
            .await
            .map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không thể đọc trạng thái ứng dụng.",
                    false,
                )
            })?;
    let unreviewed: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM deals WHERE status = 'NEEDS_REVIEW'")
            .fetch_one(&*db)
            .await
            .map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không thể đọc trạng thái ứng dụng.",
                    false,
                )
            })?;
    let last: Option<String> = sqlx::query_scalar("SELECT MAX(created_at) FROM activity_events")
        .fetch_one(&*db)
        .await
        .map_err(|_| {
            AppError::new(
                "INTERNAL_ERROR",
                "Không thể đọc trạng thái ứng dụng.",
                false,
            )
        })?;
    let last_activity_at = last.unwrap_or_else(now_utc);
    Ok(
        json!({"schema_version": 1, "is_paused": is_paused, "operating_mode": "MANUAL_REVIEW",
        "active_accounts_count": active, "queued_jobs_count": queued,
        "unreviewed_deals_count": unreviewed, "last_activity_at": last_activity_at}),
    )
}

fn now_utc() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PausedRequest {
    paused: bool,
}

async fn apply_zalo_kill_switch(sidecar: &SidecarState, engaged: bool) -> IpcResult<()> {
    let handle = sidecar.0.clone();
    tauri::async_runtime::spawn_blocking(move || handle.set_zalo_paused(engaged))
        .await
        .map_err(|_| AppError::unavailable("Không thể xác nhận dừng kết nối Zalo thử."))?
        .map_err(|_| AppError::unavailable("Không thể xác nhận dừng kết nối Zalo thử."))
}

async fn resume_after_kill_switch(
    db: &SqlitePool,
    sender: &queue::sender::SenderControl,
    sidecar: &SidecarState,
) -> IpcResult<()> {
    // Keep the app-wide sender gate latched while the adapter is resumed and
    // SQLite confirms the persisted state transition.
    sender.wait_for_active_send().await;
    apply_zalo_kill_switch(sidecar, false).await?;
    if let Err(error) = queue::sender::set_pause_state(db, sender, false).await {
        apply_zalo_kill_switch(sidecar, true).await?;
        return Err(queue_error(error));
    }
    Ok(())
}

#[tauri::command]
pub async fn set_kill_switch(
    request: PausedRequest,
    db: State<'_, SqlitePool>,
    sender: State<'_, queue::sender::SenderControl>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    let _change = sender.lock_pause_changes().await;
    if request.paused {
        // Keep Rust fail-closed even when persisting the pause or notifying the child fails.
        let (persisted, notified) = tokio::join!(
            queue::sender::set_pause_state(&db, &sender, true),
            apply_zalo_kill_switch(&sidecar, true),
        );
        persisted.map_err(queue_error)?;
        notified?;
    } else if sender.is_paused() {
        resume_after_kill_switch(&db, &sender, &sidecar).await?;
    }
    get_app_status(db).await
}

#[tauri::command]
pub async fn list_accounts(db: State<'_, SqlitePool>) -> IpcResult<Vec<Value>> {
    let accounts = AccountRepository::new((*db).clone())
        .list(AccountListFilter::default(), page(None, None)?)
        .await
        .map_err(repo_error)?;
    Ok(accounts.items.into_iter().map(account_json).collect())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePersonalZaloTestAccountRequest {
    display_name: String,
    expected_user_id: String,
}

#[tauri::command]
pub async fn create_zalo_personal_test_account(
    request: CreatePersonalZaloTestAccountRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_text(&request.display_name, 200, "display name")?;
    if request.display_name.trim().is_empty() {
        return Err(AppError::validation("Hãy đặt tên cho tài khoản thử nghiệm."));
    }
    let expected_user_id = validate_zalo_user_id(&request.expected_user_id)?;
    let account = AccountRepository::new((*db).clone())
        .create(NewAccount {
            id: format!("zalo-test-{}", Uuid::new_v4().simple()),
            channel: ChannelType::ZaloPersonal,
            external_account_id: Some(expected_user_id.to_owned()),
            display_name: request.display_name,
            status: AccountStatus::Disconnected,
            is_test_account: true,
            secret_ref: None,
            last_heartbeat: None,
            last_error: None,
        })
        .await
        .map_err(repo_error)?;
    Ok(account_json(account))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LoginRequest {
    channel: String,
    account_id: String,
}

fn validate_zalo_user_id(user_id: &str) -> IpcResult<&str> {
    if user_id.is_empty()
        || user_id.len() > 64
        || !user_id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(AppError::new(
            "ZALO_IDENTITY_REQUIRED",
            "Hãy dùng hồ sơ thử nghiệm có mã người dùng Zalo hợp lệ để ghép nối.",
            false,
        ));
    }
    Ok(user_id)
}

fn zalo_connection_payload(
    account: &crate::db::repositories::Account,
    sender: &queue::sender::SenderControl,
) -> IpcResult<Value> {
    if account.channel != ChannelType::ZaloPersonal {
        return Ok(json!({}));
    }
    if sender.is_paused() {
        return Err(AppError::new(
            "KILL_SWITCH_ACTIVE",
            "Bỏ tạm dừng trước khi kết nối tài khoản thử.",
            false,
        ));
    }
    let expected = validate_zalo_user_id(account.external_account_id.as_deref().unwrap_or(""))?;
    Ok(json!({ "expected_user_id": expected }))
}

fn validate_login_request(request: &LoginRequest) -> IpcResult<()> {
    validate_id(&request.account_id)?;
    validate_enum(
        &request.channel,
        &["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"],
        "channel",
    )
}

async fn load_connection_account(db: &SqlitePool, request: &LoginRequest) -> IpcResult<Account> {
    let account = AccountRepository::new(db.clone())
        .get(&request.account_id)
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy tài khoản."))?;
    if account.channel.as_db_value() != request.channel {
        return Err(AppError::validation(
            "Kênh kết nối không khớp với tài khoản đã lưu.",
        ));
    }
    if account.channel == ChannelType::ZaloPersonal && !account.is_test_account {
        return Err(AppError::validation(
            "Connector Zalo cá nhân chỉ nhận tài khoản được đánh dấu thử nghiệm.",
        ));
    }
    Ok(account)
}

fn account_status_for_connection(state: ConnectionState, channel: ChannelType) -> AccountStatus {
    match state {
        ConnectionState::Disconnected | ConnectionState::Stopped => AccountStatus::Disconnected,
        ConnectionState::Connecting | ConnectionState::Reconnecting => AccountStatus::Connecting,
        ConnectionState::QrWait => AccountStatus::QrRequired,
        ConnectionState::Connected if channel == ChannelType::Telegram => AccountStatus::Connecting,
        ConnectionState::Connected | ConnectionState::Listening => AccountStatus::Online,
        ConnectionState::Degraded => AccountStatus::Degraded,
    }
}

fn validate_connection_snapshot_scope(
    account: &Account,
    snapshot: &ConnectionSnapshot,
) -> IpcResult<()> {
    if snapshot.account_id != account.id || snapshot.channel != account.channel.as_db_value() {
        return Err(AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Tiến trình kết nối trả về trạng thái của tài khoản khác.",
            false,
        ));
    }
    Ok(())
}

fn account_changed() -> AppError {
    AppError::new(
        "ACCOUNT_CHANGED",
        "Tài khoản đã thay đổi trong khi xử lý. Hãy tải lại trạng thái và thử lại.",
        true,
    )
}

async fn persist_connection_snapshot(
    db: &SqlitePool,
    account: &Account,
    snapshot: &ConnectionSnapshot,
) -> IpcResult<()> {
    validate_connection_snapshot_scope(account, snapshot)?;
    let last_error = snapshot
        .last_error
        .as_ref()
        .map(|error| format!("{}: {}", error.code, error.message));
    let status = if account.channel == ChannelType::ZaloPersonal {
        let paused = sqlx::query_scalar::<_, bool>(
            "SELECT COALESCE((SELECT json_value FROM app_settings WHERE key = 'is_paused'), 'false') = 'true'",
        )
        .fetch_one(db)
        .await
        // If pause state cannot be read, never persist an active Zalo state.
        .unwrap_or(true);
        if paused {
            AccountStatus::Disconnected
        } else {
            account_status_for_connection(snapshot.state, account.channel)
        }
    } else {
        account_status_for_connection(snapshot.state, account.channel)
    };
    let updated = AccountRepository::new(db.clone())
        .update_connection_status(account, status, last_error.as_deref())
        .await
        .map_err(repo_error)?;
    if !updated {
        return Err(account_changed());
    }
    Ok(())
}

async fn connect_requested_account(
    db: &SqlitePool,
    sidecar: &SidecarState,
    secrets: &SecretService,
    sender: &queue::sender::SenderControl,
    request: &LoginRequest,
    operation: &'static str,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(request)?;
    let _account_operation = ACCOUNT_OPERATIONS.lock_account(&request.account_id).await;
    let account = load_connection_account(db, request).await?;
    let payload = zalo_connection_payload(&account, sender)?;
    let snapshot = if account.channel == ChannelType::Telegram {
        #[cfg(target_os = "macos")]
        {
            let setup_required = || {
                AppError::new(
                    "TELEGRAM_SETUP_REQUIRED",
                    "Hãy cấu hình thông tin xác thực bot Telegram trong Terminal trước khi kết nối.",
                    false,
                )
            };
            let reference = account.secret_ref.clone().ok_or_else(setup_required)?;
            let bot_id = account
                .external_account_id
                .clone()
                .ok_or_else(setup_required)?;
            let value = secrets.read(reference).await.map_err(|error| match error {
                crate::security::SecretStoreError::NotFound => setup_required(),
                _ => AppError::new(
                    "SECRET_STORE_LOCKED",
                    "Không thể đọc thông tin xác thực từ Keychain.",
                    false,
                ),
            })?;
            let handle = sidecar.0.clone();
            let account_id = account.id.clone();
            let response = tauri::async_runtime::spawn_blocking(move || {
                handle.request_telegram(operation, &account_id, &bot_id, value)
            })
            .await
            .map_err(|_| AppError::unavailable("Tiến trình kết nối không phản hồi."))?
            .map_err(|error| match error {
                crate::sidecar::SidecarError::Backpressure => telegram_credential_backpressure(),
                _ => AppError::unavailable("Không thể kết nối an toàn với tiến trình Telegram."),
            })?;
            decode_lifecycle_response(response)?
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = secrets;
            return Err(AppError::unavailable(
                "Kết nối Telegram chỉ khả dụng trên macOS.",
            ));
        }
    } else {
        lifecycle_request_with_payload(
            sidecar,
            operation,
            &request.account_id,
            &request.channel,
            payload,
            None,
        )
        .await?
    };
    persist_connection_snapshot(db, &account, &snapshot).await?;
    Ok(snapshot)
}

async fn lifecycle_request(
    sidecar: &SidecarState,
    operation: &'static str,
    account_id: &str,
    channel: &str,
) -> IpcResult<ConnectionSnapshot> {
    lifecycle_request_with_payload(sidecar, operation, account_id, channel, json!({}), None).await
}

async fn lifecycle_request_with_payload(
    sidecar: &SidecarState,
    operation: &'static str,
    account_id: &str,
    channel: &str,
    payload: Value,
    source_revision: Option<ZaloSourceRevision>,
) -> IpcResult<ConnectionSnapshot> {
    let handle: SidecarHandle = sidecar.0.clone();
    let account_id = account_id.to_owned();
    let channel = channel.to_owned();
    let response = tauri::async_runtime::spawn_blocking(move || {
        if let Some(revision) = source_revision {
            handle.request_with_zalo_source_revision(operation, &account_id, payload, revision)
        } else {
            handle.request(operation, Some(&account_id), Some(&channel), payload, None)
        }
    })
    .await
    .map_err(|_| AppError::unavailable("Tiến trình kết nối không phản hồi. Hãy thử lại."))?
    .map_err(|_| AppError::unavailable("Không thể liên hệ tiến trình kết nối. Hãy thử lại."))?;

    decode_lifecycle_response(response)
}

fn telegram_credential_backpressure() -> AppError {
    AppError::new(
        "TELEGRAM_CREDENTIAL_BACKPRESSURE",
        "Hàng đợi kết nối Telegram đang đầy. Hãy thử lại.",
        true,
    )
}

fn decode_lifecycle_response(
    response: crate::sidecar::SidecarResponse,
) -> IpcResult<ConnectionSnapshot> {
    if !response.ok {
        let code = response.error.as_ref().map(|error| error.code.as_str());
        let (safe_code, message, retryable) = match code {
            Some("TELEGRAM_CREDENTIAL_BACKPRESSURE") => {
                return Err(telegram_credential_backpressure());
            }
            Some("NOT_CONNECTED") => (
                "NOT_CONNECTED",
                "Tài khoản chưa kết nối. Hãy kết nối trước khi bật listener.",
                false,
            ),
            Some("INVALID_ACCOUNT_ID" | "INVALID_CHANNEL" | "CHANNEL_MISMATCH") => (
                "VALIDATION_FAILED",
                "Tài khoản hoặc kênh kết nối không hợp lệ.",
                false,
            ),
            _ => (
                "CONNECTOR_ERROR",
                "Không thể hoàn tất thao tác kết nối. Hãy kiểm tra trạng thái và thử lại.",
                response.error.as_ref().is_none_or(|error| error.retryable),
            ),
        };
        return Err(AppError::new(safe_code, message, retryable));
    }

    let result = response.result.ok_or_else(|| {
        AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Tiến trình kết nối trả về trạng thái không hợp lệ.",
            false,
        )
    })?;
    ConnectionSnapshot::decode(result).map_err(|_| {
        AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Tiến trình kết nối trả về trạng thái không hợp lệ.",
            false,
        )
    })
}

#[tauri::command]
pub async fn start_login(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
    secrets: State<'_, SecretService>,
    sender: State<'_, queue::sender::SenderControl>,
) -> IpcResult<ConnectionSnapshot> {
    connect_requested_account(&db, &sidecar, &secrets, &sender, &request, "CONNECT").await
}

async fn zalo_source_grants(db: &SqlitePool, account_id: &str) -> IpcResult<Value> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT group_id, expires_at FROM group_permissions
         WHERE account_id = ? AND channel = 'ZALO_PERSONAL'
           AND role IN ('SOURCE', 'BIDIRECTIONAL') AND enabled = 1
           AND julianday(expires_at) > julianday('now')
         ORDER BY group_id LIMIT 5001",
    )
    .bind(account_id)
    .fetch_all(db)
    .await
    .map_err(|_| AppError::unavailable("Không thể tải quyền nhóm nguồn hiện tại."))?;
    let grants = rows
        .into_iter()
        .map(|(group_id, expires_at)| json!({ "group_id": group_id, "expires_at": expires_at }))
        .collect::<Vec<_>>();
    let payload = json!({ "source_grants": grants });
    if grants.len() > 5_000 || payload.to_string().len() > 192 * 1024 {
        return Err(AppError::validation("Danh sách quyền nhóm nguồn quá lớn."));
    }
    Ok(payload)
}

fn zalo_source_sync_error() -> AppError {
    AppError::new(
        "ZALO_SOURCE_SYNC_UNCONFIRMED",
        "Quyền nhóm đã lưu. Chưa xác nhận cập nhật quyền hoặc dừng listener Zalo.",
        true,
    )
}

async fn refresh_zalo_source_grants(
    db: &SqlitePool,
    sidecar: &SidecarState,
    account_id: &str,
) -> IpcResult<()> {
    let handle = sidecar.0.clone();
    if !handle.zalo_personal_enabled() {
        // Persisted grant edits remain in SQLite, but a disabled Zalo adapter
        // has no live runtime to update and must not affect the Telegram child.
        return Ok(());
    }
    // Reserve the revision before the database snapshot so a delayed START cannot
    // publish stale consent after this update.
    let Some(revision) = handle
        .active_zalo_source_revision()
        .map_err(|_| zalo_source_sync_error())?
    else {
        return Ok(());
    };
    let payload = zalo_source_grants(db, account_id)
        .await
        .unwrap_or_else(|_| json!({ "source_grants": [] }));
    let account_id = account_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        handle.sync_zalo_source_grants(&account_id, payload, revision)
    })
    .await
    .map_err(|_| zalo_source_sync_error())?
    .map_err(|_| zalo_source_sync_error())
}

#[tauri::command]
pub async fn start_listening(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
    sender: State<'_, queue::sender::SenderControl>,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let _account_operation = ACCOUNT_OPERATIONS.lock_account(&request.account_id).await;
    let account = load_connection_account(&db, &request).await?;
    let (payload, source_revision) = if account.channel == ChannelType::ZaloPersonal {
        zalo_connection_payload(&account, &sender)?;
        let revision = sidecar.0.next_zalo_source_revision().map_err(|_| {
            AppError::unavailable("Không thể đồng bộ quyền nhóm nguồn với tiến trình kết nối.")
        })?;
        (zalo_source_grants(&db, &account.id).await?, Some(revision))
    } else {
        (json!({}), None)
    };
    let snapshot = lifecycle_request_with_payload(
        &sidecar,
        "START_LISTENING",
        &request.account_id,
        &request.channel,
        payload,
        source_revision,
    )
    .await?;
    persist_connection_snapshot(&db, &account, &snapshot).await?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn reconnect_account(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
    secrets: State<'_, SecretService>,
    sender: State<'_, queue::sender::SenderControl>,
) -> IpcResult<ConnectionSnapshot> {
    connect_requested_account(&db, &sidecar, &secrets, &sender, &request, "RECONNECT").await
}

#[tauri::command]
pub async fn disconnect_account(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let _account_operation = ACCOUNT_OPERATIONS.lock_account(&request.account_id).await;
    let account = load_connection_account(&db, &request).await?;
    let snapshot = lifecycle_request(
        &sidecar,
        "DISCONNECT",
        &request.account_id,
        &request.channel,
    )
    .await?;
    persist_connection_snapshot(&db, &account, &snapshot).await?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn get_connection_state(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let _account_operation = ACCOUNT_OPERATIONS.lock_account(&request.account_id).await;
    let account = load_connection_account(&db, &request).await?;
    let snapshot = lifecycle_request(
        &sidecar,
        "GET_CONNECTION_STATE",
        &request.account_id,
        &request.channel,
    )
    .await?;
    if account.channel == ChannelType::Telegram {
        persist_connection_snapshot(&db, &account, &snapshot).await?;
    } else {
        validate_connection_snapshot_scope(&account, &snapshot)?;
    }
    Ok(snapshot)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccountIdRequest {
    account_id: String,
}

#[tauri::command]
pub async fn get_ephemeral_qr(
    request: AccountIdRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
    sender: State<'_, queue::sender::SenderControl>,
) -> IpcResult<Value> {
    validate_id(&request.account_id)?;
    let account = AccountRepository::new((*db).clone())
        .get(&request.account_id)
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy tài khoản."))?;
    if account.channel != ChannelType::ZaloPersonal || !account.is_test_account {
        return Err(AppError::validation(
            "Mã ghép nối chỉ khả dụng cho tài khoản Zalo thử nghiệm.",
        ));
    }

    zalo_connection_payload(&account, &sender)?;
    let handle = sidecar.0.clone();
    let account_id = request.account_id.clone();
    let channel = account.channel.as_db_value().to_owned();
    let response = tauri::async_runtime::spawn_blocking(move || {
        handle.request(
            "GET_EPHEMERAL_QR",
            Some(&account_id),
            Some(&channel),
            json!({}),
            None,
        )
    })
    .await
    .map_err(|_| AppError::unavailable("Không thể lấy mã ghép nối tạm thời."))?
    .map_err(|_| AppError::unavailable("Không thể liên hệ tiến trình kết nối."))?;
    if !response.ok {
        return Err(AppError::unavailable(
            "Mã ghép nối chưa sẵn sàng hoặc connector đang tắt.",
        ));
    }
    let result = response.result.ok_or_else(|| {
        AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Tiến trình kết nối trả về mã không hợp lệ.",
            false,
        )
    })?;
    let image = result
        .get("qr_image")
        .and_then(Value::as_str)
        .filter(|image| {
            image.starts_with("data:image/png;base64,") && image.len() <= 100_000
        })
        .ok_or_else(|| {
            AppError::new(
                "INVALID_CONNECTOR_RESPONSE",
                "Tiến trình kết nối trả về mã không hợp lệ.",
                false,
            )
        })?;
    let expires_in_seconds = result
        .get("expires_in_seconds")
        .and_then(Value::as_u64)
        .filter(|seconds| (1..=100).contains(seconds))
        .ok_or_else(|| {
            AppError::new(
                "INVALID_CONNECTOR_RESPONSE",
                "Tiến trình kết nối trả về thời hạn không hợp lệ.",
                false,
            )
        })?;
    Ok(json!({
        "account_id": request.account_id,
        "qr_image": image,
        "expires_in_seconds": expires_in_seconds,
    }))
}

#[tauri::command]
pub async fn logout_account(
    request: AccountIdRequest,
    db: State<'_, SqlitePool>,
    secrets: State<'_, SecretService>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    validate_id(&request.account_id)?;
    let _account_operation = ACCOUNT_OPERATIONS.lock_account(&request.account_id).await;
    let repo = AccountRepository::new((*db).clone());
    let Some(account) = repo.get(&request.account_id).await.map_err(repo_error)? else {
        return Err(AppError::validation("Không tìm thấy tài khoản."));
    };
    let disconnected = lifecycle_request(
        &sidecar,
        "DISCONNECT",
        &request.account_id,
        account.channel.as_db_value(),
    )
    .await?;
    validate_connection_snapshot_scope(&account, &disconnected)?;
    if disconnected.state != ConnectionState::Disconnected
        || disconnected.connected
        || disconnected.listening
    {
        return Err(AppError::new(
            "DISCONNECT_INCOMPLETE",
            "Chưa thể xác nhận listener đã dừng; thông tin xác thực được giữ lại. Hãy thử ngắt kết nối lại.",
            true,
        ));
    }
    if let Some(reference) = account.secret_ref.clone() {
        secrets.revoke(reference).await.map_err(|_| {
            AppError::new(
                "SECRET_STORE_LOCKED",
                "Không thể xóa thông tin xác thực khỏi kho bảo mật.",
                false,
            )
        })?;
    }
    if !repo
        .clear_connection_credentials(&account)
        .await
        .map_err(repo_error)?
    {
        return Err(account_changed());
    }
    Ok(json!({"success": true}))
}

#[tauri::command]
pub async fn sync_groups(
    request: AccountIdRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Vec<Value>> {
    validate_id(&request.account_id)?;
    let account = AccountRepository::new((*db).clone())
        .get(&request.account_id)
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy tài khoản."))?;
    if account.channel == ChannelType::Telegram {
        // Telegram discovery is push-based; the inbound worker maintains the canonical set.
        return list_groups(
            ListGroupsRequest {
                account_id: Some(request.account_id),
                role: None,
            },
            db,
        )
        .await;
    }
    if account.channel != ChannelType::ZaloPersonal || !account.is_test_account {
        return Err(AppError::validation(
            "Đồng bộ nhóm hiện chỉ mở cho tài khoản Zalo thử nghiệm.",
        ));
    }

    let handle = sidecar.0.clone();
    let account_id = account.id.clone();
    let channel = account.channel.as_db_value().to_owned();
    let response = tauri::async_runtime::spawn_blocking(move || {
        handle.request("LIST_GROUPS", Some(&account_id), Some(&channel), json!({}), None)
    })
    .await
    .map_err(|_| AppError::unavailable("Không thể đồng bộ nhóm."))?
    .map_err(|_| AppError::unavailable("Không thể liên hệ tiến trình kết nối."))?;
    if !response.ok {
        return Err(AppError::unavailable(
            "Không thể tải nhóm. Hãy kiểm tra kết nối Zalo thử nghiệm.",
        ));
    }
    let ack = response.result.ok_or_else(|| {
        AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Connector trả về danh sách nhóm không hợp lệ.",
            false,
        )
    })?;
    if ack.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(AppError::unavailable(
            "Connector không thể liệt kê nhóm tài khoản.",
        ));
    }
    let rows = ack
        .get("data")
        .and_then(|data| data.get("groups"))
        .and_then(Value::as_array)
        .filter(|rows| rows.len() <= 5_000)
        .ok_or_else(|| {
            AppError::new(
                "INVALID_CONNECTOR_RESPONSE",
                "Connector trả về danh sách nhóm không hợp lệ.",
                false,
            )
        })?;
    let mut discovered = Vec::with_capacity(rows.len());
    let mut seen = std::collections::HashSet::with_capacity(rows.len());
    for row in rows {
        let group_id = row
            .get("group_id")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.trim() == *value)
            .ok_or_else(|| AppError::validation("Connector trả về mã nhóm không hợp lệ."))?;
        let group_name = row
            .get("name")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.trim() == *value)
            .ok_or_else(|| AppError::validation("Connector trả về tên nhóm không hợp lệ."))?;
        validate_text(group_id, 512, "group ID")?;
        validate_text(group_name, 200, "group name")?;
        if !seen.insert(group_id.to_owned()) {
            return Err(AppError::validation(
                "Connector trả về nhóm trùng mã; không lưu thay đổi nào.",
            ));
        }
        discovered.push(DiscoveredGroup {
            group_id: group_id.to_owned(),
            group_name: group_name.to_owned(),
        });
    }

    let synced = GroupRepository::new((*db).clone())
        .sync_discovered(&account.id, account.channel, &discovered)
        .await
        .map_err(repo_error)?;
    Ok(synced.into_iter().map(group_json).collect())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListGroupsRequest {
    account_id: Option<String>,
    role: Option<String>,
}

#[tauri::command]
pub async fn list_groups(
    request: ListGroupsRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Vec<Value>> {
    let account_id = request.account_id;
    if let Some(id) = account_id.as_deref() {
        validate_id(id)?;
    }
    let role = match request.role.as_deref() {
        Some("UNAUTHORIZED") => Some(GroupRole::Unauthorized),
        Some("SOURCE") => Some(GroupRole::Source),
        Some("DESTINATION") => Some(GroupRole::Destination),
        Some("BIDIRECTIONAL") => Some(GroupRole::Bidirectional),
        Some(_) => return Err(AppError::validation("Vai trò nhóm không hợp lệ.")),
        None => None,
    };
    let repository = GroupRepository::new((*db).clone());
    let filter = GroupListFilter { account_id, role };
    let mut offset = 0_u64;
    let mut result = Vec::new();
    loop {
        let groups = repository
            .list(filter.clone(), page(Some(200), Some(offset))?)
            .await
            .map_err(repo_error)?;
        if groups.has_more && groups.items.is_empty() {
            return Err(AppError::new(
                "INTERNAL_ERROR",
                "Danh sách nhóm đã thay đổi trong lúc tải; hãy thử lại.",
                true,
            ));
        }
        offset = offset.saturating_add(groups.items.len() as u64);
        let has_more = groups.has_more;
        result.extend(groups.items.into_iter().map(group_json));
        if !has_more {
            break;
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetGroupPermissionRequest {
    account_id: String,
    group_id: String,
    role: String,
    enabled: bool,
    notes: Option<String>,
    expires_at: Option<String>,
}

#[tauri::command]
pub async fn set_group_permission(
    request: SetGroupPermissionRequest,
    db: State<'_, SqlitePool>,
    sender: State<'_, queue::sender::SenderControl>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    set_group_permission_with_sidecar(&db, &sender, &sidecar, request).await
}

async fn set_group_permission_with_sidecar(
    db: &SqlitePool,
    sender: &queue::sender::SenderControl,
    sidecar: &SidecarState,
    request: SetGroupPermissionRequest,
) -> IpcResult<Value> {
    let account_id = request.account_id.clone();
    let updated = set_group_permission_inner(db, sender, request).await?;
    if updated.get("channel").and_then(Value::as_str) == Some("ZALO_PERSONAL") {
        refresh_zalo_source_grants(db, sidecar, &account_id).await?;
    }
    Ok(updated)
}

pub(crate) async fn set_group_permission_inner(
    db: &SqlitePool,
    sender: &queue::sender::SenderControl,
    request: SetGroupPermissionRequest,
) -> IpcResult<Value> {
    validate_id(&request.account_id)?;
    validate_id(&request.group_id)?;
    validate_enum(
        &request.role,
        &["UNAUTHORIZED", "SOURCE", "DESTINATION", "BIDIRECTIONAL"],
        "role",
    )?;
    if let Some(notes) = request.notes.as_deref() {
        validate_text(notes, 2_000, "notes")?;
    }
    let role = parse_group_role(&request.role)?;
    let _permissions = sender.lock_destination_permissions().await;
    let expires_at = if matches!(role, GroupRole::Source | GroupRole::Bidirectional) {
        let Some(value) = request.expires_at.as_deref() else {
            return Err(AppError::validation(
                "Hãy đặt ngày hết hạn trong tương lai cho quyền nhận tin nguồn.",
            ));
        };
        validate_text(value, 64, "expires_at")?;
        let timestamp = UtcTimestamp::parse(value.to_owned())
            .map_err(|_| AppError::validation("Ngày hết hạn phải là thời điểm UTC hợp lệ."))?;
        let future: i64 = sqlx::query_scalar(
            "SELECT CASE WHEN julianday(?) > julianday('now') THEN 1 ELSE 0 END",
        )
        .bind(timestamp.as_str())
        .fetch_one(db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể kiểm tra ngày hết hạn.", false))?;
        if future != 1 {
            return Err(AppError::validation(
                "Ngày hết hạn phải nằm trong tương lai.",
            ));
        }
        Some(timestamp)
    } else {
        if request.expires_at.is_some() {
            return Err(AppError::validation(
                "Chỉ vai trò nguồn mới có ngày hết hạn đồng ý nhận tin.",
            ));
        }
        None
    };
    let justification = if role == GroupRole::Unauthorized {
        None
    } else {
        let Some(reason) = request.notes.as_deref() else {
            return Err(AppError::validation(
                "Hãy ghi rõ lý do được phép sử dụng nhóm trước khi cấp quyền.",
            ));
        };
        validate_text(reason, 2_000, "notes")?;
        if reason.trim().is_empty() {
            return Err(AppError::validation(
                "Hãy ghi rõ lý do được phép sử dụng nhóm trước khi cấp quyền.",
            ));
        }
        Some(reason.to_owned())
    };
    if role == GroupRole::Unauthorized && request.enabled {
        return Err(AppError::validation(
            "Không thể bật nhóm khi vai trò là chưa được cấp quyền.",
        ));
    }
    let rows = sqlx::query(
        "SELECT gp.id FROM group_permissions AS gp \
         INNER JOIN accounts AS a ON a.id = gp.account_id AND a.channel = gp.channel \
         WHERE gp.account_id = ? AND gp.group_id = ? ORDER BY gp.channel, gp.account_id, gp.group_id LIMIT 2",
    )
    .bind(&request.account_id)
    .bind(&request.group_id)
    .fetch_all(db)
    .await
    .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể tìm nhóm.", false))?;
    if rows.len() != 1 {
        return Err(AppError::validation(if rows.is_empty() {
            "Không tìm thấy nhóm."
        } else {
            "Mã nhóm không duy nhất; không có thay đổi nào được lưu."
        }));
    }
    let id: String = rows[0]
        .try_get("id")
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc nhóm.", false))?;
    let repo = GroupRepository::new(db.clone());
    let current = repo
        .get(&id)
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy nhóm."))?;
    let updated = repo
        .update_with_expiry(
            &id,
            UpdateGroupPermission {
                group_name: current.group_name,
                role,
                enabled: request.enabled,
                authorized_at: if role == GroupRole::Unauthorized {
                    None
                } else {
                    Some(UtcTimestamp::parse(now_utc()).map_err(repo_error)?)
                },
                notes: justification,
            },
            expires_at,
        )
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy nhóm."))?;
    Ok(group_json(updated))
}

fn parse_group_role(value: &str) -> IpcResult<GroupRole> {
    match value {
        "UNAUTHORIZED" => Ok(GroupRole::Unauthorized),
        "SOURCE" => Ok(GroupRole::Source),
        "DESTINATION" => Ok(GroupRole::Destination),
        "BIDIRECTIONAL" => Ok(GroupRole::Bidirectional),
        _ => Err(AppError::validation("Vai trò nhóm không hợp lệ.")),
    }
}

#[tauri::command]
pub async fn list_routes(db: State<'_, SqlitePool>) -> IpcResult<Vec<Value>> {
    let rows = sqlx::query("SELECT * FROM routes ORDER BY name COLLATE NOCASE, id")
        .fetch_all(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc tuyến.", false))?;
    rows.iter().map(route_json).collect()
}

fn route_json(row: &sqlx::sqlite::SqliteRow) -> IpcResult<Value> {
    let filters: Option<String> = row
        .try_get("keyword_filters")
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc tuyến.", false))?;
    let keyword_filters: Option<Vec<String>> =
        filters.map(|s| serde_json::from_str(&s).unwrap_or_default());
    Ok(
        json!({"id": row_value(row,"id").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "name": crate::security::redact_log_message(&row_value(row,"name").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?),
        "source_channel": row_value(row,"source_channel").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "source_group_id": row_value(row,"source_group_id").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "destination_channel": row_value(row,"destination_channel").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "destination_group_id": row_value(row,"destination_group_id").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "mode": row_value(row,"mode").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "enabled": row.try_get::<i64,_>("enabled").unwrap_or(0) != 0,
        "requires_approval": row.try_get::<i64,_>("requires_approval").unwrap_or(1) != 0,
        "send_pacing_seconds": row.try_get::<i64,_>("send_pacing_seconds").unwrap_or(5),
        "max_posts_per_hour": row.try_get::<i64,_>("max_posts_per_hour").unwrap_or(20),
        "quiet_hours_start": row.try_get::<Option<String>,_>("quiet_hours_start").unwrap_or(None),
        "quiet_hours_end": row.try_get::<Option<String>,_>("quiet_hours_end").unwrap_or(None),
        "keyword_filters": keyword_filters,
        "created_at": row_value(row,"created_at").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?,
        "updated_at": row_value(row,"updated_at").map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc tuyến.",false))?}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveRouteRequest {
    id: Option<String>,
    name: String,
    source_channel: String,
    source_group_id: String,
    destination_channel: String,
    destination_group_id: String,
    mode: String,
    enabled: bool,
    requires_approval: bool,
    send_pacing_seconds: u32,
    max_posts_per_hour: u32,
    quiet_hours_start: Option<String>,
    quiet_hours_end: Option<String>,
    keyword_filters: Option<Vec<String>>,
}

#[tauri::command]
pub async fn save_route(request: SaveRouteRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_text(&request.name, 200, "name")?;
    validate_id(&request.source_group_id)?;
    validate_id(&request.destination_group_id)?;
    for channel in [&request.source_channel, &request.destination_channel] {
        validate_enum(
            channel,
            &["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"],
            "channel",
        )?;
    }
    validate_enum(
        &request.mode,
        &["CROSS_GROUP_REPUBLISH", "IN_GROUP_REPLY"],
        "mode",
    )?;
    if let Err(reason) = crate::rules::validate_route_endpoints(
        &request.source_channel,
        &request.source_group_id,
        &request.destination_channel,
        &request.destination_group_id,
        &request.mode,
    ) {
        let message = match reason {
            "ROUTE_GROUP_REQUIRED" => "Phải chọn rõ nhóm nguồn và nhóm đích.",
            "REPUBLISH_SAME_ENDPOINT" => "Không thể đăng lại vào cùng nhóm nguồn.",
            "REPLY_ENDPOINT_MISMATCH" => "Chế độ trả lời chỉ dùng trong đúng nhóm nguồn.",
            _ => "Cấu hình tuyến không hợp lệ.",
        };
        return Err(AppError::validation(message));
    }
    if request.send_pacing_seconds == 0
        || request.send_pacing_seconds > 86_400
        || request.max_posts_per_hour == 0
        || request.max_posts_per_hour > 1_000
    {
        return Err(AppError::validation("Giới hạn gửi tuyến không hợp lệ."));
    }
    for hour in [&request.quiet_hours_start, &request.quiet_hours_end]
        .into_iter()
        .flatten()
    {
        if !valid_hhmm(hour) {
            return Err(AppError::validation(
                "Giờ yên lặng phải theo định dạng HH:mm.",
            ));
        }
    }
    if let Some(filters) = &request.keyword_filters {
        if filters.len() > 100
            || filters
                .iter()
                .any(|v| v.trim() != v || v.chars().count() > 200)
        {
            return Err(AppError::validation("Bộ lọc từ khóa vượt giới hạn."));
        }
    }
    let id = request.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    validate_id(&id)?;
    let filters = request
        .keyword_filters
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| AppError::validation("Bộ lọc từ khóa không hợp lệ."))?;
    let existing: Option<String> = sqlx::query_scalar("SELECT created_at FROM routes WHERE id = ?")
        .bind(&id)
        .fetch_optional(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể lưu tuyến.", false))?;
    let created = existing.unwrap_or_else(|| now_utc());
    let updated = now_utc();
    sqlx::query("INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel,destination_group_id,mode,enabled,requires_approval,send_pacing_seconds,max_posts_per_hour,quiet_hours_start,quiet_hours_end,keyword_filters,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,source_channel=excluded.source_channel,source_group_id=excluded.source_group_id,destination_channel=excluded.destination_channel,destination_group_id=excluded.destination_group_id,mode=excluded.mode,enabled=excluded.enabled,requires_approval=excluded.requires_approval,send_pacing_seconds=excluded.send_pacing_seconds,max_posts_per_hour=excluded.max_posts_per_hour,quiet_hours_start=excluded.quiet_hours_start,quiet_hours_end=excluded.quiet_hours_end,keyword_filters=excluded.keyword_filters,updated_at=excluded.updated_at")
        .bind(&id).bind(&request.name).bind(&request.source_channel).bind(&request.source_group_id).bind(&request.destination_channel).bind(&request.destination_group_id).bind(&request.mode).bind(i64::from(request.enabled)).bind(i64::from(request.requires_approval)).bind(request.send_pacing_seconds).bind(request.max_posts_per_hour).bind(&request.quiet_hours_start).bind(&request.quiet_hours_end).bind(filters).bind(created).bind(updated).execute(&*db).await.map_err(|_| AppError::new("INTERNAL_ERROR","Không thể lưu tuyến.",false))?;
    let row = sqlx::query("SELECT * FROM routes WHERE id = ?")
        .bind(id)
        .fetch_one(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc tuyến đã lưu.", false))?;
    route_json(&row)
}

fn valid_hhmm(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes[0..2].iter().all(u8::is_ascii_digit)
        || !bytes[3..5].iter().all(u8::is_ascii_digit)
    {
        return false;
    }
    let hour = (bytes[0] - b'0') * 10 + (bytes[1] - b'0');
    let minute = (bytes[3] - b'0') * 10 + (bytes[4] - b'0');
    hour < 24 && minute < 60
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdRequest {
    id: String,
}

#[tauri::command]
pub async fn delete_route(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let result = sqlx::query("DELETE FROM routes WHERE id = ?")
        .bind(request.id)
        .execute(&*db)
        .await
        .map_err(|_| {
            AppError::validation("Không thể xóa tuyến đang được dùng hoặc không hợp lệ.")
        })?;
    if result.rows_affected() == 0 {
        return Err(AppError::validation("Không tìm thấy tuyến."));
    }
    Ok(json!({"success": true}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DryRunRequest {
    route_id: String,
    sample_text: String,
}

#[tauri::command]
pub async fn dry_run_route(request: DryRunRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    dry_run_route_inner(&db, request).await
}

async fn dry_run_route_inner(db: &SqlitePool, request: DryRunRequest) -> IpcResult<Value> {
    validate_id(&request.route_id)?;
    validate_text(&request.sample_text, MAX_TEXT, "sample_text")?;
    let result = crate::rules::dry_run_route(
        db,
        &request.route_id,
        &request.sample_text,
        crate::rules::current_local_minute_of_day(),
    )
    .await
    .map_err(|error| match error {
        crate::rules::RouteEngineError::NotFound => AppError::validation("Không tìm thấy tuyến."),
        crate::rules::RouteEngineError::Database(_) => {
            AppError::new("INTERNAL_ERROR", "Không thể chạy thử tuyến.", false)
        }
    })?;
    serde_json::to_value(result)
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể tạo kết quả chạy thử.", false))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewConvertRequest {
    input_text: String,
    profile_id: Option<String>,
}

#[tauri::command]
pub async fn preview_convert(request: PreviewConvertRequest) -> IpcResult<Value> {
    validate_text(&request.input_text, MAX_TEXT, "input_text")?;
    if let Some(id) = request.profile_id.as_deref() {
        validate_id(id)?;
    }
    Err(AppError::new(
        "INTERNAL_ERROR",
        "Bộ chuyển đổi Shopee chưa được triển khai; không có URL nào được xác minh.",
        false,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageFilterRequest {
    limit: Option<u32>,
    offset: Option<u64>,
    status: Option<String>,
}

async fn list_deals_inner(db: &SqlitePool, request: PageFilterRequest) -> IpcResult<Value> {
    if let Some(status) = request.status.as_deref() {
        validate_job_status(status)?;
    }
    let p = page(request.limit, request.offset)?;
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM deals WHERE (? IS NULL OR status = ?)")
            .bind(&request.status)
            .bind(&request.status)
            .fetch_one(db)
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc danh sách deal.", false))?;
    let rows = sqlx::query("SELECT * FROM deals WHERE (? IS NULL OR status = ?) ORDER BY created_at DESC,id LIMIT ? OFFSET ?").bind(&request.status).bind(&request.status).bind(i64::from(p.limit())).bind(p.offset() as i64).fetch_all(db).await.map_err(|_| AppError::new("INTERNAL_ERROR","Không thể đọc danh sách deal.",false))?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(
            deal_json(row)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false))?,
        );
    }
    Ok(
        json!({"items":items,"total":total,"limit":p.limit(),"offset":p.offset(),"has_more":p.offset()+(items.len() as u64) < total as u64}),
    )
}

fn validate_job_status(status: &str) -> IpcResult<()> {
    validate_enum(
        status,
        &[
            "PENDING_REVIEW",
            "APPROVED",
            "QUEUED",
            "SENDING",
            "SENT",
            "FAILED",
            "UNKNOWN",
            "SKIPPED",
            "CANCELLED",
        ],
        "status",
    )
}

#[tauri::command]
pub async fn list_deals(request: PageFilterRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    list_deals_inner(&db, request).await
}

#[tauri::command]
pub async fn get_deal(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let row = sqlx::query("SELECT * FROM deals WHERE id = ?")
        .bind(request.id)
        .fetch_optional(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false))?
        .ok_or_else(|| AppError::validation("Không tìm thấy deal."))?;
    deal_json(&row).map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc deal.", false))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateDealRequest {
    id: String,
    edited_caption: Option<String>,
}

#[tauri::command]
pub async fn update_deal(
    request: UpdateDealRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    if let Some(text) = request.edited_caption.as_deref() {
        validate_text(text, MAX_TEXT, "edited_caption")?;
    }
    if let Some(caption) = request.edited_caption {
        let now = queue::current_time_ms();
        let updated_at =
            time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now) * 1_000_000)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật deal.", false))?
                .format(&time::format_description::well_known::Rfc3339)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật deal.", false))?;
        let mut transaction = db
            .begin()
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật deal.", false))?;
        let result = sqlx::query(
            "UPDATE deals SET edited_caption = ?, updated_at = ? WHERE id = ? \
             AND status IN ('NEEDS_REVIEW','APPROVED') \
             AND EXISTS (SELECT 1 FROM jobs WHERE jobs.deal_id = deals.id AND jobs.status = 'PENDING_REVIEW')",
        )
        .bind(&caption)
        .bind(&updated_at)
        .bind(&request.id)
        .execute(&mut *transaction)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật deal.", false))?;
        if result.rows_affected() == 0 {
            return Err(AppError::validation("Không tìm thấy deal."));
        }
        sqlx::query(
            "UPDATE jobs SET payload_text = ?, updated_at = ? WHERE deal_id = ? AND status = 'PENDING_REVIEW'",
        )
        .bind(&caption)
        .bind(&updated_at)
        .bind(&request.id)
        .execute(&mut *transaction)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật nội dung trong hàng chờ.", false))?;
        transaction
            .commit()
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể cập nhật deal.", false))?;
    }
    get_deal(IdRequest { id: request.id }, db).await
}

#[tauri::command]
pub async fn approve_deal(
    request: ApproveDealRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    require_explicit_publish_allow(request.allow_publish)?;
    let jobs_queued = queue::approve_deal_jobs(&db, &request.id, None, queue::current_time_ms())
        .await
        .map_err(queue_error)?;
    Ok(json!({"deal":get_deal(IdRequest{id:request.id},db).await?,"jobs_queued":jobs_queued}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApproveDealRequest {
    id: String,
    allow_publish: bool,
}

#[tauri::command]
pub async fn schedule_deal(
    request: ScheduleDealRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    require_explicit_publish_allow(request.allow_publish)?;
    let schedule = crate::scheduler::validate_schedule(
        &request.scheduled_at,
        &request.schedule_timezone,
        queue::current_time_ms(),
    )
    .map_err(queue_error)?;
    let jobs_queued =
        queue::approve_deal_jobs(&db, &request.id, Some(&schedule), queue::current_time_ms())
            .await
            .map_err(queue_error)?;
    Ok(json!({"deal":get_deal(IdRequest{id:request.id},db).await?,"jobs_queued":jobs_queued}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScheduleDealRequest {
    id: String,
    scheduled_at: String,
    schedule_timezone: String,
    allow_publish: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RejectDealRequest {
    id: String,
    reason: Option<String>,
}

#[tauri::command]
pub async fn reject_deal(
    request: RejectDealRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    if let Some(reason) = request.reason.as_deref() {
        validate_text(reason, 1000, "reason")?;
    }
    queue::skip_deal_jobs(&db, &request.id, queue::current_time_ms())
        .await
        .map_err(queue_error)?;
    get_deal(IdRequest { id: request.id }, db).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UndoSkipDealRequest {
    id: String,
    expected_updated_at: String,
}

#[tauri::command]
pub async fn undo_skip_deal(
    request: UndoSkipDealRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    validate_text(&request.expected_updated_at, 128, "expected_updated_at")?;
    queue::undo_skipped_deal(
        &db,
        &request.id,
        &request.expected_updated_at,
        queue::current_time_ms(),
    )
    .await
    .map_err(queue_error)?;
    get_deal(IdRequest { id: request.id }, db).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryPageRequest {
    limit: Option<u32>,
    offset: Option<u64>,
    source_account_id: Option<String>,
    source_channel: Option<String>,
    source_group_id: Option<String>,
    destination_account_id: Option<String>,
    destination_channel: Option<String>,
    destination_group_id: Option<String>,
    route_id: Option<String>,
    status: Option<String>,
    sub_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

fn history_filters(request: &HistoryPageRequest) -> HistoryFilters {
    HistoryFilters {
        source_account_id: request.source_account_id.clone(),
        source_channel: request.source_channel.clone(),
        source_group_id: request.source_group_id.clone(),
        destination_account_id: request.destination_account_id.clone(),
        destination_channel: request.destination_channel.clone(),
        destination_group_id: request.destination_group_id.clone(),
        route_id: request.route_id.clone(),
        status: request.status.clone(),
        sub_id: request.sub_id.clone(),
        from: request.from.clone(),
        to: request.to.clone(),
    }
}

fn history_query_error(error: AuditError) -> AppError {
    match error {
        AuditError::InvalidInput(_) => AppError::validation("Bộ lọc lịch sử không hợp lệ."),
        AuditError::Database(_) => {
            AppError::new("INTERNAL_ERROR", "Không thể đọc lịch sử công việc.", false)
        }
    }
}

async fn list_jobs_inner(db: &SqlitePool, request: HistoryPageRequest) -> IpcResult<Value> {
    if let Some(status) = request.status.as_deref() {
        validate_job_status(status)?;
    }
    let query = HistoryQuery::new(history_filters(&request), request.limit, request.offset)
        .map_err(history_query_error)?;
    let page = AuditStore::new(db.clone())
        .list_history(query)
        .await
        .map_err(history_query_error)?;
    let items = serde_json::to_value(page.items)
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc lịch sử công việc.", false))?;
    Ok(
        json!({"items":items,"total":page.total,"limit":page.limit,"offset":page.offset,"has_more":page.has_more}),
    )
}

#[tauri::command]
pub async fn list_jobs(request: HistoryPageRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    list_jobs_inner(&db, request).await
}

#[tauri::command]
pub async fn get_job(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let detail = AuditStore::new(db.inner().clone())
        .get_history(&request.id)
        .await
        .map_err(history_query_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy công việc."))?;
    serde_json::to_value(detail)
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))
}

fn broadcast_job_json(job: queue::QueueJob) -> Value {
    json!({
        "id": job.id,
        "broadcast_id": job.broadcast_id,
        "broadcast_permission_id": job.broadcast_permission_id,
        "destination_channel": job.destination_channel,
        "destination_account_id": job.destination_account_id,
        "destination_group_id": job.destination_group_id,
        "status": job.status.as_str(),
        "payload_text": crate::security::redact_log_message(&job.payload_text),
        "scheduled_at": job.scheduled_at,
        "schedule_timezone": job.schedule_timezone,
        "lease_until": job.lease_until,
        "attempts": job.attempts,
        "sent_at": job.sent_at,
        "created_at": job.created_at,
        "updated_at": job.updated_at,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateBroadcastRequest {
    id: String,
    message: String,
    scheduled_at: String,
    schedule_timezone: String,
    confirmed_targets: Vec<queue::BroadcastTarget>,
}

#[tauri::command]
pub async fn create_broadcast(
    request: CreateBroadcastRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Vec<Value>> {
    validate_id(&request.id)?;
    for target in &request.confirmed_targets {
        validate_id(&target.permission_id)?;
        validate_id(&target.account_id)?;
        validate_id(&target.group_id)?;
    }
    queue::create_broadcast_jobs(
        &db,
        &request.id,
        &request.message,
        &request.scheduled_at,
        &request.schedule_timezone,
        &request.confirmed_targets,
        queue::current_time_ms(),
    )
    .await
    .map(|jobs| jobs.into_iter().map(broadcast_job_json).collect())
    .map_err(queue_error)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListBroadcastJobsRequest {
    limit: Option<u32>,
    offset: Option<u64>,
}

#[tauri::command]
pub async fn list_broadcast_jobs(
    request: ListBroadcastJobsRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    let page = page(request.limit, request.offset)?;
    let (jobs, total) = queue::list_broadcast_jobs(&db, page.limit(), page.offset())
        .await
        .map_err(queue_error)?;
    let items = jobs.into_iter().map(broadcast_job_json).collect::<Vec<_>>();
    Ok(json!({
        "total": total,
        "limit": page.limit(),
        "offset": page.offset(),
        "has_more": page.offset() + (items.len() as u64) < total as u64,
        "items": items,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApproveBroadcastJobRequest {
    id: String,
    allow_publish: bool,
}

#[tauri::command]
pub async fn approve_broadcast_job(
    request: ApproveBroadcastJobRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    if !request.allow_publish {
        return Err(AppError::validation("Cần xác nhận gửi cho nhóm này."));
    }
    queue::update_broadcast_job(
        &db,
        &request.id,
        queue::BroadcastAction::Approve,
        queue::current_time_ms(),
    )
    .await
    .map(broadcast_job_json)
    .map_err(queue_error)
}

#[tauri::command]
pub async fn cancel_broadcast_job(
    request: IdRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    queue::update_broadcast_job(
        &db,
        &request.id,
        queue::BroadcastAction::Cancel,
        queue::current_time_ms(),
    )
    .await
    .map(broadcast_job_json)
    .map_err(queue_error)
}

#[tauri::command]
pub async fn simulate_mock_send(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let job = queue::simulate_mock_send(&db, &request.id, queue::current_time_ms())
        .await
        .map_err(queue_error)?;
    let row = sqlx::query("SELECT * FROM jobs WHERE id=?")
        .bind(job.id)
        .fetch_one(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))?;
    job_json(&row).map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReconcileJobRequest {
    id: String,
    action: String,
    external_message_id: Option<String>,
}

#[tauri::command]
pub async fn reconcile_job(
    request: ReconcileJobRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_id(&request.id)?;
    validate_enum(
        &request.action,
        &["CONFIRM_SENT", "RETRY_DISPATCH", "MARK_FAILED"],
        "action",
    )?;
    if request.action == "RETRY_DISPATCH" {
        return Err(AppError::unavailable(
            "Chưa có dispatcher; không thể gửi lại công việc.",
        ));
    }
    if let Some(id) = request.external_message_id.as_deref() {
        validate_text(id, 512, "external_message_id")?;
    }
    if queue::get_job(&db, &request.id)
        .await
        .map_err(queue_error)?
        .broadcast_id
        .is_some()
    {
        return Err(AppError::validation(
            "Không tìm thấy công việc đang được xử lý trong hàng đợi giao dịch.",
        ));
    }
    let resolution = if request.action == "CONFIRM_SENT" {
        ManualResolution::ConfirmedSent {
            external_message_id: request.external_message_id,
        }
    } else {
        ManualResolution::ConfirmedNotSent {
            reason: "Operator confirmed the message was not delivered".to_owned(),
        }
    };
    queue::reconcile_unknown(&db, &request.id, &resolution, queue::current_time_ms())
        .await
        .map_err(queue_error)?;
    get_job(IdRequest { id: request.id }, db).await
}

#[tauri::command]
pub async fn cancel_job(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    queue::cancel_pending_job(&db, &request.id, queue::current_time_ms())
        .await
        .map_err(queue_error)?;
    get_job(IdRequest { id: request.id }, db).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActivityListRequest {
    limit: Option<u32>,
    offset: Option<u64>,
    severity: Option<String>,
}

#[tauri::command]
pub async fn list_activity(
    request: ActivityListRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    if let Some(severity) = request.severity.as_deref() {
        validate_enum(severity, &["DEBUG", "INFO", "WARN", "ERROR"], "severity")?;
    }
    let p = page(request.limit, request.offset)?;
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM activity_events WHERE (? IS NULL OR severity=?)")
            .bind(&request.severity)
            .bind(&request.severity)
            .fetch_one(&*db)
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc nhật ký.", false))?;
    let rows=sqlx::query("SELECT * FROM activity_events WHERE (? IS NULL OR severity=?) ORDER BY created_at DESC,id LIMIT ? OFFSET ?").bind(&request.severity).bind(&request.severity).bind(i64::from(p.limit())).bind(p.offset() as i64).fetch_all(&*db).await.map_err(|_|AppError::new("INTERNAL_ERROR","Không thể đọc nhật ký.",false))?;
    let mut items = Vec::new();
    for row in rows {
        let details: Option<String> = row.try_get("details").unwrap_or(None);
        let message: String = row.try_get("message").unwrap_or_default();
        let safe_message = crate::security::redact_log_message(&message);
        let safe_details = details.and_then(|s| {
            serde_json::from_str::<Value>(&crate::security::redact_log_message(&s)).ok()
        });
        items.push(json!({"id":row.try_get::<String,_>("id").unwrap_or_default(),"severity":row.try_get::<String,_>("severity").unwrap_or_else(|_|"INFO".into()),"component":row.try_get::<String,_>("component").unwrap_or_default(),"event_type":row.try_get::<String,_>("event_type").unwrap_or_default(),"message":safe_message,"details":safe_details,"created_at":row.try_get::<String,_>("created_at").unwrap_or_else(|_|now_utc())}));
    }
    let has_more = p.offset() + (items.len() as u64) < total as u64;
    Ok(
        json!({"items":items,"total":total,"limit":p.limit(),"offset":p.offset(),"has_more":has_more}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalActivitySummaryRequest {
    from: String,
    to: String,
}

#[derive(Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct LocalActivitySummary {
    approved: i64,
    sent: i64,
    simulated: i64,
    failed: i64,
    unknown: i64,
}

async fn read_local_activity_summary(
    db: &SqlitePool,
    request: LocalActivitySummaryRequest,
) -> IpcResult<LocalActivitySummary> {
    let invalid_range = || AppError::validation("Khoảng giờ UTC của báo cáo không hợp lệ.");
    // AuditQuery normalizes the bounds to the precision used by AuditStore.
    let range = AuditQuery::new(None, None, Some(request.from), Some(request.to), None, None)
        .map_err(|_| invalid_range())?;
    if range.from >= range.to {
        return Err(invalid_range());
    }

    // All counters share the SQLite snapshot of this statement, including during a restore.
    sqlx::query_as::<_, LocalActivitySummary>(
        "WITH transitions AS (
           SELECT cause,
                  CASE WHEN json_valid(details) THEN json_extract(details, '$.outcome') END AS prior,
                  CASE WHEN json_valid(details) THEN json_extract(details, '$.status') END AS status
           FROM activity_events
           WHERE component = 'QUEUE' AND event_type = 'JOB_STATUS_TRANSITION'
             AND created_at >= ? AND created_at < ?
         )
         SELECT count(*) FILTER (
                    WHERE prior = 'PENDING_REVIEW'
                      AND ((status = 'APPROVED' AND cause = 'review_approved')
                        OR (status = 'QUEUED' AND cause = 'broadcast_approved'))
                ) AS approved,
                count(*) FILTER (
                    WHERE status = 'SENT'
                      AND ((prior = 'SENDING' AND cause = 'provider_acknowledged')
                        OR (prior = 'UNKNOWN' AND cause = 'operator_confirmed_sent'))
                ) AS sent,
                count(*) FILTER (
                    WHERE prior = 'QUEUED' AND status = 'SENT' AND cause = 'mock_send_completed'
                ) AS simulated,
                count(*) FILTER (
                    WHERE status = 'FAILED'
                      AND ((prior = 'SENDING' AND cause = 'provider_confirmed_failure')
                        OR (prior = 'UNKNOWN' AND cause = 'operator_confirmed_not_sent'))
                ) AS failed,
                count(*) FILTER (
                    WHERE prior = 'SENDING' AND status = 'UNKNOWN'
                      AND cause IN ('lease_expired', 'send_outcome_unknown')
                ) AS unknown
         FROM transitions",
    )
    .bind(range.from)
    .bind(range.to)
    .fetch_one(db)
    .await
    .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể tổng hợp nhật ký.", false))
}

#[tauri::command]
pub async fn get_local_activity_summary(
    request: LocalActivitySummaryRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<LocalActivitySummary> {
    read_local_activity_summary(&db, request).await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExportActivityRequest {
    kind: Option<String>,
    from: Option<String>,
    to: Option<String>,
    source_account_id: Option<String>,
    source_channel: Option<String>,
    source_group_id: Option<String>,
    destination_account_id: Option<String>,
    destination_channel: Option<String>,
    destination_group_id: Option<String>,
    route_id: Option<String>,
    status: Option<String>,
    sub_id: Option<String>,
}

#[tauri::command]
pub async fn export_activity(
    request: ExportActivityRequest,
    app: AppHandle,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    match request.kind.as_deref().unwrap_or("ACTIVITY") {
        "ACTIVITY" => {
            let from = request
                .from
                .as_deref()
                .ok_or_else(|| AppError::validation("Cần chọn ngày bắt đầu để xuất nhật ký."))?;
            let to = request
                .to
                .as_deref()
                .ok_or_else(|| AppError::validation("Cần chọn ngày kết thúc để xuất nhật ký."))?;
            validate_text(from, 40, "from")?;
            validate_text(to, 40, "to")?;
            let from = UtcTimestamp::parse(from.to_owned()).map_err(repo_error)?;
            let to = UtcTimestamp::parse(to.to_owned()).map_err(repo_error)?;
            if from.as_str() > to.as_str() {
                return Err(AppError::validation("Khoảng thời gian xuất không hợp lệ."));
            }
            let dir = app.path().app_data_dir().map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không thể xác định thư mục dữ liệu ứng dụng.",
                    false,
                )
            })?;
            let (path, row_count) =
                crate::backup::export_activity_csv(&db, &dir, from.as_str(), to.as_str())
                    .await
                    .map_err(backup_error)?;
            Ok(json!({"csv_path":path.to_string_lossy(),"row_count":row_count}))
        }
        "HISTORY" => {
            let filters = HistoryFilters {
                source_account_id: request.source_account_id,
                source_channel: request.source_channel,
                source_group_id: request.source_group_id,
                destination_account_id: request.destination_account_id,
                destination_channel: request.destination_channel,
                destination_group_id: request.destination_group_id,
                route_id: request.route_id,
                status: request.status,
                sub_id: request.sub_id,
                from: request.from,
                to: request.to,
            };
            let query = HistoryQuery::new(filters, None, Some(0)).map_err(history_query_error)?;
            let export = AuditStore::new(db.inner().clone())
                .export_history(query)
                .await
                .map_err(history_query_error)?;
            let (csv, row_count, truncated) = render_history_csv(&export);
            let app_data_dir = app.path().app_data_dir().map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không thể xác định thư mục dữ liệu ứng dụng.",
                    false,
                )
            })?;
            let path = write_history_export(&app_data_dir, &csv).map_err(|_| {
                AppError::new("INTERNAL_ERROR", "Không thể lưu tệp xuất lịch sử.", false)
            })?;
            Ok(
                json!({"csv_path":path.to_string_lossy(),"row_count":row_count,"truncated":truncated}),
            )
        }
        _ => Err(AppError::validation("Loại xuất dữ liệu không hợp lệ.")),
    }
}

fn render_history_csv(export: &crate::db::audit::HistoryExport) -> (String, usize, bool) {
    let mut csv = String::from(
        "job_id,deal_id,source_channel,source_account_id,source_group_id,destination_channel,destination_account_id,destination_group_id,route_id,status,sub_id,last_error,created_at,updated_at,sent_at,attempts\r\n",
    );
    let mut row_count = 0;
    let mut truncated = export.truncated;
    for item in &export.items {
        let attempts = item.attempts.to_string();
        let fields = [
            item.id.as_str(),
            item.deal_id.as_str(),
            item.source_channel.as_deref().unwrap_or_default(),
            item.source_account_id.as_deref().unwrap_or_default(),
            item.source_group_id.as_deref().unwrap_or_default(),
            item.destination_channel.as_str(),
            item.destination_account_id.as_str(),
            item.destination_group_id.as_str(),
            item.route_id.as_str(),
            item.status.as_str(),
            item.sub_id.as_deref().unwrap_or_default(),
            item.last_error.as_deref().unwrap_or_default(),
            item.created_at.as_str(),
            item.updated_at.as_str(),
            item.sent_at.as_deref().unwrap_or_default(),
            attempts.as_str(),
        ];
        let line = format!(
            "{}\r\n",
            fields
                .iter()
                .map(|field| crate::backup::sanitize_csv_cell(field))
                .collect::<Vec<_>>()
                .join(",")
        );
        if csv.len().saturating_add(line.len()) > MAX_HISTORY_CSV_BYTES {
            truncated = true;
            break;
        }
        csv.push_str(&line);
        row_count += 1;
    }
    (csv, row_count, truncated)
}

fn write_history_export(app_data_dir: &Path, csv: &str) -> Result<PathBuf, std::io::Error> {
    let directory = app_data_dir.join("exports");
    fs::create_dir_all(&directory)?;
    if fs::symlink_metadata(&directory)?.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "export directory is a symbolic link",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    }
    let path = directory.join(format!("history-{}.csv", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path)?;
    if let Err(error) = file.write_all(csv.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    Ok(path)
}

fn backup_error(error: crate::backup::BackupError) -> AppError {
    match error {
        crate::backup::BackupError::InvalidBackupId
        | crate::backup::BackupError::InvalidDatabase
        | crate::backup::BackupError::InvalidRetention => {
            AppError::validation("Dữ liệu sao lưu hoặc thời hạn lưu trữ không hợp lệ.")
        }
        crate::backup::BackupError::ShopeeReportCredentialsPresent => AppError::new(
            "SHOPEE_REPORT_REVOKE_BEFORE_RESTORE",
            "Mở Báo cáo, thu hồi quyền đọc tại mục Báo cáo qua API Shopee rồi thử khôi phục lại.",
            false,
        ),
        _ => AppError::new(
            "INTERNAL_ERROR",
            "Không thể hoàn tất thao tác sao lưu.",
            false,
        ),
    }
}

#[tauri::command]
pub async fn backup_database(app: AppHandle, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    let app_data_dir = app.path().app_data_dir().map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể xác định thư mục dữ liệu ứng dụng.",
            false,
        )
    })?;
    let artifact = crate::backup::create_backup(&db, &app_data_dir)
        .await
        .map_err(backup_error)?;
    serde_json::to_value(artifact)
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể tạo bản sao lưu.", false))
}

#[tauri::command]
pub async fn list_backups(app: AppHandle) -> IpcResult<Value> {
    let app_data_dir = app.path().app_data_dir().map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể xác định thư mục dữ liệu ứng dụng.",
            false,
        )
    })?;
    let backups = crate::backup::list_backups(&app_data_dir)
        .await
        .map_err(backup_error)?;
    serde_json::to_value(backups).map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể đọc danh sách bản sao lưu.",
            false,
        )
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RestoreDatabaseRequest {
    backup_id: String,
}

#[cfg(target_os = "macos")]
async fn restore_database_quiesced(
    db: &SqlitePool,
    app_data_dir: &Path,
    backup_id: &str,
    sidecar: &SidecarHandle,
    inbound: &crate::pipeline::ingest::sidecar_events::Worker,
    sender: &queue::sender::SenderControl,
    reports: &crate::reports::ReportOperations,
) -> IpcResult<u64> {
    let _report_profile = reports.lock_restore(db).await.map_err(backup_error)?;
    let _lifecycle = ACCOUNT_OPERATIONS.lock_restore().await;
    // Fence the old listener before waiting for dispatch and permission updates.
    let _events = inbound.exclusive_ingest().await;
    let _dispatch = sender.quiesce_dispatch().await.map_err(queue_error)?;
    let _permissions = sender.lock_destination_permissions().await;
    let handle = sidecar.clone();
    tauri::async_runtime::spawn_blocking(move || handle.retire_for_restore())
        .await
        .map_err(|_| AppError::unavailable("Không thể dừng tiến trình kết nối để khôi phục."))?
        .map_err(|_| AppError::unavailable("Không thể dừng tiến trình kết nối để khôi phục."))?;
    let restored = crate::backup::restore_backup(db, app_data_dir, backup_id).await;
    // A restore can replace queued work and settings. Require sending to be armed again.
    // If the restore signals an error after committing, reloading still leaves the gate closed.
    if sender.load_settings(db).await.is_err() {
        log::warn!("sender settings could not be loaded after restore; sending remains disabled");
    }
    restored.map_err(backup_error)
}

#[tauri::command]
pub async fn restore_database(
    request: RestoreDatabaseRequest,
    app: AppHandle,
    db: State<'_, SqlitePool>,
    sender: State<'_, queue::sender::SenderControl>,
    reports: State<'_, crate::reports::ReportOperations>,
) -> IpcResult<Value> {
    validate_text(&request.backup_id, 36, "backup_id")?;
    let app_data_dir = app.path().app_data_dir().map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể xác định thư mục dữ liệu ứng dụng.",
            false,
        )
    })?;
    #[cfg(target_os = "macos")]
    let disconnected_accounts = restore_database_quiesced(
        &db,
        &app_data_dir,
        &request.backup_id,
        &app.state::<SidecarState>().0,
        &app.state::<crate::pipeline::ingest::sidecar_events::Worker>(),
        &sender,
        &reports,
    )
    .await?;
    #[cfg(not(target_os = "macos"))]
    let disconnected_accounts = {
        let _report_profile = reports.lock_restore(&db).await.map_err(backup_error)?;
        let _lifecycle = ACCOUNT_OPERATIONS.lock_restore().await;
        let _dispatch = sender.quiesce_dispatch().await.map_err(queue_error)?;
        let _permissions = sender.lock_destination_permissions().await;
        crate::backup::restore_backup(&db, &app_data_dir, &request.backup_id)
            .await
            .map_err(backup_error)?
    };
    Ok(json!({"restored":true,"accounts_disconnected":disconnected_accounts}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionPolicyRequest {
    source_messages_days: u32,
    deals_days: u32,
    completed_jobs_days: u32,
    activity_events_days: u32,
    schedule: crate::backup::CleanupSchedule,
}

fn retention_policy_json(policy: crate::backup::RetentionPolicy) -> Value {
    json!({
        "source_messages_days": policy.source_messages_days,
        "deals_days": policy.deals_days,
        "completed_jobs_days": policy.completed_jobs_days,
        "activity_events_days": policy.activity_events_days,
        "schedule": policy.schedule,
        "is_default": policy.is_default,
        "last_cleanup_at": policy.last_cleanup_at,
    })
}

#[tauri::command]
pub async fn get_retention_policy(db: State<'_, SqlitePool>) -> IpcResult<Value> {
    crate::backup::get_retention_policy(&db)
        .await
        .map(retention_policy_json)
        .map_err(backup_error)
}

#[tauri::command]
pub async fn set_retention_policy(
    request: RetentionPolicyRequest,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    let policy = crate::backup::RetentionPolicy {
        source_messages_days: request.source_messages_days,
        deals_days: request.deals_days,
        completed_jobs_days: request.completed_jobs_days,
        activity_events_days: request.activity_events_days,
        schedule: request.schedule,
        is_default: false,
        last_cleanup_at: None,
    };
    crate::backup::set_retention_policy(&db, policy)
        .await
        .map(retention_policy_json)
        .map_err(backup_error)
}

#[tauri::command]
pub async fn run_retention_cleanup(db: State<'_, SqlitePool>) -> IpcResult<Value> {
    let result = crate::backup::run_retention_cleanup(&db)
        .await
        .map_err(backup_error)?;
    Ok(json!({
        "policy": retention_policy_json(result.policy),
        "completed_at": result.completed_at,
        "jobs_deleted": result.jobs_deleted,
        "deals_deleted": result.deals_deleted,
        "source_messages_deleted": result.source_messages_deleted,
        "activity_events_deleted": result.activity_events_deleted,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PurgeRequest {
    target: String,
    older_than_days: Option<u32>,
}

#[tauri::command]
pub async fn purge_data(request: PurgeRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_enum(
        &request.target,
        &["EXPIRED", "ALL_MESSAGES", "ALL_HISTORY"],
        "target",
    )?;
    if request.target == "EXPIRED"
        && !request
            .older_than_days
            .is_some_and(|d| (1..=3650).contains(&d))
    {
        return Err(AppError::validation(
            "Thời hạn xóa phải trong khoảng 1–3650 ngày.",
        ));
    }
    let mut tx = db
        .begin()
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể bắt đầu xóa dữ liệu.", false))?;
    let mut deleted = 0u64;
    if request.target == "ALL_HISTORY" {
        for sql in [
            "DELETE FROM jobs",
            "DELETE FROM deals",
            "DELETE FROM source_messages",
            "DELETE FROM activity_events",
        ] {
            deleted += sqlx::query(sql)
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể xóa lịch sử.", false))?
                .rows_affected();
        }
    } else if request.target == "ALL_MESSAGES" {
        let rows = sqlx::query("DELETE FROM source_messages")
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể xóa tin nhắn.", false))?;
        deleted += rows.rows_affected();
    } else {
        let days = i64::from(request.older_than_days.unwrap_or(1));
        for sql in [
            "DELETE FROM jobs WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now',?)",
            "DELETE FROM deals WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now',?)",
            "DELETE FROM source_messages WHERE received_at < strftime('%Y-%m-%dT%H:%M:%fZ','now',?)",
            "DELETE FROM activity_events WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now',?)",
        ] {
            deleted += sqlx::query(sql)
                .bind(format!("-{days} days"))
                .execute(&mut *tx)
                .await
                .map_err(|_| {
                    AppError::new("INTERNAL_ERROR", "Không thể dọn dữ liệu hết hạn.", false)
                })?
                .rows_affected();
        }
    }
    tx.commit()
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể hoàn tất xóa dữ liệu.", false))?;
    Ok(json!({"rows_deleted":deleted,"vacuum_completed":false}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::{
            atomic::{AtomicBool, AtomicU64, Ordering},
            Arc,
        },
        time::{SystemTime, UNIX_EPOCH},
    };

    static NEXT_DB: AtomicU64 = AtomicU64::new(0);

    struct IsolatedDb {
        path: PathBuf,
        pool: SqlitePool,
    }

    impl IsolatedDb {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let serial = NEXT_DB.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bonbon-ipc-{}-{nonce}-{serial}",
                std::process::id()
            ));
            fs::create_dir(&path).expect("create unique IPC test directory");
            let pool = tauri::async_runtime::block_on(crate::db::open_database_at(&path))
                .expect("open isolated IPC test database");
            Self { path, pool }
        }
    }

    impl Drop for IsolatedDb {
        fn drop(&mut self) {
            tauri::async_runtime::block_on(self.pool.close());
            fs::remove_dir_all(&self.path).expect("remove only the unique IPC test database");
        }
    }

    #[test]
    fn resume_with_zalo_off_keeps_the_sender_latched_until_sqlite_commits() {
        use crate::sidecar::{SidecarConfig, SidecarManager};

        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let sender = queue::sender::SenderControl::fail_closed();
            let mut config = SidecarConfig::new("node");
            config.args = vec!["-e".into(), "process.stdin.resume();".into()];
            config.zalo_pause_latch = Some(sender.pause_latch());
            let manager = SidecarManager::spawn(config).expect("start fake sidecar");
            let sidecar = SidecarState(manager.handle());

            let sqlite_writer = database
                .pool
                .begin_with("BEGIN IMMEDIATE")
                .await
                .expect("hold SQLite writer lock");
            let resume = tokio::spawn({
                let pool = database.pool.clone();
                let sender = sender.clone();
                let sidecar = SidecarState(sidecar.0.clone());
                async move { resume_after_kill_switch(&pool, &sender, &sidecar).await }
            });
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert!(
                sender.is_paused(),
                "a disabled Zalo adapter must not clear the shared sender latch before SQLite"
            );

            sqlite_writer
                .rollback()
                .await
                .expect("release SQLite writer lock");
            resume
                .await
                .expect("resume task completes")
                .expect("persist resume after lock releases");
            assert!(!sender.is_paused());
            manager.stop().expect("stop fake sidecar");
        });
    }

    #[test]
    fn resume_with_zalo_off_keeps_the_sender_latched_when_sqlite_rejects_the_write() {
        use crate::sidecar::{SidecarConfig, SidecarManager};

        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            sqlx::query(
                "CREATE TRIGGER reject_pause_insert BEFORE INSERT ON app_settings\n                 WHEN NEW.key = 'is_paused' BEGIN SELECT RAISE(ABORT, 'fixture'); END",
            )
            .execute(&database.pool)
            .await
            .expect("install scoped database failure fixture");
            sqlx::query(
                "CREATE TRIGGER reject_pause_update BEFORE UPDATE ON app_settings\n                 WHEN NEW.key = 'is_paused' BEGIN SELECT RAISE(ABORT, 'fixture'); END",
            )
            .execute(&database.pool)
            .await
            .expect("install scoped database failure fixture");

            let sender = queue::sender::SenderControl::fail_closed();
            let mut config = SidecarConfig::new("node");
            config.args = vec!["-e".into(), "process.stdin.resume();".into()];
            config.zalo_pause_latch = Some(sender.pause_latch());
            let manager = SidecarManager::spawn(config).expect("start fake sidecar");
            let sidecar = SidecarState(manager.handle());

            let result = resume_after_kill_switch(&database.pool, &sender, &sidecar).await;
            assert!(result.is_err(), "SQLite failure must reject resume");
            assert!(
                sender.is_paused(),
                "failed persistence keeps sending paused"
            );
            manager.stop().expect("stop fake sidecar");
        });
    }

    #[test]
    fn disabled_zalo_permission_update_preserves_telegram_child_under_backpressure() {
        use crate::sidecar::{SidecarConfig, SidecarManager};

        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            sqlx::query(
                "INSERT INTO accounts (id,channel,external_account_id,display_name,is_test_account,created_at)\n                 VALUES ('fixture-zalo','ZALO_PERSONAL','123','Fixture',1,'2026-01-01T00:00:00Z')",
            )
            .execute(&database.pool)
            .await
            .expect("create fake Zalo test account");
            sqlx::query(
                "INSERT INTO group_permissions\n                 (id,channel,account_id,group_id,group_name,role,enabled)\n                 VALUES ('fixture-grant','ZALO_PERSONAL','fixture-zalo','group-1','Fixture','UNAUTHORIZED',0)",
            )
            .execute(&database.pool)
            .await
            .expect("create fake permission row");
            let sender = queue::sender::SenderControl::fail_closed();
            let script = r#"
                const readline = require("node:readline");
                const input = readline.createInterface({ input: process.stdin });
                const held = [];
                input.on("line", (line) => {
                  const request = JSON.parse(line);
                  if (request.op === "SEND_MESSAGE") {
                    held.push(request.id);
                    process.stdout.write(JSON.stringify({ v: 1, eventId: `held:${request.id}` }) + "\n");
                    if (held.length === 2) {
                      setTimeout(() => {
                        for (const requestId of held) {
                          process.stdout.write(JSON.stringify({ v: 1, requestId, ok: true, result: { ok: true } }) + "\n");
                        }
                      }, 2000);
                    }
                    return;
                  }
                  process.stdout.write(JSON.stringify({ v: 1, requestId: request.id, ok: true, result: { ok: true } }) + "\n");
                });
            "#;
            let mut config = SidecarConfig::new("node");
            config.args = vec!["-e".into(), script.into()];
            config.max_pending = 3;
            config.request_timeout = Duration::from_secs(8);
            config.heartbeat_interval = Duration::from_secs(60);
            let manager = SidecarManager::spawn(config).expect("start fake sidecar");
            let handle = manager.handle();
            let sidecar = SidecarState(handle.clone());
            assert!(!sidecar.0.zalo_personal_enabled());
            let mut held_requests = Vec::new();
            for _ in 0..2 {
                let request_handle = handle.clone();
                let (result_tx, result_rx) = std::sync::mpsc::channel();
                let held = std::thread::spawn(move || {
                    result_tx
                        .send(request_handle.request(
                            "SEND_MESSAGE",
                            Some("fixture-account"),
                            Some("TELEGRAM"),
                            json!({}),
                            None,
                        ))
                        .unwrap();
                });
                let received = sidecar
                    .0
                    .recv_event(Duration::from_secs(2))
                    .expect("fake sidecar receives and holds a queued request");
                assert!(
                    received["eventId"]
                        .as_str()
                        .unwrap()
                        .starts_with("held:req_")
                );
                held_requests.push((held, result_rx));
            }

            let updated = set_group_permission_with_sidecar(
                &database.pool,
                &sender,
                &sidecar,
                SetGroupPermissionRequest {
                    account_id: "fixture-zalo".to_owned(),
                    group_id: "group-1".to_owned(),
                    role: "SOURCE".to_owned(),
                    enabled: true,
                    notes: Some("Owner approved fixture source intake".to_owned()),
                    expires_at: Some("2035-01-01T00:00:00Z".to_owned()),
                },
            )
            .await
            .expect("persist permission without touching the Telegram child");
            assert_eq!(updated["role"], "SOURCE");
            assert_eq!(updated["enabled"], true);
            assert!(matches!(
                handle.request(
                    "SEND_MESSAGE",
                    Some("fixture-account"),
                    Some("TELEGRAM"),
                    json!({}),
                    None,
                ),
                Err(crate::sidecar::SidecarError::Backpressure)
            ));
            for (_, result_rx) in &held_requests {
                assert!(
                    matches!(
                        result_rx.try_recv(),
                        Err(std::sync::mpsc::TryRecvError::Empty)
                    ),
                    "pending shared child requests must remain alive"
                );
            }
            for (held, result_rx) in held_requests {
                held.join().expect("pending request worker exits");
                result_rx
                    .try_recv()
                    .expect("the original queued request completes on the same child")
                    .expect("fake sidecar acknowledges the original request");
            }
            assert!(handle.heartbeat().expect("healthy child remains").ok);
            manager.stop().expect("stop fake sidecar");
        });
    }

    #[test]
    fn report_profile_delete_requires_credential_revocation() {
        let db = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            sqlx::query("INSERT INTO affiliate_profiles (id,name,affiliate_id,default_sub_id,created_at)
                         VALUES ('profile','Fixture','9001','default','2026-01-01T00:00:00Z')")
                .execute(&db.pool).await.unwrap();
            sqlx::query("INSERT INTO shopee_report_grants VALUES
                         ('profile','9001','secure-store://fixture','2026-01-01T00:00:00Z',1)")
                .execute(&db.pool).await.unwrap();
            let error = delete_affiliate_profile_without_report_credential(&db.pool,"profile")
                .await.unwrap_err();
            assert_eq!(error.code,"SHOPEE_REPORT_GRANT_EXISTS");
            sqlx::query("UPDATE shopee_report_grants SET enabled=0")
                .execute(&db.pool).await.unwrap();
            assert_eq!(delete_affiliate_profile_without_report_credential(&db.pool,"profile")
                .await.unwrap_err().code,"SHOPEE_REPORT_GRANT_EXISTS");
            sqlx::query("DELETE FROM shopee_report_grants").execute(&db.pool).await.unwrap();
            assert!(delete_affiliate_profile_without_report_credential(&db.pool,"profile").await.unwrap());
        });
    }

    fn local_activity_range() -> LocalActivitySummaryRequest {
        LocalActivitySummaryRequest {
            from: "2026-12-01T17:00:00Z".to_owned(),
            to: "2026-12-02T17:00:00+00:00".to_owned(),
        }
    }

    #[test]
    fn local_activity_summary_counts_only_persisted_queue_provenance_in_range() {
        let db = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let events = [
                ("PENDING_REVIEW", "QUEUED", "broadcast_approved"),
                ("PENDING_REVIEW", "APPROVED", "review_approved"),
                ("APPROVED", "QUEUED", "approved_for_queue"),
                ("QUEUED", "SENT", "mock_send_completed"),
                ("SENDING", "SENT", "provider_acknowledged"),
                ("UNKNOWN", "SENT", "operator_confirmed_sent"),
                ("SENDING", "FAILED", "provider_confirmed_failure"),
                ("UNKNOWN", "FAILED", "operator_confirmed_not_sent"),
                ("SENDING", "UNKNOWN", "lease_expired"),
                ("SENDING", "UNKNOWN", "send_outcome_unknown"),
                ("SENDING", "SENT", "unrecognized_source"),
            ];
            for (index, (prior, status, cause)) in events.into_iter().enumerate() {
                sqlx::query(
                    "INSERT INTO activity_events(id,severity,component,event_type,message,details,created_at,cause)
                     VALUES(?,'INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture',?, '2026-12-01T17:00:00.000000000Z',?)",
                )
                .bind(format!("transition-{index}"))
                .bind(json!({"outcome": prior, "status": status}).to_string())
                .bind(cause)
                .execute(&db.pool)
                .await
                .unwrap();
            }
            sqlx::query(
                r#"INSERT INTO activity_events(id,severity,component,event_type,message,details,created_at,cause)
                   VALUES
                     ('before','INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture','{"outcome":"SENDING","status":"SENT"}',
                       '2026-12-01T16:59:59.999999999Z','provider_acknowledged'),
                     ('last','INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture','{"outcome":"QUEUED","status":"SENT"}',
                       '2026-12-02T16:59:59.999999999Z','mock_send_completed'),
                     ('after','INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture','{"outcome":"SENDING","status":"SENT"}',
                       '2026-12-02T17:00:00.000000000Z','provider_acknowledged'),
                     ('http','INFO','QUEUE','HTTP_REQUEST','Fixture','{"outcome":"SENDING","status":"SENT","clicks":72}',
                       '2026-12-01T17:00:00.000000000Z','provider_acknowledged'),
                     ('broken','INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture','{broken',
                       '2026-12-01T17:00:00.000000000Z','provider_acknowledged')"#,
            )
            .execute(&db.pool)
            .await
            .unwrap();

            let summary = read_local_activity_summary(&db.pool, local_activity_range())
                .await
                .unwrap();
            assert_eq!(
                summary,
                LocalActivitySummary {
                    approved: 2,
                    sent: 2,
                    simulated: 2,
                    failed: 2,
                    unknown: 2
                },
            );
        });
    }

    #[test]
    fn local_activity_summary_does_not_mix_same_size_journals_during_replacement() {
        let db = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let insert_rows =
                "WITH RECURSIVE fixture(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM fixture WHERE n < 201)
                 INSERT INTO activity_events(id,severity,component,event_type,message,details,created_at,cause)
                 SELECT ? || n,'INFO','QUEUE','JOB_STATUS_TRANSITION','Fixture',?,
                        '2026-12-01T18:00:00.000000000Z',? FROM fixture";
            sqlx::query(insert_rows)
                .bind("before-")
                .bind(json!({"outcome": "PENDING_REVIEW", "status": "APPROVED"}).to_string())
                .bind("review_approved")
                .execute(&db.pool)
                .await
                .unwrap();

            let mut replacement = db.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
            sqlx::query("DELETE FROM activity_events")
                .execute(&mut *replacement)
                .await
                .unwrap();
            sqlx::query(insert_rows)
                .bind("after-")
                .bind(json!({"outcome": "SENDING", "status": "SENT"}).to_string())
                .bind("provider_acknowledged")
                .execute(&mut *replacement)
                .await
                .unwrap();

            let during = read_local_activity_summary(&db.pool, local_activity_range())
                .await
                .unwrap();
            assert_eq!((during.approved, during.sent), (201, 0));
            replacement.commit().await.unwrap();

            let after = read_local_activity_summary(&db.pool, local_activity_range())
                .await
                .unwrap();
            assert_eq!((after.approved, after.sent), (0, 201));
        });
    }

    #[test]
    fn local_activity_summary_requires_a_nonempty_utc_range() {
        let db = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let empty_db = read_local_activity_summary(&db.pool, local_activity_range())
                .await
                .unwrap();
            assert_eq!(
                empty_db,
                LocalActivitySummary {
                    approved: 0,
                    sent: 0,
                    simulated: 0,
                    failed: 0,
                    unknown: 0
                },
            );

            for to in [
                "2026-12-01T17:00:00.000000000Z",
                "2026-12-01T16:59:59.999999999Z",
                "2026-12-01T17:00:00+07:00",
                "2026-02-30T17:00:00Z",
            ] {
                let mut request = local_activity_range();
                request.to = to.to_owned();
                let error = read_local_activity_summary(&db.pool, request)
                    .await
                    .unwrap_err();
                assert_eq!(error.code, "VALIDATION_FAILED");
            }
        });
    }

    async fn seed_mock_account(pool: &SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO accounts (id, channel, display_name, is_test_account, created_at) \
             VALUES (?, 'MOCK', 'P05-T05 fixture', 1, '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .execute(pool)
        .await
        .expect("insert mock account fixture");
    }

    async fn seed_source_group(
        pool: &SqlitePool,
        id: &str,
        account_id: &str,
        group_id: &str,
        role: &str,
        enabled: bool,
        expires_at: &str,
    ) {
        sqlx::query(
            "INSERT INTO group_permissions \
             (id, channel, account_id, group_id, group_name, role, enabled, authorized_at, expires_at) \
             VALUES (?, 'MOCK', ?, ?, 'P05-T05 fixture', ?, ?, '2026-01-01T00:00:00Z', ?)",
        )
        .bind(id)
        .bind(account_id)
        .bind(group_id)
        .bind(role)
        .bind(i64::from(enabled))
        .bind(expires_at)
        .execute(pool)
        .await
        .expect("insert source permission fixture");
    }

    async fn seed_mock_route(pool: &SqlitePool, id: &str, source: &str, destination: &str) {
        sqlx::query(
            "INSERT INTO routes (id, name, source_channel, source_group_id, destination_channel, \
             destination_group_id, mode, enabled, requires_approval, send_pacing_seconds, \
             max_posts_per_hour, created_at, updated_at) \
             VALUES (?, 'P05-T05 fixture', 'MOCK', ?, 'MOCK', ?, 'CROSS_GROUP_REPUBLISH', \
             1, 0, 5, 20, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(source)
        .bind(destination)
        .execute(pool)
        .await
        .expect("insert route fixture");
    }

    async fn seed_reviewable_deal(pool: &SqlitePool, id: &str) {
        let route_id = format!("route-{id}");
        seed_mock_route(pool, &route_id, "source", "destination").await;
        sqlx::query(
            "INSERT INTO deals(id,raw_url,canonical_url,shop_id,item_id,attribution,status,created_at,updated_at) \
             VALUES(?, 'https://shopee.vn/product-i.501.601?sub_id=untrusted-source-value', \
             'https://shopee.vn/product-i.501.601', '501', '601', 'UNVERIFIED', 'NEEDS_REVIEW', \
             '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .execute(pool)
        .await
        .expect("insert reviewable deal fixture");
        sqlx::query(
            "INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id, \
             destination_group_id,status,payload_text,created_at,updated_at) \
             VALUES(?,?,?,'MOCK','mock-account','destination','PENDING_REVIEW','fixture', \
             '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        )
        .bind(format!("job-{id}"))
        .bind(id)
        .bind(route_id)
        .execute(pool)
        .await
        .expect("insert pending review job fixture");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn restore_with_shopee_credential_preserves_sender_and_sidecar() {
        use crate::{
            pipeline::ingest::sidecar_events::Worker,
            queue::sender::SenderControl,
            reports::ReportOperations,
            sidecar::{SidecarConfig, SidecarManager},
        };

        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let pool = &database.pool;
            // Restore would remove this local profile if it accidentally reached the copy.
            let backup = crate::backup::create_backup(pool, &database.path)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO affiliate_profiles (id,name,affiliate_id,default_sub_id,created_at)
                 VALUES ('local-profile','Local only','9001','default','2026-01-01T00:00:00Z')",
            )
            .execute(pool)
            .await
            .unwrap();
            let reference = "secure-store://local-shopee-fixture";
            sqlx::query(
                "INSERT INTO shopee_report_grants VALUES ('local-profile','9001',?,'2026-01-01T00:00:00Z',1)",
            )
            .bind(reference)
            .execute(pool)
            .await
            .unwrap();

            let mut config = SidecarConfig::new("node");
            config.args = vec![
                "-e".into(),
                r#"
                const input = require('node:readline').createInterface({ input: process.stdin });
                input.on('line', (line) => {
                    const request = JSON.parse(line);
                    console.log(JSON.stringify({v:1,requestId:request.id,ok:true,
                        result:{pid:process.pid}}));
                });
            "#
                .into(),
            ];
            config.heartbeat_interval = Duration::from_secs(60);
            let manager = SidecarManager::spawn(config).unwrap();
            let sidecar = manager.handle();
            let sender = SenderControl::fail_closed();
            let inbound = Worker::start(pool.clone(), sidecar.clone(), sender.clone());
            let pid = sidecar.heartbeat().unwrap().result.unwrap()["pid"].clone();
            queue::sender::set_pause_state(pool, &sender, false)
                .await
                .unwrap();
            queue::sender::set_send_gate(pool, &sender, true)
                .await
                .unwrap();

            let reports = ReportOperations::default();
            for enabled in [1_i64, 0_i64] {
                sqlx::query("UPDATE shopee_report_grants SET enabled=?")
                    .bind(enabled)
                    .execute(pool)
                    .await
                    .unwrap();
                let refusal = restore_database_quiesced(
                    pool,
                    &database.path,
                    &backup.id,
                    &sidecar,
                    &inbound,
                    &sender,
                    &reports,
                )
                .await
                .unwrap_err();
                assert_eq!(refusal.code, "SHOPEE_REPORT_REVOKE_BEFORE_RESTORE");
                assert!(sender.can_send());
                let persisted: String = sqlx::query_scalar(
                    "SELECT json_value FROM app_settings WHERE key='send_enabled'",
                )
                .fetch_one(pool)
                .await
                .unwrap();
                assert_eq!(persisted, "true");
                assert_eq!(sidecar.heartbeat().unwrap().result.unwrap()["pid"], pid);
                let local: (String, String, i64) = sqlx::query_as(
                    "SELECT p.name,g.credential_ref,g.enabled FROM affiliate_profiles p
                     JOIN shopee_report_grants g ON g.profile_id=p.id WHERE p.id='local-profile'",
                )
                .fetch_one(pool)
                .await
                .unwrap();
                assert_eq!(local, ("Local only".into(), reference.into(), enabled));
            }
        });
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn restore_waits_for_telegram_preflight_and_retires_live_listener() {
        use crate::{
            groups::record_telegram_poll_checkpoint,
            pipeline::{ingest::sidecar_events::Worker, permissions::check_source_permission},
            queue::{
                QueueJob, QueueState,
                sender::{ProviderOutcome, ProviderSender, SenderControl},
            },
            sidecar::{SidecarConfig, SidecarManager},
        };
        use std::sync::{Mutex, mpsc};
        use tokio::{sync::Notify, time::timeout};

        struct WaitingPreflight {
            started: Arc<Notify>,
            release: Mutex<mpsc::Receiver<()>>,
        }
        impl ProviderSender for WaitingPreflight {
            fn send(
                &self,
                job: &QueueJob,
                grant: Option<(crate::pipeline::permissions::TelegramSendPermission, i64)>,
            ) -> ProviderOutcome {
                assert_eq!(job.destination_account_id, "telegram:42");
                assert!(grant.unwrap().0.expires_at_ms.is_some());
                self.started.notify_one();
                self.release
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap();
                ProviderOutcome::TelegramPollNotReady
            }
        }

        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let pool = &database.pool;
            let now_ms = queue::current_time_ms();
            let account = "telegram:42";
            let job = "job-restore-live";
            sqlx::query(
                "INSERT INTO accounts(id,channel,display_name,status,secret_ref,created_at)
                VALUES(?,'TELEGRAM','Fixture','ONLINE','secure-store://fixture',datetime('now'))",
            )
            .bind(account)
            .execute(pool)
            .await
            .unwrap();
            sqlx::query("INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at,notes)
                VALUES('grant','TELEGRAM',?,'-101','Fixture','BIDIRECTIONAL',1,
                    '2026-01-01T00:00:00Z',strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'),'Offline grant')")
                .bind(account).execute(pool).await.unwrap();
            seed_reviewable_deal(pool, "restore-live").await;
            sqlx::query("UPDATE routes SET destination_channel='TELEGRAM',destination_group_id='-101' WHERE id='route-restore-live'")
                .execute(pool).await.unwrap();
            sqlx::query("UPDATE jobs SET destination_channel='TELEGRAM',destination_account_id=?,destination_group_id='-101',status='QUEUED' WHERE id=?")
                .bind(account).bind(job).execute(pool).await.unwrap();
            record_telegram_poll_checkpoint(pool, account, now_ms)
                .await
                .unwrap();
            let backup = crate::backup::create_backup(pool, &database.path)
                .await
                .unwrap();

            // Emits one observed group on subscribe and another on demand from the old child.
            let mut config = SidecarConfig::new("node");
            config.args = vec!["-e".into(), r#"
                const input = require('node:readline').createInterface({ input: process.stdin });
                input.on('line', (line) => {
                    const request = JSON.parse(line);
                    const scope = {v:1,accountId:'telegram:42',channel:'TELEGRAM'};
                    if (request.op === 'START_LISTENING' && request.payload.fresh) {
                        console.log(JSON.stringify({...scope,eventId:'fixture:check',kind:'TELEGRAM_POLL_CHECKPOINT',
                            payload:{phase:'CHECK',started_at_ms:Date.now()}}));
                    } else {
                        const group = { START_LISTENING: '-102', LIST_GROUPS: '-103' }[request.op];
                        if (group) console.log(JSON.stringify({...scope,eventId:`fixture:${group}`,
                            kind:'GROUP_UPSERTED',payload:{group_id:group,name:'Fixture',is_direct:false}}));
                    }
                    console.log(JSON.stringify({v:1,requestId:request.id,ok:true,
                        result:{pid:process.pid,acknowledged:true}}));
                });
            "#.into()];
            config.heartbeat_interval = Duration::from_secs(60);
            let manager = SidecarManager::spawn(config).unwrap();
            let sidecar = manager.handle();
            let sender = SenderControl::fail_closed();
            let inbound = Worker::start(pool.clone(), sidecar.clone(), sender.clone());
            let response = sidecar
                .request(
                    "START_LISTENING",
                    Some(account),
                    Some("TELEGRAM"),
                    json!({}),
                    None,
                )
                .unwrap();
            let old_pid = response.result.unwrap()["pid"].clone();
            timeout(Duration::from_secs(3), async {
                while sqlx::query_scalar::<_, i64>(
                    "SELECT COUNT(*) FROM group_permissions WHERE group_id='-102'",
                )
                .fetch_one(pool)
                .await
                .unwrap()
                    == 0
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            queue::sender::set_pause_state(pool, &sender, false)
                .await
                .unwrap();
            queue::sender::set_send_gate(pool, &sender, true)
                .await
                .unwrap();
            let started = Arc::new(Notify::new());
            let (resume, release) = mpsc::channel();
            let send = tauri::async_runtime::spawn({
                let pool = pool.clone();
                let sender = sender.clone();
                let fake = Arc::new(WaitingPreflight {
                    started: started.clone(),
                    release: Mutex::new(release),
                });
                async move { queue::sender::process_next(&pool, &sender, fake, now_ms).await }
            });
            timeout(Duration::from_secs(3), started.notified())
                .await
                .unwrap();

            let restore = tauri::async_runtime::spawn({
                let (pool, path, sidecar, inbound, sender) = (
                    pool.clone(),
                    database.path.clone(),
                    sidecar.clone(),
                    inbound.clone(),
                    sender.clone(),
                );
                async move {
                    restore_database_quiesced(
                        &pool,
                        &path,
                        &backup.id,
                        &sidecar,
                        &inbound,
                        &sender,
                        &crate::reports::ReportOperations::default(),
                    )
                    .await
                }
            });
            assert!(
                timeout(Duration::from_millis(200), async {
                    loop {
                        let result =
                            timeout(Duration::from_millis(25), inbound.exclusive_ingest()).await;
                        if result.is_err() {
                            break;
                        }
                        tokio::task::yield_now().await;
                    }
                })
                .await
                .is_ok(),
                "restore should fence inbound events before waiting for send"
            );
            assert_eq!(
                queue::get_job(pool, job).await.unwrap().status,
                QueueState::Sending
            );
            let response = sidecar
                .request(
                    "LIST_GROUPS",
                    Some(account),
                    Some("TELEGRAM"),
                    json!({}),
                    None,
                )
                .unwrap();
            assert_eq!(response.result.unwrap()["pid"], old_pid);
            resume.send(()).unwrap();
            assert_eq!(
                send.await.unwrap().unwrap(),
                queue::sender::SendStep::Deferred {
                    job_id: job.to_owned()
                }
            );
            assert_eq!(restore.await.unwrap().unwrap(), 1);
            assert!(!sender.can_send());

            let new_pid = timeout(Duration::from_secs(3), async {
                loop {
                    if let Ok(result) = sidecar.heartbeat() {
                        break result.result.unwrap()["pid"].clone();
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            assert_ne!(new_pid, old_pid);
            assert!(
                !check_source_permission(pool, account, ChannelType::Telegram, "-101")
                    .await
                    .unwrap()
                    .allowed
            );
            sidecar
                .request(
                    "START_LISTENING",
                    Some(account),
                    Some("TELEGRAM"),
                    json!({"fresh":true}),
                    None,
                )
                .unwrap();
            timeout(Duration::from_secs(3), async {
                while sqlx::query_scalar::<_, String>(
                    "SELECT role FROM group_permissions WHERE id='grant'",
                )
                .fetch_one(pool)
                .await
                .unwrap()
                    != "UNAUTHORIZED"
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            inbound.stop().await.unwrap();
            manager.stop().unwrap();
            let late_groups: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM group_permissions WHERE group_id IN ('-102','-103')",
            )
            .fetch_one(pool)
            .await
            .unwrap();
            assert_eq!(late_groups, 0);
            assert_eq!(
                sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM health_store")
                    .fetch_one(pool)
                    .await
                    .unwrap(),
                0
            );
        });
    }

    async fn seed_affiliate_profile(
        pool: &SqlitePool,
        id: &str,
        enabled: bool,
        converter_mode: &str,
    ) -> AffiliateProfile {
        AffiliateProfileRepository::new(pool.clone())
            .create(NewAffiliateProfile {
                id: id.to_owned(),
                name: "Fixture profile".to_owned(),
                marketplace: "SHOPEE".to_owned(),
                affiliate_id: "123456".to_owned(),
                default_sub_id: "bonbon_fixture_1".to_owned(),
                converter_mode: converter_mode.to_owned(),
                enabled,
                is_default: false,
            })
            .await
            .expect("insert affiliate profile fixture")
    }

    fn fixture_conversion_result(payload: Value) -> Value {
        let original = payload["originalUrl"].as_str().unwrap();
        let affiliate_id = payload["affiliateId"].as_str().unwrap();
        let sub_id = payload["subId"].as_str().unwrap();
        json!({
            "ok": true,
            "data": {
                "mode": "DRAFT_AN_REDIR",
                "status": "READY",
                "generated": {
                    "originalUrl": original,
                    "canonicalUrl": original,
                    "affiliateUrl": format!(
                        "https://s.shopee.vn/an_redir?origin_link={}&affiliate_id={}&sub_id={}",
                        form_url_encode(original), affiliate_id, sub_id
                    ),
                    "attribution": "UNVERIFIED"
                }
            }
        })
    }

    #[test]
    fn rejects_malformed_ids_and_bounds() {
        assert!(validate_id("ok-id.1").is_ok());
        assert!(validate_id("bad id").is_err());
        assert!(validate_id(&"x".repeat(129)).is_err());
        assert!(page(Some(201), Some(0)).is_err());
        assert!(valid_hhmm("23:59"));
        assert!(!valid_hhmm("24:00"));
        assert!(
            !valid_hhmm("aébc"),
            "non-ASCII invalid input must not panic"
        );
    }

    #[test]
    fn profile_validation_rejects_invalid_affiliate_ids_and_sub_ids() {
        assert!(validate_affiliate_profile_fields(
            "Fixture",
            "SHOPEE",
            "123456",
            "valid_sub-1",
            "DRAFT_AN_REDIR"
        )
        .is_ok());
        assert!(validate_affiliate_profile_fields(
            "Fixture",
            "SHOPEE",
            "affiliate-123",
            "valid_sub-1",
            "DRAFT_AN_REDIR"
        )
        .is_err());
        assert!(validate_affiliate_profile_fields(
            "Fixture",
            "SHOPEE",
            "123456",
            "bad sub id",
            "DRAFT_AN_REDIR"
        )
        .is_err());
    }

    #[test]
    fn deal_conversion_uses_the_stored_canonical_url_and_is_idempotent() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_reviewable_deal(&database.pool, "convert-success").await;
            seed_affiliate_profile(&database.pool, "profile-success", true, "DRAFT_AN_REDIR").await;
            let converted = convert_deal_inner(
                &database.pool,
                "convert-success",
                "profile-success",
                |payload| async move { Ok(fixture_conversion_result(payload)) },
            )
            .await
            .expect("eligible reviewable deal converts");
            assert_eq!(
                converted["canonical_url"],
                "https://shopee.vn/product-i.501.601"
            );
            assert_eq!(converted["sub_id"], "bonbon_fixture_1");
            assert_eq!(converted["attribution"], "UNVERIFIED");
            assert!(!converted["affiliate_url"]
                .as_str()
                .unwrap()
                .contains("untrusted-source-value"));

            let retried = convert_deal_inner(
                &database.pool,
                "convert-success",
                "profile-success",
                |_| async {
                    Err(AppError::validation(
                        "converter must not be called on retry",
                    ))
                },
            )
            .await
            .expect("same conversion retry returns the already persisted result");
            assert_eq!(retried["affiliate_url"], converted["affiliate_url"]);
            assert_eq!(retried["sub_id"], converted["sub_id"]);
        });
    }

    #[test]
    fn disabled_or_invalid_profile_fails_before_sidecar_conversion() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_reviewable_deal(&database.pool, "convert-disabled").await;
            seed_affiliate_profile(&database.pool, "profile-disabled", false, "DRAFT_AN_REDIR")
                .await;
            let called = Arc::new(AtomicBool::new(false));
            let called_by_converter = called.clone();
            let result = convert_deal_inner(
                &database.pool,
                "convert-disabled",
                "profile-disabled",
                move |payload| async move {
                    called_by_converter.store(true, Ordering::SeqCst);
                    Ok(fixture_conversion_result(payload))
                },
            )
            .await;
            assert_eq!(result.unwrap_err().code, "VALIDATION_FAILED");
            assert!(!called.load(Ordering::SeqCst));
            let (affiliate_url, sub_id): (Option<String>, Option<String>) = sqlx::query_as(
                "SELECT affiliate_url,sub_id FROM deals WHERE id='convert-disabled'",
            )
            .fetch_one(&database.pool)
            .await
            .unwrap();
            assert_eq!((affiliate_url, sub_id), (None, None));
        });
    }

    #[test]
    fn tampered_converter_host_or_origin_never_persists_either_value() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_reviewable_deal(&database.pool, "convert-tampered").await;
            seed_affiliate_profile(&database.pool, "profile-tampered", true, "DRAFT_AN_REDIR")
                .await;
            let result = convert_deal_inner(
                &database.pool,
                "convert-tampered",
                "profile-tampered",
                |payload| async move {
                    let mut result = fixture_conversion_result(payload);
                    result["data"]["generated"]["affiliateUrl"] =
                        Value::String("https://evil.invalid/an_redir?sub_id=forged".to_owned());
                    Ok(result)
                },
            )
            .await;
            assert_eq!(result.unwrap_err().code, "VALIDATION_FAILED");

            let (affiliate_url, sub_id): (Option<String>, Option<String>) = sqlx::query_as(
                "SELECT affiliate_url,sub_id FROM deals WHERE id='convert-tampered'",
            )
            .fetch_one(&database.pool)
            .await
            .unwrap();
            assert_eq!((affiliate_url, sub_id), (None, None));

            let profile = AffiliateProfileRepository::new(database.pool.clone())
                .get("profile-tampered")
                .await
                .unwrap()
                .unwrap();
            let snapshot = conversion_snapshot(&database.pool, "convert-tampered")
                .await
                .unwrap();
            let mut tampered_origin = fixture_conversion_result(json!({
                "originalUrl": snapshot.canonical_url,
                "affiliateId": profile.affiliate_id,
                "subId": profile.default_sub_id,
            }));
            tampered_origin["data"]["generated"]["canonicalUrl"] =
                Value::String("https://shopee.vn/product-i.999.999".to_owned());
            assert!(validate_generated_conversion(&tampered_origin, &snapshot, &profile).is_err());
        });
    }

    #[test]
    fn conversion_rechecks_profile_state_and_database_failure_rolls_back_both_fields() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_reviewable_deal(&database.pool, "convert-race").await;
            seed_affiliate_profile(&database.pool, "profile-race", true, "DRAFT_AN_REDIR").await;
            let race_pool = database.pool.clone();
            let raced = convert_deal_inner(
                &database.pool,
                "convert-race",
                "profile-race",
                move |payload| async move {
                    sqlx::query("UPDATE affiliate_profiles SET enabled=0 WHERE id='profile-race'")
                        .execute(&race_pool)
                        .await
                        .unwrap();
                    Ok(fixture_conversion_result(payload))
                },
            )
            .await;
            assert_eq!(raced.unwrap_err().code, "VALIDATION_FAILED");
            let (affiliate_url, sub_id): (Option<String>, Option<String>) =
                sqlx::query_as("SELECT affiliate_url,sub_id FROM deals WHERE id='convert-race'")
                    .fetch_one(&database.pool)
                    .await
                    .unwrap();
            assert_eq!((affiliate_url, sub_id), (None, None));

            sqlx::query("UPDATE affiliate_profiles SET enabled=1 WHERE id='profile-race'")
                .execute(&database.pool)
                .await
                .unwrap();
            sqlx::query("CREATE TRIGGER fail_generated_conversion BEFORE UPDATE OF affiliate_url ON deals BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END")
                .execute(&database.pool)
                .await
                .unwrap();
            let failed = convert_deal_inner(
                &database.pool,
                "convert-race",
                "profile-race",
                |payload| async move { Ok(fixture_conversion_result(payload)) },
            )
            .await;
            assert_eq!(failed.unwrap_err().code, "INTERNAL_ERROR");
            let (affiliate_url, sub_id): (Option<String>, Option<String>) =
                sqlx::query_as("SELECT affiliate_url,sub_id FROM deals WHERE id='convert-race'")
                    .fetch_one(&database.pool)
                    .await
                    .unwrap();
            assert_eq!((affiliate_url, sub_id), (None, None));
        });
    }

    #[test]
    fn telegram_credential_backpressure_is_reported_as_retryable() {
        let response = crate::sidecar::SidecarResponse {
            v: 1,
            request_id: "fixture".to_owned(),
            ok: false,
            result: None,
            error: Some(crate::sidecar::RpcError {
                code: "TELEGRAM_CREDENTIAL_BACKPRESSURE".to_owned(),
                message: "Sidecar connector operation failed.".to_owned(),
                retryable: true,
            }),
        };
        let error = decode_lifecycle_response(response).unwrap_err();
        assert_eq!(error.code, "TELEGRAM_CREDENTIAL_BACKPRESSURE");
        assert!(error.retryable);
    }

    #[test]
    fn app_error_is_structured_and_safe() {
        let error = AppError::validation("bad input");
        let value = serde_json::to_value(error).expect("serializes");
        assert_eq!(value["code"], "VALIDATION_FAILED");
        assert_eq!(value["retryable"], false);
        assert!(value["timestamp"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn persisted_account_status_maps_connection_and_qr_states() {
        assert_eq!(
            account_status_for_connection(ConnectionState::Connected, ChannelType::Telegram),
            AccountStatus::Connecting
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Listening, ChannelType::Telegram),
            AccountStatus::Online
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Connected, ChannelType::Mock),
            AccountStatus::Online
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Listening, ChannelType::Mock),
            AccountStatus::Online
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::QrWait, ChannelType::Mock),
            AccountStatus::QrRequired
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Degraded, ChannelType::Mock),
            AccountStatus::Degraded
        );
    }

    #[test]
    fn connection_snapshot_updates_account_status_and_preserves_account_fields() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let repository = AccountRepository::new(database.pool.clone());
            let account = repository
                .create(crate::db::repositories::NewAccount {
                    id: "lifecycle-account".to_owned(),
                    channel: crate::db::repositories::ChannelType::Mock,
                    external_account_id: Some("external-mock-id".to_owned()),
                    display_name: "Mock lifecycle account".to_owned(),
                    status: AccountStatus::Disconnected,
                    is_test_account: true,
                    secret_ref: None,
                    last_heartbeat: None,
                    last_error: None,
                })
                .await
                .expect("create mock account");
            let snapshot = ConnectionSnapshot {
                schema_version: 1,
                account_id: account.id.clone(),
                channel: "MOCK".to_owned(),
                state: ConnectionState::Listening,
                connected: true,
                listening: true,
                attempt: 1,
                retry_limit: 3,
                qr_expires_at: None,
                last_error: None,
                updated_at: "2026-11-20T00:00:00.000Z".to_owned(),
            };

            persist_connection_snapshot(&database.pool, &account, &snapshot)
                .await
                .expect("persist lifecycle snapshot");
            let updated = repository
                .get(&account.id)
                .await
                .expect("read updated account")
                .expect("account remains present");
            assert_eq!(updated.status, AccountStatus::Online);
            assert_eq!(
                updated.external_account_id.as_deref(),
                Some("external-mock-id")
            );
            assert_eq!(updated.display_name, "Mock lifecycle account");
            assert!(updated.is_test_account);

            let mut foreign_snapshot = snapshot.clone();
            foreign_snapshot.account_id = "different-account".to_owned();
            assert_eq!(
                persist_connection_snapshot(&database.pool, &account, &foreign_snapshot)
                    .await
                    .unwrap_err()
                    .code,
                "INVALID_CONNECTOR_RESPONSE"
            );

            let rotated = SecretService::new_reference();
            sqlx::query("UPDATE accounts SET status = 'DISCONNECTED', secret_ref = ? WHERE id = ?")
                .bind(rotated.as_str())
                .bind(&account.id)
                .execute(&database.pool)
                .await
                .unwrap();
            assert_eq!(
                persist_connection_snapshot(&database.pool, &account, &snapshot)
                    .await
                    .unwrap_err()
                    .code,
                "ACCOUNT_CHANGED"
            );
            assert!(
                !repository
                    .clear_connection_credentials(&account)
                    .await
                    .unwrap()
            );
            let current = repository.get(&account.id).await.unwrap().unwrap();
            assert_eq!(current.status, AccountStatus::Disconnected);
            assert_eq!(current.secret_ref, Some(rotated));
        });
    }

    #[test]
    fn command_input_validation_returns_app_error_without_panicking() {
        tauri::async_runtime::block_on(async {
            let result = validate_login_request(&LoginRequest {
                channel: "NOT_A_CHANNEL".into(),
                account_id: "valid-id".into(),
            });
            let error = result.expect_err("invalid channel must be rejected");
            assert_eq!(error.code, "VALIDATION_FAILED");
            assert!(!error.retryable);
            let long = preview_convert(PreviewConvertRequest {
                input_text: "x".repeat(MAX_TEXT + 1),
                profile_id: None,
            })
            .await;
            assert_eq!(
                long.expect_err("oversized input must be rejected").code,
                "VALIDATION_FAILED"
            );
        });
    }

    #[test]
    fn dry_run_wires_source_permission_and_fails_closed_on_ambiguous_account_mapping() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_mock_route(
                &database.pool,
                "route-dry-run",
                "route-source",
                "route-destination",
            )
            .await;
            let unresolved = dry_run_route_inner(
                &database.pool,
                DryRunRequest {
                    route_id: "route-dry-run".to_owned(),
                    sample_text: "fixture message".to_owned(),
                },
            )
            .await
            .expect("unresolved source mapping returns a dry-run denial");
            assert_eq!(unresolved["matched"], false);
            assert_eq!(unresolved["would_queue"], false);
            assert!(unresolved["reason"]
                .as_str()
                .unwrap()
                .contains("SOURCE_ACCOUNT_UNRESOLVED"));

            seed_mock_account(&database.pool, "route-account-a").await;
            seed_source_group(
                &database.pool,
                "route-permission-a",
                "route-account-a",
                "route-source",
                "SOURCE",
                true,
                "2035-01-01T00:00:00Z",
            )
            .await;
            let allowed = dry_run_route_inner(
                &database.pool,
                DryRunRequest {
                    route_id: "route-dry-run".to_owned(),
                    sample_text: "fixture message".to_owned(),
                },
            )
            .await
            .expect("authorized unique source account runs dry-run");
            assert_eq!(allowed["matched"], true);
            assert_eq!(allowed["would_queue"], true);

            seed_mock_account(&database.pool, "route-account-b").await;
            seed_source_group(
                &database.pool,
                "route-permission-b",
                "route-account-b",
                "route-source",
                "SOURCE",
                true,
                "2035-01-01T00:00:00Z",
            )
            .await;
            let ambiguous = dry_run_route_inner(
                &database.pool,
                DryRunRequest {
                    route_id: "route-dry-run".to_owned(),
                    sample_text: "fixture message".to_owned(),
                },
            )
            .await
            .expect("ambiguous account mapping returns a dry-run denial");
            assert_eq!(ambiguous["matched"], false);
            assert_eq!(ambiguous["would_queue"], false);
            assert!(ambiguous["reason"]
                .as_str()
                .unwrap()
                .contains("SOURCE_ACCOUNT_AMBIGUOUS"));
        });
    }

    #[test]
    fn dry_run_uses_expiry_guard_and_never_queues_expired_source_consent() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            seed_mock_account(&database.pool, "expired-route-account").await;
            seed_source_group(
                &database.pool,
                "expired-route-permission",
                "expired-route-account",
                "expired-source",
                "SOURCE",
                true,
                "2000-01-01T00:00:00Z",
            )
            .await;
            seed_mock_route(&database.pool, "expired-route", "expired-source", "dest").await;
            let result = dry_run_route_inner(
                &database.pool,
                DryRunRequest {
                    route_id: "expired-route".to_owned(),
                    sample_text: "fixture message".to_owned(),
                },
            )
            .await
            .expect("expired consent yields a dry-run denial");
            assert_eq!(result["matched"], false);
            assert_eq!(result["would_queue"], false);
            assert!(result["reason"]
                .as_str()
                .unwrap()
                .contains("SOURCE_CONSENT_EXPIRED"));
        });
    }

    #[test]
    fn group_permission_update_targets_the_account_scoped_group() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            let accounts = AccountRepository::new(database.pool.clone());
            for id in ["account-a", "account-b"] {
                accounts
                    .create(crate::db::repositories::NewAccount {
                        id: id.to_owned(),
                        channel: crate::db::repositories::ChannelType::Mock,
                        external_account_id: None,
                        display_name: "Mock test account".to_owned(),
                        status: AccountStatus::Disconnected,
                        is_test_account: true,
                        secret_ref: None,
                        last_heartbeat: None,
                        last_error: None,
                    })
                    .await
                    .expect("create isolated mock account");
            }

            let groups = GroupRepository::new(database.pool.clone());
            for (id, account_id, name) in [
                ("row-a", "account-a", "First account group"),
                ("row-b", "account-b", "Second account group"),
            ] {
                groups
                    .create(crate::db::repositories::NewGroupPermission {
                        id: id.to_owned(),
                        channel: crate::db::repositories::ChannelType::Mock,
                        account_id: account_id.to_owned(),
                        group_id: "shared-group-id".to_owned(),
                        group_name: name.to_owned(),
                        role: GroupRole::Unauthorized,
                        enabled: false,
                        authorized_at: None,
                        notes: None,
                    })
                    .await
                    .expect("create same provider group ID under separate accounts");
            }

            let sender = queue::sender::SenderControl::fail_closed();
            let missing_expiry = set_group_permission_inner(
                &database.pool,
                &sender,
                SetGroupPermissionRequest {
                    account_id: "account-b".to_owned(),
                    group_id: "shared-group-id".to_owned(),
                    role: "SOURCE".to_owned(),
                    enabled: true,
                    notes: Some("The owner approved source intake".to_owned()),
                    expires_at: None,
                },
            )
            .await
            .expect_err("source consent must include an explicit expiry");
            assert_eq!(missing_expiry.code, "VALIDATION_FAILED");

            let response = set_group_permission_inner(
                &database.pool,
                &sender,
                SetGroupPermissionRequest {
                    account_id: "account-b".to_owned(),
                    group_id: "shared-group-id".to_owned(),
                    role: "SOURCE".to_owned(),
                    enabled: true,
                    notes: Some("The owner approved source intake".to_owned()),
                    expires_at: Some("2030-01-01T00:00:00Z".to_owned()),
                },
            )
            .await
            .expect("update only the requested account's group");
            assert_eq!(response["account_id"], "account-b");
            assert_eq!(response["expires_at"], "2030-01-01T00:00:00Z");
            assert!(response["source_access_reason"].is_null());

            let first = groups
                .get("row-a")
                .await
                .expect("read first account group")
                .expect("first group exists");
            assert_eq!(first.role, GroupRole::Unauthorized);
            assert!(!first.enabled);

            let second = groups
                .get("row-b")
                .await
                .expect("read second account group")
                .expect("second group exists");
            assert_eq!(second.role, GroupRole::Source);
            assert!(second.enabled);
            assert_eq!(
                second.notes.as_deref(),
                Some("The owner approved source intake")
            );
        });
    }

    #[test]
    fn paginated_deal_command_reads_only_isolated_database_and_redacts_query_values() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            sqlx::query("INSERT INTO deals(id,raw_url,canonical_url,affiliate_url,shop_id,item_id,attribution,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind("deal_sample_1")
                .bind("https://shop.example/item?token=do-not-return")
                .bind("https://shop.example/item?session=do-not-return")
                .bind("https://shop.example/aff?api_token=do-not-return")
                .bind("shop-1").bind("item-1").bind("UNVERIFIED").bind("NEEDS_REVIEW")
                .bind("2026-11-17T00:00:00Z").bind("2026-11-17T00:00:00Z")
                .execute(&database.pool).await.expect("seed isolated test database");
            let page = list_deals_inner(
                &database.pool,
                PageFilterRequest {
                    limit: Some(1),
                    offset: Some(0),
                    status: None,
                },
            )
            .await
            .expect("list test deal");
            assert_eq!(page["total"], 1);
            let payload = serde_json::to_string(&page).expect("serialize command response");
            assert!(!payload.contains("do-not-return"));
            assert!(payload.contains("[REDACTED]"));
        });
    }

    #[test]
    fn approve_and_schedule_commands_require_explicit_publish_allow() {
        assert!(require_explicit_publish_allow(true).is_ok());
        assert!(require_explicit_publish_allow(false).is_err());
    }

    #[test]
    fn history_command_rejects_invalid_filters_and_unknown_request_fields() {
        let database = IsolatedDb::new();
        tauri::async_runtime::block_on(async {
            for request in [
                HistoryPageRequest {
                    limit: Some(20),
                    offset: Some(0),
                    source_account_id: None,
                    source_channel: None,
                    source_group_id: None,
                    destination_account_id: None,
                    destination_channel: None,
                    destination_group_id: None,
                    route_id: None,
                    status: Some("RETRYABLE_FAILED".to_owned()),
                    sub_id: None,
                    from: None,
                    to: None,
                },
                HistoryPageRequest {
                    limit: Some(20),
                    offset: Some(0),
                    source_account_id: None,
                    source_channel: None,
                    source_group_id: None,
                    destination_account_id: None,
                    destination_channel: None,
                    destination_group_id: None,
                    route_id: None,
                    status: None,
                    sub_id: Some("*".to_owned()),
                    from: None,
                    to: None,
                },
                HistoryPageRequest {
                    limit: Some(20),
                    offset: Some(0),
                    source_account_id: None,
                    source_channel: None,
                    source_group_id: None,
                    destination_account_id: None,
                    destination_channel: None,
                    destination_group_id: None,
                    route_id: None,
                    status: None,
                    sub_id: None,
                    from: Some("2026-11-22T00:00:00Z".to_owned()),
                    to: Some("2026-11-21T00:00:00Z".to_owned()),
                },
            ] {
                let error = list_jobs_inner(&database.pool, request)
                    .await
                    .expect_err("invalid history filter must fail closed");
                assert_eq!(error.code, "VALIDATION_FAILED");
            }
            assert!(serde_json::from_value::<HistoryPageRequest>(json!({
                "limit": 10,
                "provider_payload": "must-not-be-accepted"
            }))
            .is_err());
        });
    }

    #[test]
    fn history_csv_is_formula_safe_bounded_and_omits_message_payloads() {
        let record = |id: String, last_error: Option<String>| crate::db::audit::HistoryRecord {
            id,
            deal_id: "deal-fixture".to_owned(),
            route_id: "route-fixture".to_owned(),
            source_channel: Some("MOCK".to_owned()),
            source_account_id: Some("account-fixture".to_owned()),
            source_group_id: Some("group-fixture".to_owned()),
            destination_channel: "MOCK".to_owned(),
            destination_account_id: "destination-fixture".to_owned(),
            destination_group_id: "destination-group".to_owned(),
            status: "FAILED".to_owned(),
            sub_id: Some("=2+2".to_owned()),
            payload_text: "fixture caption".to_owned(),
            last_error,
            scheduled_at: None,
            schedule_timezone: None,
            lease_until: None,
            sent_at: None,
            external_sent_message_id: None,
            attempts: 1,
            created_at: "2026-11-21T00:00:00Z".to_owned(),
            updated_at: "2026-11-21T00:00:00Z".to_owned(),
        };
        let (csv, rows, truncated) = render_history_csv(&crate::db::audit::HistoryExport {
            items: vec![record(
                "job-formula".to_owned(),
                Some("=HYPERLINK(\"x\")".to_owned()),
            )],
            total: 1,
            truncated: false,
        });
        assert_eq!(rows, 1);
        assert!(!truncated);
        assert!(csv.contains("'=2+2"));
        assert!(csv.contains("'=HYPERLINK"));
        assert!(!csv.contains("fixture caption"));

        let large = crate::db::audit::HistoryExport {
            items: (0..100)
                .map(|index| record(format!("job-{index}"), Some("x".repeat(60_000))))
                .collect(),
            total: 100,
            truncated: false,
        };
        let (csv, rows, truncated) = render_history_csv(&large);
        assert!(csv.len() <= MAX_HISTORY_CSV_BYTES);
        assert!(rows < 100);
        assert!(truncated);
    }
}
