//! Read-only POSIX permission inventory. No file contents are opened.
use std::collections::HashSet;
use std::fs::{self, Metadata};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub const LIMIT: usize = 5000;

pub struct Entry {
    pub path: String,
    pub kind: &'static str,
    pub mode: Option<u32>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub links: Option<u64>,
}

#[derive(Default)]
pub struct Report {
    pub entries: Vec<Entry>,
    pub truncated: bool,
    pub incomplete: bool,
}

fn unavailable(path: String) -> Entry {
    Entry {
        path,
        kind: "unavailable",
        mode: None,
        uid: None,
        gid: None,
        links: None,
    }
}

fn describe(path: String, meta: Metadata) -> Entry {
    let kind = if meta.is_symlink() {
        "symlink"
    } else if meta.is_dir() {
        "directory"
    } else if meta.is_file() {
        "file"
    } else {
        "unsupported"
    };
    Entry {
        path,
        kind,
        mode: Some(meta.mode() & 0o7777),
        uid: Some(meta.uid()),
        gid: Some(meta.gid()),
        links: Some(meta.nlink()),
    }
}

fn valid(path: &str) -> bool {
    path.len() <= 4096
        && !path.contains('\0')
        && path
            .strip_prefix('/')
            .is_some_and(|s| s.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

// lstat alone would still traverse a link in a parent component.
fn inspect(path: &Path) -> Option<Metadata> {
    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part);
        let meta = current.symlink_metadata().ok()?;
        if current == path {
            return Some(meta);
        }
        if !meta.is_dir() {
            return None;
        }
    }
    None
}

pub fn results(
    items: Vec<(i64, String)>,
    data: &Path,
    indexed: impl Fn(i64, &str) -> bool,
    offline: impl Fn(&Path) -> bool,
) -> Report {
    let mut report = Report::default();
    let mut seen = HashSet::new();
    for (id, name) in items {
        if !seen.insert(name.clone()) {
            continue;
        }
        if report.entries.len() == LIMIT {
            report.truncated = true;
            break;
        }
        let path = Path::new(&name);
        let meta =
            if valid(&name) && !path.starts_with(data) && indexed(id, &name) && !offline(path) {
                inspect(path)
            } else {
                None
            };
        report.entries.push(match meta {
            Some(m) => describe(name, m),
            None => unavailable(name),
        });
    }
    report
}

pub fn folder(
    root: &str,
    data: &Path,
    offline: impl Fn(&Path) -> bool,
) -> Result<Report, &'static str> {
    let base = Path::new(root);
    if !valid(root) || base.starts_with(data) || offline(base) {
        return Err("unavailable");
    }
    let first = inspect(base)
        .filter(Metadata::is_dir)
        .ok_or("unavailable")?;
    let mut report = Report::default();
    let mut stack = vec![(base.to_owned(), first.dev(), first.ino())];
    report.entries.push(describe(root.to_owned(), first));
    while let Some((dir, device, inode)) = stack.pop() {
        // Recheck directories queued before descending, including the root.
        if !inspect(&dir).is_some_and(|m| m.is_dir() && (m.dev(), m.ino()) == (device, inode)) {
            report.incomplete = true;
            continue;
        }
        let Ok(children) = fs::read_dir(&dir) else {
            report.incomplete = true;
            continue;
        };
        for child in children {
            if report.entries.len() == LIMIT {
                report.truncated = true;
                return Ok(report);
            }
            let Ok(child) = child else {
                report.incomplete = true;
                continue;
            };
            let path = child.path();
            if path.starts_with(data) {
                continue;
            }
            let Some(name) = path.to_str() else {
                report.incomplete = true;
                continue;
            };
            let meta = if valid(name) && !offline(&path) {
                inspect(&path)
            } else {
                None
            };
            let Some(meta) = meta else {
                report.entries.push(unavailable(name.to_owned()));
                report.incomplete = true;
                continue;
            };
            if meta.is_dir() {
                stack.push((path.clone(), meta.dev(), meta.ino()));
            }
            report.entries.push(describe(name.to_owned(), meta));
        }
    }
    Ok(report)
}

#[cfg(test)]
#[path = "permission_audit/tests.rs"]
mod tests;
