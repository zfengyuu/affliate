//! Typed, allowlisted UI-to-core command boundary (IPC B1).
//!
//! Commands return DTOs or structured `AppError` rejections. Database access stays inside this
//! module/repositories; request values are bounded before they reach SQL. Provider connectors
//! remain fail-closed until concrete adapter implementations are available.

pub mod automation;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use tauri::{AppHandle, Manager, State};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

use crate::{
    channels::{ConnectionSnapshot, ConnectionState},
    db::repositories::{
        AccountListFilter, AccountRepository, AccountStatus, GroupListFilter, GroupRepository,
        GroupRole, PageRequest, RepositoryError, UpdateAccount, UpdateGroupPermission,
        UtcTimestamp,
    },
    queue::{self, ManualResolution, QueueError},
    security::SecretService,
    sidecar::{SidecarHandle, SidecarState},
};

const MAX_TEXT: usize = 4_000;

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
        QueueError::InvalidInput => AppError::validation("Dữ liệu công việc không hợp lệ."),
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

#[tauri::command]
pub async fn set_kill_switch(
    request: PausedRequest,
    db: State<'_, SqlitePool>,
    sender: State<'_, queue::sender::SenderControl>,
) -> IpcResult<Value> {
    queue::sender::set_pause_state(&db, &sender, request.paused)
        .await
        .map_err(queue_error)?;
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
pub struct LoginRequest {
    channel: String,
    account_id: String,
}

fn validate_login_request(request: &LoginRequest) -> IpcResult<()> {
    validate_id(&request.account_id)?;
    validate_enum(
        &request.channel,
        &["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"],
        "channel",
    )
}

async fn load_connection_account(
    db: &SqlitePool,
    request: &LoginRequest,
) -> IpcResult<crate::db::repositories::Account> {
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
    Ok(account)
}

fn account_status_for_connection(state: ConnectionState) -> AccountStatus {
    match state {
        ConnectionState::Disconnected | ConnectionState::Stopped => AccountStatus::Disconnected,
        ConnectionState::Connecting | ConnectionState::Reconnecting => AccountStatus::Connecting,
        ConnectionState::QrWait => AccountStatus::QrRequired,
        ConnectionState::Connected | ConnectionState::Listening => AccountStatus::Online,
        ConnectionState::Degraded => AccountStatus::Degraded,
    }
}

async fn persist_connection_snapshot(
    db: &SqlitePool,
    account: &crate::db::repositories::Account,
    snapshot: &ConnectionSnapshot,
) -> IpcResult<()> {
    if snapshot.account_id != account.id || snapshot.channel != account.channel.as_db_value() {
        return Err(AppError::new(
            "INVALID_CONNECTOR_RESPONSE",
            "Tiến trình kết nối trả về trạng thái của tài khoản khác.",
            false,
        ));
    }
    let last_error = snapshot
        .last_error
        .as_ref()
        .map(|error| format!("{}: {}", error.code, error.message));
    AccountRepository::new(db.clone())
        .update(
            &account.id,
            UpdateAccount {
                external_account_id: account.external_account_id.clone(),
                display_name: account.display_name.clone(),
                status: account_status_for_connection(snapshot.state),
                is_test_account: account.is_test_account,
                secret_ref: account.secret_ref.clone(),
                last_heartbeat: account.last_heartbeat.clone(),
                last_error,
            },
        )
        .await
        .map_err(repo_error)?
        .ok_or_else(|| AppError::validation("Không tìm thấy tài khoản."))?;
    Ok(())
}

async fn lifecycle_request(
    sidecar: &SidecarState,
    operation: &'static str,
    account_id: &str,
    channel: &str,
) -> IpcResult<ConnectionSnapshot> {
    let handle: SidecarHandle = sidecar.0.clone();
    let account_id = account_id.to_owned();
    let channel = channel.to_owned();
    let response = tauri::async_runtime::spawn_blocking(move || {
        handle.request(
            operation,
            Some(&account_id),
            Some(&channel),
            json!({}),
            None,
        )
    })
    .await
    .map_err(|_| AppError::unavailable("Tiến trình kết nối không phản hồi. Hãy thử lại."))?
    .map_err(|_| AppError::unavailable("Không thể liên hệ tiến trình kết nối. Hãy thử lại."))?;

    if !response.ok {
        let code = response.error.as_ref().map(|error| error.code.as_str());
        let (safe_code, message, retryable) = match code {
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
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let account = load_connection_account(&db, &request).await?;
    let snapshot =
        lifecycle_request(&sidecar, "CONNECT", &request.account_id, &request.channel).await?;
    persist_connection_snapshot(&db, &account, &snapshot).await?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn start_listening(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let account = load_connection_account(&db, &request).await?;
    let snapshot = lifecycle_request(
        &sidecar,
        "START_LISTENING",
        &request.account_id,
        &request.channel,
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
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
    let account = load_connection_account(&db, &request).await?;
    let snapshot =
        lifecycle_request(&sidecar, "RECONNECT", &request.account_id, &request.channel).await?;
    persist_connection_snapshot(&db, &account, &snapshot).await?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn disconnect_account(
    request: LoginRequest,
    db: State<'_, SqlitePool>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<ConnectionSnapshot> {
    validate_login_request(&request)?;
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
    let _account = load_connection_account(&db, &request).await?;
    lifecycle_request(
        &sidecar,
        "GET_CONNECTION_STATE",
        &request.account_id,
        &request.channel,
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccountIdRequest {
    account_id: String,
}

#[tauri::command]
pub async fn get_ephemeral_qr(request: AccountIdRequest) -> IpcResult<Value> {
    validate_id(&request.account_id)?;
    Err(AppError::unavailable(
        "Không có bộ kết nối đang chạy để cấp mã ghép nối.",
    ))
}

#[tauri::command]
pub async fn logout_account(
    request: AccountIdRequest,
    db: State<'_, SqlitePool>,
    secrets: State<'_, SecretService>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    validate_id(&request.account_id)?;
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
    let update = UpdateAccount {
        external_account_id: account.external_account_id,
        display_name: account.display_name,
        status: AccountStatus::Disconnected,
        is_test_account: account.is_test_account,
        secret_ref: None,
        last_heartbeat: None,
        last_error: None,
    };
    repo.update(&request.account_id, update)
        .await
        .map_err(repo_error)?;
    Ok(json!({"success": true}))
}

#[tauri::command]
pub async fn sync_groups(request: AccountIdRequest) -> IpcResult<Vec<Value>> {
    validate_id(&request.account_id)?;
    Err(AppError::unavailable(
        "Đồng bộ nhóm chưa khả dụng vì connector chưa được triển khai.",
    ))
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
) -> IpcResult<Value> {
    set_group_permission_inner(&db, request).await
}

async fn set_group_permission_inner(
    db: &SqlitePool,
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

async fn list_jobs_inner(db: &SqlitePool, request: PageFilterRequest) -> IpcResult<Value> {
    if let Some(status) = request.status.as_deref() {
        validate_job_status(status)?;
    }
    let p = page(request.limit, request.offset)?;
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM jobs WHERE (? IS NULL OR status = ?)")
            .bind(&request.status)
            .bind(&request.status)
            .fetch_one(db)
            .await
            .map_err(|_| {
                AppError::new(
                    "INTERNAL_ERROR",
                    "Không thể đọc danh sách công việc.",
                    false,
                )
            })?;
    let rows=sqlx::query("SELECT * FROM jobs WHERE (? IS NULL OR status = ?) ORDER BY created_at DESC,id LIMIT ? OFFSET ?").bind(&request.status).bind(&request.status).bind(i64::from(p.limit())).bind(p.offset() as i64).fetch_all(db).await.map_err(|_|AppError::new("INTERNAL_ERROR","Không thể đọc danh sách công việc.",false))?;
    let mut items = Vec::new();
    for row in &rows {
        items.push(
            job_json(row)
                .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))?,
        );
    }
    let has_more = p.offset() + (items.len() as u64) < total as u64;
    Ok(
        json!({"items":items,"total":total,"limit":p.limit(),"offset":p.offset(),"has_more":has_more}),
    )
}

#[tauri::command]
pub async fn list_jobs(request: PageFilterRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    list_jobs_inner(&db, request).await
}

#[tauri::command]
pub async fn get_job(request: IdRequest, db: State<'_, SqlitePool>) -> IpcResult<Value> {
    validate_id(&request.id)?;
    let row = sqlx::query("SELECT * FROM jobs WHERE id=?")
        .bind(request.id)
        .fetch_optional(&*db)
        .await
        .map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))?
        .ok_or_else(|| AppError::validation("Không tìm thấy công việc."))?;
    job_json(&row).map_err(|_| AppError::new("INTERNAL_ERROR", "Không thể đọc công việc.", false))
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
pub struct ExportActivityRequest {
    from: String,
    to: String,
}

#[tauri::command]
pub async fn export_activity(
    request: ExportActivityRequest,
    app: AppHandle,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_text(&request.from, 40, "from")?;
    validate_text(&request.to, 40, "to")?;
    let from = UtcTimestamp::parse(request.from.clone()).map_err(repo_error)?;
    let to = UtcTimestamp::parse(request.to.clone()).map_err(repo_error)?;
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

fn backup_error(error: crate::backup::BackupError) -> AppError {
    match error {
        crate::backup::BackupError::InvalidBackupId
        | crate::backup::BackupError::InvalidDatabase
        | crate::backup::BackupError::InvalidRetention => {
            AppError::validation("Dữ liệu sao lưu hoặc thời hạn lưu trữ không hợp lệ.")
        }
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

#[tauri::command]
pub async fn restore_database(
    request: RestoreDatabaseRequest,
    app: AppHandle,
    db: State<'_, SqlitePool>,
) -> IpcResult<Value> {
    validate_text(&request.backup_id, 36, "backup_id")?;
    let app_data_dir = app.path().app_data_dir().map_err(|_| {
        AppError::new(
            "INTERNAL_ERROR",
            "Không thể xác định thư mục dữ liệu ứng dụng.",
            false,
        )
    })?;
    let disconnected_accounts =
        crate::backup::restore_backup(&db, &app_data_dir, &request.backup_id)
            .await
            .map_err(backup_error)?;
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
        sync::atomic::{AtomicU64, Ordering},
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
            account_status_for_connection(ConnectionState::Connected),
            AccountStatus::Online
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Listening),
            AccountStatus::Online
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::QrWait),
            AccountStatus::QrRequired
        );
        assert_eq!(
            account_status_for_connection(ConnectionState::Degraded),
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
            assert!(
                unresolved["reason"]
                    .as_str()
                    .unwrap()
                    .contains("SOURCE_ACCOUNT_UNRESOLVED")
            );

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
            assert!(
                ambiguous["reason"]
                    .as_str()
                    .unwrap()
                    .contains("SOURCE_ACCOUNT_AMBIGUOUS")
            );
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
            assert!(
                result["reason"]
                    .as_str()
                    .unwrap()
                    .contains("SOURCE_CONSENT_EXPIRED")
            );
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

            let missing_expiry = set_group_permission_inner(
                &database.pool,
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
}
