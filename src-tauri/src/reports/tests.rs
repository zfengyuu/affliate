use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

use reqwest::header::HeaderValue;
use sqlx::sqlite::SqlitePoolOptions;

use super::client::{Reply, Transport};
use super::*;

const FROM: i64 = 1_700_000_000;
const TO: i64 = FROM + 86_400;
const FIXTURE_SECRET: &str = "not-a-real-secret";

#[derive(Default)]
struct TestCredentials {
    entries: Mutex<HashMap<String, Vec<u8>>>,
    fail_store_after_write: AtomicBool,
    fail_revoke: AtomicBool,
    reads: AtomicUsize,
    wait_for_read: Option<(tokio::sync::Notify, tokio::sync::Notify)>,
}

impl Credentials for TestCredentials {
    async fn store(
        &self,
        reference: &SecretReference,
        value: SecretValue,
    ) -> Result<(), ReportError> {
        self.entries
            .lock()
            .unwrap()
            .insert(reference.as_str().to_owned(), value.expose_bytes().to_vec());
        if self.fail_store_after_write.load(Ordering::Relaxed) {
            return Err(ReportError::Credential);
        }
        Ok(())
    }

    async fn read(&self, reference: SecretReference) -> Result<SecretValue, ReportError> {
        self.reads.fetch_add(1, Ordering::Relaxed);
        if let Some((started, release)) = &self.wait_for_read {
            started.notify_one();
            release.notified().await;
        }
        self.entries
            .lock()
            .unwrap()
            .get(reference.as_str())
            .cloned()
            .map(SecretValue::new)
            .ok_or(ReportError::Credential)
    }

    async fn revoke(&self, reference: SecretReference) -> Result<(), ReportError> {
        if self.fail_revoke.load(Ordering::Relaxed) {
            return Err(ReportError::Credential);
        }
        self.entries.lock().unwrap().remove(reference.as_str());
        Ok(())
    }
}

struct TestTransport {
    responses: Mutex<VecDeque<Result<Reply, ReportError>>>,
    queries: Mutex<Vec<String>>,
    starts: Mutex<Vec<Instant>>,
}

impl TestTransport {
    fn new(responses: impl IntoIterator<Item = Result<Reply, ReportError>>) -> Self {
        Self {
            responses: Mutex::new(responses.into_iter().collect()),
            queries: Mutex::default(),
            starts: Mutex::default(),
        }
    }
}

impl Transport for TestTransport {
    async fn send(&self, body: String, authorization: HeaderValue) -> Result<Reply, ReportError> {
        self.starts.lock().unwrap().push(Instant::now());
        assert!(authorization.is_sensitive());
        assert!(!body.contains(FIXTURE_SECRET));
        self.queries.lock().unwrap().push(
            serde_json::from_str::<serde_json::Value>(&body).unwrap()["query"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("no extra provider calls")
    }
}

async fn fixture() -> SqlitePool {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();
    sqlx::query(
        "INSERT INTO affiliate_profiles (id,name,affiliate_id,default_sub_id,created_at)
                 VALUES ('a','Fixture A','9001','default','2026-01-01T00:00:00Z'),
                        ('b','Fixture B','9002','default','2026-01-01T00:00:00Z')",
    )
    .execute(&db)
    .await
    .unwrap();
    db
}

fn credential_fixture() -> SecretValue {
    credential_bytes("123".into(), FIXTURE_SECRET.into()).unwrap()
}

fn selection(source: Source) -> SyncSelection {
    SyncSelection::new(
        Range { from: FROM, to: TO },
        source,
        matches!(source, Source::Validated).then_some("9223372036854775807"),
    )
    .unwrap()
}

fn node(id: serde_json::Value, time: i64, amount: &str) -> serde_json::Value {
    serde_json::json!({ "conversionId": id, "purchaseTime": time, "netCommission": amount })
}

fn reply(
    source: Source,
    rows: Vec<serde_json::Value>,
    more: bool,
    cursor: Option<&str>,
) -> Result<Reply, ReportError> {
    let body = serde_json::json!({ "data": { (source.query_name()): {
        "nodes": rows, "pageInfo": {"hasNextPage": more, "scrollId": cursor}
    }}});
    Ok(Reply {
        body: serde_json::to_vec(&body).unwrap(),
    })
}

#[tokio::test]
async fn disabled_grant_fails_before_keychain_or_transport() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    let transport = TestTransport::new([]);
    let error = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut None,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(error, ReportError::Permission);
    assert_eq!(secrets.reads.load(Ordering::Relaxed), 0);
    assert!(transport.queries.lock().unwrap().is_empty());
    assert_eq!(
        serde_json::to_value(
            store::status(&db, "a", selection(Source::Conversion).range, 0)
                .await
                .unwrap()
        )
        .unwrap()["grant"],
        "OFF"
    );
}

#[tokio::test]
async fn grant_compensates_partial_keychain_write_and_disable_survives_revoke_failure() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    secrets
        .fail_store_after_write
        .store(true, Ordering::Relaxed);
    assert_eq!(
        grant(&db, &secrets, "a", credential_fixture()).await,
        Err(ReportError::Credential)
    );
    assert!(!has_report_credential(&db, "a").await.unwrap());
    assert!(secrets.entries.lock().unwrap().is_empty());

