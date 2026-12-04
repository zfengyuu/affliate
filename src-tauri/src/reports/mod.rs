mod client;
mod store;
#[cfg(test)]
mod tests;

use std::{str::FromStr, time::Duration};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};
use tokio::{
    sync::{Mutex, MutexGuard, oneshot},
    time::Instant,
};
use zeroize::Zeroizing;

use crate::{
    commands::AppError,
    db::repositories::SecretReference,
    security::{SecretService, SecretValue},
};

use client::{Credential, HttpTransport, Reply, Transport, fetch_all};
pub(crate) use store::{has_report_credential, has_report_credentials};

const MAX_RANGE_SECONDS: i64 = 90 * 24 * 60 * 60;
const PAGE_SIZE: u32 = 25;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReportError {
    InvalidInput,
    Permission,
    Busy,
    AlreadyGranted,
    Credential,
    Unavailable,
    Network,
    RateLimited(Duration),
    Provider,
    InvalidResponse,
    Cursor,
    Limit,
    Storage,
}

impl From<sqlx::Error> for ReportError {
    fn from(_: sqlx::Error) -> Self {
        Self::Storage
    }
}

impl From<ReportError> for AppError {
    fn from(error: ReportError) -> Self {
        use ReportError::*;
        let (code, message, retryable) = match error {
            InvalidInput => (
                "VALIDATION_FAILED",
                "Thông tin hồ sơ hoặc khoảng tối đa 90 ngày không hợp lệ.",
                false,
            ),
            Permission => (
                "SHOPEE_REPORT_PERMISSION",
                "Hồ sơ chưa có quyền đọc báo cáo Shopee hoặc Shopee đã từ chối quyền này.",
                false,
            ),
            Busy => (
                "SHOPEE_REPORT_BUSY",
                "Đang xử lý một thao tác báo cáo Shopee. Vui lòng thử lại sau.",
                true,
            ),
            AlreadyGranted => (
                "SHOPEE_REPORT_GRANT_EXISTS",
                "Thu hồi quyền hiện tại của hồ sơ trước khi cấp lại.",
                false,
            ),
            Credential => (
                "SHOPEE_REPORT_CREDENTIAL",
                "Không thể xử lý thông tin xác thực trong kho khóa hệ điều hành. Hãy mở khóa kho hoặc thử thu hồi lại.",
                true,
            ),
            Unavailable => (
                "CONNECTOR_UNAVAILABLE",
                "Kết nối báo cáo Shopee chưa khả dụng.",
                false,
            ),
            Network => (
                "SHOPEE_REPORT_NETWORK",
                "Không thể kết nối Shopee hoặc yêu cầu đã hết thời gian.",
                true,
            ),
            RateLimited(_) => (
                "SHOPEE_REPORT_RATE_LIMITED",
                "Shopee đang giới hạn yêu cầu. Vui lòng chờ trước khi thử lại.",
                true,
            ),
            Provider => (
                "SHOPEE_REPORT_PROVIDER",
                "Shopee từ chối truy vấn báo cáo. Hãy kiểm tra quyền và phạm vi báo cáo.",
                false,
            ),
            InvalidResponse => (
                "SHOPEE_REPORT_RESPONSE",
                "Dữ liệu trả về từ Shopee không hợp lệ. Báo cáo đã lưu vẫn được giữ.",
                false,
            ),
            Cursor => (
                "SHOPEE_REPORT_CURSOR",
                "Phân trang Shopee không còn hợp lệ. Hãy chạy lại đồng bộ.",
                true,
            ),
            Limit => (
                "SHOPEE_REPORT_LIMIT",
                "Báo cáo vượt giới hạn một lượt đồng bộ. Hãy chọn khoảng ngày hẹp hơn nếu có thể.",
                false,
            ),
            Storage => (
                "INTERNAL_ERROR",
                "Không thể đọc hoặc lưu báo cáo Shopee.",
                true,
            ),
        };
        Self {
            code,
            message: message.to_owned(),
            details: None,
            retryable,
            timestamp: now_utc(),
        }
    }
}

fn now_utc() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("current UTC timestamp can be formatted")
}

