//! Isolated Tauri IPC commands for backup and exports cleanup.

use super::cleanup::{CleanupResult, cleanup_exported_activity_csv};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn cleanup_activity_exports(app: AppHandle) -> Result<CleanupResult, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Không thể xác định thư mục dữ liệu ứng dụng: {e}"))?;
    let exports_dir = app_data_dir.join("exports");
    cleanup_exported_activity_csv(&exports_dir).map_err(|e| e.to_string())
}