    secrets
        .fail_store_after_write
        .store(false, Ordering::Relaxed);
    grant(&db, &secrets, "a", credential_fixture())
        .await
        .unwrap();
    assert_eq!(
        grant(&db, &secrets, "a", credential_fixture()).await,
        Err(ReportError::AlreadyGranted)
    );
    let serialized = serde_json::to_string(
        &store::status(&db, "a", selection(Source::Conversion).range, 0)
            .await
            .unwrap(),
    )
    .unwrap();
    let (reference, stored): (String, String) = sqlx::query_as(
        "SELECT credential_ref,affiliate_id FROM shopee_report_grants WHERE profile_id='a'",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(reference.starts_with("secure-store://"));
    assert_eq!(stored, "9001");
    assert!(!serialized.contains(&reference));
    assert!(!serialized.contains(FIXTURE_SECRET));
    assert!(!reference.contains(FIXTURE_SECRET));
    assert!(format!("{:?}", credential_fixture()).contains("[REDACTED]"));

    secrets.fail_revoke.store(true, Ordering::Relaxed);
    assert_eq!(
        revoke(&db, &secrets, "a").await,
        Err(ReportError::Credential)
    );
    assert!(has_report_credential(&db, "a").await.unwrap());
    assert!(matches!(
        store::active_grant(&db, "a").await,
        Err(ReportError::Permission)
    ));
    assert!(secrets.entries.lock().unwrap().contains_key(&reference));

    secrets.fail_revoke.store(false, Ordering::Relaxed);
    revoke(&db, &secrets, "a").await.unwrap();
    revoke(&db, &secrets, "a").await.unwrap();
    assert!(!has_report_credential(&db, "a").await.unwrap());
    assert!(secrets.entries.lock().unwrap().is_empty());
}

#[tokio::test]
async fn database_enable_failure_compensates_keychain_write() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    sqlx::query(
        "CREATE TRIGGER deny_enable BEFORE UPDATE OF enabled ON shopee_report_grants
                 WHEN NEW.enabled=1 BEGIN SELECT RAISE(ABORT,'fixture'); END",
    )
    .execute(&db)
    .await
    .unwrap();
    assert_eq!(
        grant(&db, &secrets, "a", credential_fixture()).await,
        Err(ReportError::Storage)
    );
    assert!(!has_report_credential(&db, "a").await.unwrap());
    assert!(secrets.entries.lock().unwrap().is_empty());
}

