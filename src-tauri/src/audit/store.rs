use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool, Transaction};

use crate::db::repositories::{Page, PageRequest};

use super::types::{
    normalize_utc_timestamp, ActivityEvent, AuditError, AuditQuery, HealthComponent, HealthRecord,
    HealthUpdate, HistoryDetail, HistoryExport, HistoryQuery, HistoryRecord, NewActivityEvent,
};

const MAX_EXPORT_RECORDS: usize = 10_000;
const MAX_HISTORY_TIMELINE_EVENTS: i64 = 500;

#[derive(Clone)]
pub struct AuditStore {
    pool: SqlitePool,
}

impl AuditStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Inserts an immutable event after stripping credentials, common direct identifiers and
    /// unapproved detail keys. All SQL values are bound parameters.
    pub async fn append(&self, event: NewActivityEvent) -> Result<ActivityEvent, AuditError> {
        let mut transaction = self.pool.begin().await?;
        let stored = Self::append_in_transaction(&mut transaction, event).await?;
        transaction.commit().await?;
        Ok(stored)
    }

    /// Appends to an existing state-change transaction so the audit event and the state it
    /// describes either both commit or neither does.
    pub(crate) async fn append_in_transaction(
        transaction: &mut Transaction<'_, Sqlite>,
        event: NewActivityEvent,
    ) -> Result<ActivityEvent, AuditError> {
        event.validate()?;
        let message = redact_audit_text(&event.message);
        let cause = event.cause.as_deref().map(redact_audit_text);
        let phase = event.phase.as_deref().map(redact_audit_text);
        let created_at = normalize_utc_timestamp(&event.created_at)?;
        let details = event
            .details
            .as_ref()
            .map(sanitize_details)
            .filter(|value| !value.as_object().is_some_and(Map::is_empty))
            .map(|value| value.to_string());

        sqlx::query(
            "INSERT INTO activity_events \
             (id, severity, component, event_type, message, details, created_at, cause, phase, \
              correlation_id, trace_id, route_id, job_id) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&event.id)
        .bind(&event.severity)
        .bind(&event.component)
        .bind(&event.event_type)
        .bind(message)
        .bind(details)
        .bind(created_at)
        .bind(cause)
        .bind(phase)
        .bind(&event.correlation_id)
        .bind(&event.trace_id)
        .bind(&event.route_id)
        .bind(&event.job_id)
        .execute(&mut **transaction)
        .await?;

        let row = sqlx::query("SELECT * FROM activity_events WHERE id = ?")
            .bind(&event.id)
            .fetch_one(&mut **transaction)
            .await?;
        activity_from_row(row)
    }

    pub async fn get(&self, id: &str) -> Result<Option<ActivityEvent>, AuditError> {
        super::types::validate_identifier(id, "event ID")?;
        let row = sqlx::query("SELECT * FROM activity_events WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        row.map(activity_from_row).transpose()
    }

    /// Filters by optional route, job and inclusive UTC time bounds. `PageRequest` bounds the
    /// result to at most 200 rows and both count/data queries bind every filter value.
    pub async fn list(&self, query: AuditQuery) -> Result<Page<ActivityEvent>, AuditError> {
        let mut count =
            QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM activity_events WHERE 1=1");
        push_filters(&mut count, &query);
        let total: i64 = count.build_query_scalar().fetch_one(&self.pool).await?;

        let mut rows = QueryBuilder::<Sqlite>::new("SELECT * FROM activity_events WHERE 1=1");
        push_filters(&mut rows, &query);
        rows.push(" ORDER BY julianday(created_at) DESC, id DESC LIMIT ")
            .push_bind(i64::from(query.page.limit()))
            .push(" OFFSET ")
            .push_bind(query.page.offset() as i64);
        let rows = rows.build().fetch_all(&self.pool).await?;
        let items = rows
            .into_iter()
            .map(activity_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Page::new(items, total.max(0) as u64, query.page))
    }

    /// Returns a bounded export through the same redacting read boundary as `list`.
    /// Exports stop after 10,000 rows; callers can narrow the range and continue by offset.
    pub async fn export(&self, query: AuditQuery) -> Result<Vec<ActivityEvent>, AuditError> {
        let mut offset = query.page.offset();
        let mut result = Vec::new();
        while result.len() < MAX_EXPORT_RECORDS {
            let page = AuditQuery {
                route_id: query.route_id.clone(),
                job_id: query.job_id.clone(),
                from: query.from.clone(),
                to: query.to.clone(),
                page: PageRequest::new(Some(PageRequest::MAX_LIMIT), Some(offset))?,
            };
            let page = self.list(page).await?;
            let page_len = page.items.len();
            result.extend(page.items);
            if page_len == 0 || !page.has_more {
                break;
            }
            offset = offset.saturating_add(page_len as u64);
        }
        result.truncate(MAX_EXPORT_RECORDS);
        Ok(result)
    }

    /// Lists durable publish jobs with exact source/destination context and a stable newest-first
    /// order. Count and item reads share the same filter builder; pagination is bounded to 200.
    pub async fn list_history(
        &self,
        query: HistoryQuery,
    ) -> Result<Page<HistoryRecord>, AuditError> {
        let mut transaction = self.pool.begin().await?;
        let mut count = QueryBuilder::<Sqlite>::new(
            "SELECT COUNT(*) FROM jobs j JOIN deals d ON d.id=j.deal_id \
             LEFT JOIN source_messages sm ON sm.id=d.source_message_id \
             LEFT JOIN accounts sa ON sa.id=sm.account_id \
             JOIN routes r ON r.id=j.route_id WHERE 1=1",
        );
        push_history_filters(&mut count, &query);
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&mut *transaction)
            .await?;

        let mut rows = QueryBuilder::<Sqlite>::new(
            "SELECT j.*,d.sub_id,sm.account_id AS source_account_id, \
             COALESCE(sa.channel,r.source_channel) AS source_channel, \
             COALESCE(sm.group_id,r.source_group_id) AS source_group_id \
             FROM jobs j JOIN deals d ON d.id=j.deal_id \
             LEFT JOIN source_messages sm ON sm.id=d.source_message_id \
             LEFT JOIN accounts sa ON sa.id=sm.account_id \
             JOIN routes r ON r.id=j.route_id WHERE 1=1",
        );
        push_history_filters(&mut rows, &query);
        rows.push(" ORDER BY julianday(j.created_at) DESC, j.id DESC LIMIT ")
            .push_bind(i64::from(query.page.limit()))
            .push(" OFFSET ")
            .push_bind(query.page.offset() as i64);
        let rows = rows.build().fetch_all(&mut *transaction).await?;
        let items = rows
            .into_iter()
            .map(history_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        transaction.commit().await?;
        Ok(Page::new(items, total.max(0) as u64, query.page))
    }

    /// Returns one history record and a bounded, chronological, already-redacted timeline.
    pub async fn get_history(&self, job_id: &str) -> Result<Option<HistoryDetail>, AuditError> {
        super::types::validate_identifier(job_id, "job ID")?;
        let mut transaction = self.pool.begin().await?;
        let row = sqlx::query(
            "SELECT j.*,d.sub_id,sm.account_id AS source_account_id, \
             COALESCE(sa.channel,r.source_channel) AS source_channel, \
             COALESCE(sm.group_id,r.source_group_id) AS source_group_id \
             FROM jobs j JOIN deals d ON d.id=j.deal_id \
             LEFT JOIN source_messages sm ON sm.id=d.source_message_id \
             LEFT JOIN accounts sa ON sa.id=sm.account_id \
             JOIN routes r ON r.id=j.route_id WHERE j.id=?",
        )
        .bind(job_id)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some(row) = row else {
            transaction.commit().await?;
            return Ok(None);
        };
        let job = history_from_row(row)?;
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events WHERE job_id=?")
            .bind(job_id)
            .fetch_one(&mut *transaction)
            .await?;
        let rows = sqlx::query(
            "SELECT * FROM (SELECT activity_events.*,rowid AS event_rowid FROM activity_events \
             WHERE job_id=? ORDER BY julianday(created_at) DESC,rowid DESC LIMIT ?) \
             ORDER BY julianday(created_at) ASC,event_rowid ASC",
        )
        .bind(job_id)
        .bind(MAX_HISTORY_TIMELINE_EVENTS)
        .fetch_all(&mut *transaction)
        .await?;
        let timeline = rows
            .into_iter()
            .map(activity_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        transaction.commit().await?;
        Ok(Some(HistoryDetail {
            job,
            timeline_truncated: total > MAX_HISTORY_TIMELINE_EVENTS,
            timeline,
        }))
    }

    /// Exports the same filter set as the history list with a 10,000-row ceiling. Count and rows
    /// are read in one SQLite transaction so the truncation flag matches the exported snapshot.
    pub async fn export_history(&self, query: HistoryQuery) -> Result<HistoryExport, AuditError> {
        let mut transaction = self.pool.begin().await?;
        let mut count = QueryBuilder::<Sqlite>::new(
            "SELECT COUNT(*) FROM jobs j JOIN deals d ON d.id=j.deal_id \
             LEFT JOIN source_messages sm ON sm.id=d.source_message_id \
             LEFT JOIN accounts sa ON sa.id=sm.account_id \
             JOIN routes r ON r.id=j.route_id WHERE 1=1",
        );
        push_history_filters(&mut count, &query);
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&mut *transaction)
            .await?;

        let mut rows = QueryBuilder::<Sqlite>::new(
            "SELECT j.*,d.sub_id,sm.account_id AS source_account_id, \
             COALESCE(sa.channel,r.source_channel) AS source_channel, \
             COALESCE(sm.group_id,r.source_group_id) AS source_group_id \
             FROM jobs j JOIN deals d ON d.id=j.deal_id \
             LEFT JOIN source_messages sm ON sm.id=d.source_message_id \
             LEFT JOIN accounts sa ON sa.id=sm.account_id \
             JOIN routes r ON r.id=j.route_id WHERE 1=1",
        );
        push_history_filters(&mut rows, &query);
        rows.push(" ORDER BY julianday(j.created_at) DESC, j.id DESC LIMIT ")
            .push_bind(MAX_EXPORT_RECORDS as i64);
        let rows = rows.build().fetch_all(&mut *transaction).await?;
        let items = rows
            .into_iter()
            .map(history_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        transaction.commit().await?;
        Ok(HistoryExport {
            items,
            total: total.max(0) as u64,
            truncated: total.max(0) as usize > MAX_EXPORT_RECORDS,
        })
    }
}

#[derive(Clone)]
pub struct HealthStore {
    pool: SqlitePool,
}

impl HealthStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Stores an explicit observation. The store does not infer status or emit synthetic
    /// heartbeat rows for services that are not running.
    pub async fn record(&self, update: HealthUpdate) -> Result<HealthRecord, AuditError> {
        update.validate()?;
        let cause = update.cause.as_deref().map(redact_audit_text);
        let phase = update.phase.as_deref().map(redact_audit_text);
        let heartbeat_at = normalize_utc_timestamp(&update.heartbeat_at)?;
        sqlx::query(
            "INSERT INTO health_store \
             (component, status, heartbeat_at, correlation_id, trace_id, cause, phase) \
             VALUES (?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(component) DO UPDATE SET \
             status=excluded.status, heartbeat_at=excluded.heartbeat_at, \
             correlation_id=excluded.correlation_id, trace_id=excluded.trace_id, \
             cause=excluded.cause, phase=excluded.phase",
        )
        .bind(update.component.as_str())
        .bind(update.status.as_str())
        .bind(heartbeat_at)
        .bind(&update.correlation_id)
        .bind(&update.trace_id)
        .bind(cause)
        .bind(phase)
        .execute(&self.pool)
        .await?;
        self.get(update.component)
            .await?
            .ok_or(AuditError::InvalidInput(
                "health observation could not be read back",
            ))
    }

    pub async fn get(
        &self,
        component: HealthComponent,
    ) -> Result<Option<HealthRecord>, AuditError> {
        let row = sqlx::query("SELECT * FROM health_store WHERE component = ?")
            .bind(component.as_str())
            .fetch_optional(&self.pool)
            .await?;
        row.map(health_from_row).transpose()
    }
}

fn push_filters<'a>(builder: &mut QueryBuilder<'a, Sqlite>, query: &'a AuditQuery) {
    if let Some(route_id) = query.route_id.as_deref() {
        builder.push(" AND route_id = ").push_bind(route_id);
    }
    if let Some(job_id) = query.job_id.as_deref() {
        builder.push(" AND job_id = ").push_bind(job_id);
    }
    if let Some(from) = query.from.as_deref() {
        builder
            .push(" AND julianday(created_at) >= julianday(")
            .push_bind(from)
            .push(")");
    }
    if let Some(to) = query.to.as_deref() {
        builder
            .push(" AND julianday(created_at) <= julianday(")
            .push_bind(to)
            .push(")");
    }
}

