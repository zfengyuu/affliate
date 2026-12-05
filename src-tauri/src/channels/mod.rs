//! Typed connection lifecycle state returned by the sidecar to the Tauri API.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConnectionState {
    Disconnected,
    Connecting,
    QrWait,
    Connected,
    Listening,
    Degraded,
    Reconnecting,
    Stopped,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleError {
    pub code: String,
    pub message: String,
    pub action: String,
    pub attempt: u8,
    pub retryable: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSnapshot {
    pub schema_version: u8,
    pub account_id: String,
    pub channel: String,
    pub state: ConnectionState,
    pub connected: bool,
    pub listening: bool,
    pub attempt: u8,
    pub retry_limit: u8,
    pub qr_expires_at: Option<String>,
    pub last_error: Option<LifecycleError>,
    pub updated_at: String,
}

impl ConnectionSnapshot {
    pub fn decode(value: serde_json::Value) -> Result<Self, String> {
        let snapshot: Self = serde_json::from_value(value)
            .map_err(|_| "Sidecar returned an invalid connection state.".to_owned())?;
        if snapshot.schema_version != 1
            || snapshot.account_id.is_empty()
            || snapshot.channel.is_empty()
            || snapshot.attempt > snapshot.retry_limit
            || snapshot.retry_limit == 0
            || (snapshot.listening && !snapshot.connected)
            || (snapshot.state == ConnectionState::Connected
                && (!snapshot.connected || snapshot.listening))
            || (snapshot.state == ConnectionState::Listening
                && (!snapshot.connected || !snapshot.listening))
        {
            return Err("Sidecar returned an inconsistent connection state.".to_owned());
        }
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::{ConnectionSnapshot, ConnectionState};
    use serde_json::json;

    fn snapshot(state: &str, connected: bool, listening: bool) -> serde_json::Value {
        json!({
            "schemaVersion": 1,
            "accountId": "account-1",
            "channel": "MOCK",
            "state": state,
            "connected": connected,
            "listening": listening,
            "attempt": 1,
            "retryLimit": 3,
            "qrExpiresAt": null,
            "lastError": null,
            "updatedAt": "2026-11-20T00:00:00.000Z"
        })
    }

    #[test]
    fn api_snapshot_distinguishes_connected_from_listening() {
        let connected = ConnectionSnapshot::decode(snapshot("CONNECTED", true, false)).unwrap();
        let listening = ConnectionSnapshot::decode(snapshot("LISTENING", true, true)).unwrap();
        assert_eq!(connected.state, ConnectionState::Connected);
        assert!(connected.connected);
        assert!(!connected.listening);
        assert_eq!(listening.state, ConnectionState::Listening);
        assert!(listening.connected);
        assert!(listening.listening);
    }

    #[test]
    fn rejects_inconsistent_connection_and_listener_flags() {
        assert!(ConnectionSnapshot::decode(snapshot("LISTENING", true, false)).is_err());
        assert!(ConnectionSnapshot::decode(snapshot("CONNECTED", false, false)).is_err());
        assert!(ConnectionSnapshot::decode(snapshot("LISTENING", false, true)).is_err());
    }

    #[test]
    fn zalo_kill_switch_requires_global_scope() {
        let payload = serde_json::json!({"engaged": true});
        let request =
            crate::sidecar::SidecarRequest::new("ZALO_KILL_SWITCH", None, None, payload.clone());
        assert!(request.encode(256 * 1024).is_ok());
        let scoped = crate::sidecar::SidecarRequest::new(
            "ZALO_KILL_SWITCH",
            Some("account-1"),
            Some("ZALO_PERSONAL"),
            payload,
        );
        assert!(scoped.encode(256 * 1024).is_err());
    }

    #[test]
    fn sidecar_protocol_accepts_lifecycle_operations() {
        for operation in [
            "CONNECT",
            "START_LISTENING",
            "GET_CONNECTION_STATE",
            "RECONNECT",
            "DISCONNECT",
            "ZALO_SOURCE_GRANTS",
        ] {
            let request = crate::sidecar::SidecarRequest::new(
                operation,
                Some("account-1"),
                Some("MOCK"),
                serde_json::json!({}),
            );
            assert!(
                request.encode(256 * 1024).is_ok(),
                "{operation} should be allowed"
            );
        }
    }
}
