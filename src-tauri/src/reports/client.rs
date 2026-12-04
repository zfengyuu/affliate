use std::{collections::BTreeMap, time::Duration};

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue, RETRY_AFTER};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::time::{Instant, sleep_until, timeout};

use super::{AuthorizedTransport, ReportError, SyncSelection};

const ENDPOINT: &str = "https://open-api.affiliate.shopee.vn/graphql";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const CURSOR_LIFETIME: Duration = Duration::from_secs(30);
const REQUEST_INTERVAL: Duration = Duration::from_secs(1);
const DEFAULT_COOLDOWN: Duration = Duration::from_secs(60);
const MAX_RESPONSE: usize = 128 * 1024;
const PAGE_SIZE: usize = 50;
const MAX_PAGES: usize = 50;

pub(super) struct Credential<'a> {
    pub app_id: &'a str,
    pub secret: &'a str,
}

pub(super) struct Reply {
    pub body: Vec<u8>,
}

pub(super) trait Transport: Sync {
    async fn send(&self, body: String, authorization: HeaderValue) -> Result<Reply, ReportError>;
}

pub(super) struct HttpTransport(reqwest::Client);

impl HttpTransport {
    pub fn new() -> Result<Self, ReportError> {
        reqwest::Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map(Self)
            .map_err(|_| ReportError::Unavailable)
    }
}