fn push_history_filters<'a>(builder: &mut QueryBuilder<'a, Sqlite>, query: &'a HistoryQuery) {
    let filters = &query.filters;
    for (column, value) in [
        ("sm.account_id", filters.source_account_id.as_deref()),
        (
            "COALESCE(sa.channel,r.source_channel)",
            filters.source_channel.as_deref(),
        ),
        (
            "COALESCE(sm.group_id,r.source_group_id)",
            filters.source_group_id.as_deref(),
        ),
        (
            "j.destination_account_id",
            filters.destination_account_id.as_deref(),
        ),
        (
            "j.destination_channel",
            filters.destination_channel.as_deref(),
        ),
        (
            "j.destination_group_id",
            filters.destination_group_id.as_deref(),
        ),
        ("j.route_id", filters.route_id.as_deref()),
        ("j.status", filters.status.as_deref()),
        ("d.sub_id", filters.sub_id.as_deref()),
    ] {
        if let Some(value) = value {
            builder
                .push(" AND ")
                .push(column)
                .push(" = ")
                .push_bind(value);
        }
    }
    if let Some(from) = filters.from.as_deref() {
        builder
            .push(" AND julianday(j.created_at) >= julianday(")
            .push_bind(from)
            .push(")");
    }
    if let Some(to) = filters.to.as_deref() {
        builder
            .push(" AND julianday(j.created_at) <= julianday(")
            .push_bind(to)
            .push(")");
    }
}