#[tokio::test]
async fn pages_dedupe_exact_ids_keep_decimals_and_reconcile_by_source() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    grant(&db, &secrets, "a", credential_fixture())
        .await
        .unwrap();
    let row = node(serde_json::json!(9223372036854775807_i64), FROM, "001.2300");
    let transport = TestTransport::new([
        reply(
            Source::Conversion,
            vec![row.clone()],
            true,
            Some("cursor\"1"),
        ),
        reply(
            Source::Conversion,
            vec![row.clone(), node(serde_json::json!(2), TO, "99")],
            false,
            None,
        ),
        reply(Source::Conversion, vec![row], false, None),
        reply(
            Source::Validated,
            vec![node(
                serde_json::json!("9223372036854775807"),
                FROM,
                "1.123456789012",
            )],
            false,
            None,
        ),
    ]);
    let result = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut None,
    )
    .await
    .unwrap();
    assert_eq!((result.received, result.changed), (1, 1));
    let result = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut None,
    )
    .await
    .unwrap();
    assert_eq!((result.received, result.changed), (1, 0));
    let result = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Validated),
        &mut None,
    )
    .await
    .unwrap();
    assert_eq!((result.received, result.changed), (1, 1));
    let provenance = serde_json::to_value(
        store::status(&db, "a", selection(Source::Conversion).range, 0)
            .await
            .unwrap(),
    )
    .unwrap();
    let rows = provenance["rows"].as_array().unwrap();
    assert_eq!(
        (rows.len(), rows[0]["net_commission"].as_str()),
        (2, Some("1.23"))
    );
    assert_eq!(rows[0]["conversion_id"], "9223372036854775807");
    assert_eq!(rows[1]["net_commission"], "1.123456789012");
    assert_eq!(rows[1]["validation_id"], "9223372036854775807");
    for row in rows {
        assert!(row["imported_at"].as_str().unwrap().ends_with('Z'));
        assert_eq!(row["range_from"], "2023-11-14T22:13:20Z");
        assert_eq!(row["range_to"], "2023-11-15T22:13:20Z");
    }
    let queries = transport.queries.lock().unwrap();
    assert!(queries[0].contains("purchaseTimeStart: 1700000000"));
    assert!(queries[1].contains(r#"scrollId: "cursor\"1""#));
    assert!(queries[3].contains("validatedReport(validationId: 9223372036854775807"));
}

#[tokio::test]
async fn graph_errors_and_conflicting_duplicates_never_store_partial_pages() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    grant(&db, &secrets, "a", credential_fixture())
        .await
        .unwrap();
    let first = node(serde_json::json!(1), FROM, "1");
    let conflict = node(serde_json::json!(1), FROM, "2");
    let transport = TestTransport::new([
        reply(Source::Conversion, vec![first.clone()], true, Some("next")),
        reply(Source::Conversion, vec![conflict], false, None),
        reply(Source::Conversion, vec![first], true, Some("next")),
        Ok(Reply {
            body: serde_json::to_vec(&serde_json::json!({ "errors": [
                { "message": FIXTURE_SECRET, "extensions": {"code": "RATE_LIMITED"} }
            ]}))
            .unwrap(),
        }),
    ]);
    let first = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut None,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(first, ReportError::InvalidResponse);
    let mut limiter = None;
    let failure = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut limiter,
    )
    .await
    .err()
    .unwrap();
    assert!(matches!(failure, ReportError::RateLimited(_)));
    let error = AppError::from(failure);
    assert!(
        !serde_json::to_string(&error)
            .unwrap()
            .contains(FIXTURE_SECRET)
    );
    let retry = sync(
        &db,
        &secrets,
        &transport,
        &ReportOperations::default(),
        "a",
        selection(Source::Conversion),
        &mut limiter,
    )
    .await
    .err()
    .unwrap();
    assert!(matches!(retry, ReportError::RateLimited(_)));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shopee_report_rows")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn validates_second_resolution_and_preserves_exact_commission() {
    assert!(Range::parse("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z").is_ok());
    for from in [
        "2026-12-01T00:00:00.001Z",
        "2026-12-01T00:00:00+07:00",
        "2026-07-01T00:00:00Z",
        "2026-12-02T00:00:00Z",
    ] {
        assert!(Range::parse(from, "2026-12-02T00:00:00Z").is_err());
    }
    assert!(
        SyncSelection::new(
            Range { from: FROM, to: TO },
            Source::Validated,
            Some("9223372036854775808")
        )
        .is_err()
    );
    for value in ["1e2", "-", "1.", "1,23", "1.0000000000001"] {
        assert!(client::decimal(value).is_err());
    }
    assert_eq!(
        client::decimal("-000.120000000001").unwrap(),
        "-0.120000000001"
    );
}

#[tokio::test]
async fn disabling_profile_during_keychain_read_prevents_first_request() {
    let db = fixture().await;
    let secrets = TestCredentials {
        wait_for_read: Some(Default::default()),
        ..Default::default()
    };
    grant(&db, &secrets, "a", credential_fixture())
        .await
        .unwrap();
    let transport = TestTransport::new([]);
    let ops = ReportOperations::default();
    let (started, release) = secrets.wait_for_read.as_ref().unwrap();
    let mut next_request = None;
    let (result, ()) = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(
            sync(
                &db,
                &secrets,
                &transport,
                &ops,
                "a",
                selection(Source::Conversion),
                &mut next_request
            ),
            async {
                started.notified().await;
                let _profile = ops.lock_profile_changes().await;
                sqlx::query("UPDATE affiliate_profiles SET enabled=0 WHERE id='a'")
                    .execute(&db)
                    .await
                    .unwrap();
                release.notify_one();
            }
        )
    })
    .await
    .unwrap();
    assert_eq!(result.err(), Some(ReportError::Permission));
    assert!(transport.queries.lock().unwrap().is_empty());
}

#[derive(Default)]
struct PausedFirstPage {
    started: tokio::sync::Notify,
    release: tokio::sync::Notify,
    calls: AtomicUsize,
}

impl Transport for PausedFirstPage {
    async fn send(&self, _: String, _: HeaderValue) -> Result<Reply, ReportError> {
        assert_eq!(self.calls.fetch_add(1, Ordering::Relaxed), 0);
        self.started.notify_one();
        self.release.notified().await;
        reply(
            Source::Conversion,
            vec![node(serde_json::json!(1), FROM, "1.25")],
            true,
            Some("next"),
        )
    }
}

