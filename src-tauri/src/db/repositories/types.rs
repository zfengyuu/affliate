use std::{error::Error, fmt, str::FromStr};

#[derive(Debug)]
pub enum RepositoryError {
    InvalidInput(&'static str),
    InvalidStoredValue(&'static str),
    NotFound,
    Conflict,
    ForeignKeyViolation,
    ConstraintViolation,
    Database(sqlx::Error),
}

impl fmt::Display for RepositoryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(reason) => write!(formatter, "invalid repository input: {reason}"),
            Self::InvalidStoredValue(field) => {
                write!(formatter, "stored value is invalid: {field}")
            }
            Self::NotFound => formatter.write_str("record was not found"),
            Self::Conflict => formatter.write_str("record conflicts with an existing unique value"),
            Self::ForeignKeyViolation => {
                formatter.write_str("record violates a foreign key constraint")
            }
            Self::ConstraintViolation => {
                formatter.write_str("record violates a database constraint")
            }
            // Do not include SQL text or bound values in an error shown by a future caller.
            Self::Database(_) => formatter.write_str("database operation failed"),
        }
    }
}

impl Error for RepositoryError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}

pub type RepositoryResult<T> = Result<T, RepositoryError>;

pub(crate) fn map_sqlx_error(error: sqlx::Error) -> RepositoryError {
    if let sqlx::Error::Database(database_error) = &error {
        match database_error.code().as_deref() {
            Some("1555" | "2067") => return RepositoryError::Conflict,
            Some("787") => return RepositoryError::ForeignKeyViolation,
            Some("1811")
                if database_error
                    .message()
                    .contains("FOREIGN KEY constraint failed") =>
            {
                return RepositoryError::ForeignKeyViolation;
            }
            Some("275" | "1299") => return RepositoryError::ConstraintViolation,
            _ => {}
        }
    }
    RepositoryError::Database(error)
}

impl From<sqlx::Error> for RepositoryError {
    fn from(error: sqlx::Error) -> Self {
        map_sqlx_error(error)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChannelType {
    Mock,
    ZaloPersonal,
    ZaloGmf,
    Telegram,
}

impl ChannelType {
    pub const fn as_db_value(self) -> &'static str {
        match self {
            Self::Mock => "MOCK",
            Self::ZaloPersonal => "ZALO_PERSONAL",
            Self::ZaloGmf => "ZALO_GMF",
            Self::Telegram => "TELEGRAM",
        }
    }
}

impl FromStr for ChannelType {
    type Err = RepositoryError;

