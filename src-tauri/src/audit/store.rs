use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};

use crate::db::repositories::{Page, PageRequest};

use super::types::{
    ActivityEvent, AuditError, AuditQuery, HealthComponent, HealthRecord, HealthUpdate,
    NewActivityEvent, normalize_utc_timestamp,
};

const MAX_EXPORT_RECORDS: usize = 10_000;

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
        .execute(&self.pool)
        .await?;

        self.get(&event.id).await?.ok_or(AuditError::InvalidInput(
            "inserted event could not be read back",
        ))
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
        "duration_ms",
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
