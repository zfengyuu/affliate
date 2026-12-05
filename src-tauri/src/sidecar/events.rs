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
        permissions::check_source_permission,
    },
    queue::sender::SenderControl,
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
    sender: SenderControl,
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
                        tauri::async_runtime::block_on(async {
                            if sender.is_paused()
                                || !can_forward_zalo_message(&pool, &message).await
                                || sender.is_paused()
                            {
                                return;
                            }
                            let _ = ingest_with_sidecar_then_ack(
                                &pool,
                                message,
                                policy,
                                &sidecar_for_ingest,
                                || async { Ok(()) },
                            )
                            .await;
                        });
                    }
                    Err(SidecarError::Timeout) => continue,
                    Err(_) => break,
                }
            }
        })
        .expect("sidecar event worker thread should start")
}

async fn can_forward_zalo_message(pool: &SqlitePool, message: &IncomingMessage) -> bool {
    let pinned_test_account = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM accounts WHERE id = ? AND channel = 'ZALO_PERSONAL'
         AND is_test_account = 1 AND length(external_account_id) BETWEEN 1 AND 64
         AND external_account_id NOT GLOB '*[^0-9]*')",
    )
    .bind(&message.account_id)
    .fetch_one(pool)
    .await
    .unwrap_or(false);
    if !pinned_test_account {
        return false;
    }
    check_source_permission(
        pool,
        &message.account_id,
        message.channel,
        &message.group_id,
    )
    .await
    .is_ok_and(|decision| decision.allowed)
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn forwarding_checks_the_current_account_and_source_grant() {
        let directory =
            std::env::temp_dir().join(format!("bonbon-zalo-events-{}", uuid::Uuid::new_v4()));
        let pool = crate::db::open_database_at(&directory).await.unwrap();
        sqlx::query(
            "INSERT INTO accounts(id,channel,external_account_id,display_name,is_test_account,created_at)
             VALUES('fixture','ZALO_PERSONAL','123','Fixture',1,'2026-01-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO group_permissions
             (id,channel,account_id,group_id,group_name,role,enabled,authorized_at,expires_at,notes)
             VALUES('grant','ZALO_PERSONAL','fixture','group-1','Fixture group','SOURCE',1,
             datetime('now','-1 day'),datetime('now','+1 day'),'fixture approval')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let message = decode_personal_zalo_message(&json!({
            "event": {
                "event_type": "MESSAGE_RECEIVED", "channel": "ZALO_PERSONAL", "account_id": "fixture",
                "payload": {
                    "text": "fixture text", "group_id": "group-1", "message_id": "message-1",
                    "sender_id": "other", "sent_at": "2026-12-05T00:00:00Z"
                }
            }
        }))
        .unwrap();

        assert!(can_forward_zalo_message(&pool, &message).await);
        sqlx::query("UPDATE group_permissions SET enabled=0 WHERE id='grant'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(!can_forward_zalo_message(&pool, &message).await);
        sqlx::query("UPDATE group_permissions SET enabled=1,expires_at=datetime('now','-1 day') WHERE id='grant'")
            .execute(&pool).await.unwrap();
        assert!(!can_forward_zalo_message(&pool, &message).await);
        sqlx::query(
            "UPDATE group_permissions SET expires_at=datetime('now','+1 day') WHERE id='grant'",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("UPDATE accounts SET external_account_id=NULL WHERE id='fixture'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(!can_forward_zalo_message(&pool, &message).await);
        pool.close().await;
        std::fs::remove_dir_all(directory).unwrap();
    }
}