    fn from_str(value: &str) -> RepositoryResult<Self> {
        match value {
            "MOCK" => Ok(Self::Mock),
            "ZALO_PERSONAL" => Ok(Self::ZaloPersonal),
            "ZALO_GMF" => Ok(Self::ZaloGmf),
            "TELEGRAM" => Ok(Self::Telegram),
            _ => Err(RepositoryError::InvalidStoredValue("channel")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AccountStatus {
    Disconnected,
    Connecting,
    Online,
    Degraded,
    QrRequired,
    Error,
}

impl AccountStatus {
    pub const fn as_db_value(self) -> &'static str {
        match self {
            Self::Disconnected => "DISCONNECTED",
            Self::Connecting => "CONNECTING",
            Self::Online => "ONLINE",
            Self::Degraded => "DEGRADED",
            Self::QrRequired => "QR_REQUIRED",
            Self::Error => "ERROR",
        }
    }
}

impl FromStr for AccountStatus {
    type Err = RepositoryError;

    fn from_str(value: &str) -> RepositoryResult<Self> {
        match value {
            "DISCONNECTED" => Ok(Self::Disconnected),
            "CONNECTING" => Ok(Self::Connecting),
            "ONLINE" => Ok(Self::Online),
            "DEGRADED" => Ok(Self::Degraded),
            "QR_REQUIRED" => Ok(Self::QrRequired),
            "ERROR" => Ok(Self::Error),
            _ => Err(RepositoryError::InvalidStoredValue("account status")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GroupRole {
    Unauthorized,
    Source,
    Destination,
    Bidirectional,
}

impl GroupRole {
    pub const fn as_db_value(self) -> &'static str {
        match self {
            Self::Unauthorized => "UNAUTHORIZED",
            Self::Source => "SOURCE",
            Self::Destination => "DESTINATION",
            Self::Bidirectional => "BIDIRECTIONAL",
        }
    }
}

impl FromStr for GroupRole {
    type Err = RepositoryError;

    fn from_str(value: &str) -> RepositoryResult<Self> {
        match value {
            "UNAUTHORIZED" => Ok(Self::Unauthorized),
            "SOURCE" => Ok(Self::Source),
            "DESTINATION" => Ok(Self::Destination),
            "BIDIRECTIONAL" => Ok(Self::Bidirectional),
            _ => Err(RepositoryError::InvalidStoredValue("group role")),
        }
    }
}

/// A validated UTC timestamp compatible with the shared IPC contract.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct UtcTimestamp(String);

impl UtcTimestamp {
    pub fn parse(value: impl Into<String>) -> RepositoryResult<Self> {
        let value = value.into();
        if is_valid_iso_utc_timestamp(&value) {
            Ok(Self(value))
        } else {
            Err(RepositoryError::InvalidInput(
                "timestamp must be a real ISO 8601 UTC value",
            ))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub(crate) fn from_database(value: String) -> RepositoryResult<Self> {
        is_valid_iso_utc_timestamp(&value)
            .then_some(Self(value))
            .ok_or(RepositoryError::InvalidStoredValue("UTC timestamp"))
    }
}

fn is_valid_iso_utc_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    let suffix_len = if value.ends_with('Z') {
        1
    } else if value.ends_with("+00:00") {
        6
    } else {
        return false;
    };
    let core_end = bytes.len() - suffix_len;
    if core_end < 19 {
        return false;
    }
    let core = &bytes[..core_end];
    if core.get(4) != Some(&b'-')
        || core.get(7) != Some(&b'-')
        || core.get(10) != Some(&b'T')
        || core.get(13) != Some(&b':')
        || core.get(16) != Some(&b':')
    {
        return false;
    }
    let number = |start, end| {
        std::str::from_utf8(&core[start..end])
            .ok()
            .and_then(|part| part.parse::<u32>().ok())
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        number(0, 4),
        number(5, 7),
        number(8, 10),
        number(11, 13),
        number(14, 16),
        number(17, 19),
    ) else {
        return false;
    };
    if year == 0
        || !(1..=12).contains(&month)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=59).contains(&second)
    {
        return false;
    }
    if core.len() > 19
        && (core.get(19) != Some(&b'.')
            || core.len() == 20
            || !core[20..].iter().all(u8::is_ascii_digit))
    {
        return false;
    }

    let leap_year = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_in_month = match month {
        2 if leap_year => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    day >= 1 && day <= days_in_month
}

/// Opaque pointer to a value held by a secure store; it is not the credential itself.
#[derive(Clone, Eq, PartialEq)]
pub struct SecretReference(String);

impl SecretReference {
    pub fn parse(value: impl Into<String>) -> RepositoryResult<Self> {
        let value = value.into();
        let Some(identifier) = value.strip_prefix("secure-store://") else {
            return Err(RepositoryError::InvalidInput(
                "credential field accepts only secure-store references",
            ));
        };
        if identifier.is_empty()
            || !identifier
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._/-".contains(&byte))
        {
            return Err(RepositoryError::InvalidInput(
                "secure-store reference must contain an opaque identifier",
            ));
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for SecretReference {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SecretReference([opaque])")
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PageRequest {
    limit: u32,
    offset: u64,
}

impl PageRequest {
    pub const DEFAULT_LIMIT: u32 = 50;
    pub const MAX_LIMIT: u32 = 200;

    pub fn new(limit: Option<u32>, offset: Option<u64>) -> RepositoryResult<Self> {
        let limit = limit.unwrap_or(Self::DEFAULT_LIMIT);
        let offset = offset.unwrap_or(0);
        if limit == 0 || limit > Self::MAX_LIMIT {
            return Err(RepositoryError::InvalidInput(
                "page limit must be between 1 and 200",
            ));
        }
        if offset > i64::MAX as u64 {
            return Err(RepositoryError::InvalidInput("page offset is too large"));
        }
        Ok(Self { limit, offset })
    }

    pub const fn limit(self) -> u32 {
        self.limit
    }

    pub const fn offset(self) -> u64 {
        self.offset
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: u64,
    pub limit: u32,
    pub offset: u64,
    pub has_more: bool,
}

impl<T> Page<T> {
    pub(crate) fn new(items: Vec<T>, total: u64, request: PageRequest) -> Self {
        let has_more = request.offset().saturating_add(items.len() as u64) < total;
        Self {
            items,
            total,
            limit: request.limit(),
            offset: request.offset(),
            has_more,
        }
    }
}

pub(crate) fn validate_record_id(value: &str) -> RepositoryResult<()> {
    if value.is_empty()
        || value.len() > 128
        || value.trim() != value
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-.:".contains(&byte))
    {
        return Err(RepositoryError::InvalidInput(
            "record ID must be a stable, non-empty identifier",
        ));
    }
    Ok(())
}

pub(crate) fn validate_required_text(
    value: &str,
    field: &'static str,
    max_len: usize,
) -> RepositoryResult<()> {
    if value.trim().is_empty() || value.trim() != value || value.chars().count() > max_len {
        return Err(RepositoryError::InvalidInput(field));
    }
    Ok(())
}

pub(crate) fn validate_optional_text(
    value: Option<&str>,
    field: &'static str,
    max_len: usize,
) -> RepositoryResult<()> {
    if let Some(value) = value {
        if value.trim() != value || value.chars().count() > max_len {
            return Err(RepositoryError::InvalidInput(field));
        }
    }
    Ok(())
}

pub(crate) fn validate_secret_key(key: &str) -> RepositoryResult<()> {
    let normalized: String = key
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    let forbidden = [
        "password",
        "token",
        "cookie",
        "secret",
        "authorization",
        "credential",
        "apikey",
        "botkey",
        "privatekey",
        "qrpayload",
        "qrcode",
        "qrtext",
        "qrsecret",
        "sessionkey",
        "sessiontoken",
    ];
    if forbidden
        .iter()
        .any(|fragment| normalized.contains(fragment))
    {
        return Err(RepositoryError::InvalidInput(
            "secrets and credentials must not be stored in app settings",
        ));
    }
    Ok(())
}

pub(crate) fn validate_json_no_secret_keys(value: &serde_json::Value) -> RepositoryResult<()> {
    match value {
        serde_json::Value::Object(fields) => {
            for (key, value) in fields {
                validate_secret_key(key)?;
                validate_json_no_secret_keys(value)?;
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                validate_json_no_secret_keys(item)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn to_i64(value: u64, field: &'static str) -> RepositoryResult<i64> {
    i64::try_from(value).map_err(|_| RepositoryError::InvalidInput(field))
}