#[tokio::test]
async fn changing_profile_between_pages_prevents_another_request_or_partial_commit() {
    for change in [
        "UPDATE affiliate_profiles SET enabled=0 WHERE id='a'",
        "UPDATE affiliate_profiles SET affiliate_id='9003' WHERE id='a'",
    ] {
        let db = fixture().await;
        let secrets = TestCredentials::default();
        grant(&db, &secrets, "a", credential_fixture())
            .await
            .unwrap();
        let transport = PausedFirstPage::default();
        let ops = ReportOperations::default();
        let mut next_request = None;
        let (result, ()) = tokio::time::timeout(Duration::from_secs(4), async {
            tokio::join!(
                sync(
                    &db,
                    &secrets,
                    &transport,
                    &ops,
                    "a",
                    selection(Source::Conversion),
                    &mut next_request
                ),
                async {
                    transport.started.notified().await;
                    assert!(
                        ops.profile_changes.try_lock().is_err(),
                        "the grant is fenced while a page is in flight"
                    );
                    transport.release.notify_one();
                    let _profile = ops.lock_profile_changes().await;
                    sqlx::query(change).execute(&db).await.unwrap();
                }
            )
        })
        .await
        .unwrap();
        assert_eq!(result.err(), Some(ReportError::Permission));
        assert_eq!(transport.calls.load(Ordering::Relaxed), 1);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shopee_report_rows")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }
}

#[tokio::test]
async fn rate_limit_starts_at_provider_dispatch_even_after_waiting_for_profile_lock() {
    let db = fixture().await;
    let secrets = TestCredentials {
        wait_for_read: Some(Default::default()),
        ..Default::default()
    };
    grant(&db, &secrets, "a", credential_fixture())
        .await
        .unwrap();
    let transport = TestTransport::new([
        reply(
            Source::Conversion,
            vec![node(serde_json::json!(1), FROM, "1")],
            true,
            Some("next"),
        ),
        reply(
            Source::Conversion,
            vec![node(serde_json::json!(2), FROM, "2")],
            false,
            None,
        ),
    ]);
    let ops = ReportOperations::default();
    let lock = ops.lock_profile_changes().await;
    let (reading_secret, release_read) = secrets.wait_for_read.as_ref().unwrap();
    let mut limiter = None;
    let (result, ()) = tokio::time::timeout(Duration::from_secs(7), async {
        tokio::join!(
            sync(
                &db,
                &secrets,
                &transport,
                &ops,
                "a",
                selection(Source::Conversion),
                &mut limiter
            ),
            async {
                reading_secret.notified().await;
                // Finish the keychain read so only the profile lock delays the request.
                release_read.notify_one();
                tokio::time::sleep(Duration::from_millis(1250)).await;
                assert!(transport.starts.lock().unwrap().is_empty());
                drop(lock);
            }
        )
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap().received, 2);
    let starts = transport.starts.lock().unwrap();
    assert_eq!(starts.len(), 2);
    let gap = starts[1].duration_since(starts[0]);
    assert!(
        gap >= Duration::from_secs(1),
        "requests started {gap:?} apart"
    );
}

#[tokio::test]
async fn transport_429_preserves_cooldown_across_profiles() {
    let db = fixture().await;
    let secrets = TestCredentials::default();
    for id in ["a", "b"] {
        grant(&db, &secrets, id, credential_fixture())
            .await
            .unwrap();
    }
    let cooldown = Duration::from_secs(9);
    let transport = TestTransport::new([Err(ReportError::RateLimited(cooldown))]);
    let ops = ReportOperations::default();
    let mut limiter = ops.next_request.lock().await;
    let first = sync(
        &db,
        &secrets,
        &transport,
        &ops,
        "a",
        selection(Source::Conversion),
        &mut limiter,
    )
    .await;
    assert_eq!(first.err(), Some(ReportError::RateLimited(cooldown)));

    let second = sync(
        &db,
        &secrets,
        &transport,
        &ops,
        "b",
        selection(Source::Conversion),
        &mut limiter,
    )
    .await;
    assert!(
        matches!(second, Err(ReportError::RateLimited(remaining)) if remaining <= cooldown && remaining > Duration::from_secs(1))
    );
    assert_eq!(transport.starts.lock().unwrap().len(), 1);
}

#[test]
fn sign_matches_official_explorer_byte_sequence() {
    // Independent SHA-256 fixture for app ID, Unix seconds, exact JSON body and secret,
    // concatenated with no separators as in https://open-api.affiliate.shopee.vn/explorer/v2.
    let header = client::authorization(
        &Credential {
            app_id: "123",
            secret: FIXTURE_SECRET,
        },
        FROM,
        r#"{"query":"fixture"}"#,
    )
    .unwrap();
    assert_eq!(
        header.to_str().unwrap(),
        "SHA256 Credential=123, Timestamp=1700000000, Signature=72e96d47eb8806a1afab1e4a4ff53636eb7fe02e6677e7abc5883822d1223f9d"
    );
}
