//! Fail-closed cross-group republish preparation and durable manual-review queueing.
//!
//! The caption is generated from structured deal facts only. Source message text and images are
//! never read into the caption; a queue row links through the deal to its source and route.

use std::fmt;

use sqlx::{Row, Sqlite, SqlitePool, Transaction};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::{
    db::repositories::ChannelType,
    pipeline::permissions::check_source_permission_in_transaction,
    queue::QueueState,
    rules::{RouteMode, RouteRule, validate_route_endpoints},
};

const MAX_ID_BYTES: usize = 256;
const MAX_AFFILIATE_URL_BYTES: usize = 2_048;
const MAX_CAPTION_BYTES: usize = 4_000;
const AFFILIATE_DISCLOSURE: &str = "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RepublishRequest {
    pub route_id: String,
    pub deal_id: String,
    pub source_message_id: String,
    /// Caller-supplied idempotency key; retries cannot create a second publish job.
    pub publish_job_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RepublishJobMetadata {
    pub publish_job_id: String,
    pub deal_id: String,
    pub source_message_id: String,
    pub route_id: String,
    pub source_account_id: String,
    pub source_channel: ChannelType,
    pub source_group_id: String,
    pub destination_account_id: String,
    pub destination_channel: ChannelType,
    pub destination_group_id: String,
    pub status: QueueState,
    pub caption: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RepublishOutcome {
    Blocked { reason_code: &'static str },
    PendingReview(RepublishJobMetadata),
}

#[derive(Debug)]
pub enum RepublishError {
    Database(sqlx::Error),
    Timestamp,
}

impl fmt::Display for RepublishError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(_) => formatter.write_str("could not prepare the republish job"),
            Self::Timestamp => formatter.write_str("could not format the republish timestamp"),
        }
    }
}

impl std::error::Error for RepublishError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Timestamp => None,
        }
    }
}

impl From<sqlx::Error> for RepublishError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Debug, Eq, PartialEq)]
enum AccountMapping {
    Missing,
    Ambiguous,
    Unique(String),
}

