//! Fail-closed in-group reply planning.
//!
//! This module deliberately has no production ingress or connector call site yet. It prepares
//! and validates an offline reply plan; a future adapter integration must provide a verified
//! reply-reference capability before associating a reply with its source message.

use std::fmt;

use sqlx::SqlitePool;

use crate::{
    db::repositories::ChannelType,
    pipeline::{dedupe::is_own_account_sender, permissions::check_source_permission},
    rules::{self, RouteEngineError, RouteMode, RouteRule},
};

const MAX_REPLY_BYTES: usize = 4_000;
const MAX_AFFILIATE_URL_BYTES: usize = 2_048;
pub const AFFILIATE_DISCLOSURE: &str = "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IncomingReply {
    pub route_id: String,
    pub account_id: String,
    pub channel: ChannelType,
    pub group_id: String,
    pub sender_id: String,
    pub sender_is_self: bool,
    pub sender_is_bot: bool,
    /// Text used only for the stored route's keyword filters; it is never persisted here.
    pub trigger_text: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReplyState {
    Ignored,
    Blocked,
    PendingApproval,
    Ready,
    Approved,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplyPlan {
    pub state: ReplyState,
    pub reason_code: &'static str,
    pub body: Option<String>,
    pub approval_required: bool,
    /// None until an adapter explicitly proves reply-reference semantics.
    pub reply_to_message_id: Option<String>,
}

impl ReplyPlan {
    fn ignored(reason_code: &'static str) -> Self {
        Self {
            state: ReplyState::Ignored,
            reason_code,
            body: None,
            approval_required: false,
            reply_to_message_id: None,
        }
    }

    fn blocked(reason_code: &'static str) -> Self {
        Self {
            state: ReplyState::Blocked,
            reason_code,
            body: None,
            approval_required: false,
            reply_to_message_id: None,
        }
    }

    pub fn can_send(&self) -> bool {
        matches!(self.state, ReplyState::Ready | ReplyState::Approved) && self.body.is_some()
    }

    /// Record a separate, explicit approval decision for routes that require review.
    pub fn with_approval(mut self, approved: bool) -> Self {
        if self.state == ReplyState::PendingApproval {
            if approved {
                self.state = ReplyState::Approved;
                self.reason_code = "APPROVAL_GRANTED";
            } else {
                self.state = ReplyState::Blocked;
                self.reason_code = "APPROVAL_DECLINED";
                self.body = None;
            }
        }
        self
    }
}

#[derive(Debug)]
pub enum ReplyModeError {
    Database(sqlx::Error),
}

impl fmt::Display for ReplyModeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(_) => formatter.write_str("could not prepare the in-group reply plan"),
        }
    }
}

impl std::error::Error for ReplyModeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
        }
    }
}

impl From<sqlx::Error> for ReplyModeError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