impl Transport for HttpTransport {
    async fn send(&self, body: String, authorization: HeaderValue) -> Result<Reply, ReportError> {
        let mut response = self
            .0
            .post(ENDPOINT)
            .header(CONTENT_TYPE, "application/json")
            .header(AUTHORIZATION, authorization)
            .body(body)
            .send()
            .await
            .map_err(|_| ReportError::Network)?;
        match response.status().as_u16() {
            401 | 403 => return Err(ReportError::Permission),
            429 => {
                let wait = response
                    .headers()
                    .get(RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.parse::<u64>().ok())
                    .map(Duration::from_secs)
                    .unwrap_or(DEFAULT_COOLDOWN)
                    .clamp(REQUEST_INTERVAL, Duration::from_secs(86_400));
                return Err(ReportError::RateLimited(wait));
            }
            200 => {}
            _ => return Err(ReportError::Provider),
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_RESPONSE as u64)
        {
            return Err(ReportError::InvalidResponse);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ReportError::Network)? {
            if body.len() + chunk.len() > MAX_RESPONSE {
                return Err(ReportError::InvalidResponse);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Reply { body })
    }
}

pub(super) fn authorization(
    credential: &Credential<'_>,
    timestamp: i64,
    body: &str,
) -> Result<HeaderValue, ReportError> {
    let mut digest = Sha256::new();
    // Same byte sequence and header order as the official Explorer's generated cURL.
    digest.update(credential.app_id.as_bytes());
    digest.update(timestamp.to_string().as_bytes());
    digest.update(body.as_bytes());
    digest.update(credential.secret.as_bytes());
    let signature = format!("{:x}", digest.finalize());
    let mut header = HeaderValue::from_str(&format!(
        "SHA256 Credential={}, Timestamp={timestamp}, Signature={signature}",
        credential.app_id
    ))
    .map_err(|_| ReportError::Credential)?;
    header.set_sensitive(true);
    Ok(header)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Conversion {
    pub id: String,
    pub purchase_time: i64,
    pub net_commission: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Int64 {
    Integer(i64),
    Text(String),
}

impl Int64 {
    fn positive(self) -> Result<i64, ReportError> {
        let value = match self {
            Self::Integer(value) => value,
            Self::Text(value) if value.bytes().all(|digit| digit.is_ascii_digit()) => {
                value.parse().map_err(|_| ReportError::InvalidResponse)?
            }
            Self::Text(_) => return Err(ReportError::InvalidResponse),
        };
        (value > 0)
            .then_some(value)
            .ok_or(ReportError::InvalidResponse)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    conversion_id: Int64,
    purchase_time: Int64,
    net_commission: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    scroll_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    nodes: Vec<Node>,
    page_info: PageInfo,
}

#[derive(Deserialize)]
struct Envelope {
    errors: Option<Vec<GraphqlError>>,
    data: Option<BTreeMap<String, Page>>,
}

#[derive(Deserialize)]
struct GraphqlError {
    extensions: Option<GraphqlExtensions>,
}

#[derive(Deserialize)]
struct GraphqlExtensions {
    code: Option<serde_json::Value>,
}

fn response_page(reply: Reply, source: &str) -> Result<Page, ReportError> {
    if reply.body.len() > MAX_RESPONSE {
        return Err(ReportError::InvalidResponse);
    }
    let mut envelope: Envelope =
        serde_json::from_slice(&reply.body).map_err(|_| ReportError::InvalidResponse)?;
    if let Some(errors) = envelope.errors.filter(|errors| !errors.is_empty()) {
        for code in errors
            .iter()
            .filter_map(|error| error.extensions.as_ref()?.code.as_ref())
        {
            match code.as_str() {
                Some("RATE_LIMITED" | "THROTTLED" | "TOO_MANY_REQUESTS") => {
                    return Err(ReportError::RateLimited(DEFAULT_COOLDOWN));
                }
                Some("UNAUTHENTICATED" | "FORBIDDEN") => return Err(ReportError::Permission),
                _ => {}
            }
        }
        return Err(ReportError::Provider);
    }
    let page = envelope
        .data
        .as_mut()
        .and_then(|data| data.remove(source))
        .ok_or(ReportError::InvalidResponse)?;
    if page.nodes.len() > PAGE_SIZE {
        return Err(ReportError::InvalidResponse);
    }
    Ok(page)
}

/// Preserve exact decimal digits from Shopee, with a canonical representation for duplicates.
pub(super) fn decimal(value: &str) -> Result<String, ReportError> {
    let (sign, digits) = value
        .strip_prefix('-')
        .map_or(("", value), |value| ("-", value));
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    if whole.is_empty()
        || whole.len() > 24
        || fraction.len() > 12
        || !whole.bytes().all(|digit| digit.is_ascii_digit())
        || !fraction.bytes().all(|digit| digit.is_ascii_digit())
        || digits.ends_with('.')
    {
        return Err(ReportError::InvalidResponse);
    }
    let whole = whole.trim_start_matches('0');
    let whole = if whole.is_empty() { "0" } else { whole };
    let fraction = fraction.trim_end_matches('0');
    if fraction.is_empty() {
        return Ok(if whole == "0" {
            "0".to_owned()
        } else {
            format!("{sign}{whole}")
        });
    }
    Ok(format!("{sign}{whole}.{fraction}"))
}

fn request_body(selection: &SyncSelection, cursor: Option<&str>) -> String {
    let mut args = match selection.validation_id {
        Some(id) => format!("validationId: {id}"),
        // The API accepts second resolution. Always filter returned rows against [from, to).
        None => format!(
            "purchaseTimeStart: {}, purchaseTimeEnd: {}",
            selection.range.from, selection.range.to
        ),
    };
    args.push_str(&format!(", limit: {PAGE_SIZE}"));
    if let Some(cursor) = cursor {
        args.push_str(", scrollId: ");
        args.push_str(&serde_json::Value::String(cursor.to_owned()).to_string());
    }
    let query = format!(
        "{{ {}({args}) {{ nodes {{ conversionId purchaseTime netCommission }} pageInfo {{ hasNextPage scrollId }} }} }}",
        selection.source.query_name()
    );
    serde_json::json!({ "query": query }).to_string()
}

async fn request_page(
    authorized: &AuthorizedTransport<'_, impl Transport>,
    credential: &Credential<'_>,
    body: String,
    previous_request: Option<Instant>,
    next_request: &mut Option<Instant>,
) -> Result<(Reply, Instant), ReportError> {
    timeout(REQUEST_TIMEOUT, async {
        let _profile = authorized.lock_grant().await?;
        let timestamp = time::OffsetDateTime::now_utc();
        let timestamp = timestamp.unix_timestamp() + i64::from(timestamp.nanosecond() != 0);
        let header = authorization(credential, timestamp, &body)?;
        let started_at = Instant::now();
        if previous_request.is_some_and(|previous| started_at - previous >= CURSOR_LIFETIME) {
            return Err(ReportError::Cursor);
        }
        // Lock and SQLite wait must not count toward spacing two actual provider requests.
        *next_request = Some(started_at + REQUEST_INTERVAL);
        let reply = authorized.transport.send(body, header).await?;
        Ok((reply, started_at))
    })
    .await
    .map_err(|_| ReportError::Network)?
}

pub(super) async fn fetch_all(
    authorized: &AuthorizedTransport<'_, impl Transport>,
    credential: &Credential<'_>,
    selection: &SyncSelection,
    next_request: &mut Option<Instant>,
) -> Result<Vec<Conversion>, ReportError> {
    let mut cursor = None;
    let mut previous_request = None;
    let mut rows = BTreeMap::new();
    for _ in 0..MAX_PAGES {
        if let Some(deadline) = *next_request {
            if cursor.is_none() && deadline > Instant::now() + REQUEST_INTERVAL {
                return Err(ReportError::RateLimited(
                    deadline.saturating_duration_since(Instant::now()),
                ));
            }
            sleep_until(deadline).await;
        }
        let response = request_page(
            authorized,
            credential,
            request_body(selection, cursor.as_deref()),
            previous_request,
            next_request,
        )
        .await
        .and_then(|(reply, started_at)| {
            response_page(reply, selection.source.query_name()).map(|page| (page, started_at))
        });
        let (page, started_at) = match response {
            Err(ReportError::RateLimited(wait)) => {
                *next_request = Some(Instant::now() + wait.max(REQUEST_INTERVAL));
                return Err(ReportError::RateLimited(wait));
            }
            result => result?,
        };
        for node in page.nodes {
            let purchase_time = node.purchase_time.positive()?;
            if !selection.range.contains(purchase_time) {
                continue;
            }
            let id = node.conversion_id.positive()?.to_string();
            let row = Conversion {
                id: id.clone(),
                purchase_time,
                net_commission: decimal(&node.net_commission)?,
            };
            if rows
                .insert(id, row.clone())
                .is_some_and(|previous| previous != row)
            {
                return Err(ReportError::InvalidResponse);
            }
        }
        if !page.page_info.has_next_page {
            return Ok(rows.into_values().collect());
        }
        let next = page
            .page_info
            .scroll_id
            .filter(|value| {
                !value.is_empty() && value.len() <= 2_048 && !value.chars().any(char::is_control)
            })
            .ok_or(ReportError::Cursor)?;
        // Cursor tokens may remain stable while the server advances a stateful scroll.
        cursor = Some(next);
        previous_request = Some(started_at);
    }
    Err(ReportError::Limit)
}
