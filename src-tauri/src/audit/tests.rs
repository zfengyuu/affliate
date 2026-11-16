use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};

use super::{
    AuditError, AuditQuery, AuditStore, HealthComponent, HealthStatus, HealthStore, HealthUpdate,
    NewActivityEvent,
};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TestDatabase {
    directory: PathBuf,
    pool: sqlx::SqlitePool,
}

impl TestDatabase {
    fn new() -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join("bonbon-p02-t05-audit-tests");
        fs::create_dir_all(&root).expect("create isolated audit test parent directory");
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock is after Unix epoch")
            .as_nanos();
        let directory = root.join(format!("{}-{nonce}-{id}", std::process::id()));
        fs::create_dir(&directory).expect("create unique temporary audit database directory");
        let pool = tauri::async_runtime::block_on(crate::db::open_database_at(&directory))
            .expect("open isolated database and apply audit migration");
        Self { directory, pool }
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        tauri::async_runtime::block_on(self.pool.close());
        fs::remove_dir_all(&self.directory)
            .expect("remove only the isolated temporary directory created by this test");
    }
}

fn event(id: &str, at: &str, route: Option<&str>, job: Option<&str>) -> NewActivityEvent {
    NewActivityEvent {
        id: id.to_owned(),
        severity: "ERROR".to_owned(),
        component: "CORE".to_owned(),
        event_type: "JOB_FAILED".to_owned(),
        message: "job failed".to_owned(),
        cause: Some("connector timed out".to_owned()),
        phase: Some("dispatch".to_owned()),
        route_id: route.map(str::to_owned),
        job_id: job.map(str::to_owned),
        correlation_id: Some("corr-01".to_owned()),
        trace_id: Some("trace-01".to_owned()),
        details: Some(json!({"count": 1, "retryable": false})),
        created_at: at.to_owned(),
    }
}

#[test]
fn audit_event_serialization_contains_cause_phase_and_redacts_secrets_and_pii() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let store = AuditStore::new(database.pool.clone());
        let mut input = event(
            "event-safe-1",
            "2026-11-17T10:00:00Z",
            Some("route-a"),
            Some("job-a"),
        );
        input.message =
            "failure for person@example.test 0912 345 678 token=token-sentinel".to_owned();
        input.cause = Some("Cookie: session=cookie-sentinel?key=query-sentinel".to_owned());
        input.details = Some(json!({
            "count": 3,
            "outcome": "contact person@example.test token=detail-sentinel",
            "email": "must-not-persist@example.test",
            "token": "secret-detail-sentinel"
        }));

        let stored = store.append(input).await.expect("append sanitized event");
        let serialized = serde_json::to_string(&stored).expect("serialize safe audit DTO");
        for sensitive in [
            "person@example.test",
            "0912 345 678",
            "token-sentinel",
            "cookie-sentinel",
            "query-sentinel",
            "detail-sentinel",
            "must-not-persist@example.test",
            "secret-detail-sentinel",
        ] {
            assert!(!serialized.contains(sensitive), "leaked value {sensitive}");
        }
        assert!(serialized.contains("\"cause\""));
        assert!(serialized.contains("\"phase\":\"dispatch\""));
        assert_eq!(stored.correlation_id.as_deref(), Some("corr-01"));
        assert_eq!(stored.trace_id.as_deref(), Some("trace-01"));

        let raw: String = sqlx::query_scalar(
            "SELECT message || COALESCE(cause,'') || COALESCE(details,'') FROM activity_events WHERE id=?",
        )
        .bind("event-safe-1")
        .fetch_one(&database.pool)
        .await
        .expect("read raw stored text for privacy assertion");
        assert!(!raw.contains("person@example.test"));
        assert!(!raw.contains("token-sentinel"));
        assert!(!raw.contains("cookie-sentinel"));
        assert!(!raw.contains("must-not-persist@example.test"));
        assert!(raw.contains("[REDACTED]"));
        assert!(raw.contains("[PII]"));
    });
}

#[test]
fn legacy_activity_reads_are_redacted_and_unknown_detail_keys_are_omitted() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        sqlx::query(
            "INSERT INTO activity_events (id,severity,component,event_type,message,details,created_at) \
             VALUES ('legacy-event','INFO','CORE','LEGACY','email legacy@example.test token=legacy-token', \
             '{\"outcome\":\"legacy@example.test\",\"email\":\"private@example.test\",\"count\":2}', \
             '2026-11-17T10:00:00Z')",
        )
        .execute(&database.pool)
        .await
        .expect("insert legacy row directly to model pre-filter data");

        let audit = AuditStore::new(database.pool.clone());
        let stored = audit
            .get("legacy-event")
            .await
            .expect("read legacy row through redacting boundary")
            .expect("legacy row exists");
        let safe = serde_json::to_string(&stored).expect("serialize returned safe row");
        for private_value in [
            "legacy@example.test",
            "legacy-token",
            "private@example.test",
        ] {
            assert!(!safe.contains(private_value));
        }
        assert_eq!(
            stored
                .details
                .as_ref()
                .and_then(Value::as_object)
                .unwrap()
                .len(),
            2
        );
        assert_eq!(stored.details.as_ref().unwrap()["count"], 2);
        assert!(
            stored.details.as_ref().unwrap()["outcome"]
                .as_str()
                .unwrap()
                .contains("[PII]")
        );

        let exported = audit
            .export(AuditQuery::new(None, None, None, None, None, None).unwrap())
            .await
            .expect("export rows through redacting boundary");
        let exported_json = serde_json::to_string(&exported).unwrap();
        assert!(!exported_json.contains("legacy@example.test"));
        assert!(!exported_json.contains("legacy-token"));
        assert!(!exported_json.contains("private@example.test"));
    });
}