/// Validate one event against an enabled exact in-group reply route and its account-scoped
/// source consent. It never sends or persists a message. Routes default disabled in the schema,
/// so a user must explicitly enable the route before a plan can become sendable.
pub async fn plan_reply(
    pool: &SqlitePool,
    event: &IncomingReply,
    reply_text: &str,
    affiliate_url: &str,
) -> Result<ReplyPlan, ReplyModeError> {
    if event.sender_is_self {
        return Ok(ReplyPlan::ignored("SELF_MESSAGE"));
    }
    if event.sender_is_bot {
        return Ok(ReplyPlan::ignored("BOT_MESSAGE"));
    }
    if !valid_identifier(&event.route_id)
        || !valid_identifier(&event.account_id)
        || !valid_identifier(&event.group_id)
        || !valid_identifier(&event.sender_id)
    {
        return Ok(ReplyPlan::blocked("INVALID_EVENT"));
    }

    if is_own_account_sender(pool, &event.account_id, &event.sender_id).await? {
        return Ok(ReplyPlan::ignored("OWN_ACCOUNT_ECHO"));
    }

    let source_permission =
        check_source_permission(pool, &event.account_id, event.channel, &event.group_id).await?;
    if !source_permission.allowed {
        let code = source_permission
            .reason
            .map(|reason| reason.code())
            .unwrap_or("SOURCE_PERMISSION_DENIED");
        return Ok(ReplyPlan::blocked(code));
    }

    let Some(row) = sqlx::query("SELECT * FROM routes WHERE id = ?")
        .bind(&event.route_id)
        .fetch_optional(pool)
        .await?
    else {
        return Ok(ReplyPlan::blocked("ROUTE_NOT_FOUND"));
    };
    let Ok(route) = RouteRule::from_row(&row) else {
        return Ok(ReplyPlan::blocked("INVALID_ROUTE_CONFIG"));
    };
    if route.mode != RouteMode::Reply {
        return Ok(ReplyPlan::blocked("IN_GROUP_REPLY_REQUIRED"));
    }
    if route.source.channel != event.channel || route.source.group_id != event.group_id {
        return Ok(ReplyPlan::blocked("SOURCE_MISMATCH"));
    }
    if route.destination.channel != route.source.channel
        || route.destination.group_id != route.source.group_id
    {
        return Ok(ReplyPlan::blocked("REPLY_ENDPOINT_MISMATCH"));
    }

    let dry_run = match rules::dry_run_route(
        pool,
        &event.route_id,
        &event.trigger_text,
        rules::current_local_minute_of_day(),
    )
    .await
    {
        Ok(result) => result,
        Err(RouteEngineError::NotFound) => return Ok(ReplyPlan::blocked("ROUTE_NOT_FOUND")),
        Err(RouteEngineError::Database(error)) => return Err(ReplyModeError::Database(error)),
    };
    let reason_code = reason_code(&dry_run.reason);
    if !dry_run.matched {
        return Ok(ReplyPlan::blocked(reason_code));
    }
    if !dry_run.would_queue && reason_code != "APPROVAL_REQUIRED" {
        return Ok(ReplyPlan::blocked(reason_code));
    }

    let Some(body) = compose_reply_body(reply_text, affiliate_url) else {
        return Ok(ReplyPlan::blocked("INVALID_REPLY_CONTENT"));
    };
    Ok(ReplyPlan {
        state: if reason_code == "APPROVAL_REQUIRED" {
            ReplyState::PendingApproval
        } else {
            ReplyState::Ready
        },
        reason_code,
        body: Some(body),
        approval_required: reason_code == "APPROVAL_REQUIRED",
        // No current provider adapter has a verified reply-to-message capability.
        reply_to_message_id: None,
    })
}

fn reason_code(reason: &str) -> &'static str {
    match reason
        .strip_prefix('[')
        .and_then(|value| value.split_once(']'))
    {
        Some((code, _)) => match code {
            "APPROVAL_REQUIRED" => "APPROVAL_REQUIRED",
            "ROUTE_DISABLED" => "ROUTE_DISABLED",
            "SOURCE_MISMATCH" => "SOURCE_MISMATCH",
            "SOURCE_ACCOUNT_UNRESOLVED" => "SOURCE_ACCOUNT_UNRESOLVED",
            "SOURCE_ACCOUNT_AMBIGUOUS" => "SOURCE_ACCOUNT_AMBIGUOUS",
            "SOURCE_PERMISSION_MISSING" => "SOURCE_PERMISSION_MISSING",
            "SOURCE_PERMISSION_REVOKED" => "SOURCE_PERMISSION_REVOKED",
            "SOURCE_ROLE_REQUIRED" => "SOURCE_ROLE_REQUIRED",
            "SOURCE_PERMISSION_DISABLED" => "SOURCE_PERMISSION_DISABLED",
            "SOURCE_EXPIRY_REQUIRED" => "SOURCE_EXPIRY_REQUIRED",
            "SOURCE_EXPIRY_INVALID" => "SOURCE_EXPIRY_INVALID",
            "SOURCE_CONSENT_EXPIRED" => "SOURCE_CONSENT_EXPIRED",
            "CHANNEL_MISMATCH" => "CHANNEL_MISMATCH",
            "INVALID_ROUTE_CONFIG" => "INVALID_ROUTE_CONFIG",
            "INVALID_ROUTE_FILTER" => "INVALID_ROUTE_FILTER",
            "KEYWORD_FILTER_MISMATCH" => "KEYWORD_FILTER_MISMATCH",
            "INVALID_ROUTE_CAP" => "INVALID_ROUTE_CAP",
            "INVALID_ROUTE_SCHEDULE" => "INVALID_ROUTE_SCHEDULE",
            "LOCAL_TIME_UNAVAILABLE" => "LOCAL_TIME_UNAVAILABLE",
            "LOCAL_TIME_INVALID" => "LOCAL_TIME_INVALID",
            "QUIET_HOURS" => "QUIET_HOURS",
            "RATE_LIMIT_REACHED" => "RATE_LIMIT_REACHED",
            _ => "ROUTE_NOT_ELIGIBLE",
        },
        None => "ROUTE_NOT_ELIGIBLE",
    }
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.len() <= 256
        && !value.chars().any(char::is_control)
}

