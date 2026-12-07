use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

pub const IPC_VERSION: u8 = 1;
pub const DEFAULT_MAX_FRAME_BYTES: usize = 256 * 1024;

const SECRET_FIELDS: &[&str] = &[
    "auth",
    "authorization",
    "access_token",
    "api_token",
    "bot_token",
    "cookie",
    "cookies",
    "password",
    "qr_payload",
    "qr_secret",
    "qrcode",
    "qrcode_text",
    "secret",
    "secret_key",
    "session_key",
    "telegram_token",
    "token",
    "zalo_cookie",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcRequest {
    pub v: u8,
    pub id: String,
    pub op: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    pub sent_at: String,
    pub payload: Value,
}

impl RpcRequest {
    pub fn new(op: &str, account_id: Option<&str>, channel: Option<&str>, payload: Value) -> Self {
        let sent_at = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned());
        Self {
            v: IPC_VERSION,
            id: format!("req_{}", Uuid::new_v4()),
            op: op.to_owned(),
            account_id: account_id.map(str::to_owned),
            channel: channel.map(str::to_owned),
            sent_at,
            payload,
        }
    }

    pub fn encode(&self, max_frame_bytes: usize) -> Result<Vec<u8>, ProtocolError> {
        if !matches!(
            self.op.as_str(),
            "CONNECT"
                | "DISCONNECT"
                | "START_LISTENING"
                | "GET_CONNECTION_STATE"
                | "RECONNECT"
                | "LIST_GROUPS"
                | "SEND_MESSAGE"
                | "ACK_TELEGRAM_EVENT"
                | "HEALTH"
                | "GET_EPHEMERAL_QR"
                | "ZALO_KILL_SWITCH"
                | "ZALO_SOURCE_GRANTS"
                | "PROCESS_CONTENT"
                | "CONVERT_AFFILIATE"
        ) {
            return Err(ProtocolError::InvalidOperation);
        }
        match self.op.as_str() {
            "CONVERT_AFFILIATE" | "ZALO_KILL_SWITCH" => {
                if self.account_id.is_some() || self.channel.is_some() {
                    return Err(ProtocolError::InvalidEnvelope);
                }
            }
            // HEALTH is the supervisor's existing process-wide heartbeat and is intentionally
            // accountless. Every connector/content operation must carry both scope fields.
            "HEALTH" => {}
            _ => {
                if self
                    .account_id
                    .as_deref()
                    .is_none_or(|value| value.trim().is_empty())
                    || self
                        .channel
                        .as_deref()
                        .is_none_or(|value| value.trim().is_empty())
                {
                    return Err(ProtocolError::InvalidEnvelope);
                }
            }
        }
        if contains_secret_field(&self.payload) {
            return Err(ProtocolError::SecretField);
        }
        let mut bytes = serde_json::to_vec(self).map_err(|_| ProtocolError::MalformedJson)?;
        if bytes.len() + 1 > max_frame_bytes {
            return Err(ProtocolError::FrameTooLarge);
        }
        bytes.push(b'\n');
        Ok(bytes)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcResponse {
    pub v: u8,
    pub request_id: String,
    pub ok: bool,
    #[serde(default)]
    pub result: Option<Value>,
    #[serde(default)]
    pub error: Option<RpcError>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    MalformedJson,
    MissingNewline,
    FrameTooLarge,
    UnsupportedVersion,
    InvalidEnvelope,
    InvalidOperation,
    SecretField,
    CorrelationMismatch,
}

impl std::fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::MalformedJson => "sidecar stdout contained malformed JSON",
            Self::MissingNewline => "sidecar frame is missing its newline delimiter",
            Self::FrameTooLarge => "sidecar frame exceeded the configured byte limit",
            Self::UnsupportedVersion => "sidecar used an unsupported IPC version",
            Self::InvalidEnvelope => "sidecar response envelope is invalid",
            Self::InvalidOperation => "IPC request operation is unsupported",
            Self::SecretField => "sidecar response contained a prohibited secret field",
            Self::CorrelationMismatch => {
                "sidecar response request id did not match the pending request"
            }
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for ProtocolError {}

#[derive(Debug)]
pub enum SidecarMessage {
    Response(RpcResponse),
    Event(Value),
}

pub fn decode_message(bytes: &[u8]) -> Result<SidecarMessage, ProtocolError> {
    if bytes.is_empty() || bytes.last() != Some(&b'\n') {
        return Err(ProtocolError::MissingNewline);
    }
    let value: Value = serde_json::from_slice(&bytes[..bytes.len() - 1])
        .map_err(|_| ProtocolError::MalformedJson)?;
    if contains_secret_field(&value) {
        return Err(ProtocolError::SecretField);
    }
    let Some(object) = value.as_object() else {
        return Err(ProtocolError::InvalidEnvelope);
    };
    if object.get("v").and_then(Value::as_u64) != Some(u64::from(IPC_VERSION)) {
        return Err(ProtocolError::UnsupportedVersion);
    }
    if object.get("requestId").and_then(Value::as_str).is_some() {
        let response: RpcResponse =
            serde_json::from_value(value).map_err(|_| ProtocolError::InvalidEnvelope)?;
        return Ok(SidecarMessage::Response(response));
    }
    if object.get("eventId").and_then(Value::as_str).is_some() {
        return Ok(SidecarMessage::Event(value));
    }
    Err(ProtocolError::InvalidEnvelope)
}

pub fn contains_secret_field(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(contains_secret_field),
        Value::Object(fields) => fields.iter().any(|(key, child)| {
            let normalized = key.to_ascii_lowercase().replace(['_', '-', ' '], "");
            SECRET_FIELDS
                .iter()
                .any(|secret| secret.replace('_', "") == normalized)
                || contains_secret_field(child)
        }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{ProtocolError, RpcRequest};
    use serde_json::json;

    #[test]
    fn process_content_rpc_is_allowed_and_frame_bounded() {
        let request = RpcRequest::new(
            "PROCESS_CONTENT",
            Some("mock-account"),
            Some("MOCK"),
            json!({ "content": { "kind": "text", "text": "mock message" } }),
        );
        let frame = request
            .encode(256 * 1024)
            .expect("processor RPC should be allowed");
        assert!(frame.ends_with(b"\n"));
        assert!(frame.len() <= 256 * 1024);
    }

    #[test]
    fn local_affiliate_conversion_is_allowed_without_account_scope() {
        let request = RpcRequest::new(
            "CONVERT_AFFILIATE",
            None,
            None,
            json!({
                "mode": "DRAFT_AN_REDIR",
                "originalUrl": "https://shopee.vn/product-i.501.601",
                "affiliateId": "12345",
                "subId": "fixture_1",
            }),
        );
        let frame = request
            .encode(256 * 1024)
            .expect("local conversion RPC is an allowlisted, accountless operation");
        let envelope: serde_json::Value =
            serde_json::from_slice(&frame[..frame.len() - 1]).expect("valid JSON frame");
        assert_eq!(envelope["op"], "CONVERT_AFFILIATE");
        assert!(envelope.get("accountId").is_none());
        assert!(envelope.get("channel").is_none());
    }

    #[test]
    fn connector_rpc_requires_account_and_channel_scope() {
        let missing_account = RpcRequest::new("PROCESS_CONTENT", None, Some("MOCK"), json!({}));
        assert_eq!(
            missing_account.encode(256 * 1024).unwrap_err(),
            ProtocolError::InvalidEnvelope
        );
        let missing_channel = RpcRequest::new("PROCESS_CONTENT", Some("account"), None, json!({}));
        assert_eq!(
            missing_channel.encode(256 * 1024).unwrap_err(),
            ProtocolError::InvalidEnvelope
        );
    }

    #[test]
    fn unknown_processing_operation_fails_closed() {
        let request = RpcRequest::new("PROCESS_CONTENT_UNSAFE", None, None, json!({}));
        assert_eq!(
            request.encode(256 * 1024).unwrap_err(),
            ProtocolError::InvalidOperation
        );
    }
}