#[test]
fn audit_filters_by_route_job_and_inclusive_time_range() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let store = AuditStore::new(database.pool.clone());
        for (id, at, route, job) in [
            ("event-1", "2026-11-17T09:00:00Z", "route-a", "job-a"),
            ("event-2", "2026-11-17T10:00:00Z", "route-a", "job-b"),
            ("event-3", "2026-11-17T11:00:00Z", "route-b", "job-a"),
            ("event-4", "2026-11-17T12:00:00Z", "route-a", "job-a"),
            ("event-5", "2026-11-17T10:00:00.100Z", "route-a", "job-a"),
        ] {
            store
                .append(event(id, at, Some(route), Some(job)))
                .await
                .expect("append test event");
        }
        let query = AuditQuery::new(
            Some("route-a".to_owned()),
            Some("job-a".to_owned()),
            Some("2026-11-17T09:00:00Z".to_owned()),
            Some("2026-11-17T09:59:59Z".to_owned()),
            Some(10),
            Some(0),
        )
        .expect("valid route/job/time query");
        let page = store.list(query).await.expect("filter event page");
        assert_eq!(page.total, 1);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].id, "event-1");

        let fractional_query = AuditQuery::new(
            Some("route-a".to_owned()),
            Some("job-a".to_owned()),
            Some("2026-11-17T10:00:00.050Z".to_owned()),
            Some("2026-11-17T10:00:00.500Z".to_owned()),
            None,
            None,
        )
        .expect("valid fractional UTC range");
        let fractional_page = store
            .list(fractional_query)
            .await
            .expect("filter fractional timestamp");
        assert_eq!(fractional_page.total, 1);
        assert_eq!(fractional_page.items[0].id, "event-5");

        let invalid = AuditQuery::new(
            None,
            None,
            Some("2026-02-31T00:00:00Z".to_owned()),
            None,
            None,
            None,
        );
        assert!(matches!(invalid, Err(AuditError::InvalidInput(_))));
    });
}

#[test]
fn audit_events_cannot_be_updated_and_invalid_bounds_are_rejected() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let store = AuditStore::new(database.pool.clone());
        store
            .append(event("immutable-event", "2026-11-17T10:00:00Z", None, None))
            .await
            .expect("append immutable event");
        let update = sqlx::query("UPDATE activity_events SET message='changed' WHERE id=?")
            .bind("immutable-event")
            .execute(&database.pool)
            .await;
        assert!(update.is_err(), "database should reject event mutation");

        let invalid_page = AuditQuery::new(None, None, None, None, Some(201), None);
        assert!(matches!(invalid_page, Err(AuditError::InvalidInput(_))));
        let invalid_event = event("bad id", "2026-11-17T10:00:00Z", None, None).validate();
        assert!(matches!(invalid_event, Err(AuditError::InvalidInput(_))));
    });
}

#[test]
fn health_store_starts_unobserved_then_persists_explicit_heartbeat_and_trace_ids() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        let store = HealthStore::new(database.pool.clone());
        assert!(store.get(HealthComponent::Sidecar).await.unwrap().is_none());
        let record = store
            .record(HealthUpdate {
                component: HealthComponent::Database,
                status: HealthStatus::Healthy,
                heartbeat_at: "2026-11-17T10:01:00Z".to_owned(),
                correlation_id: Some("corr-db-1".to_owned()),
                trace_id: Some("trace-db-1".to_owned()),
                cause: None,
                phase: Some("migration".to_owned()),
            })
            .await
            .expect("record explicitly observed database state");
        assert_eq!(record.component, "DATABASE");
        assert_eq!(record.status, "HEALTHY");
        assert_eq!(record.heartbeat_at, "2026-11-17T10:01:00.000000000Z");
        assert_eq!(record.correlation_id.as_deref(), Some("corr-db-1"));
        assert_eq!(record.trace_id.as_deref(), Some("trace-db-1"));
        assert_eq!(record.phase.as_deref(), Some("migration"));
        assert!(store.get(HealthComponent::Sidecar).await.unwrap().is_none());
    });
}
