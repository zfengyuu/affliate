use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use serde_json::Value;
use sqlx::SqlitePool;

use crate::{
    db::repositories::ChannelType,
    pipeline::{
        dedupe::DedupePolicy,
        ingest::{IncomingMessage, MessageContent, ingest_with_sidecar_then_ack},
    },
};

use super::{SidecarError, SidecarHandle};

const EVENT_POLL_INTERVAL: Duration = Duration::from_millis(250);
const DEDUPE_WINDOW: Duration = Duration::from_secs(60);

/// Runs on a dedicated worker thread so blocking JSONL reads never occupy a Tauri async worker.
/// The Stop flag is registered with desktop shutdown and does not outlive the managed sidecar.
pub fn spawn_event_worker(
    pool: SqlitePool,
    sidecar: SidecarHandle,
    running: Arc<AtomicBool>,
) -> thread::JoinHandle<()> {
    thread::Builder::new()
        .name("bonbon-sidecar-events".to_owned())
        .spawn(move || {
            let policy =
                DedupePolicy::new(DEDUPE_WINDOW).expect("the fixed inbound dedupe window is valid");
            while running.load(Ordering::Acquire) {
                match sidecar.recv_event(EVENT_POLL_INTERVAL) {
                    Ok(value) => {
                        let Some(message) = decode_personal_zalo_message(&value) else {
                            continue;
                        };
                        let pool = pool.clone();
                        let sidecar_for_ingest = sidecar.clone();
                        let _ = tauri::async_runtime::block_on(ingest_with_sidecar_then_ack(
                            &pool,
                            message,
                            policy,
                            &sidecar_for_ingest,
                            || async { Ok(()) },
                        ));
                    }
                    Err(SidecarError::Timeout) => continue,
                    Err(_) => break,
                }
            }
        })
        .expect("sidecar event worker thread should start")
}

fn decode_personal_zalo_message(value: &Value) -> Option<IncomingMessage> {
    let event = value.get("event")?;
    if event.get("event_type")?.as_str()? != "MESSAGE_RECEIVED"
        || event.get("channel")?.as_str()? != "ZALO_PERSONAL"
    {
        return None;
    }
    let payload = event.get("payload")?;
    let content = payload.get("text")?.as_str()?.to_owned();
    let group_id = payload.get("group_id")?.as_str()?.to_owned();
    let external_message_id = payload.get("message_id")?.as_str()?.to_owned();
    let sender_id = payload.get("sender_id")?.as_str()?.to_owned();
    let received_at = payload
        .get("sent_at")
        .and_then(Value::as_str)
        .or_else(|| event.get("occurred_at").and_then(Value::as_str))?
        .to_owned();
    let account_id = event.get("account_id")?.as_str()?.to_owned();
    if content.is_empty()
        || group_id.is_empty()
        || external_message_id.is_empty()
        || sender_id.is_empty()
    {
        return None;
    }

    Some(IncomingMessage {
        account_id,
        channel: ChannelType::ZaloPersonal,
        group_id,
        external_message_id,
        sender_id,
        sender_name: payload
            .get("sender_name")
            .and_then(Value::as_str)
            .map(str::to_owned),
        sender_is_self: payload
            .get("is_from_self")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        sender_is_bot: false,
        received_at,
        content: MessageContent::Text { text: content },
    })
}
