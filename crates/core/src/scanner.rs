use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use tracing::{debug, info};
use walkdir::WalkDir;

/// File information structure
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileInfo {
    pub path: PathBuf,
    pub size: u64,
    pub modified: i64,
    pub file_type: FileType,
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum FileType {
    Image,
    Video,
    Document,
    Archive,
    Other,
}

/// File scanner trait
pub trait FileScanner {
    fn scan(&self, path: &Path) -> Result<Vec<FileInfo>>;
}

/// Default file scanner implementation
pub struct DefaultFileScanner {
    max_depth: Option<usize>,
    follow_links: bool,
}

impl DefaultFileScanner {
    pub fn new() -> Self {
        Self {
            max_depth: None,
            follow_links: false,
        }
    }

    pub fn with_max_depth(mut self, depth: usize) -> Self {
        self.max_depth = Some(depth);
        self
    }

    pub fn follow_links(mut self, follow: bool) -> Self {
        self.follow_links = follow;
        self
    }

    fn determine_file_type(path: &Path) -> FileType {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();

        match ext.as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "bmp" | "webp" | "svg" => FileType::Image,
            "mp4" | "avi" | "mkv" | "mov" | "wmv" | "flv" | "webm" => FileType::Video,
            "pdf" | "doc" | "docx" | "txt" | "rtf" | "odt" => FileType::Document,
            "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" => FileType::Archive,
            _ => FileType::Other,
        }
    }
}

impl Default for DefaultFileScanner {
    fn default() -> Self {
        Self::new()
    }
}

impl DefaultFileScanner {
    /// Like [`FileScanner::scan`], but calls `on_file` with each file as soon
    /// as it is found, so a caller can report progress or stop early.
    /// Returning `ControlFlow::Break(())` ends the walk; the files found up
    /// to and including that one are returned.
    pub fn scan_with_callback<F>(&self, path: &Path, mut on_file: F) -> Result<Vec<FileInfo>>
    where
        F: FnMut(&FileInfo) -> ControlFlow<()>,
    {
        info!("Starting scan of: {}", path.display());
        let mut results = Vec::new();

        let mut walker = WalkDir::new(path).follow_links(self.follow_links);

        if let Some(depth) = self.max_depth {
            walker = walker.max_depth(depth);
        }

        for entry in walker.into_iter().filter_map(|e| e.ok()) {
            let metadata = match entry.metadata() {
                Ok(m) => m,
                Err(e) => {
                    debug!(
                        "Failed to read metadata for {}: {}",
                        entry.path().display(),
                        e
                    );
                    continue;
                }
            };

            if metadata.is_file() {
                let modified = metadata
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);

                let file = FileInfo {
                    path: entry.path().to_path_buf(),
                    size: metadata.len(),
                    modified,
                    file_type: Self::determine_file_type(entry.path()),
                    hash: None,
                };
                let flow = on_file(&file);
                results.push(file);
                if flow.is_break() {
                    info!("Scan stopped early. Found {} files", results.len());
                    return Ok(results);
                }
            }
        }

        info!("Scan completed. Found {} files", results.len());
        Ok(results)
    }
}

impl FileScanner for DefaultFileScanner {
    fn scan(&self, path: &Path) -> Result<Vec<FileInfo>> {
        self.scan_with_callback(path, |_| ControlFlow::Continue(()))
    }
}

