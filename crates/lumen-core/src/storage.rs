//! Read-only analysis of logical file sizes in the current index scope.
//! This reader never acquires the connection used by interactive search.
use crate::config::{valid_file_path, volume_offline, PathFilter};
use crate::index::{is_cloud, open_bulk_reader};
use crate::{Config, Kind};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const LIMIT: usize = 100;

#[derive(Debug, Serialize)]
pub struct Group {
    key: String,
    files: usize,
    bytes: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    id: i64,
    path: String,
    kind: Kind,
    size: u64,
    mtime: i64,
    accessed: Option<i64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    roots: Vec<PathBuf>,
    files: usize,
    bytes: u64,
    folders: Vec<Group>,
    kinds: Vec<Group>,
    largest: Vec<Entry>,
    oldest: Vec<Entry>,
    unknown_access: usize,
    large_files: usize,
}

fn add(groups: &mut HashMap<String, (usize, u64)>, key: &str, size: u64) {
    let group = groups.entry(key.to_owned()).or_default();
    group.0 += 1;
    group.1 = group.1.saturating_add(size);
}

fn ranked(groups: HashMap<String, (usize, u64)>) -> Vec<Group> {
    let mut rows: Vec<_> = groups
        .into_iter()
        .map(|(key, (files, bytes))| Group { key, files, bytes })
        .collect();
    rows.sort_unstable_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.key.cmp(&b.key)));
    rows
}

fn access_time(path: &Path, size: u64) -> Option<i64> {
    if volume_offline(path) {
        return None;
    }
    // No content reads, symlink targets or downloads. A stale size must
    // not give the old index entry a replacement file's access time.
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() != size || is_cloud(path, &meta) {
        return None;
    }
    let at = meta.accessed().ok()?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(at.as_secs()).ok()
}

fn aggregate(
    db: &Connection,
    roots: &[PathBuf],
    filter: &PathFilter,
    selected: Option<&Path>,
    threshold: u64,
) -> rusqlite::Result<(Report, Vec<Entry>)> {
    let mut stmt = db.prepare(
        "SELECT f.id, f.path, f.kind, f.size, f.mtime, o.last
         FROM files f LEFT JOIN opens o ON o.id = f.id AND o.count > 0
         WHERE f.cloud = 0 AND f.size >= 0 ORDER BY f.size DESC, f.path ASC",
    )?;
    let mut rows = stmt.query([])?;
    let mut report = Report {
        roots: roots.to_owned(),
        ..Default::default()
    };
    let mut folders = HashMap::new();
    let mut kinds = HashMap::new();
    let mut candidates = Vec::new();
    while let Some(row) = rows.next()? {
        let size: u64 = row.get(3)?;
        let path: String = row.get(1)?;
        let file = Path::new(&path);
        if size < filter.min_size
            || !valid_file_path(&path)
            || selected.is_some_and(|root| !file.starts_with(root))
            || !filter.allow_path_chain(file, roots)
            || filter.classify_file(file).is_none()
        {
            continue;
        }
        let Some(kind) = Kind::from_i64(row.get(2)?) else {
            continue;
        };
        let Some(parent) = file.parent().and_then(Path::to_str) else {
            continue;
        };
        report.bytes = report.bytes.saturating_add(size);
        report.files += 1;
        // Each path contributes once, to its immediate containing folder.
        add(&mut folders, parent, size);
        add(&mut kinds, kind.slug(), size);
        if size >= threshold || candidates.len() < LIMIT {
            candidates.push(Entry {
                id: row.get(0)?,
                path,
                kind,
                size,
                mtime: row.get(4)?,
                accessed: row.get(5)?,
            });
        }
    }
    report.folders = ranked(folders);
    report.kinds = ranked(kinds);
    Ok((report, candidates))
}

fn rank_files(
    mut report: Report,
    mut candidates: Vec<Entry>,
    threshold: u64,
    now: i64,
    access: impl Fn(&Path, u64) -> Option<i64>,
) -> Report {
    for entry in &mut candidates {
        // Search hits and modification dates are not access events.
        entry.accessed = entry
            .accessed
            .into_iter()
            .chain(access(Path::new(&entry.path), entry.size))
            .filter(|&at| at > 0 && at <= now)
            .max();
        if entry.size >= threshold {
            report.large_files += 1;
            if entry.accessed.is_none() {
                report.unknown_access += 1;
            }
        }
    }
    report.largest = candidates.iter().take(LIMIT).cloned().collect();
    candidates.retain(|e| e.size >= threshold && e.accessed.is_some());
    // Stable sorting retains descending size and ascending path for ties.
    candidates.sort_by_key(|e| e.accessed);
    report.oldest = candidates.into_iter().take(LIMIT).collect();
    report
}

pub fn analyze(
    index: &Path,
    cfg: &Config,
    root: Option<&str>,
    minimum_mib: u32,
) -> Result<Report, &'static str> {
    if cfg.scope_needs_review || minimum_mib == 0 {
        return Err("scope");
    }
    let roots = cfg.effective_roots();
    let selected = root.map(Path::new);
    if selected.is_some_and(|path| !roots.iter().any(|r| r.as_os_str() == path.as_os_str())) {
        return Err("scope");
    }
    let threshold = u64::from(minimum_mib) * 1024 * 1024;
    let (report, candidates) = {
        let db = open_bulk_reader(index).map_err(|_| "storage")?;
        aggregate(&db, &roots, &cfg.filter_for(&roots), selected, threshold)
            .map_err(|_| "storage")?
    };
    // Release the SQLite read transaction before probing large files.
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "storage")?
        .as_secs() as i64;
    Ok(rank_files(report, candidates, threshold, now, access_time))
}

#[cfg(test)]
mod tests;
