//! Account-scoped source permission checks shared by ingestion and route processing.
//!
//! Every lookup binds account, channel, and group together. Missing, legacy, revoked,
//! disabled, malformed, or expired consent fails closed with a stable reason code.

use sqlx::{Executor, Row, Sqlite, SqlitePool, Transaction, sqlite::SqliteRow};

use crate::db::repositories::ChannelType;

const SOURCE_PERMISSION_QUERY: &str = "SELECT a.channel AS account_channel, \
    gp.channel AS permission_channel, gp.role, gp.enabled, gp.expires_at, \
    CASE \
      WHEN a.channel != ? THEN 'CHANNEL_MISMATCH' \
      WHEN gp.channel IS NULL THEN 'SOURCE_PERMISSION_MISSING' \
      WHEN gp.role = 'UNAUTHORIZED' THEN 'SOURCE_PERMISSION_REVOKED' \
      WHEN gp.role NOT IN ('SOURCE', 'BIDIRECTIONAL') THEN 'SOURCE_ROLE_REQUIRED' \
      WHEN gp.enabled != 1 THEN 'SOURCE_PERMISSION_DISABLED' \
      WHEN gp.expires_at IS NULL THEN 'SOURCE_EXPIRY_REQUIRED' \
      WHEN julianday(gp.expires_at) IS NULL THEN 'SOURCE_EXPIRY_INVALID' \
      WHEN julianday(gp.expires_at) <= julianday('now') THEN 'SOURCE_CONSENT_EXPIRED' \
      ELSE NULL END AS source_access_reason \
    FROM accounts AS a \
    LEFT JOIN group_permissions AS gp \
      ON gp.account_id = a.id AND gp.channel = ? AND gp.group_id = ? \
    WHERE a.id = ?";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SourcePermissionReason {
    AccountMissing,
    ChannelMismatch,
    PermissionMissing,
    PermissionRevoked,
    SourceRoleRequired,
    PermissionDisabled,
    ExpiryRequired,
    ExpiryInvalid,
    ConsentExpired,
}

impl SourcePermissionReason {
    pub const fn code(self) -> &'static str {
        match self {
            Self::AccountMissing => "ACCOUNT_MISSING",
            Self::ChannelMismatch => "CHANNEL_MISMATCH",
            Self::PermissionMissing => "SOURCE_PERMISSION_MISSING",
            Self::PermissionRevoked => "SOURCE_PERMISSION_REVOKED",
            Self::SourceRoleRequired => "SOURCE_ROLE_REQUIRED",
            Self::PermissionDisabled => "SOURCE_PERMISSION_DISABLED",
            Self::ExpiryRequired => "SOURCE_EXPIRY_REQUIRED",
            Self::ExpiryInvalid => "SOURCE_EXPIRY_INVALID",
            Self::ConsentExpired => "SOURCE_CONSENT_EXPIRED",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        Some(match code {
            "ACCOUNT_MISSING" => Self::AccountMissing,
            "CHANNEL_MISMATCH" => Self::ChannelMismatch,
            "SOURCE_PERMISSION_MISSING" => Self::PermissionMissing,
            "SOURCE_PERMISSION_REVOKED" => Self::PermissionRevoked,
            "SOURCE_ROLE_REQUIRED" => Self::SourceRoleRequired,
            "SOURCE_PERMISSION_DISABLED" => Self::PermissionDisabled,
            "SOURCE_EXPIRY_REQUIRED" => Self::ExpiryRequired,
            "SOURCE_EXPIRY_INVALID" => Self::ExpiryInvalid,
            "SOURCE_CONSENT_EXPIRED" => Self::ConsentExpired,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SourcePermissionDecision {
    pub allowed: bool,
    pub reason: Option<SourcePermissionReason>,
}

impl SourcePermissionDecision {
    const fn allow() -> Self {
        Self {
            allowed: true,
            reason: None,
        }
    }

    const fn deny(reason: SourcePermissionReason) -> Self {
        Self {
            allowed: false,
            reason: Some(reason),
        }
    }
}

/// Check source consent for one exact account/channel/group tuple.
///
/// P05-T05 route processing must call this guard and stop when the source account cannot be
/// resolved unambiguously to a single account-scoped tuple.
pub async fn check_source_permission(
    pool: &SqlitePool,
    account_id: &str,
    channel: ChannelType,
    group_id: &str,
) -> Result<SourcePermissionDecision, sqlx::Error> {
    let row = read_permission_row(pool, account_id, channel, group_id).await?;
    decision_from_row(row)
}

/// Ingestion uses the same guard inside the transaction that writes the inbox row, so a
/// concurrent revocation cannot slip between authorization and persistence.
pub async fn check_source_permission_in_transaction(
    transaction: &mut Transaction<'_, Sqlite>,
    account_id: &str,
    channel: ChannelType,
    group_id: &str,
) -> Result<SourcePermissionDecision, sqlx::Error> {
    let row = read_permission_row(&mut **transaction, account_id, channel, group_id).await?;
    decision_from_row(row)
}

async fn read_permission_row<'e, E>(
    executor: E,
    account_id: &str,
    channel: ChannelType,
    group_id: &str,
) -> Result<Option<SqliteRow>, sqlx::Error>
where
    E: Executor<'e, Database = Sqlite>,
{
    sqlx::query(SOURCE_PERMISSION_QUERY)
        .bind(channel.as_db_value())
        .bind(channel.as_db_value())
        .bind(group_id)
        .bind(account_id)
        .fetch_optional(executor)
        .await
}

fn decision_from_row(row: Option<SqliteRow>) -> Result<SourcePermissionDecision, sqlx::Error> {
    let Some(row) = row else {
        return Ok(SourcePermissionDecision::deny(
            SourcePermissionReason::AccountMissing,
        ));
    };
    let reason: Option<String> = row.try_get("source_access_reason")?;
    match reason {
        None => Ok(SourcePermissionDecision::allow()),
        Some(code) => Ok(SourcePermissionDecision::deny(
            SourcePermissionReason::from_code(&code)
                .ok_or_else(|| sqlx::Error::Protocol("unknown source permission reason".into()))?,
        )),
    }
}

/// Read-only status reason used by Groups UI serialization and tests.
pub async fn source_permission_status_reason(
    pool: &SqlitePool,
    account_id: &str,
    channel: ChannelType,
    group_id: &str,
) -> Result<Option<SourcePermissionReason>, sqlx::Error> {
    Ok(check_source_permission(pool, account_id, channel, group_id)
        .await?
        .reason)
}
