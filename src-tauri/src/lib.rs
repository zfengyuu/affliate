#[cfg(desktop)]
pub mod backup;
#[cfg(desktop)]
mod commands;
#[cfg(desktop)]
pub mod db;
#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
pub mod groups;
#[cfg(desktop)]
pub mod security;
#[cfg(desktop)]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Keep single-instance first so later plugins cannot claim the process first.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::tray::show_main_window(app);
        }));
        builder = builder.manage(desktop::DesktopState::default());
    }

    #[cfg(desktop)]
    {
        builder = builder.invoke_handler(tauri::generate_handler![
            commands::get_app_status,
            commands::set_kill_switch,
            commands::list_accounts,
            commands::start_login,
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
            commands::list_deals,
            commands::get_deal,
            commands::update_deal,
            commands::approve_deal,
            commands::reject_deal,
            commands::list_jobs,
            commands::get_job,
            commands::reconcile_job,
            commands::cancel_job,
            commands::list_activity,
            commands::export_activity,
            commands::purge_data,
            commands::backup_database,
            commands::list_backups,
            commands::restore_database,
            commands::get_retention_policy,
            commands::set_retention_policy,
            commands::run_retention_cleanup,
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
                let database = tauri::async_runtime::block_on(db::open_app_database(app.handle()))?;
                backup::start_retention_scheduler(database.clone());
                app.manage(database);
                app.manage(security::SecretService::platform());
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
        .build(tauri::generate_context!())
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