#[derive(Clone, Copy, Debug)]
struct Range {
    from: i64,
    to: i64,
}

impl Range {
    fn parse(from: &str, to: &str) -> Result<Self, ReportError> {
        fn seconds(value: &str) -> Result<i64, ReportError> {
            if value.len() > 35 {
                return Err(ReportError::InvalidInput);
            }
            let timestamp =
                OffsetDateTime::parse(value, &Rfc3339).map_err(|_| ReportError::InvalidInput)?;
            if timestamp.offset() != UtcOffset::UTC
                || timestamp.nanosecond() != 0
                || timestamp.unix_timestamp() <= 0
            {
                return Err(ReportError::InvalidInput);
            }
            Ok(timestamp.unix_timestamp())
        }
        let from = seconds(from)?;
        let to = seconds(to)?;
        if !(1..=MAX_RANGE_SECONDS).contains(&(to - from)) {
            return Err(ReportError::InvalidInput);
        }
        Ok(Self { from, to })
    }

    fn contains(self, time: i64) -> bool {
        (self.from..self.to).contains(&time)
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Source {
    Conversion,
    Validated,
}

impl Source {
    fn as_str(self) -> &'static str {
        match self {
            Self::Conversion => "CONVERSION",
            Self::Validated => "VALIDATED",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Conversion => "báo cáo chuyển đổi",
            Self::Validated => "báo cáo đã xác thực",
        }
    }

    fn query_name(self) -> &'static str {
        match self {
            Self::Conversion => "conversionReport",
            Self::Validated => "validatedReport",
        }
    }
}

struct SyncSelection {
    range: Range,
    source: Source,
    validation_id: Option<i64>,
}

impl SyncSelection {
    fn new(range: Range, source: Source, validation_id: Option<&str>) -> Result<Self, ReportError> {
        let validation_id = match (source, validation_id) {
            (Source::Conversion, None) => None,
            (Source::Validated, Some(id))
                if id.len() <= 19 && id.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                Some(
                    i64::from_str(id)
                        .ok()
                        .filter(|id| *id > 0)
                        .ok_or(ReportError::InvalidInput)?,
                )
            }
            _ => return Err(ReportError::InvalidInput),
        };
        Ok(Self {
            range,
            source,
            validation_id,
        })
    }
}

trait Credentials: Sync {
    async fn store(
        &self,
        reference: &SecretReference,
        secret: SecretValue,
    ) -> Result<(), ReportError>;
    async fn read(&self, reference: SecretReference) -> Result<SecretValue, ReportError>;
    async fn revoke(&self, reference: SecretReference) -> Result<(), ReportError>;
}

impl Credentials for SecretService {
    async fn store(
        &self,
        reference: &SecretReference,
        secret: SecretValue,
    ) -> Result<(), ReportError> {
        SecretService::store(self, reference, secret)
            .await
            .map_err(|_| ReportError::Credential)
    }

    async fn read(&self, reference: SecretReference) -> Result<SecretValue, ReportError> {
        SecretService::read(self, reference)
            .await
            .map_err(|_| ReportError::Credential)
    }

    async fn revoke(&self, reference: SecretReference) -> Result<(), ReportError> {
        SecretService::revoke(self, reference)
            .await
            .map(|_| ())
            .map_err(|_| ReportError::Credential)
    }
}

#[derive(Default)]
pub(crate) struct ReportOperations {
    // One manual operation at a time also gives all profiles a shared request limit.
    next_request: Mutex<Option<Instant>>,
    profile_changes: Mutex<()>,
}