fn activity_from_row(row: sqlx::sqlite::SqliteRow) -> Result<ActivityEvent, AuditError> {
    let details: Option<String> = row.try_get("details")?;
    let details = details
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .map(|value| sanitize_details(&value));
    Ok(ActivityEvent {
        id: row.try_get("id")?,
        severity: row.try_get("severity")?,
        component: row.try_get("component")?,
        event_type: row.try_get("event_type")?,
        message: redact_audit_text(&row.try_get::<String, _>("message")?),
        cause: row
            .try_get::<Option<String>, _>("cause")?
            .as_deref()
            .map(redact_audit_text),
        phase: row
            .try_get::<Option<String>, _>("phase")?
            .as_deref()
            .map(redact_audit_text),
        route_id: row.try_get("route_id")?,
        job_id: row.try_get("job_id")?,
        correlation_id: row.try_get("correlation_id")?,
        trace_id: row.try_get("trace_id")?,
        details,
        created_at: row.try_get("created_at")?,
    })
}

fn history_from_row(row: sqlx::sqlite::SqliteRow) -> Result<HistoryRecord, AuditError> {
    let stored_error: Option<String> = row.try_get("last_error")?;
    let status: String = row.try_get("status")?;
    let guidance = match status.as_str() {
        "UNKNOWN" => {
            Some("Delivery outcome is uncertain; reconcile the provider result before retrying.")
        }
        "FAILED" => {
            Some("The delivery failed; review the timeline and fix the cause before retrying.")
        }
        _ => None,
    };
    let last_error = match (guidance, stored_error) {
        (Some(guidance), Some(value)) => {
            let redacted: String = redact_audit_text(&value).chars().take(1_000).collect();
            if redacted.is_empty() {
                Some(guidance.to_owned())
            } else {
                Some(format!("{guidance} Details: {redacted}"))
            }
        }
        (Some(guidance), None) => Some(guidance.to_owned()),
        (None, Some(value)) => {
            let redacted: String = redact_audit_text(&value).chars().take(1_000).collect();
            (!redacted.is_empty()).then_some(redacted)
        }
        (None, None) => None,
    };
    Ok(HistoryRecord {
        id: row.try_get("id")?,
        deal_id: row.try_get("deal_id")?,
        route_id: row.try_get("route_id")?,
        source_channel: row.try_get("source_channel")?,
        source_account_id: row.try_get("source_account_id")?,
        source_group_id: row.try_get("source_group_id")?,
        destination_channel: row.try_get("destination_channel")?,
        destination_account_id: row.try_get("destination_account_id")?,
        destination_group_id: row.try_get("destination_group_id")?,
        status,
        sub_id: row.try_get("sub_id")?,
        payload_text: redact_audit_text(&row.try_get::<String, _>("payload_text")?),
        last_error,
        scheduled_at: row.try_get("scheduled_at")?,
        schedule_timezone: row.try_get("schedule_timezone")?,
        lease_until: row.try_get("lease_until")?,
        sent_at: row.try_get("sent_at")?,
        external_sent_message_id: row
            .try_get::<Option<String>, _>("external_sent_message_id")?
            .as_deref()
            .map(redact_audit_text),
        attempts: row.try_get("attempts")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn health_from_row(row: sqlx::sqlite::SqliteRow) -> Result<HealthRecord, AuditError> {
    Ok(HealthRecord {
        component: row.try_get("component")?,
        status: row.try_get("status")?,
        heartbeat_at: row.try_get("heartbeat_at")?,
        correlation_id: row.try_get("correlation_id")?,
        trace_id: row.try_get("trace_id")?,
        cause: row
            .try_get::<Option<String>, _>("cause")?
            .as_deref()
            .map(redact_audit_text),
        phase: row
            .try_get::<Option<String>, _>("phase")?
            .as_deref()
            .map(redact_audit_text),
    })
}

fn sanitize_details(value: &Value) -> Value {
    const ALLOWED: &[&str] = &[
        "attempt",
        "bytes",
        "count",
        "destination_account_id",
        "destination_channel",
        "destination_group_id",
        "duration_ms",
        "external_message_id",
        "outcome",
        "phase",
        "retryable",
        "status",
    ];
    let Some(object) = value.as_object() else {
        return Value::Object(Map::new());
    };
    let mut sanitized = Map::new();
    for (key, value) in object {
        if !ALLOWED.contains(&key.as_str()) {
            continue;
        }
        let safe_value = match (key.as_str(), value) {
            ("attempt" | "bytes" | "count" | "duration_ms", Value::Number(number))
                if number.as_i64().is_some_and(|number| number >= 0) =>
            {
                Some(value.clone())
            }
            ("retryable", Value::Bool(_)) => Some(value.clone()),
            ("destination_account_id" | "destination_group_id", Value::String(text))
                if super::types::validate_identifier(text, "destination identifier").is_ok() =>
            {
                Some(Value::String(redact_audit_text(text)))
            }
            ("destination_channel", Value::String(text))
                if ["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"].contains(&text.as_str()) =>
            {
                Some(Value::String(text.clone()))
            }
            ("external_message_id", Value::String(text)) if text.len() <= 512 => {
                Some(Value::String(redact_audit_text(text)))
            }
            ("outcome" | "phase" | "status", Value::String(text)) if text.len() <= 128 => {
                Some(Value::String(redact_audit_text(text)))
            }
            _ => None,
        };
        if let Some(safe_value) = safe_value {
            sanitized.insert(key.clone(), safe_value);
        }
    }
    Value::Object(sanitized)
}

fn redact_audit_text(value: &str) -> String {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static PHONE: OnceLock<Regex> = OnceLock::new();
    let mut redacted = crate::security::redact_log_message(value);
    redacted = EMAIL
        .get_or_init(|| {
            Regex::new(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b")
                .expect("email redaction pattern is valid")
        })
        .replace_all(&redacted, "[PII]")
        .into_owned();
    PHONE
        .get_or_init(|| {
            Regex::new(r"\b(?:\+?84|0)(?:[ .-]?\d){8,10}\b").expect("phone pattern is valid")
        })
        .replace_all(&redacted, "[PII]")
        .into_owned()
}
