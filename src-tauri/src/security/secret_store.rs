use std::{error::Error, fmt, sync::Arc};

use keyring::{Entry, Error as KeyringError};
use tokio::task::JoinError;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::db::repositories::SecretReference;

const KEYRING_SERVICE: &str = "com.bonbon.automation.credentials";

/// Errors intentionally omit platform error text and credential identifiers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SecretStoreError {
    InvalidReference,
    NotFound,
    StoreUnavailable,
    WorkerFailed,
}

impl fmt::Display for SecretStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InvalidReference => "invalid secure-store reference",
            Self::NotFound => "credential was not found in the secure store",
            Self::StoreUnavailable => "platform credential store is unavailable",
            Self::WorkerFailed => "credential-store worker did not complete",
        })
    }
}

impl Error for SecretStoreError {}

/// Secret bytes are zeroized when dropped and are never formatted into logs.
pub struct SecretValue(Zeroizing<Vec<u8>>);

impl SecretValue {
    pub fn new(bytes: Vec<u8>) -> Self {
        Self(Zeroizing::new(bytes))
    }

    pub fn expose_bytes(&self) -> &[u8] {
        self.0.as_slice()
    }
}

impl fmt::Debug for SecretValue {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SecretValue([REDACTED])")
    }
}

/// The platform API is synchronous on all supported OSes; service methods below always use
/// Tokio's blocking pool so Secret Service D-Bus calls cannot block an async executor thread.
trait CredentialStore: Send + Sync + 'static {
    fn put(&self, reference: &SecretReference, secret: &[u8]) -> Result<(), SecretStoreError>;
    fn get(&self, reference: &SecretReference) -> Result<Option<SecretValue>, SecretStoreError>;
    fn delete(&self, reference: &SecretReference) -> Result<bool, SecretStoreError>;
}

struct PlatformCredentialStore;

impl PlatformCredentialStore {
    fn entry(reference: &SecretReference) -> Result<Entry, SecretStoreError> {
        let identifier = reference
            .as_str()
            .strip_prefix("secure-store://")
            .ok_or(SecretStoreError::InvalidReference)?;
        let parsed = Uuid::parse_str(identifier).map_err(|_| SecretStoreError::InvalidReference)?;
        if parsed.simple().to_string() != identifier {
            return Err(SecretStoreError::InvalidReference);
        }
        Entry::new(KEYRING_SERVICE, identifier).map_err(|_| SecretStoreError::StoreUnavailable)
    }
}

impl CredentialStore for PlatformCredentialStore {
    fn put(&self, reference: &SecretReference, secret: &[u8]) -> Result<(), SecretStoreError> {
        Self::entry(reference)?
            .set_secret(secret)
            .map_err(|_| SecretStoreError::StoreUnavailable)
    }

    fn get(&self, reference: &SecretReference) -> Result<Option<SecretValue>, SecretStoreError> {
        match Self::entry(reference)?.get_secret() {
            Ok(secret) => Ok(Some(SecretValue::new(secret))),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(_) => Err(SecretStoreError::StoreUnavailable),
        }
    }

    fn delete(&self, reference: &SecretReference) -> Result<bool, SecretStoreError> {
        match Self::entry(reference)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(KeyringError::NoEntry) => Ok(false),
            Err(_) => Err(SecretStoreError::StoreUnavailable),
        }
    }
}

/// Production service. Construction always chooses the native OS credential store; there is
/// no production constructor accepting a mock or an alternate plaintext backend.
#[derive(Clone)]
pub struct SecretService {
    store: Arc<dyn CredentialStore>,
}

impl SecretService {
    pub fn platform() -> Self {
        Self {
            store: Arc::new(PlatformCredentialStore),
        }
    }

    /// Allocates a fresh reference before the store operation begins so callers can retain it
    /// for compensation if an async operation is cancelled or the platform store errors.
    pub fn new_reference() -> SecretReference {
        SecretReference::parse(format!("secure-store://{}", Uuid::new_v4().simple()))
            .expect("a generated UUID is a valid secure-store reference")
    }

    /// Stores bytes under a fresh reference. Persist only that reference separately; never
    /// persist `SecretValue` in SQLite.
    pub async fn store(
        &self,
        reference: &SecretReference,
        secret: SecretValue,
    ) -> Result<(), SecretStoreError> {
        let store = Arc::clone(&self.store);
        let worker_reference = reference.clone();
        run_blocking(move || store.put(&worker_reference, secret.expose_bytes())).await?;
        Ok(())
    }