/// Verify a cross-group route, source consent and destination opt-in, then durably create one
/// PENDING_REVIEW job. It never sends. All authorization reads and the job insert share a SQLite
/// transaction, and the queued caption is generated exclusively from structured deal fields.
pub async fn queue_republish(
    pool: &SqlitePool,
    request: &RepublishRequest,
) -> Result<RepublishOutcome, RepublishError> {
    if !valid_id(&request.route_id)
        || !valid_id(&request.deal_id)
        || !valid_id(&request.source_message_id)
        || !valid_id(&request.publish_job_id)
    {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "INVALID_REQUEST",
        });
    }

    let mut transaction = pool.begin().await?;
    let Some(route_row) = sqlx::query("SELECT * FROM routes WHERE id = ?")
        .bind(&request.route_id)
        .fetch_optional(&mut *transaction)
        .await?
    else {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "ROUTE_NOT_FOUND",
        });
    };
    let Ok(route) = RouteRule::from_row(&route_row) else {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "INVALID_ROUTE_CONFIG",
        });
    };
    if route.mode != RouteMode::Republish {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "REPUBLISH_ROUTE_REQUIRED",
        });
    }
    if validate_route_endpoints(
        route.source.channel.as_db_value(),
        &route.source.group_id,
        route.destination.channel.as_db_value(),
        &route.destination.group_id,
        "CROSS_GROUP_REPUBLISH",
    )
    .is_err()
    {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "INVALID_ROUTE_ENDPOINTS",
        });
    }
    if !route.enabled {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "ROUTE_DISABLED",
        });
    }

    let source_account = match unique_source_account(
        &mut transaction,
        route.source.channel,
        &route.source.group_id,
    )
    .await?
    {
        AccountMapping::Missing => {
            return Ok(RepublishOutcome::Blocked {
                reason_code: "SOURCE_ACCOUNT_UNRESOLVED",
            });
        }
        AccountMapping::Ambiguous => {
            return Ok(RepublishOutcome::Blocked {
                reason_code: "SOURCE_ACCOUNT_AMBIGUOUS",
            });
        }
        AccountMapping::Unique(account_id) => account_id,
    };
    let source_permission = check_source_permission_in_transaction(
        &mut transaction,
        &source_account,
        route.source.channel,
        &route.source.group_id,
    )
    .await?;
    if !source_permission.allowed {
        return Ok(RepublishOutcome::Blocked {
            reason_code: source_permission
                .reason
                .map(|reason| reason.code())
                .unwrap_or("SOURCE_PERMISSION_DENIED"),
        });
    }

    let destination_account = match unique_destination_account(
        &mut transaction,
        route.destination.channel,
        &route.destination.group_id,
    )
    .await?
    {
        AccountMapping::Missing => {
            return Ok(RepublishOutcome::Blocked {
                reason_code: "DESTINATION_OPT_IN_REQUIRED",
            });
        }
        AccountMapping::Ambiguous => {
            return Ok(RepublishOutcome::Blocked {
                reason_code: "DESTINATION_ACCOUNT_AMBIGUOUS",
            });
        }
        AccountMapping::Unique(account_id) => account_id,
    };

    let Some(deal_row) = sqlx::query(
        "SELECT d.source_message_id, d.affiliate_url, d.price_amount, d.price_currency, \
         sm.account_id AS source_account_id, sm.group_id AS source_group_id, \
         sm.sender_is_self, a.channel AS source_channel \
         FROM deals AS d \
         INNER JOIN source_messages AS sm ON sm.id = d.source_message_id \
         INNER JOIN accounts AS a ON a.id = sm.account_id \
         WHERE d.id = ? AND d.source_message_id = ?",
    )
    .bind(&request.deal_id)
    .bind(&request.source_message_id)
    .fetch_optional(&mut *transaction)
    .await?
    else {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "AUTHORIZED_SOURCE_DEAL_REQUIRED",
        });
    };
    let linked_source_message_id: String = deal_row.try_get("source_message_id")?;
    let linked_source_account_id: String = deal_row.try_get("source_account_id")?;
    let linked_source_group_id: String = deal_row.try_get("source_group_id")?;
    let linked_source_channel: String = deal_row.try_get("source_channel")?;
    let source_is_self: i64 = deal_row.try_get("sender_is_self")?;
    if source_is_self != 0 {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "SELF_SOURCE_MESSAGE",
        });
    }
    if linked_source_message_id != request.source_message_id
        || linked_source_account_id != source_account
        || linked_source_group_id != route.source.group_id
        || linked_source_channel != route.source.channel.as_db_value()
    {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "SOURCE_METADATA_MISMATCH",
        });
    }

    let affiliate_url: Option<String> = deal_row.try_get("affiliate_url")?;
    let price_amount: Option<f64> = deal_row.try_get("price_amount")?;
    let price_currency: Option<String> = deal_row.try_get("price_currency")?;
    let Some(caption) = build_original_caption(
        affiliate_url.as_deref(),
        price_amount,
        price_currency.as_deref(),
    ) else {
        return Ok(RepublishOutcome::Blocked {
            reason_code: "DEAL_FACTS_UNAVAILABLE",
        });
    };

    let now = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|_| RepublishError::Timestamp)?;
    sqlx::query(
        "INSERT INTO jobs (id, deal_id, route_id, destination_channel, destination_account_id, \
         destination_group_id, status, payload_text, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?)",
    )
    .bind(&request.publish_job_id)
    .bind(&request.deal_id)
    .bind(&request.route_id)
    .bind(route.destination.channel.as_db_value())
    .bind(&destination_account)
    .bind(&route.destination.group_id)
    .bind(&caption)
    .bind(&now)
    .bind(&now)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;

    Ok(RepublishOutcome::PendingReview(RepublishJobMetadata {
        publish_job_id: request.publish_job_id.clone(),
        deal_id: request.deal_id.clone(),
        source_message_id: request.source_message_id.clone(),
        route_id: request.route_id.clone(),
        source_account_id: source_account,
        source_channel: route.source.channel,
        source_group_id: route.source.group_id,
        destination_account_id: destination_account,
        destination_channel: route.destination.channel,
        destination_group_id: route.destination.group_id,
        status: QueueState::PendingReview,
        caption,
    }))
}

