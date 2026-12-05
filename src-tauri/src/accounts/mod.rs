use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Weak},
};

use tokio::sync::{Mutex, OwnedMutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};

pub(crate) static ACCOUNT_OPERATIONS: LazyLock<AccountOperations> = LazyLock::new(Default::default);

#[derive(Default)]
pub(crate) struct AccountOperations {
    accounts: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    restore: RwLock<()>,
}

pub(crate) struct AccountOperation<'a> {
    _restore: RwLockReadGuard<'a, ()>,
    _account: OwnedMutexGuard<()>,
}

impl AccountOperations {
    pub(crate) async fn lock_account(&self, account_id: &str) -> AccountOperation<'_> {
        let account = {
            let mut accounts = self.accounts.lock().await;
            match accounts.get(account_id).and_then(Weak::upgrade) {
                Some(account) => account,
                None => {
                    accounts.retain(|_, account| account.strong_count() != 0);
                    let account = Arc::new(Mutex::new(()));
                    accounts.insert(account_id.to_owned(), Arc::downgrade(&account));
                    account
                }
            }
        };
        // Duplicate requests wait for their account before entering the restore gate.
        let account = account.lock_owned().await;
        let restore = self.restore.read().await;
        AccountOperation {
            _restore: restore,
            _account: account,
        }
    }

    pub(crate) async fn lock_restore(&self) -> RwLockWriteGuard<'_, ()> {
        self.restore.write().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::ready;

    #[tokio::test]
    async fn serializes_one_account_and_fences_restore_across_accounts() {
        let operations = AccountOperations::default();
        let first = operations.lock_account("account-a").await;
        let duplicate = operations.lock_account("account-a");
        tokio::pin!(duplicate);
        tokio::select! {
            biased;
            _ = &mut duplicate => panic!("duplicate operation acquired a held account"),
            _ = ready(()) => {}
        }
        let second = operations.lock_account("account-b").await;

        let restore = operations.lock_restore();
        tokio::pin!(restore);
        drop(first);
        tokio::select! {
            biased;
            _ = &mut restore => panic!("restore overlapped account-b"),
            _ = ready(()) => {}
        }
        drop(second);
        let restore = restore.await;
        tokio::select! {
            biased;
            _ = &mut duplicate => panic!("account operation overlapped restore"),
            _ = ready(()) => {}
        }
        drop(restore);
        let _duplicate = duplicate.await;
    }
}
