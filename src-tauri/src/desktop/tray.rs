use tauri::{
    App, AppHandle, Manager,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

use super::{DesktopState, PauseOutcome, request_quit};

const OPEN_ITEM: &str = "desktop-open";
const PAUSE_ITEM: &str = "desktop-pause";
const QUIT_ITEM: &str = "desktop-quit";

pub fn setup(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, OPEN_ITEM, "Open Bòn Bon", true, None::<&str>)?;
    let pause = MenuItem::with_id(
        app,
        PAUSE_ITEM,
        "Pause sender (none running)",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, QUIT_ITEM, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &pause, &quit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| std::io::Error::other("default application icon is missing"))?;

    let _tray = TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Bòn Bon Automation")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            OPEN_ITEM => show_main_window(app),
            PAUSE_ITEM => match app.state::<DesktopState>().request_sender_pause() {
                PauseOutcome::NoManagedSender => {
                    log::info!("Pause requested from tray; no managed sender is running.");
                }
            },
            QUIT_ITEM => request_quit(app.clone()),
            _ => {}
        })
        .build(app)?;

    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