async fn unique_source_account(
    transaction: &mut Transaction<'_, Sqlite>,
    channel: ChannelType,
    group_id: &str,
) -> Result<AccountMapping, sqlx::Error> {
    let account_ids: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT a.id FROM accounts AS a \
         INNER JOIN group_permissions AS gp ON gp.account_id = a.id \
         WHERE a.channel = ? AND gp.channel = ? AND gp.group_id = ? \
         ORDER BY a.id LIMIT 2",
    )
    .bind(channel.as_db_value())
    .bind(channel.as_db_value())
    .bind(group_id)
    .fetch_all(&mut **transaction)
    .await?;
    Ok(account_mapping(account_ids))
}

async fn unique_destination_account(
    transaction: &mut Transaction<'_, Sqlite>,
    channel: ChannelType,
    group_id: &str,
) -> Result<AccountMapping, sqlx::Error> {
    let account_ids: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT a.id FROM accounts AS a \
         INNER JOIN group_permissions AS gp ON gp.account_id = a.id \
         WHERE a.channel = ? AND gp.channel = ? AND gp.group_id = ? \
           AND gp.enabled = 1 AND gp.role IN ('DESTINATION', 'BIDIRECTIONAL') \
           AND (gp.expires_at IS NULL OR \
                (julianday(gp.expires_at) IS NOT NULL AND julianday(gp.expires_at) > julianday('now'))) \
         ORDER BY a.id LIMIT 2",
    )
    .bind(channel.as_db_value())
    .bind(channel.as_db_value())
    .bind(group_id)
    .fetch_all(&mut **transaction)
    .await?;
    Ok(account_mapping(account_ids))
}