fn compose_reply_body(reply_text: &str, affiliate_url: &str) -> Option<String> {
    let text = reply_text.trim();
    let url = affiliate_url.trim();
    if text.is_empty()
        || text.len() > MAX_REPLY_BYTES
        || url.is_empty()
        || url.len() > MAX_AFFILIATE_URL_BYTES
        || !url.starts_with("https://")
        || url.chars().any(char::is_whitespace)
        || url.chars().any(char::is_control)
    {
        return None;
    }
    let body = format!("{text}\n\nLiên kết tiếp thị: {url}\n{AFFILIATE_DISCLOSURE}");
    (body.len() <= MAX_REPLY_BYTES).then_some(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    const FUTURE_EXPIRY: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 year')";

    async fn fixture_pool(enabled: bool, requires_approval: bool) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("open mock SQLite database");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("apply local schema migrations");
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at) \
             VALUES('account-mock','MOCK','self-external','Mock','ONLINE',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await
        .expect("insert mock account");
        sqlx::query(&format!(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at) \
             VALUES('permission-mock','MOCK','account-mock','group-mock','Mock Group','BIDIRECTIONAL',1, \
             strftime('%Y-%m-%dT%H:%M:%fZ','now'),{FUTURE_EXPIRY})"
        ))
        .execute(&pool)
        .await
        .expect("insert expiring mock source authorization");
        sqlx::query(
            "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel,destination_group_id, \
             mode,enabled,requires_approval,max_posts_per_hour,created_at,updated_at) \
             VALUES('route-mock','Mock reply','MOCK','group-mock','MOCK','group-mock','IN_GROUP_REPLY',?,?,20, \
             strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .bind(i64::from(enabled))
        .bind(i64::from(requires_approval))
        .execute(&pool)
        .await
        .expect("insert exact mock reply route");
        pool
    }

    fn incoming() -> IncomingReply {
        IncomingReply {
            route_id: "route-mock".to_owned(),
            account_id: "account-mock".to_owned(),
            channel: ChannelType::Mock,
            group_id: "group-mock".to_owned(),
            sender_id: "human-sender".to_owned(),
            sender_is_self: false,
            sender_is_bot: false,
            trigger_text: "please show the offer".to_owned(),
        }
    }

    async fn plan(pool: &SqlitePool, event: &IncomingReply) -> ReplyPlan {
        plan_reply(
            pool,
            event,
            "Offer details are available here.",
            "https://shop.example/affiliate/item-1",
        )
        .await
        .expect("prepare mock reply plan")
    }

    #[tokio::test]
    async fn route_defaults_off_and_authorized_enabled_plan_has_disclosure_no_reference() {
        let pool = fixture_pool(false, false).await;
        let disabled = plan(&pool, &incoming()).await;
        assert_eq!(disabled.state, ReplyState::Blocked);
        assert_eq!(disabled.reason_code, "ROUTE_DISABLED");
        assert!(!disabled.can_send());

        sqlx::query("UPDATE routes SET enabled=1 WHERE id='route-mock'")
            .execute(&pool)
            .await
            .expect("enable route as if clicked by user");
        let enabled = plan(&pool, &incoming()).await;
        assert_eq!(enabled.state, ReplyState::Ready);
        let body = enabled.body.as_deref().expect("preview body");
        assert!(body.contains("https://shop.example/affiliate/item-1"));
        assert!(body.contains(AFFILIATE_DISCLOSURE));
        assert_eq!(enabled.reply_to_message_id, None);
        assert!(enabled.can_send());
    }

    #[tokio::test]
    async fn unowned_group_and_revoked_permission_fail_closed() {
        let pool = fixture_pool(true, false).await;
        let mut wrong_group = incoming();
        wrong_group.group_id = "other-group".to_owned();
        let denied = plan(&pool, &wrong_group).await;
        assert_eq!(denied.state, ReplyState::Blocked);
        assert_eq!(denied.reason_code, "SOURCE_PERMISSION_MISSING");
        assert!(!denied.can_send());

        sqlx::query("UPDATE group_permissions SET role='UNAUTHORIZED' WHERE id='permission-mock'")
            .execute(&pool)
            .await
            .expect("revoke mock permission");
        let revoked = plan(&pool, &incoming()).await;
        assert_eq!(revoked.state, ReplyState::Blocked);
        assert_eq!(revoked.reason_code, "SOURCE_PERMISSION_REVOKED");
    }

    #[tokio::test]
    async fn self_bot_and_account_echoes_are_ignored() {
        let pool = fixture_pool(true, false).await;
        let mut self_event = incoming();
        self_event.sender_is_self = true;
        assert_eq!(plan(&pool, &self_event).await.reason_code, "SELF_MESSAGE");

        let mut bot_event = incoming();
        bot_event.sender_is_bot = true;
        assert_eq!(plan(&pool, &bot_event).await.reason_code, "BOT_MESSAGE");

        let mut echo = incoming();
        echo.sender_id = "self-external".to_owned();
        assert_eq!(plan(&pool, &echo).await.reason_code, "OWN_ACCOUNT_ECHO");
        assert_eq!(plan(&pool, &echo).await.state, ReplyState::Ignored);
    }

    #[tokio::test]
    async fn approval_gate_blocks_mock_sender_until_explicit_approval() {
        let pool = fixture_pool(true, true).await;
        let pending = plan(&pool, &incoming()).await;
        assert_eq!(pending.state, ReplyState::PendingApproval);
        assert_eq!(pending.reason_code, "APPROVAL_REQUIRED");
        assert!(pending.approval_required);

        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let before_approval = pending.clone();
        let calls_before = calls.clone();
        assert!(!mock_send_if_ready(&before_approval, move |_| {
            calls_before.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }));
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);

        let approved = pending.clone().with_approval(true);
        assert_eq!(approved.state, ReplyState::Approved);
        let calls_after = calls.clone();
        assert!(mock_send_if_ready(&approved, move |body| {
            assert!(body.contains(AFFILIATE_DISCLOSURE));
            calls_after.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }));
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        let declined = pending.with_approval(false);
        assert_eq!(declined.state, ReplyState::Blocked);
        assert_eq!(declined.reason_code, "APPROVAL_DECLINED");
        assert!(!declined.can_send());
    }

    #[tokio::test]
    async fn wrong_route_kind_and_invalid_affiliate_links_cannot_prepare_replies() {
        let pool = fixture_pool(true, false).await;
        sqlx::query("UPDATE routes SET mode='CROSS_GROUP_REPUBLISH' WHERE id='route-mock'")
            .execute(&pool)
            .await
            .expect("change mock route kind");
        let wrong_kind = plan(&pool, &incoming()).await;
        assert_eq!(wrong_kind.reason_code, "IN_GROUP_REPLY_REQUIRED");

        sqlx::query("UPDATE routes SET mode='IN_GROUP_REPLY' WHERE id='route-mock'")
            .execute(&pool)
            .await
            .expect("restore mock route kind");
        let invalid = plan_reply(
            &pool,
            &incoming(),
            "Offer details",
            "http://shop.example/item",
        )
        .await
        .expect("invalid affiliate link is a blocked plan");
        assert_eq!(invalid.reason_code, "INVALID_REPLY_CONTENT");
        assert!(!invalid.can_send());
    }
}

/// Test-only dispatch boundary. Production does not register or call a sender here.
#[cfg(test)]
fn mock_send_if_ready(plan: &ReplyPlan, mut send: impl FnMut(String) -> Result<(), ()>) -> bool {
    if !plan.can_send() {
        return false;
    }
    let Some(body) = plan.body.clone() else {
        return false;
    };
    send(body).is_ok()
}
