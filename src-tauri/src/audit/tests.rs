use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};

use super::{
    AuditError, AuditQuery, AuditStore, HealthComponent, HealthStatus, HealthStore, HealthUpdate,
    HistoryFilters, HistoryQuery, NewActivityEvent,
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
        assert!(stored.details.as_ref().unwrap()["outcome"]
            .as_str()
            .unwrap()
            .contains("[PII]"));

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
fn history_filters_are_exact_counted_ordered_and_inclusive_with_safe_detail_and_export() {
    let database = TestDatabase::new();
    tauri::async_runtime::block_on(async {
        for (id, channel) in [
            ("src-a", "MOCK"),
            ("src-b", "MOCK"),
            ("dst-a", "MOCK"),
            ("dst-b", "MOCK"),
        ] {
            sqlx::query("INSERT INTO accounts(id,channel,display_name,created_at) VALUES(?,?,?,?)")
                .bind(id)
                .bind(channel)
                .bind("Fixture account")
                .bind("2026-11-17T00:00:00Z")
                .execute(&database.pool)
                .await
                .expect("insert synthetic history account");
        }
        for (id, source_group, destination_group) in [
            ("route-a", "same-group", "same-destination"),
            ("route-b", "same-group", "same-destination"),
        ] {
            sqlx::query(
                "INSERT INTO routes(id,name,source_channel,source_group_id,destination_channel, \
                 destination_group_id,created_at,updated_at) VALUES(?, 'Fixture route','MOCK',?, \
                 'MOCK',?,'2026-11-17T00:00:00Z','2026-11-17T00:00:00Z')",
            )
            .bind(id)
            .bind(source_group)
            .bind(destination_group)
            .execute(&database.pool)
            .await
            .expect("insert synthetic route");
        }
        for (id, account, group, sub_id, route, destination, status, created_at, error) in [
            (
                "deal-a",
                "src-a",
                "same-group",
                "sub-a",
                "route-a",
                "dst-a",
                "SENT",
                "2026-11-20T12:00:00Z",
                None,
            ),
            (
                "deal-b",
                "src-b",
                "same-group",
                "sub-b",
                "route-b",
                "dst-b",
                "FAILED",
                "2026-11-21T12:00:00Z",
                Some("failure for private@example.test"),
            ),
            (
                "deal-c",
                "src-a",
                "other-group",
                "sub-a",
                "route-a",
                "dst-a",
                "UNKNOWN",
                "2026-11-20T12:00:00Z",
                None,
            ),
        ] {
            let message_id = format!("msg-{id}");
            let job_id = format!("job-{}", id.trim_start_matches("deal-"));
            sqlx::query(
                "INSERT INTO source_messages(id,account_id,group_id,external_message_id,sender_id, \
                 raw_text_excerpt,content_hash,received_at) VALUES(?,?,?,?,?,'fixture','hash',?)",
            )
            .bind(&message_id)
            .bind(account)
            .bind(group)
            .bind(format!("external-{id}"))
            .bind("sender-fixture")
            .bind(created_at)
            .execute(&database.pool)
            .await
            .expect("insert synthetic source message");
            sqlx::query(
                "INSERT INTO deals(id,source_message_id,raw_url,canonical_url,shop_id,item_id, \
                 sub_id,status,created_at,updated_at) VALUES(?,?, 'https://shop.invalid/p/1', \
                 'https://shop.invalid/p/1','shop','item',?,'NEEDS_REVIEW',?,?)",
            )
            .bind(id)
            .bind(&message_id)
            .bind(sub_id)
            .bind(created_at)
            .bind(created_at)
            .execute(&database.pool)
            .await
            .expect("insert synthetic deal");
            sqlx::query(
                "INSERT INTO jobs(id,deal_id,route_id,destination_channel,destination_account_id, \
                 destination_group_id,status,payload_text,last_error,created_at,updated_at) \
                 VALUES(?,?,?,'MOCK',?,'same-destination',?,'Synthetic draft',?,?,?)",
            )
            .bind(job_id)
            .bind(id)
            .bind(route)
            .bind(destination)
            .bind(status)
            .bind(error)
            .bind(created_at)
            .bind(created_at)
            .execute(&database.pool)
            .await
            .expect("insert synthetic history job");
        }

        let store = AuditStore::new(database.pool.clone());
        let matching_ids = |filters: HistoryFilters| async {
            store
                .list_history(HistoryQuery::new(filters, Some(20), Some(0)).unwrap())
                .await
                .unwrap()
                .items
                .into_iter()
                .map(|record| record.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            matching_ids(HistoryFilters {
                source_account_id: Some("src-a".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-c", "job-a"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                source_channel: Some("MOCK".into()),
                ..HistoryFilters::default()
            })
            .await
            .len(),
            3
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                source_account_id: Some("src-a".into()),
                source_group_id: Some("same-group".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-a"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                destination_account_id: Some("dst-a".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-c", "job-a"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                destination_channel: Some("MOCK".into()),
                ..HistoryFilters::default()
            })
            .await
            .len(),
            3
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                destination_account_id: Some("dst-a".into()),
                destination_group_id: Some("same-destination".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-c", "job-a"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                route_id: Some("route-b".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-b"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                status: Some("FAILED".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-b"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                sub_id: Some("sub-a".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-c", "job-a"]
        );
        assert_eq!(
            matching_ids(HistoryFilters {
                from: Some("2026-11-20T12:00:00Z".into()),
                to: Some("2026-11-20T12:00:00Z".into()),
                ..HistoryFilters::default()
            })
            .await,
            ["job-c", "job-a"]
        );
        let combined = store
            .list_history(
                HistoryQuery::new(
                    HistoryFilters {
                        source_account_id: Some("src-a".into()),
                        source_group_id: Some("other-group".into()),
                        destination_account_id: Some("dst-a".into()),
                        route_id: Some("route-a".into()),
                        status: Some("UNKNOWN".into()),
                        sub_id: Some("sub-a".into()),
                        ..HistoryFilters::default()
                    },
                    Some(1),
                    Some(0),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(combined.total, 1);
        assert_eq!(combined.items[0].id, "job-c");
        assert!(!combined.has_more);

        let page = store
            .list_history(HistoryQuery::new(HistoryFilters::default(), Some(1), Some(1)).unwrap())
            .await
            .unwrap();
        assert_eq!(page.total, 3);
        assert_eq!(page.items[0].id, "job-c");
        assert!(page.has_more);
        let empty = store
            .list_history(HistoryQuery::new(HistoryFilters::default(), Some(1), Some(10)).unwrap())
            .await
            .unwrap();
        assert!(empty.items.is_empty());
        assert_eq!(empty.total, 3);
        assert!(!empty.has_more);

        let exported = store
            .export_history(
                HistoryQuery::new(
                    HistoryFilters {
                        source_account_id: Some("src-a".into()),
                        ..HistoryFilters::default()
                    },
                    None,
                    Some(0),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exported.total, 2);
        assert_eq!(
            exported
                .items
                .iter()
                .map(|record| record.id.as_str())
                .collect::<Vec<_>>(),
            ["job-c", "job-a"]
        );
        assert!(!exported.truncated);

        let failed_export = store
            .export_history(
                HistoryQuery::new(
                    HistoryFilters {
                        source_account_id: Some("src-b".into()),
                        status: Some("FAILED".into()),
                        ..HistoryFilters::default()
                    },
                    None,
                    Some(0),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(failed_export.items.len(), 1);
        let exported_error = failed_export.items[0].last_error.as_deref().unwrap();
        assert!(exported_error.contains("[PII]"));
        assert!(!exported_error.contains("private@example.test"));
        let unknown_detail = store.get_history("job-c").await.unwrap().unwrap();
        assert!(unknown_detail
            .job
            .last_error
            .as_deref()
            .unwrap()
            .contains("reconcile the provider result"));

        let detail = store
            .get_history("job-b")
            .await
            .unwrap()
            .expect("history detail exists");
        assert!(detail.job.last_error.as_deref().unwrap().contains("[PII]"));
        assert!(!detail
            .job
            .last_error
            .as_deref()
            .unwrap()
            .contains("private@example.test"));
        let timeline_event = event(
            "timeline-private",
            "2026-11-21T12:01:00Z",
            Some("route-b"),
            Some("job-b"),
        );
        store.append(timeline_event).await.unwrap();
        let detail = store.get_history("job-b").await.unwrap().unwrap();
        assert_eq!(detail.timeline.len(), 1);
        assert_eq!(detail.timeline[0].route_id.as_deref(), Some("route-b"));
        assert_eq!(
            detail.timeline[0].correlation_id.as_deref(),
            Some("corr-01")
        );
        assert!(!serde_json::to_string(&detail)
            .unwrap()
            .contains("private@example.test"));

        for invalid in [
            HistoryQuery::new(
                HistoryFilters {
                    source_channel: Some("UNKNOWN".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(
                HistoryFilters {
                    status: Some("RETRYABLE_FAILED".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(
                HistoryFilters {
                    sub_id: Some("*".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(
                HistoryFilters {
                    source_group_id: Some("same-group".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(
                HistoryFilters {
                    destination_group_id: Some("same-destination".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(
                HistoryFilters {
                    from: Some("2026-11-22T00:00:00Z".into()),
                    to: Some("2026-11-21T00:00:00Z".into()),
                    ..HistoryFilters::default()
                },
                None,
                None,
            ),
            HistoryQuery::new(HistoryFilters::default(), Some(201), None),
        ] {
            assert!(matches!(invalid, Err(AuditError::InvalidInput(_))));
        }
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
