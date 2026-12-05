use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tauri::State;

use crate::{
    queue::sender::{self, SenderControl},
    sidecar::SidecarState,
};

use super::{IpcResult, apply_zalo_kill_switch, queue_error};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SenderGateRequest {
    enabled: bool,
}

#[tauri::command]
pub async fn set_sender_gate(
    request: SenderGateRequest,
    db: State<'_, SqlitePool>,
    control: State<'_, SenderControl>,
) -> IpcResult<Value> {
    sender::set_send_gate(&db, &control, request.enabled)
        .await
        .map_err(queue_error)?;
    Ok(json!({
        "send_enabled": request.enabled,
        "sending": control.can_send(),
    }))
}

#[tauri::command]
pub async fn cancel_all_jobs(
    db: State<'_, SqlitePool>,
    control: State<'_, SenderControl>,
    sidecar: State<'_, SidecarState>,
) -> IpcResult<Value> {
    let _change = control.lock_pause_changes().await;
    let (cancelled, notified) = tokio::join!(
        sender::cancel_all_queued(&db, &control),
        apply_zalo_kill_switch(&sidecar, true),
    );
    let cancelled = cancelled.map_err(queue_error)?;
    notified?;
    Ok(json!({
        "cancelled_count": cancelled,
        "is_paused": true,
    }))
}
