use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::fd::AsRawFd,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::{Command, Stdio},
};

use sqlx::SqlitePool;
use zeroize::Zeroizing;

use super::{SecretService, SecretValue};
use crate::db::{
    open_database_at,
    repositories::{AccountRepository, AccountStatus, ChannelType, NewAccount, UpdateAccount},
};

pub(crate) struct TelegramSetupLock {
    _lock: File,
}

impl TelegramSetupLock {
    pub(crate) fn acquire(app_data: &Path) -> io::Result<Self> {
        fs::create_dir_all(app_data)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .open(app_data.join("telegram-setup.lock"))?;
        file.try_lock().map_err(|_| {
            io::Error::new(
                io::ErrorKind::WouldBlock,
                "Quit BonBon Automation and any Telegram setup session before retrying.",
            )
        })?;
        Ok(Self { _lock: file })
    }
}

struct TerminalMode<'a> {
    tty: &'a File,
    previous: String,
}

impl TerminalMode<'_> {
    fn stty(tty: &File) -> io::Result<Command> {
        let mut command = Command::new("/bin/stty");
        command.stdin(Stdio::from(tty.try_clone()?)).env_clear();
        Ok(command)
    }

    fn hide(tty: &File) -> io::Result<TerminalMode<'_>> {
        let original = Self::stty(tty)?.arg("-g").output()?;
        if !original.status.success() {
            return Err(io::Error::other("Could not read terminal settings."));
        }
        let previous = String::from_utf8(original.stdout)
            .map_err(|_| io::Error::other("Could not read terminal settings."))?
            .trim()
            .to_owned();
        let mode = TerminalMode { tty, previous };
        let status = Self::stty(tty)?
            .args([
                "-echo", "-echonl", "-icanon", "-isig", "min", "1", "time", "0",
            ])
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            return Ok(mode);
        }
        Err(io::Error::other("Could not disable terminal echo."))
    }
}

impl Drop for TerminalMode<'_> {
    fn drop(&mut self) {
        unsafe extern "C" {
            fn tcflush(fd: std::ffi::c_int, queue: std::ffi::c_int) -> std::ffi::c_int;
        }
        const TCIFLUSH: std::ffi::c_int = 1;
        // Discard any unread paste bytes before giving the terminal back its echo.
        // SAFETY: The borrowed terminal owns a valid open descriptor throughout Drop.
        unsafe { tcflush(self.tty.as_raw_fd(), TCIFLUSH) };
        if let Ok(mut command) = Self::stty(self.tty) {
            let _ = command.arg(&self.previous).stderr(Stdio::null()).status();
        }
    }
}

fn prompt() -> io::Result<SecretValue> {
    let tty = OpenOptions::new().read(true).write(true).open("/dev/tty")?;
    let mut input = &tty;
    let mut bytes = Zeroizing::new(Vec::with_capacity(150));
    let mut byte = Zeroizing::new([0_u8]);
    let mode = TerminalMode::hide(&tty)?;
    write!(input, "Telegram bot token (hidden, Ctrl+C to cancel): ")?;
    input.flush()?;
    loop {
        input.read_exact(byte.as_mut())?;
        match byte[0] {
            b'\r' | b'\n' => break,
            3 | 4 => {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "Telegram setup canceled.",
                ));
            }
            8 | 127 => {
                if let Some(last) = bytes.last_mut() {
                    *last = 0;
                    bytes.pop();
                }
            }
            33..=126 if bytes.len() < 150 => bytes.push(byte[0]),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Invalid Telegram bot token.",
                ));
            }
        }
    }
    drop(mode);
    writeln!(input)?;
    Ok(SecretValue::new(std::mem::take(&mut *bytes)))
}

