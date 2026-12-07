#[cfg(desktop)]
mod accounts;
#[cfg(desktop)]
pub mod backup;
#[cfg(desktop)]
pub mod channels;
#[cfg(desktop)]
mod commands;
#[cfg(desktop)]
pub mod db;
#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
pub mod groups;
#[cfg(desktop)]
pub mod modes {
    #[path = "reply.rs"]
    pub mod reply;
    #[path = "republish.rs"]
    pub mod republish;
}
#[cfg(desktop)]
pub mod pipeline {
    #[path = "dedupe.rs"]
    pub mod dedupe;
    #[path = "ingest.rs"]
    pub mod ingest;
    #[path = "permissions.rs"]
    pub mod permissions;
    #[path = "processor.rs"]
    pub mod processor;
}
#[cfg(desktop)]
pub mod queue;
#[cfg(desktop)]
mod reports;
#[cfg(desktop)]
pub mod rules;
#[cfg(desktop)]
pub mod scheduler;
#[cfg(desktop)]
pub mod security;
#[cfg(desktop)]
pub mod sidecar;
#[cfg(desktop)]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--setup-telegram")
    {
        if std::env::args_os().count() != 2 {
            eprintln!("Pass only --setup-telegram. Enter the token at the hidden prompt.");
            std::process::exit(2);
        }
        let result = std::env::home_dir()
            .ok_or_else(|| "Could not find the macOS home directory.".to_owned())
            .and_then(|home| {
                security::telegram_setup::run(
                    &home
                        .join("Library/Application Support")
                        .join(&context.config().identifier),
                )
            });
        match result {
            Ok(()) => println!("Telegram bot credential saved. Open BonBon Automation to connect."),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Keep single-instance first so later plugins cannot claim the process first.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::tray::show_main_window(app);
        }));
        builder = builder.manage(desktop::DesktopState::default());
        builder = builder.manage(reports::ReportOperations::default());
        builder = builder.plugin(tauri_plugin_dialog::init());
        builder = builder.manage(queue::sender::SenderControl::fail_closed());
    }

    #[cfg(desktop)]
    {
        builder = builder.invoke_handler(tauri::generate_handler![
            commands::get_app_status,
            commands::set_kill_switch,
            commands::automation::set_sender_gate,
            commands::automation::cancel_all_jobs,
            commands::list_accounts,
            commands::create_zalo_personal_test_account,
            commands::start_login,
            commands::start_listening,
            commands::reconnect_account,
            commands::disconnect_account,
            commands::get_connection_state,
            commands::get_ephemeral_qr,
            commands::logout_account,
            commands::sync_groups,
            commands::list_groups,
            commands::set_group_permission,
            commands::list_routes,
            commands::save_route,
            commands::delete_route,
            commands::dry_run_route,
            commands::preview_convert,
            commands::list_affiliate_profiles,
            commands::create_affiliate_profile,
            commands::update_affiliate_profile,
            commands::delete_affiliate_profile,
            commands::convert_deal,
            commands::list_deals,
            commands::get_deal,
            commands::update_deal,
            commands::approve_deal,
            commands::reject_deal,
            commands::undo_skip_deal,
            commands::schedule_deal,
            commands::create_broadcast,
            commands::list_broadcast_jobs,
            commands::approve_broadcast_job,
            commands::cancel_broadcast_job,
            commands::list_jobs,
            commands::get_job,
            commands::simulate_mock_send,
            commands::reconcile_job,
            commands::cancel_job,
            commands::list_activity,
            commands::get_local_activity_summary,
            reports::shopee_report_status,
            reports::grant_shopee_report,
            reports::revoke_shopee_report,
            reports::sync_shopee_report,
            commands::export_activity,
            commands::purge_data,
            commands::backup_database,
            commands::list_backups,
            commands::restore_database,
            commands::get_retention_policy,
            commands::set_retention_policy,
            commands::run_retention_cleanup,
            backup::commands::cleanup_activity_exports,
            desktop::get_close_to_tray_enabled,
            desktop::set_close_to_tray_enabled
        ]);
    }

    let app = builder
        .setup(|app| {
            if cfg!(debug_assertions) {
                let logger = tauri_plugin_log::Builder::default().level(log::LevelFilter::Info);
                #[cfg(desktop)]
                let logger = logger.format(|out, message, record| {
                    let redacted = security::redact_log_message(&message.to_string());
                    out.finish(format_args!("[{}] {}", record.level(), redacted));
                });
                app.handle().plugin(logger.build())?;
            }

            #[cfg(desktop)]
            {
                #[cfg(target_os = "macos")]
                app.manage(security::telegram_setup::TelegramSetupLock::acquire(
                    &app.path().app_data_dir()?,
                )?);
                let database = tauri::async_runtime::block_on(db::open_app_database(app.handle()))?;
                let sender_control = app
                    .handle()
                    .state::<queue::sender::SenderControl>()
                    .inner()
                    .clone();
                if tauri::async_runtime::block_on(sender_control.load_settings(&database)).is_err()
                {
                    // Keep the fail-closed default when settings cannot be read.
                    log::warn!("sender settings could not be loaded; sending remains disabled");
                }
                backup::start_retention_scheduler(database.clone());
                app.manage(database.clone());
                app.manage(security::SecretService::platform());

                let executable = resolve_sidecar_executable(app.handle())?;
                let mut config = sidecar::SidecarConfig::new(executable);
                config.args.push("--ipc-jsonl".into());
                let experimental_zalo_enabled = std::env::var(
                    "BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL",
                )
                .is_ok_and(|value| value == "1");
                config.zalo_personal_enabled = experimental_zalo_enabled;
                config.environment.push((
                    std::ffi::OsString::from("BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL"),
                    std::ffi::OsString::from(if experimental_zalo_enabled { "1" } else { "0" }),
                ));
                config.zalo_pause_latch = Some(sender_control.pause_latch());
                #[cfg(target_os = "macos")]
                {
                    config.telegram_credentials =
                        trusted_telegram_sidecar(app.handle(), &config.executable);
                }
                let manager = std::sync::Arc::new(
                    sidecar::SidecarManager::spawn(config).map_err(std::io::Error::other)?,
                );
                let sidecar_handle = manager.handle();
                app.manage(sidecar::SidecarState(sidecar_handle.clone()));
                let sidecar_inbound = pipeline::ingest::sidecar_events::Worker::start(
                    database.clone(),
                    sidecar_handle.clone(),
                    sender_control.clone(),
                );
                app.manage(sidecar_inbound.clone());
                let sender_worker = queue::sender::SenderWorker::start(
                    database,
                    std::sync::Arc::new(queue::sender::SidecarProviderSender::new(sidecar_handle)),
                    sender_control,
                );
                let shutdown_sender = sender_worker.clone();
                app.handle()
                    .state::<desktop::DesktopState>()
                    .shutdown
                    .register_worker(move || {
                        let sender = shutdown_sender.clone();
                        async move { sender.stop().await }
                    })
                    .map_err(std::io::Error::other)?;
                app.handle()
                    .state::<desktop::DesktopState>()
                    .shutdown
                    .register_worker(move || {
                        let worker = sidecar_inbound.clone();
                        async move { worker.stop().await }
                    })
                    .map_err(std::io::Error::other)?;
                let shutdown_manager = manager.clone();
                app.handle()
                    .state::<desktop::DesktopState>()
                    .shutdown
                    .register_worker(move || {
                        let manager = shutdown_manager.clone();
                        async move {
                            tauri::async_runtime::spawn_blocking(move || manager.stop())
                                .await
                                .map_err(|error| error.to_string())?
                                .map_err(|error| error.to_string())
                        }
                    })
                    .map_err(std::io::Error::other)?;
                app.manage(manager);
            }

            #[cfg(desktop)]
            desktop::tray::setup(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let app = window.app_handle();
                    if app.state::<desktop::DesktopState>().close_to_tray_enabled() {
                        let _ = window.hide();
                    } else {
                        desktop::request_quit(app.clone());
                    }
                }
            }
        })
        .build(context)
        .expect("error while building tauri application");

    app.run(|app, event| {
        #[cfg(desktop)]
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !app.state::<desktop::DesktopState>().shutdown.is_complete() {
                api.prevent_exit();
                desktop::request_quit(app.clone());
            }
        }
    });
}