/// Find the topmost empty directories beneath `path`. A directory counts as
/// empty when its subtree contains no files (it may contain other empty
/// directories, which are subsumed by their topmost empty ancestor). The scan
/// root itself is never reported, so callers can always offer the results for
/// deletion without risking the path the user asked to scan.
pub fn find_empty_dirs(path: &Path) -> Result<Vec<PathBuf>> {
    /// Returns whether `dir`'s subtree contains no files, appending the
    /// topmost empty directories found inside non-empty subtrees to `out`.
    /// Unreadable directories are treated as non-empty: a directory we cannot
    /// inspect must never be offered for deletion.
    fn collect(dir: &Path, out: &mut Vec<PathBuf>) -> bool {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                debug!("Failed to read directory {}: {}", dir.display(), e);
                return false;
            }
        };

        let mut is_empty = true;
        let mut empty_subdirs = Vec::new();
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    is_empty = false;
                    continue;
                }
            };
            // Symlinks count as content, never followed (matching the scanner)
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                let mut nested = Vec::new();
                if collect(&entry.path(), &mut nested) {
                    empty_subdirs.push(entry.path());
                } else {
                    is_empty = false;
                    out.append(&mut nested);
                }
            } else {
                is_empty = false;
            }
        }

        if !is_empty {
            out.append(&mut empty_subdirs);
        }
        is_empty
    }

    // A missing or unreadable scan root is the caller's error, unlike
    // unreadable directories encountered mid-walk
    let entries = std::fs::read_dir(path)?;

    let mut out = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let mut nested = Vec::new();
            if collect(&entry.path(), &mut nested) {
                out.push(entry.path());
            } else {
                out.append(&mut nested);
            }
        }
    }
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn test_scan_directory() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("test.txt");
        fs::write(&file_path, "test content").unwrap();

        let scanner = DefaultFileScanner::new();
        let results = scanner.scan(dir.path()).unwrap();

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].path, file_path);
        assert_eq!(results[0].size, 12);
    }

    #[test]
    fn test_scan_with_callback_reports_every_file() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("a.txt"), "a").unwrap();
        fs::write(dir.path().join("sub").join("b.txt"), "b").unwrap();

        let mut seen = Vec::new();
        let results = DefaultFileScanner::new()
            .scan_with_callback(dir.path(), |file| {
                seen.push(file.path.clone());
                ControlFlow::Continue(())
            })
            .unwrap();

        // Directories are walked but never reported
        assert_eq!(seen.len(), 2);
        let returned: Vec<_> = results.iter().map(|f| f.path.clone()).collect();
        assert_eq!(seen, returned);
    }

    #[test]
    fn test_scan_with_callback_break_stops_the_walk() {
        let dir = tempdir().unwrap();
        for i in 0..5 {
            fs::write(dir.path().join(format!("{i}.txt")), "x").unwrap();
        }

        let mut calls = 0;
        let results = DefaultFileScanner::new()
            .scan_with_callback(dir.path(), |_| {
                calls += 1;
                if calls == 2 {
                    ControlFlow::Break(())
                } else {
                    ControlFlow::Continue(())
                }
            })
            .unwrap();

        // The file that triggered the break is kept; nothing after it is visited
        assert_eq!(calls, 2);
        assert_eq!(results.len(), 2);
    }

    #[test]
    fn test_scan_with_callback_break_on_first_file() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("only.txt"), "x").unwrap();
        fs::write(dir.path().join("other.txt"), "x").unwrap();

        let results = DefaultFileScanner::new()
            .scan_with_callback(dir.path(), |_| ControlFlow::Break(()))
            .unwrap();
        assert_eq!(results.len(), 1);
    }

    #[test]
    fn test_scan_with_callback_empty_dir_never_calls_back() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("empty-sub")).unwrap();

        let mut calls = 0;
        let results = DefaultFileScanner::new()
            .scan_with_callback(dir.path(), |_| {
                calls += 1;
                ControlFlow::Continue(())
            })
            .unwrap();
        assert_eq!(calls, 0);
        assert!(results.is_empty());
    }

    #[test]
    fn test_scan_with_callback_nonexistent_path_finds_nothing() {
        // Same as scan(): unreadable entries are skipped, not reported as errors
        let dir = tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");

        let mut calls = 0;
        let results = DefaultFileScanner::new()
            .scan_with_callback(&missing, |_| {
                calls += 1;
                ControlFlow::Continue(())
            })
            .unwrap();
        assert_eq!(calls, 0);
        assert!(results.is_empty());
    }

    #[test]
    fn test_find_empty_dirs_reports_topmost_only() {
        let dir = tempdir().unwrap();
        // a/ contains a file plus an empty chain b/c -> report a/b only
        fs::create_dir_all(dir.path().join("a/b/c")).unwrap();
        fs::write(dir.path().join("a/file.txt"), "content").unwrap();
        // d/ contains only the empty e/ -> d itself is the topmost empty dir
        fs::create_dir_all(dir.path().join("d/e")).unwrap();

        let result = find_empty_dirs(dir.path()).unwrap();
        assert_eq!(result, vec![dir.path().join("a/b"), dir.path().join("d")]);
    }

    #[test]
    fn test_find_empty_dirs_never_reports_scan_root() {
        let dir = tempdir().unwrap();
        // A fully empty scan root yields nothing, not the root itself
        assert_eq!(find_empty_dirs(dir.path()).unwrap(), Vec::<PathBuf>::new());
    }

    #[test]
    fn test_find_empty_dirs_with_no_empty_dirs() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("sub/file.txt"), "content").unwrap();

        assert_eq!(find_empty_dirs(dir.path()).unwrap(), Vec::<PathBuf>::new());
    }

    #[test]
    fn test_find_empty_dirs_nonexistent_path_errors() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");
        assert!(find_empty_dirs(&missing).is_err());
    }

    #[test]
    fn test_find_empty_dirs_file_as_root_errors() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("file.txt");
        fs::write(&file, "content").unwrap();
        assert!(find_empty_dirs(&file).is_err());
    }

    #[test]
    fn test_file_type_detection() {
        let img_path = Path::new("test.jpg");
        let video_path = Path::new("test.mp4");
        let doc_path = Path::new("test.pdf");

        assert!(matches!(
            DefaultFileScanner::determine_file_type(img_path),
            FileType::Image
        ));
        assert!(matches!(
            DefaultFileScanner::determine_file_type(video_path),
            FileType::Video
        ));
        assert!(matches!(
            DefaultFileScanner::determine_file_type(doc_path),
            FileType::Document
        ));
    }
}
