use std::{error::Error, fmt};

use serde::Serialize;
use serde_json::Value;

use crate::db::repositories::{PageRequest, RepositoryError, UtcTimestamp};

#[derive(Debug)]
pub enum AuditError {
    InvalidInput(&'static str),
    Database(sqlx::Error),
}

impl fmt::Display for AuditError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(reason) => write!(formatter, "invalid audit input: {reason}"),
            Self::Database(_) => formatter.write_str("audit storage operation failed"),
        }
    }
}

impl Error for AuditError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::InvalidInput(_) => None,
        }
    }
}

impl From<sqlx::Error> for AuditError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl From<RepositoryError> for AuditError {
    fn from(_: RepositoryError) -> Self {
        Self::InvalidInput("timestamp or page bounds are invalid")
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ActivityEvent {
    pub id: String,
    pub severity: String,
    pub component: String,
    pub event_type: String,
    pub message: String,
    pub cause: Option<String>,
    pub phase: Option<String>,
    pub route_id: Option<String>,
    pub job_id: Option<String>,
    pub correlation_id: Option<String>,
    pub trace_id: Option<String>,
    pub details: Option<Value>,
    pub created_at: String,
}

#[derive(Clone, Debug)]
pub struct NewActivityEvent {
    pub id: String,
    pub severity: String,
    pub component: String,
    pub event_type: String,
    pub message: String,
    pub cause: Option<String>,
    pub phase: Option<String>,
    pub route_id: Option<String>,
    pub job_id: Option<String>,
    pub correlation_id: Option<String>,
    pub trace_id: Option<String>,
    /// Only a fixed low-risk set of counters/status fields is persisted from this JSON object.
    pub details: Option<Value>,
    pub created_at: String,
}

impl NewActivityEvent {
    pub fn validate(&self) -> Result<(), AuditError> {
        validate_identifier(&self.id, "event ID")?;
        if !["DEBUG", "INFO", "WARN", "ERROR"].contains(&self.severity.as_str()) {
            return Err(AuditError::InvalidInput("severity is unsupported"));
        }
        validate_slug(&self.component, "component")?;
        validate_slug(&self.event_type, "event type")?;
        validate_text(&self.message, 1_000, "message")?;
        if let Some(value) = self.cause.as_deref() {
            validate_text(value, 256, "cause")?;
        }
        if let Some(value) = self.phase.as_deref() {
            validate_slug(value, "phase")?;
        }
        for (value, field) in [
            (self.route_id.as_deref(), "route ID"),
            (self.job_id.as_deref(), "job ID"),
            (self.correlation_id.as_deref(), "correlation ID"),
            (self.trace_id.as_deref(), "trace ID"),
        ] {
            if let Some(value) = value {
                validate_identifier(value, field)?;
            }
        }
        normalize_utc_timestamp(&self.created_at)?;
        validate_details(self.details.as_ref())
    }
}

#[derive(Clone, Debug)]
pub struct AuditQuery {
    pub route_id: Option<String>,
    pub job_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub page: PageRequest,
}

impl AuditQuery {
    pub fn new(
        route_id: Option<String>,
        job_id: Option<String>,
        from: Option<String>,
        to: Option<String>,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<Self, AuditError> {
        for (value, field) in [
            (route_id.as_deref(), "route ID"),
            (job_id.as_deref(), "job ID"),
        ] {
            if let Some(value) = value {
                validate_identifier(value, field)?;
            }
        }
        let from = from.as_deref().map(normalize_utc_timestamp).transpose()?;
        let to = to.as_deref().map(normalize_utc_timestamp).transpose()?;
        if let (Some(from), Some(to)) = (from.as_deref(), to.as_deref()) {
            if from > to {
                return Err(AuditError::InvalidInput("time range is reversed"));
            }
        }
        let page = PageRequest::new(limit, offset)
            .map_err(|_| AuditError::InvalidInput("page bounds are invalid"))?;
        Ok(Self {
            route_id,
            job_id,
            from,
            to,
            page,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HealthComponent {
    App,
    Database,
    Sidecar,
    Connector,
    Queue,
    Processor,
    Sender,
}

impl HealthComponent {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::App => "APP",
            Self::Database => "DATABASE",
            Self::Sidecar => "SIDECAR",
            Self::Connector => "CONNECTOR",
            Self::Queue => "QUEUE",
            Self::Processor => "PROCESSOR",
            Self::Sender => "SENDER",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HealthStatus {
    Healthy,
    Degraded,
    Unhealthy,
}

impl HealthStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Healthy => "HEALTHY",
            Self::Degraded => "DEGRADED",
            Self::Unhealthy => "UNHEALTHY",
        }
    }
}

#[derive(Clone, Debug)]
pub struct HealthUpdate {
    pub component: HealthComponent,
    pub status: HealthStatus,
    pub heartbeat_at: String,
    pub correlation_id: Option<String>,
    pub trace_id: Option<String>,
    pub cause: Option<String>,
    pub phase: Option<String>,
}

impl HealthUpdate {
    pub fn validate(&self) -> Result<(), AuditError> {
        normalize_utc_timestamp(&self.heartbeat_at)?;
        for (value, field) in [
            (self.correlation_id.as_deref(), "correlation ID"),
            (self.trace_id.as_deref(), "trace ID"),
        ] {
            if let Some(value) = value {
                validate_identifier(value, field)?;
            }
        }
        if let Some(cause) = self.cause.as_deref() {
            validate_text(cause, 256, "cause")?;
        }
        if let Some(phase) = self.phase.as_deref() {
            validate_slug(phase, "phase")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct HealthRecord {
    pub component: String,
    pub status: String,
    pub heartbeat_at: String,
    pub correlation_id: Option<String>,
    pub trace_id: Option<String>,
    pub cause: Option<String>,
    pub phase: Option<String>,
}

pub(crate) fn validate_identifier(value: &str, field: &'static str) -> Result<(), AuditError> {
    if value.is_empty()
        || value.len() > 128
        || value.trim() != value
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
    {
        return Err(AuditError::InvalidInput(field));
    }
    Ok(())
}

/// Converts supported UTC spellings to fixed-width nanosecond precision so SQLite text sort and
/// range comparisons stay chronological even when callers omit or vary fractional seconds.
pub(crate) fn normalize_utc_timestamp(value: &str) -> Result<String, AuditError> {
    UtcTimestamp::parse(value.to_owned())
        .map_err(|_| AuditError::InvalidInput("timestamp must be a valid UTC value"))?;
    let (core, _) = if let Some(core) = value.strip_suffix('Z') {
        (core, 'Z')
    } else if let Some(core) = value.strip_suffix("+00:00") {
        (core, 'Z')
    } else {
        return Err(AuditError::InvalidInput("timestamp must use UTC"));
    };
    let (whole_seconds, fraction) = core.split_once('.').unwrap_or((core, ""));
    if fraction.len() > 9 || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(AuditError::InvalidInput(
            "timestamp fractional seconds exceed nanosecond precision",
        ));
    }
    let padded_fraction = format!("{fraction:0<9}");
    Ok(format!("{whole_seconds}.{padded_fraction}Z"))
}

fn validate_text(value: &str, max_chars: usize, field: &'static str) -> Result<(), AuditError> {
    if value.is_empty() || value.chars().count() > max_chars || value.contains('\0') {
        return Err(AuditError::InvalidInput(field));
    }
    Ok(())
}

fn validate_slug(value: &str, field: &'static str) -> Result<(), AuditError> {
    if value.is_empty()
        || value.len() > 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
    {
        return Err(AuditError::InvalidInput(field));
    }
    Ok(())
}

fn validate_details(details: Option<&Value>) -> Result<(), AuditError> {
    let Some(value) = details else {
        return Ok(());
    };
    let Some(object) = value.as_object() else {
        return Err(AuditError::InvalidInput("details must be an object"));
    };
    if object.len() > 16 || value.to_string().len() > 4_096 {
        return Err(AuditError::InvalidInput("details exceed the storage bound"));
    }
    Ok(())
}