#[cfg(desktop)]
fn resolve_sidecar_executable(
    app: &tauri::AppHandle,
) -> Result<std::path::PathBuf, std::io::Error> {
    let target_suffix = match std::env::consts::OS {
        "macos" => "apple-darwin",
        "linux" => "unknown-linux-gnu",
        "windows" => "pc-windows-msvc",
        _ => "unknown",
    };
    let binary_name = format!("sidecar-{}-{target_suffix}", std::env::consts::ARCH);
    let is_windows = std::env::consts::OS == "windows";
    let mut candidates = Vec::new();

    if let Some(path) = std::env::var_os("BONBON_SIDECAR_PATH") {
        candidates.push(std::path::PathBuf::from(path));
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            add_sidecar_candidates(&mut candidates, parent.join(&binary_name), is_windows);
            add_sidecar_candidates(&mut candidates, parent.join("sidecar"), is_windows);
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        add_sidecar_candidates(&mut candidates, resources.join(&binary_name), is_windows);
        add_sidecar_candidates(
            &mut candidates,
            resources.join("binaries").join(&binary_name),
            is_windows,
        );
        add_sidecar_candidates(&mut candidates, resources.join("sidecar"), is_windows);
    }
    add_sidecar_candidates(
        &mut candidates,
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(&binary_name),
        is_windows,
    );

    find_existing_sidecar(candidates).ok_or_else(|| {
        let expected = if is_windows {
            format!("{binary_name}.exe or {binary_name}")
        } else {
            binary_name
        };
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("bundled sidecar executable was not found ({expected})"),
        )
    })
}