    /// Retrieves bytes for an internal Rust consumer. Never return these bytes to UI events,
    /// logs, or a persistent database column.
    pub async fn read(&self, reference: SecretReference) -> Result<SecretValue, SecretStoreError> {
        let store = Arc::clone(&self.store);
        run_blocking(move || store.get(&reference))
            .await?
            .ok_or(SecretStoreError::NotFound)
    }

    /// Revokes a credential. Missing entries are treated as already wiped, making cleanup
    /// safe to retry after partial failures.
    pub async fn revoke(&self, reference: SecretReference) -> Result<bool, SecretStoreError> {
        let store = Arc::clone(&self.store);
        run_blocking(move || store.delete(&reference)).await
    }
}

async fn run_blocking<T, F>(operation: F) -> Result<T, SecretStoreError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, SecretStoreError> + Send + 'static,
{
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(map_worker_error)?
}

fn map_worker_error(_error: JoinError) -> SecretStoreError {
    SecretStoreError::WorkerFailed
}

#[cfg(test)]
impl SecretService {
    fn with_test_store(store: Arc<dyn CredentialStore>) -> Self {
        Self { store }
    }

    #[cfg(target_os = "macos")]
    pub(super) fn telegram_test_store() -> (Self, Arc<tests::MemoryStore>) {
        let store = Arc::new(tests::MemoryStore::default());
        (Self::with_test_store(store.clone()), store)
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        fs,
        path::PathBuf,
        sync::{Arc, Mutex},
        thread::{self, ThreadId},
    };

    use sqlx::{Row, SqlitePool};
    use zeroize::Zeroizing;

    use super::{CredentialStore, SecretService, SecretStoreError, SecretValue};
    use crate::db::{
        open_database_at,
        repositories::{AccountRepository, AccountStatus, ChannelType, NewAccount},
    };

    #[derive(Default)]
    pub(in crate::security) struct MemoryStore {
        entries: Mutex<HashMap<String, Zeroizing<Vec<u8>>>>,
        operation_threads: Mutex<Vec<ThreadId>>,
    }

    #[cfg(target_os = "macos")]
    impl MemoryStore {
        pub(in crate::security) fn entry_count(&self) -> usize {
            self.entries.lock().expect("test store lock").len()
        }
    }

    impl CredentialStore for MemoryStore {
        fn put(
            &self,
            reference: &crate::db::repositories::SecretReference,
            secret: &[u8],
        ) -> Result<(), SecretStoreError> {
            self.operation_threads
                .lock()
                .expect("test thread list lock")
                .push(thread::current().id());
            self.entries.lock().expect("test store lock").insert(
                reference.as_str().to_owned(),
                Zeroizing::new(secret.to_vec()),
            );
            Ok(())
        }

        fn get(
            &self,
            reference: &crate::db::repositories::SecretReference,
        ) -> Result<Option<SecretValue>, SecretStoreError> {
            self.operation_threads
                .lock()
                .expect("test thread list lock")
                .push(thread::current().id());
            Ok(self
                .entries
                .lock()
                .expect("test store lock")
                .get(reference.as_str())
                .map(|secret| SecretValue::new(secret.to_vec())))
        }

        fn delete(
            &self,
            reference: &crate::db::repositories::SecretReference,
        ) -> Result<bool, SecretStoreError> {
            self.operation_threads
                .lock()
                .expect("test thread list lock")
                .push(thread::current().id());
            Ok(self
                .entries
                .lock()
                .expect("test store lock")
                .remove(reference.as_str())
                .is_some())
        }
    }

    struct UnavailableStore;

    impl CredentialStore for UnavailableStore {
        fn put(
            &self,
            _reference: &crate::db::repositories::SecretReference,
            _secret: &[u8],
        ) -> Result<(), SecretStoreError> {
            Err(SecretStoreError::StoreUnavailable)
        }

        fn get(
            &self,
            _reference: &crate::db::repositories::SecretReference,
        ) -> Result<Option<SecretValue>, SecretStoreError> {
            Err(SecretStoreError::StoreUnavailable)
        }

        fn delete(
            &self,
            _reference: &crate::db::repositories::SecretReference,
        ) -> Result<bool, SecretStoreError> {
            Err(SecretStoreError::StoreUnavailable)
        }
    }

    struct IsolatedTestDirectory(PathBuf);