fn account_mapping(account_ids: Vec<String>) -> AccountMapping {
    match account_ids.as_slice() {
        [] => AccountMapping::Missing,
        [account_id] => AccountMapping::Unique(account_id.clone()),
        _ => AccountMapping::Ambiguous,
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.len() <= MAX_ID_BYTES
        && !value.chars().any(char::is_control)
}

fn build_original_caption(
    affiliate_url: Option<&str>,
    price_amount: Option<f64>,
    price_currency: Option<&str>,
) -> Option<String> {
    let url = affiliate_url?.trim();
    if url.is_empty()
        || url.len() > MAX_AFFILIATE_URL_BYTES
        || !url.starts_with("https://")
        || url.chars().any(char::is_whitespace)
        || url.chars().any(char::is_control)
    {
        return None;
    }
    if price_amount.is_some_and(|price| !price.is_finite() || price < 0.0) {
        return None;
    }
    let price = match price_amount {
        Some(value) => format!("{value:.2}"),
        None => "xem giá hiện tại tại trang ưu đãi".to_owned(),
    };
    let currency = price_currency.unwrap_or("VND");
    if currency.len() != 3 || !currency.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return None;
    }

    // Deliberately do not read source raw_text_excerpt, title, or any image field.
    let caption = format!(
        "Ưu đãi được biên soạn mới.\nGiá tham khảo: {price} {currency}.\nXem chi tiết: {url}\n\n{AFFILIATE_DISCLOSURE}"
    );
    (caption.len() <= MAX_CAPTION_BYTES).then_some(caption)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn fixture_pool(source_opt_in: bool, destination_opt_in: bool) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("open temporary mock database");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("apply fixture migrations");
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at) \
             VALUES('account-a','MOCK','external-a','A','ONLINE',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')), \
                   ('account-b','MOCK','external-b','B','ONLINE',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await
        .expect("insert mock source and destination accounts");
        let source_role = if source_opt_in {
            "SOURCE"
        } else {
            "UNAUTHORIZED"
        };
        let destination_role = if destination_opt_in {
            "DESTINATION"
        } else {
            "UNAUTHORIZED"
        };
        sqlx::query(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at) \
             VALUES('permission-a','MOCK','account-a','group-a','A','SOURCE',1, \
               strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'))",
        )
        .execute(&pool)
        .await
        .expect("insert source permission fixture");
        sqlx::query("UPDATE group_permissions SET role=?,enabled=? WHERE id='permission-a'")
            .bind(source_role)
            .bind(i64::from(source_opt_in))
            .execute(&pool)
            .await
            .expect("set source opt-in fixture");
        sqlx::query(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,authorized_at) \
             VALUES('permission-b','MOCK','account-b','group-b','B',?, ?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .bind(destination_role)
        .bind(i64::from(destination_opt_in))
        .execute(&pool)
        .await
        .expect("insert destination opt-in fixture");
        sqlx::query(
            "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel,destination_group_id, \
             mode,enabled,requires_approval,max_posts_per_hour,created_at,updated_at) \
             VALUES('route-a-b','A to B','MOCK','group-a','MOCK','group-b','CROSS_GROUP_REPUBLISH',1,0,20, \
               strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await
        .expect("insert enabled cross-group route");
        sqlx::query(
            "INSERT INTO source_messages(id,account_id,group_id,external_message_id,sender_id,sender_is_self,raw_text_excerpt,content_hash,received_at) \
             VALUES('source-message-a','account-a','group-a','external-message-a','human-a',0, \
               'DO_NOT_COPY_SOURCE_TEXT','source-hash',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await
        .expect("insert source event fixture");
        sqlx::query(
            "INSERT INTO deals(id,source_message_id,raw_url,canonical_url,affiliate_url,shop_id,item_id, \
             price_amount,price_currency,original_caption,edited_caption,status,created_at,updated_at) \
             VALUES('deal-a','source-message-a','https://shop.example/raw','https://shop.example/item', \
               'https://shop.example/affiliate/item','shop-1','item-1',12000,'VND', \
               'DO_NOT_COPY_SOURCE_TEXT','DO_NOT_COPY_SOURCE_TEXT','APPROVED', \
               strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&pool)
        .await
        .expect("insert structured deal fixture");
        pool
    }

    fn request(job_id: &str) -> RepublishRequest {
        RepublishRequest {
            route_id: "route-a-b".to_owned(),
            deal_id: "deal-a".to_owned(),
            source_message_id: "source-message-a".to_owned(),
            publish_job_id: job_id.to_owned(),
        }
    }

    #[tokio::test]
    async fn authorized_a_to_b_creates_original_caption_and_pending_review_metadata() {
        let pool = fixture_pool(true, true).await;
        let outcome = queue_republish(&pool, &request("publish-job-a-b"))
            .await
            .expect("queue mock A to B republish");
        let RepublishOutcome::PendingReview(metadata) = outcome else {
            panic!("authorized A to B should create a manual-review job: {outcome:?}");
        };
        assert_eq!(metadata.status, QueueState::PendingReview);
        assert_eq!(metadata.source_message_id, "source-message-a");
        assert_eq!(metadata.source_account_id, "account-a");
        assert_eq!(metadata.source_group_id, "group-a");
        assert_eq!(metadata.destination_account_id, "account-b");
        assert_eq!(metadata.destination_group_id, "group-b");
        assert!(!metadata.caption.contains("12,000"));
        assert!(metadata.caption.contains("12000.00 VND"));
        assert!(
            metadata
                .caption
                .contains("https://shop.example/affiliate/item")
        );
        assert!(metadata.caption.contains(AFFILIATE_DISCLOSURE));
        assert!(!metadata.caption.contains("DO_NOT_COPY_SOURCE_TEXT"));

        let row = sqlx::query(
            "SELECT j.status,j.route_id,j.destination_account_id,j.destination_group_id, \
                    j.payload_text,d.source_message_id \
             FROM jobs AS j INNER JOIN deals AS d ON d.id=j.deal_id WHERE j.id=?",
        )
        .bind(&metadata.publish_job_id)
        .fetch_one(&pool)
        .await
        .expect("read persisted publish metadata");
        assert_eq!(row.get::<String, _>("status"), "PENDING_REVIEW");
        assert_eq!(row.get::<String, _>("route_id"), "route-a-b");
        assert_eq!(row.get::<String, _>("destination_account_id"), "account-b");
        assert_eq!(row.get::<String, _>("destination_group_id"), "group-b");
        assert_eq!(
            row.get::<String, _>("source_message_id"),
            "source-message-a"
        );
        assert_eq!(row.get::<String, _>("payload_text"), metadata.caption);
        let job_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM jobs")
            .fetch_one(&pool)
            .await
            .expect("count durable publish jobs");
        assert_eq!(job_count, 1);
    }

    #[tokio::test]
    async fn unauthorized_source_or_destination_is_blocked_without_a_job() {
        let source_denied = fixture_pool(false, true).await;
        let source = queue_republish(&source_denied, &request("source-denied-job"))
            .await
            .expect("source denial is a safe outcome");
        assert_eq!(
            source,
            RepublishOutcome::Blocked {
                reason_code: "SOURCE_PERMISSION_REVOKED",
            }
        );
        let source_jobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM jobs")
            .fetch_one(&source_denied)
            .await
            .expect("count jobs after source denial");
        assert_eq!(source_jobs, 0);

        let destination_denied = fixture_pool(true, false).await;
        let destination = queue_republish(&destination_denied, &request("destination-denied-job"))
            .await
            .expect("destination denial is a safe outcome");
        assert_eq!(
            destination,
            RepublishOutcome::Blocked {
                reason_code: "DESTINATION_OPT_IN_REQUIRED",
            }
        );
        let destination_jobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM jobs")
            .fetch_one(&destination_denied)
            .await
            .expect("count jobs after destination denial");
        assert_eq!(destination_jobs, 0);
    }

    #[tokio::test]
    async fn ambiguous_source_or_destination_account_mapping_fails_closed() {
        let source_ambiguous = fixture_pool(true, true).await;
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at) \
             VALUES('account-a-2','MOCK','external-a-2','A2','ONLINE',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&source_ambiguous)
        .await
        .expect("insert second mock source account");
        sqlx::query(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled,expires_at) \
             VALUES('permission-a-2','MOCK','account-a-2','group-a','A2','SOURCE',1, \
               strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'))",
        )
        .execute(&source_ambiguous)
        .await
        .expect("authorize second source mapping");
        let result = queue_republish(&source_ambiguous, &request("ambiguous-source-job"))
            .await
            .expect("ambiguous source is safely blocked");
        assert_eq!(
            result,
            RepublishOutcome::Blocked {
                reason_code: "SOURCE_ACCOUNT_AMBIGUOUS",
            }
        );

        let destination_ambiguous = fixture_pool(true, true).await;
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,status,is_test_account,created_at) \
             VALUES('account-b-2','MOCK','external-b-2','B2','ONLINE',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        )
        .execute(&destination_ambiguous)
        .await
        .expect("insert second mock destination account");
        sqlx::query(
            "INSERT INTO group_permissions(id,channel,account_id,group_id,group_name,role,enabled) \
             VALUES('permission-b-2','MOCK','account-b-2','group-b','B2','DESTINATION',1)",
        )
        .execute(&destination_ambiguous)
        .await
        .expect("authorize second destination mapping");
        let result = queue_republish(
            &destination_ambiguous,
            &request("ambiguous-destination-job"),
        )
        .await
        .expect("ambiguous destination is safely blocked");
        assert_eq!(
            result,
            RepublishOutcome::Blocked {
                reason_code: "DESTINATION_ACCOUNT_AMBIGUOUS",
            }
        );
    }

    #[tokio::test]
    async fn invalid_or_same_group_route_never_creates_a_job() {
        let pool = fixture_pool(true, true).await;
        sqlx::query("UPDATE routes SET destination_group_id='group-a' WHERE id='route-a-b'")
            .execute(&pool)
            .await
            .expect("make invalid same-group republish route");
        let result = queue_republish(&pool, &request("same-group-job"))
            .await
            .expect("invalid route is safely blocked");
        assert_eq!(
            result,
            RepublishOutcome::Blocked {
                reason_code: "INVALID_ROUTE_ENDPOINTS",
            }
        );
        let jobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM jobs")
            .fetch_one(&pool)
            .await
            .expect("count jobs after route rejection");
        assert_eq!(jobs, 0);
    }
}