#[cfg(desktop)]
fn add_sidecar_candidates(
    candidates: &mut Vec<std::path::PathBuf>,
    path: std::path::PathBuf,
    windows: bool,
) {
    if windows {
        let mut exe_path = path.as_os_str().to_os_string();
        exe_path.push(".exe");
        candidates.push(std::path::PathBuf::from(exe_path));
    }
    candidates.push(path);
}

#[cfg(desktop)]
fn find_existing_sidecar(
    candidates: impl IntoIterator<Item = std::path::PathBuf>,
) -> Option<std::path::PathBuf> {
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(all(test, desktop))]
mod sidecar_resolver_tests {
    use super::{add_sidecar_candidates, find_existing_sidecar};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_DIR_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn test_dir() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock should be after the Unix epoch")
            .as_nanos();
        let sequence = TEST_DIR_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bonbon-sidecar-resolver-{}-{nonce}-{sequence}",
            std::process::id(),
        ));
        std::fs::create_dir(&path).expect("test directory should be created");
        path
    }

    #[test]
    fn finds_windows_bundled_exe_candidate() {
        let dir = test_dir();
        let exe_path = dir.join("sidecar-x86_64-pc-windows-msvc.exe");
        std::fs::write(&exe_path, b"test executable").expect("test executable should be created");

        let mut candidates = Vec::new();
        add_sidecar_candidates(
            &mut candidates,
            dir.join("sidecar-x86_64-pc-windows-msvc"),
            true,
        );

        assert_eq!(find_existing_sidecar(candidates), Some(exe_path));
        std::fs::remove_dir_all(dir).expect("test directory should be removed");
    }

    #[test]
    fn windows_exe_candidate_precedes_extensionless_fallback() {
        let dir = test_dir();
        let exe_path = dir.join("sidecar.exe");
        let extensionless_path = dir.join("sidecar");
        std::fs::write(&exe_path, b"exe").expect("exe should be created");
        std::fs::write(&extensionless_path, b"fallback")
            .expect("extensionless fallback should be created");

        let mut candidates = Vec::new();
        add_sidecar_candidates(&mut candidates, extensionless_path.clone(), true);

        assert_eq!(find_existing_sidecar(candidates), Some(exe_path));
        std::fs::remove_dir_all(dir).expect("test directory should be removed");
    }

    #[test]
    fn non_windows_resolution_keeps_extensionless_name() {
        let dir = test_dir();
        let extensionless_path = dir.join("sidecar");
        std::fs::write(&extensionless_path, b"test executable")
            .expect("test executable should be created");

        let mut candidates = Vec::new();
        add_sidecar_candidates(&mut candidates, extensionless_path.clone(), false);

        assert_eq!(find_existing_sidecar(candidates), Some(extensionless_path));
        std::fs::remove_dir_all(dir).expect("test directory should be removed");
    }
}

#[cfg(target_os = "macos")]
fn trusted_telegram_sidecar(app: &tauri::AppHandle, selected: &std::path::Path) -> bool {
    if std::env::var_os("BONBON_SIDECAR_PATH").is_some() {
        return false;
    }
    let Ok(selected) = selected.canonicalize() else {
        return false;
    };
    let mut bundled = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|parent| parent.join("sidecar")))
        .into_iter()
        .collect::<Vec<_>>();
    let name = format!("sidecar-{}-apple-darwin", std::env::consts::ARCH);
    if let Ok(resources) = app.path().resource_dir() {
        bundled.push(resources.join(&name));
        bundled.push(resources.join("binaries").join(&name));
        bundled.push(resources.join("sidecar"));
    }
    if cfg!(debug_assertions) {
        bundled.push(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("binaries")
                .join(name),
        );
    }
    bundled.iter().any(|path| {
        std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file())
            && path.canonicalize().is_ok_and(|path| path == selected)
    })
}