fn bot_id(value: &SecretValue) -> Result<String, &'static str> {
    let mut parts = value.expose_bytes().splitn(2, |byte| *byte == b':');
    let id = parts.next().unwrap_or_default();
    let Some(bytes) = parts.next() else {
        return Err("Invalid Telegram bot token.");
    };
    if id.is_empty()
        || id.len() > 16
        || id[0] == b'0'
        || !id.iter().all(u8::is_ascii_digit)
        || !(30..=128).contains(&bytes.len())
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err("Invalid Telegram bot token.");
    }
    Ok(String::from_utf8_lossy(id).into_owned())
}

pub(crate) fn run(app_data: &Path) -> Result<(), String> {
    let _lock = TelegramSetupLock::acquire(app_data).map_err(|error| error.to_string())?;
    let value = prompt().map_err(|error| error.to_string())?;
    tauri::async_runtime::block_on(async {
        let pool = open_database_at(app_data)
            .await
            .map_err(|_| "Could not open the app database.")?;
        setup(&pool, &SecretService::platform(), value).await
    })
    .map_err(str::to_owned)
}

async fn setup(
    pool: &SqlitePool,
    secrets: &SecretService,
    value: SecretValue,
) -> Result<(), &'static str> {
    let bot_id = bot_id(&value)?;
    let account_id = format!("telegram:{bot_id}");
    let accounts = AccountRepository::new(pool.clone());
    let previous = accounts
        .get(&account_id)
        .await
        .map_err(|_| "Could not read the Telegram account.")?;
    if previous.as_ref().is_some_and(|account| {
        account.channel != ChannelType::Telegram
            || account.external_account_id.as_deref() != Some(bot_id.as_str())
    }) {
        return Err("Local account does not match this bot.");
    }
    let reference = SecretService::new_reference();
    if secrets.store(&reference, value).await.is_err() {
        return match secrets.revoke(reference).await {
            Ok(_) => Err("Could not write to Keychain."),
            Err(_) => Err("Could not confirm Keychain rollback."),
        };
    }
    let saved = if let Some(account) = previous.as_ref() {
        accounts
            .update(
                &account_id,
                UpdateAccount {
                    external_account_id: account.external_account_id.clone(),
                    display_name: account.display_name.clone(),
                    status: AccountStatus::Disconnected,
                    is_test_account: account.is_test_account,
                    secret_ref: Some(reference.clone()),
                    last_heartbeat: None,
                    last_error: None,
                },
            )
            .await
            .map(|result| result.is_some())
    } else {
        accounts
            .create(NewAccount {
                id: account_id,
                channel: ChannelType::Telegram,
                external_account_id: Some(bot_id.clone()),
                display_name: format!("Telegram bot {bot_id}"),
                status: AccountStatus::Disconnected,
                is_test_account: false,
                secret_ref: Some(reference.clone()),
                last_heartbeat: None,
                last_error: None,
            })
            .await
            .map(|_| true)
    };
    if !matches!(saved, Ok(true)) {
        return match secrets.revoke(reference).await {
            Ok(_) => {
                Err("Could not save the Telegram account. The previous credential was retained.")
            }
            Err(_) => Err("Could not save the Telegram account or confirm Keychain rollback."),
        };
    }
    if let Some(old) = previous.and_then(|account| account.secret_ref) {
        secrets.revoke(old).await.map_err(
            |_| "The new token was saved, but Keychain did not confirm removal of the old entry.",
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::SecretStoreError;

    fn synthetic(value: u8) -> SecretValue {
        synthetic_for("42", value)
    }

    fn synthetic_for(bot_id: &str, value: u8) -> SecretValue {
        let mut bytes = format!("{bot_id}:").into_bytes();
        bytes.extend([value; 40]);
        SecretValue::new(bytes)
    }

    #[test]
    fn telegram_setup_rotation_compensates_failed_sql_write() {
        tauri::async_runtime::block_on(async {
            let scratch =
                std::env::temp_dir().join(format!("bonbon-setup-test-{}", uuid::Uuid::new_v4()));
            let lock = TelegramSetupLock::acquire(&scratch).expect("first setup lock");
            assert!(TelegramSetupLock::acquire(&scratch).is_err());
            let pool = open_database_at(&scratch).await.unwrap();
            let (secrets, store) = SecretService::telegram_test_store();
            setup(&pool, &secrets, synthetic(b'A')).await.unwrap();
            let accounts = AccountRepository::new(pool.clone());
            let old = accounts
                .get("telegram:42")
                .await
                .unwrap()
                .unwrap()
                .secret_ref
                .unwrap();
            assert_eq!(store.entry_count(), 1);

            sqlx::query(
                "CREATE TRIGGER reject_rotation BEFORE UPDATE ON accounts
                         BEGIN SELECT RAISE(ABORT, 'fixture constraint'); END",
            )
            .execute(&pool)
            .await
            .unwrap();
            assert!(setup(&pool, &secrets, synthetic(b'B')).await.is_err());
            assert_eq!(
                accounts
                    .get("telegram:42")
                    .await
                    .unwrap()
                    .unwrap()
                    .secret_ref,
                Some(old.clone())
            );
            assert_eq!(store.entry_count(), 1);
            assert!(secrets.read(old.clone()).await.is_ok());

            sqlx::query("DROP TRIGGER reject_rotation")
                .execute(&pool)
                .await
                .unwrap();
            setup(&pool, &secrets, synthetic(b'B')).await.unwrap();
            let new = accounts
                .get("telegram:42")
                .await
                .unwrap()
                .unwrap()
                .secret_ref
                .unwrap();
            assert_ne!(old, new);
            assert_eq!(store.entry_count(), 1);
            assert!(matches!(
                secrets.read(old).await,
                Err(SecretStoreError::NotFound)
            ));
            assert!(
                secrets.read(new).await.unwrap().expose_bytes() == synthetic(b'B').expose_bytes()
            );
            pool.close().await;
            drop(lock);
            fs::remove_dir_all(scratch).unwrap();
        });
    }

    #[test]
    fn rotating_one_bot_preserves_the_other_bots_credential() {
        tauri::async_runtime::block_on(async {
            let scratch =
                std::env::temp_dir().join(format!("bonbon-setup-test-{}", uuid::Uuid::new_v4()));
            let lock = TelegramSetupLock::acquire(&scratch).unwrap();
            let pool = open_database_at(&scratch).await.unwrap();
            let (secrets, store) = SecretService::telegram_test_store();
            let accounts = AccountRepository::new(pool.clone());
            setup(&pool, &secrets, synthetic(b'A')).await.unwrap();
            setup(&pool, &secrets, synthetic_for("43", b'B'))
                .await
                .unwrap();
            let first = accounts.get("telegram:42").await.unwrap().unwrap();
            let second = accounts.get("telegram:43").await.unwrap().unwrap();
            assert_ne!(first.secret_ref, second.secret_ref);

            setup(&pool, &secrets, synthetic(b'C')).await.unwrap();
            let updated = accounts.get("telegram:42").await.unwrap().unwrap();
            assert_ne!(first.secret_ref, updated.secret_ref);
            assert_eq!(
                accounts.get("telegram:43").await.unwrap(),
                Some(second.clone())
            );
            assert!(matches!(
                secrets.read(first.secret_ref.unwrap()).await,
                Err(SecretStoreError::NotFound)
            ));
            let first_value = secrets.read(updated.secret_ref.unwrap()).await.unwrap();
            let second_value = secrets.read(second.secret_ref.unwrap()).await.unwrap();
            assert!(first_value.expose_bytes() == synthetic(b'C').expose_bytes());
            assert!(second_value.expose_bytes() == synthetic_for("43", b'B').expose_bytes());
            assert_eq!(store.entry_count(), 2);
            pool.close().await;
            drop(lock);
            fs::remove_dir_all(scratch).unwrap();
        });
    }

    #[test]
    fn telegram_setup_rejects_malformed_input_without_showing_it() {
        assert_eq!(bot_id(&synthetic(b'A')), Ok(String::from("42")));
        assert_eq!(
            bot_id(&SecretValue::new(b"fixture".to_vec())),
            Err("Invalid Telegram bot token.")
        );
    }
}