impl ReportOperations {
    pub(crate) async fn lock_profile_changes(&self) -> MutexGuard<'_, ()> {
        self.profile_changes.lock().await
    }

    pub(crate) async fn lock_restore(
        &self,
        db: &SqlitePool,
    ) -> Result<MutexGuard<'_, ()>, crate::backup::BackupError> {
        let guard = self.lock_profile_changes().await;
        if has_report_credentials(db).await? {
            return Err(crate::backup::BackupError::ShopeeReportCredentialsPresent);
        }
        Ok(guard)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileRequest {
    profile_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantRequest {
    profile_id: String,
    app_id: String,
    app_secret: String,
    consent: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatusRequest {
    profile_id: String,
    from: String,
    to: String,
    page: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncRequest {
    profile_id: String,
    from: String,
    to: String,
    source: Source,
    validation_id: Option<String>,
}

#[derive(Serialize)]
pub struct Done {
    success: bool,
}

#[derive(Serialize)]
pub struct SyncResult {
    received: usize,
    changed: u64,
}

fn validate_profile_id(id: &str) -> Result<(), ReportError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
    {
        return Err(ReportError::InvalidInput);
    }
    Ok(())
}

fn credential_bytes(app_id: String, secret: String) -> Result<SecretValue, ReportError> {
    let secret = Zeroizing::new(secret);
    if app_id.is_empty()
        || app_id.len() > 32
        || !app_id.bytes().all(|byte| byte.is_ascii_digit())
        || secret.is_empty()
        || secret.len() > 512
        || secret
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(ReportError::InvalidInput);
    }
    let mut bytes = Vec::with_capacity(app_id.len() + 1 + secret.len());
    bytes.extend_from_slice(app_id.as_bytes());
    bytes.push(b'\n');
    bytes.extend_from_slice(secret.as_bytes());
    Ok(SecretValue::new(bytes))
}

async fn grant(
    db: &SqlitePool,
    secrets: &impl Credentials,
    id: &str,
    secret: SecretValue,
) -> Result<(), ReportError> {
    let reference = SecretService::new_reference();
    // Reserve a disabled grant before touching the keychain. A crash leaves a reference
    // the user can revoke instead of an untracked keychain entry.
    store::reserve(db, id, &reference).await?;
    let result = async {
        secrets.store(&reference, secret).await?;
        store::enable(db, id, &reference).await
    }
    .await;
    if result.is_err() && secrets.revoke(reference.clone()).await.is_ok() {
        store::remove_grant(db, id, &reference).await?;
    }
    result
}

async fn revoke(db: &SqlitePool, secrets: &impl Credentials, id: &str) -> Result<(), ReportError> {
    if let Some(reference) = store::disable(db, id).await? {
        secrets.revoke(reference.clone()).await?;
        store::remove_grant(db, id, &reference).await?;
    }
    Ok(())
}

struct AuthorizedTransport<'a, T> {
    db: &'a SqlitePool,
    ops: &'a ReportOperations,
    id: &'a str,
    grant: &'a store::Grant,
    transport: &'a T,
}

impl<T: Transport> Transport for AuthorizedTransport<'_, T> {
    async fn send(
        &self,
        body: String,
        authorization: reqwest::header::HeaderValue,
    ) -> Result<Reply, ReportError> {
        // Keep profile changes on the same side of the request boundary as the grant check.
        // Only this page holds the lock; throttling and parsing run without it.
        let _profile = self.ops.lock_profile_changes().await;
        if store::active_grant(self.db, self.id).await? != *self.grant {
            return Err(ReportError::Permission);
        }
        self.transport.send(body, authorization).await
    }
}

async fn sync(
    db: &SqlitePool,
    secrets: &impl Credentials,
    transport: &impl Transport,
    ops: &ReportOperations,
    id: &str,
    selection: SyncSelection,
    next_request: &mut Option<Instant>,
) -> Result<SyncResult, ReportError> {
    let grant = store::active_grant(db, id).await?;
    let secret = secrets.read(grant.reference.clone()).await?;
    let (app_id, secret) = std::str::from_utf8(secret.expose_bytes())
        .ok()
        .and_then(|value| value.split_once('\n'))
        .ok_or(ReportError::Credential)?;
    let credential = Credential { app_id, secret };
    let authorized = AuthorizedTransport {
        db,
        ops,
        id,
        grant: &grant,
        transport,
    };
    let rows = tokio::time::timeout(
        Duration::from_secs(90),
        fetch_all(&authorized, &credential, &selection, next_request),
    )
    .await
    .map_err(|_| ReportError::Limit)??;
    let _profile = ops.lock_profile_changes().await;
    let changed = store::persist(db, id, &grant, &selection, &rows).await?;
    Ok(SyncResult {
        received: rows.len(),
        changed,
    })
}

