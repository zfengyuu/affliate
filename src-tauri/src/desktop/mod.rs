mod lifecycle;
#[cfg(desktop)]
pub mod tray;

use std::sync::atomic::{AtomicBool, Ordering};

pub use lifecycle::ShutdownCoordinator;
use tauri::{Manager, State};

#[derive(Default)]
pub struct DesktopState {
    close_to_tray_enabled: AtomicBool,
    pub shutdown: std::sync::Arc<ShutdownCoordinator>,
}

impl DesktopState {
    pub fn close_to_tray_enabled(&self) -> bool {
        self.close_to_tray_enabled.load(Ordering::Acquire)
    }

    pub fn request_sender_pause(&self) -> PauseOutcome {
        // P01-T07 has no managed sidecar or sender yet; never report a pause as successful.
        PauseOutcome::NoManagedSender
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseOutcome {
    NoManagedSender,
}

#[tauri::command]
pub fn get_close_to_tray_enabled(state: State<'_, DesktopState>) -> bool {
    state.close_to_tray_enabled()
}

#[tauri::command]
pub fn set_close_to_tray_enabled(state: State<'_, DesktopState>, enabled: bool) -> bool {
    state
        .close_to_tray_enabled
        .store(enabled, Ordering::Release);
    enabled
}

#[cfg(desktop)]
pub fn request_quit(app: tauri::AppHandle) {
    let shutdown = app.state::<DesktopState>().shutdown.clone();
    tauri::async_runtime::spawn(async move {
        if shutdown.shutdown_all().await.is_err() {
            // Keep the app alive when a managed worker could not be stopped safely.
            log::error!("Managed worker shutdown failed; application remains open.");
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
            return;
        }

        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::{DesktopState, PauseOutcome};

    #[test]
    fn close_to_tray_is_opt_in_and_session_scoped() {
        let state = DesktopState::default();
        assert!(!state.close_to_tray_enabled());

        state
            .close_to_tray_enabled
            .store(true, std::sync::atomic::Ordering::Release);
        assert!(state.close_to_tray_enabled());

        // A fresh app state models restart and deliberately resets the preference to off.
        assert!(!DesktopState::default().close_to_tray_enabled());
    }

    #[test]
    fn pause_does_not_claim_a_sender_was_paused_when_none_exists() {
        assert_eq!(
            DesktopState::default().request_sender_pause(),
            PauseOutcome::NoManagedSender
        );
    }
}
