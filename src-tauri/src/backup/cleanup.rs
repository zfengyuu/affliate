//! Symlink-safe cleanup of generated activity CSV export files.

use std::error::Error;
use std::fmt;
use std::fs;
use std::io;
use std::path::Path;

#[derive(Debug)]
pub enum CleanupError {
    NotFound(String),
    PathTraversal(String),
    SymlinkOrSpecialFile(String),
    Io(io::Error),
}

impl fmt::Display for CleanupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(path) => write!(f, "Thư mục xuất tệp không tồn tại: {path}"),
            Self::PathTraversal(path) => write!(
                f,
                "Đường dẫn tệp nằm ngoài thư mục xuất hợp lệ (phát hiện path traversal): {path}"
            ),
            Self::SymlinkOrSpecialFile(path) => write!(
                f,
                "Phát hiện liên kết tượng trưng (symlink) hoặc tệp đặc biệt không an toàn: {path}"
            ),
            Self::Io(err) => write!(f, "Lỗi I/O khi dọn dẹp tệp xuất: {err}"),
        }
    }
}

impl Error for CleanupError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<io::Error> for CleanupError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct CleanupResult {
    pub deleted_files: Vec<String>,
    pub deleted_count: usize,
    pub bytes_freed: u64,
}

/// Checks if a file name matches the regular activity export pattern:
/// `activity-[0-9a-zA-Z_-]+\.csv`
pub fn is_activity_export_filename(name: &str) -> bool {
    if !name.starts_with("activity-") || !name.ends_with(".csv") {
        return false;
    }
    // Never allow filenames with .db, .db-wal, .db-shm or traversal tokens
    if name.contains(".db") || name.contains('/') || name.contains('\\') || name.contains("..") {
        return false;
    }
    let middle = &name["activity-".len()..name.len() - ".csv".len()];
    if middle.is_empty() {
        return false;
    }
    middle
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// User-triggered, symlink-safe cleanup of regular `activity-*.csv` files in the export directory.
///
/// Security Invariants:
/// 1. Only regular files matching `activity-*.csv` are removed.
/// 2. The export directory itself is inspected with `symlink_metadata` and rejected if it is a symlink.
/// 3. The export directory's canonical parent must match the canonical parent of the input path.
/// 4. Symlinks inside the exports directory are rejected via `fs::symlink_metadata` and never followed.
/// 5. Path traversal is rejected via directory boundary verification.
/// 6. Database files (`bonbon.db`, `bonbon.db-wal`, `bonbon.db-shm`) are strictly protected.
pub fn cleanup_exported_activity_csv(exports_dir: &Path) -> Result<CleanupResult, CleanupError> {
    // 1. Inspect exports_dir itself without following symlinks
    match fs::symlink_metadata(exports_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(CleanupError::SymlinkOrSpecialFile(
                    exports_dir.to_string_lossy().to_string(),
                ));
            }
            if !meta.is_dir() {
                return Err(CleanupError::SymlinkOrSpecialFile(
                    exports_dir.to_string_lossy().to_string(),
                ));
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok(CleanupResult {
                deleted_files: Vec::new(),
                deleted_count: 0,
                bytes_freed: 0,
            });
        }
        Err(err) => return Err(CleanupError::Io(err)),
    }

    let canonical_exports_dir = exports_dir.canonicalize()?;

    // 2. Enforce boundary relative to parent directory if present
    if let Some(parent) = exports_dir.parent() {
        if parent.exists() {
            let canonical_parent = parent.canonicalize()?;
            if canonical_exports_dir.parent() != Some(&canonical_parent) {
                return Err(CleanupError::PathTraversal(
                    exports_dir.to_string_lossy().to_string(),
                ));
            }
        }
    }

    let mut deleted_files = Vec::new();
    let mut deleted_count = 0usize;
    let mut bytes_freed = 0u64;

    let entries = fs::read_dir(&canonical_exports_dir)?;

    for entry_res in entries {
        let entry = entry_res?;
        let entry_path = entry.path();
        let file_name = entry.file_name();
        let file_name_str = file_name.to_string_lossy();

        // 3. Match filename whitelist: activity-*.csv
        if !is_activity_export_filename(&file_name_str) {
            continue;
        }

        // 4. Strict symlink check on file: symlink_metadata does NOT follow symlinks
        let symlink_meta = fs::symlink_metadata(&entry_path)?;
        if symlink_meta.file_type().is_symlink() {
            return Err(CleanupError::SymlinkOrSpecialFile(
                file_name_str.to_string(),
            ));
        }

        if !symlink_meta.is_file() {
            return Err(CleanupError::SymlinkOrSpecialFile(
                file_name_str.to_string(),
            ));
        }

        // 5. Boundary check: canonicalize entry path and ensure it's strictly within canonical_exports_dir
        let canonical_entry = entry_path.canonicalize()?;
        if !canonical_entry.starts_with(&canonical_exports_dir)
            || canonical_entry.parent() != Some(&canonical_exports_dir)
        {
            return Err(CleanupError::PathTraversal(file_name_str.to_string()));
        }

        // 6. Absolute protection of database files
        if file_name_str.contains(".db") {
            continue;
        }

        let file_size = symlink_meta.len();
        fs::remove_file(&entry_path)?;

        deleted_files.push(file_name_str.to_string());
        deleted_count += 1;
        bytes_freed += file_size;
    }

    deleted_files.sort();

    Ok(CleanupResult {
        deleted_files,
        deleted_count,
        bytes_freed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempTestDir {
        path: std::path::PathBuf,
    }

    impl TempTestDir {
        fn new(name: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let c = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("bonbon-cleanup-{name}-{nanos}-{c}"));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn test_is_activity_export_filename() {
        assert!(is_activity_export_filename("activity-1234.csv"));
        assert!(is_activity_export_filename("activity-a1b2_c3-d4.csv"));
        assert!(is_activity_export_filename(
            "activity-550e8400-e29b-41d4-a716-446655440000.csv"
        ));

        // Negative cases
        assert!(!is_activity_export_filename("activity-.csv"));
        assert!(!is_activity_export_filename("activity-123.txt"));
        assert!(!is_activity_export_filename("bonbon.db"));
        assert!(!is_activity_export_filename("bonbon.db-wal"));
        assert!(!is_activity_export_filename("bonbon.db-shm"));
        assert!(!is_activity_export_filename("activity-123.db.csv"));
        assert!(!is_activity_export_filename("../activity-123.csv"));
        assert!(!is_activity_export_filename("other-activity-123.csv"));
    }

    #[test]
    fn test_cleanup_exported_activity_csv_happy_path() {
        let temp = TempTestDir::new("happy");
        let exports_dir = temp.path.join("exports");
        fs::create_dir(&exports_dir).unwrap();

        // Create 2 valid activity CSV files
        let file1 = exports_dir.join("activity-uuid1.csv");
        let mut f1 = File::create(&file1).unwrap();
        f1.write_all(b"header,content\n1,2").unwrap();

        let file2 = exports_dir.join("activity-uuid2.csv");
        let mut f2 = File::create(&file2).unwrap();
        f2.write_all(b"header,content\n3,4").unwrap();

        // Create a non-matching file (e.g. database or notes)
        let file3 = exports_dir.join("bonbon.db");
        let mut f3 = File::create(&file3).unwrap();
        f3.write_all(b"sqlite header").unwrap();

        let res = cleanup_exported_activity_csv(&exports_dir).unwrap();
        assert_eq!(res.deleted_count, 2);
        assert_eq!(
            res.deleted_files,
            vec!["activity-uuid1.csv", "activity-uuid2.csv"]
        );
        assert!(res.bytes_freed > 0);

        // Verify activity files were deleted
        assert!(!file1.exists());
        assert!(!file2.exists());
        // Verify database file remains intact
        assert!(file3.exists());
    }

    #[test]
    fn test_cleanup_rejects_symlinks_inside_exports() {
        let temp = TempTestDir::new("symlink-inside");
        let exports_dir = temp.path.join("exports");
        fs::create_dir(&exports_dir).unwrap();

        // Create a sensitive file outside exports dir
        let sensitive = temp.path.join("sensitive.txt");
        let mut f = File::create(&sensitive).unwrap();
        f.write_all(b"secret database data").unwrap();

        // Create a symlink in exports_dir named activity-fake.csv pointing to sensitive.txt
        let symlink_path = exports_dir.join("activity-fake.csv");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&sensitive, &symlink_path).unwrap();

        #[cfg(unix)]
        {
            let res = cleanup_exported_activity_csv(&exports_dir);
            assert!(res.is_err());
            match res.unwrap_err() {
                CleanupError::SymlinkOrSpecialFile(name) => {
                    assert_eq!(name, "activity-fake.csv");
                }
                other => panic!("Expected SymlinkOrSpecialFile error, got {other:?}"),
            }

            // Verify sensitive file was NOT deleted
            assert!(sensitive.exists());
        }
    }

    #[test]
    fn test_cleanup_rejects_symlinked_exports_root() {
        let temp = TempTestDir::new("symlink-root");

        // Create an outside target directory containing activity-target.csv
        let outside_dir = temp.path.join("outside_folder");
        fs::create_dir(&outside_dir).unwrap();
        let target_file = outside_dir.join("activity-outside.csv");
        let mut f = File::create(&target_file).unwrap();
        f.write_all(b"sensitive outside content").unwrap();

        // Create a symlink named "exports" pointing to outside_dir
        let exports_symlink = temp.path.join("exports");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_dir, &exports_symlink).unwrap();

        #[cfg(unix)]
        {
            let res = cleanup_exported_activity_csv(&exports_symlink);
            assert!(res.is_err());
            match res.unwrap_err() {
                CleanupError::SymlinkOrSpecialFile(name) => {
                    assert!(name.contains("exports"));
                }
                other => {
                    panic!("Expected SymlinkOrSpecialFile error on root symlink, got {other:?}")
                }
            }

            // Invariant: outside file must NEVER be removed
            assert!(target_file.exists());
        }
    }

    #[test]
    fn test_cleanup_nonexistent_dir() {
        let temp = TempTestDir::new("nonexistent");
        let nonexistent = temp.path.join("does_not_exist");
        let res = cleanup_exported_activity_csv(&nonexistent).unwrap();
        assert_eq!(res.deleted_count, 0);
        assert_eq!(res.bytes_freed, 0);
        assert!(res.deleted_files.is_empty());
    }
}