fn main_window(window: &WebviewWindow) -> Result<(), ReportError> {
    if window.label() != "main" {
        return Err(ReportError::Permission);
    }
    Ok(())
}

#[tauri::command]
pub async fn shopee_report_status(
    window: WebviewWindow,
    request: StatusRequest,
    db: State<'_, SqlitePool>,
) -> Result<store::Status, AppError> {
    main_window(&window)?;
    validate_profile_id(&request.profile_id)?;
    let range = Range::parse(&request.from, &request.to)?;
    Ok(store::status(&db, &request.profile_id, range, request.page).await?)
}

#[tauri::command]
pub async fn grant_shopee_report(
    window: WebviewWindow,
    request: GrantRequest,
    db: State<'_, SqlitePool>,
    secrets: State<'_, SecretService>,
) -> Result<Done, AppError> {
    let credential = credential_bytes(request.app_id, request.app_secret)?;
    main_window(&window)?;
    validate_profile_id(&request.profile_id)?;
    if !request.consent {
        return Err(ReportError::Permission.into());
    }
    let db = db.inner().clone();
    let secrets = secrets.inner().clone();
    // Keep the reservation/compensation running if the WebView navigates away.
    tauri::async_runtime::spawn(async move {
        let ops = window.state::<ReportOperations>();
        let _guard = ops.next_request.try_lock().map_err(|_| ReportError::Busy)?;
        let _profile = ops.lock_profile_changes().await;
        grant(&db, &secrets, &request.profile_id, credential).await
    })
    .await
    .map_err(|_| ReportError::Unavailable)??;
    Ok(Done { success: true })
}

#[tauri::command]
pub async fn revoke_shopee_report(
    window: WebviewWindow,
    request: ProfileRequest,
    db: State<'_, SqlitePool>,
    secrets: State<'_, SecretService>,
) -> Result<Done, AppError> {
    main_window(&window)?;
    validate_profile_id(&request.profile_id)?;
    let db = db.inner().clone();
    let secrets = secrets.inner().clone();
    tauri::async_runtime::spawn(async move {
        let ops = window.state::<ReportOperations>();
        let _guard = ops.next_request.try_lock().map_err(|_| ReportError::Busy)?;
        let _profile = ops.lock_profile_changes().await;
        revoke(&db, &secrets, &request.profile_id).await
    })
    .await
    .map_err(|_| ReportError::Unavailable)??;
    Ok(Done { success: true })
}

#[tauri::command]
pub async fn sync_shopee_report(
    window: WebviewWindow,
    request: SyncRequest,
    db: State<'_, SqlitePool>,
    secrets: State<'_, SecretService>,
    ops: State<'_, ReportOperations>,
) -> Result<Option<SyncResult>, AppError> {
    main_window(&window)?;
    validate_profile_id(&request.profile_id)?;
    let range = Range::parse(&request.from, &request.to)?;
    let selection = SyncSelection::new(range, request.source, request.validation_id.as_deref())?;
    let mut next_request = ops.next_request.try_lock().map_err(|_| ReportError::Busy)?;
    store::active_grant(&db, &request.profile_id).await?;
    let (decision, confirmed) = oneshot::channel();
    let reference = selection
        .validation_id
        .map(|id| format!(" (mã xác thực {id})"))
        .unwrap_or_default();
    window
        .dialog()
        .message(format!(
            "Đọc {}{reference} từ Shopee cho hồ sơ {} trong khoảng UTC từ {} đến trước {}?",
            selection.source.label(),
            request.profile_id,
            request.from,
            request.to
        ))
        .title("Đồng bộ báo cáo Shopee")
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Đồng bộ".into(),
            "Hủy".into(),
        ))
        .show(move |approved| {
            let _ = decision.send(approved);
        });
    if !confirmed.await.unwrap_or(false) {
        return Ok(None);
    }
    // Only native code can make the authenticated request after native approval.
    let transport = HttpTransport::new()?;
    Ok(Some(
        sync(
            &db,
            secrets.inner(),
            &transport,
            &ops,
            &request.profile_id,
            selection,
            &mut next_request,
        )
        .await?,
    ))
}