    impl IsolatedTestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("bonbon-secret-ref-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("create isolated test database directory");
            Self(path)
        }

        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for IsolatedTestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn create_read_revoke_and_idempotent_wipe_use_blocking_worker() {
        let store = Arc::new(MemoryStore::default());
        let service = SecretService::with_test_store(store.clone());
        let caller_thread = thread::current().id();
        let payload = b"secret-store-test-payload".to_vec();
        let reference = SecretService::new_reference();
        service
            .store(&reference, SecretValue::new(payload.clone()))
            .await
            .expect("fake store saves credential");
        assert!(reference.as_str().starts_with("secure-store://"));

        let returned = service
            .read(reference.clone())
            .await
            .expect("fake store reads credential");
        assert_eq!(returned.expose_bytes(), payload);
        assert!(
            service
                .revoke(reference.clone())
                .await
                .expect("fake store revokes credential")
        );
        assert!(
            !service
                .revoke(reference.clone())
                .await
                .expect("missing credential is already wiped")
        );
        assert_eq!(
            service.read(reference).await.unwrap_err(),
            SecretStoreError::NotFound
        );

        let worker_threads = store
            .operation_threads
            .lock()
            .expect("test thread list lock");
        assert!(!worker_threads.is_empty());
        assert!(worker_threads.iter().all(|thread| *thread != caller_thread));
    }

    #[tokio::test]
    async fn unavailable_store_fails_closed_and_keeps_opaque_reference_for_cleanup() {
        let service = SecretService::with_test_store(Arc::new(UnavailableStore));
        let reference = SecretService::new_reference();
        let error = service
            .store(
                &reference,
                SecretValue::new(b"never-write-to-plaintext".to_vec()),
            )
            .await
            .expect_err("secure-store outage must fail closed");

        assert_eq!(error, SecretStoreError::StoreUnavailable);
        assert!(!error.to_string().contains("never-write-to-plaintext"));
        assert_eq!(reference.as_str().len(), "secure-store://".len() + 32);
    }

    #[test]
    fn secret_value_debug_is_always_redacted() {
        let value = SecretValue::new(b"debug-must-not-print-this".to_vec());
        let rendered = format!("{value:?}");
        assert_eq!(rendered, "SecretValue([REDACTED])");
        assert!(!rendered.contains("debug-must-not-print-this"));
    }

    #[tokio::test]
    async fn sqlite_persists_only_opaque_reference_not_secret_payload() {
        let dir = IsolatedTestDirectory::new();
        let store = Arc::new(MemoryStore::default());
        let service = SecretService::with_test_store(store);
        let payload = b"unique-db-leak-probe-do-not-persist".to_vec();
        let reference = SecretService::new_reference();
        service
            .store(&reference, SecretValue::new(payload.clone()))
            .await
            .expect("fake secure store stores payload");
        let pool: SqlitePool = open_database_at(dir.path())
            .await
            .expect("open isolated migrated database");
        let created = AccountRepository::new(pool.clone())
            .create(NewAccount {
                id: "secret-test-account".to_owned(),
                channel: ChannelType::ZaloPersonal,
                external_account_id: Some("secret-test-external".to_owned()),
                display_name: "Secure-store test account".to_owned(),
                status: AccountStatus::Disconnected,
                is_test_account: true,
                secret_ref: Some(reference.clone()),
                last_heartbeat: None,
                last_error: None,
            })
            .await
            .expect("account persists reference through typed repository");
        assert_eq!(created.secret_ref, Some(reference.clone()));

        let row = sqlx::query("SELECT secret_ref FROM accounts WHERE id = ?")
            .bind("secret-test-account")
            .fetch_one(&pool)
            .await
            .expect("read persisted secure-store reference");
        let persisted_ref: String = row.try_get("secret_ref").expect("secret_ref column");
        assert_eq!(persisted_ref, reference.as_str());

        let columns = sqlx::query("PRAGMA table_info(accounts)")
            .fetch_all(&pool)
            .await
            .expect("inspect account columns");
        let column_names = columns
            .iter()
            .map(|row| row.try_get::<String, _>("name").expect("column name"))
            .collect::<Vec<_>>();
        assert!(column_names.iter().any(|name| name == "secret_ref"));
        assert!(!column_names.iter().any(|name| {
            [
                "credential",
                "credential_value",
                "token",
                "cookie",
                "password",
                "secret_payload",
                "payload",
            ]
            .iter()
            .any(|forbidden| name == forbidden)
        }));

        pool.close().await;
        let mut persisted_payload = false;
        for entry in fs::read_dir(dir.path()).expect("read isolated db directory") {
            let path = entry.expect("test db entry").path();
            if path.is_file() {
                let bytes = fs::read(path).expect("read test db artifact");
                persisted_payload |= bytes
                    .windows(payload.len())
                    .any(|window| window == payload.as_slice());
            }
        }
        assert!(
            !persisted_payload,
            "credential payload appeared in SQLite files"
        );
    }
}
