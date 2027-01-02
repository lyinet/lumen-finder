//! Bounded, path-free diagnostics. Only the transaction that publishes the
//! completed whole-index generation may replace the last scan's counters.
use crate::config::PathFilter;
use crate::index::{get_meta_i64, set_meta, Index};
use crate::Kind;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

const LIMIT: usize = 10;
const KEY: &str = "scan_health_v1";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Issue {
    Root,
    Walk,
    Metadata,
    DiskFull,
    Permission,
    Busy,
    Corrupt,
    Failed,
}

#[derive(Debug, Deserialize, Serialize)]
struct Failure {
    at: i64,
    kind: Issue,
    count: u64,
}

#[derive(Deserialize, Serialize)]
struct History {
    generation: i64,
    excluded: u64,
    errors: Vec<Failure>,
}

fn history_json(conn: &Connection) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key=?1", [KEY], |r| r.get(0))
        .optional()?)
}

#[derive(Default)]
pub(crate) struct ScanMetrics {
    excluded: AtomicU64,
    pub roots: AtomicU64,
    pub walk: AtomicU64,
    pub metadata: AtomicU64,
}

impl ScanMetrics {
    // A pruned directory is one encounter. Do not enter it just to count
    // its descendants. Overlapping rules short-circuit on the same entry.
    pub fn allow_directory(&self, filter: &PathFilter, path: &Path, root: bool) -> bool {
        if filter.explicitly_excluded(path, true) {
            self.excluded.fetch_add(1, Relaxed);
            return false;
        }
        root || filter.allow_unexcluded_dir(path)
    }

    pub fn classify(&self, filter: &PathFilter, path: &Path) -> Option<Kind> {
        if filter.explicitly_excluded(path, false) {
            self.excluded.fetch_add(1, Relaxed);
            return None;
        }
        filter.classify_unexcluded_file(path)
    }

    pub fn publish(&self, tx: &Transaction<'_>, generation: i64, at: i64) -> Result<()> {
        let mut errors = Vec::new();
        for (kind, counter) in [
            (Issue::Root, &self.roots),
            (Issue::Walk, &self.walk),
            (Issue::Metadata, &self.metadata),
        ] {
            let count = counter.load(Relaxed);
            if count > 0 {
                errors.push(Failure { at, kind, count });
            }
        }
        // A damaged optional record should be visible on read, but must
        // never prevent the next successful scan from replacing it.
        if let Some(old) = history_json(tx)?.and_then(|s| serde_json::from_str::<History>(&s).ok())
        {
            errors.extend(old.errors);
        }
        errors.truncate(LIMIT);
        let record = History {
            generation,
            excluded: self.excluded.load(Relaxed),
            errors,
        };
        set_meta(tx, KEY, serde_json::to_string(&record)?)?;
        Ok(())
    }
}

#[derive(Debug, Serialize)]
pub struct IndexHealth {
    files: i64,
    last_scan_at: Option<i64>,
    exclusion_hits: Option<u64>,
    errors: Vec<Failure>,
}

impl Index {
    pub fn index_health(&self) -> Result<IndexHealth> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let files = tx.query_row("SELECT count(*) FROM files", [], |r| r.get(0))?;
        let last_scan_at = get_meta_i64(&tx, "last_scan_at")?;
        let generation = get_meta_i64(&tx, "generation")?;
        let record = history_json(&tx)?
            .map(|s| serde_json::from_str::<History>(&s))
            .transpose()?
            .filter(|h| last_scan_at.is_some() && generation == Some(h.generation));
        let exclusion_hits = record.as_ref().map(|h| h.excluded);
        let mut errors = record.map(|h| h.errors).unwrap_or_default();
        errors.truncate(LIMIT);
        Ok(IndexHealth {
            files,
            last_scan_at,
            exclusion_hits,
            errors,
        })
    }
}

impl IndexHealth {
    /// A failed worker cannot rely on the index being writable. Merge only
    /// scan failures from the desktop's existing sanitized in-memory log.
    pub fn include_failures<'a>(&mut self, events: impl Iterator<Item = (i64, &'a str, &'a str)>) {
        for (at, operation, category) in events {
            if !matches!(operation, "Scan indexing" | "Scan worker") {
                continue;
            }
            let kind = match category {
                "disk-full" => Issue::DiskFull,
                "permission" => Issue::Permission,
                "busy" => Issue::Busy,
                "corrupt" => Issue::Corrupt,
                _ => Issue::Failed,
            };
            self.errors.push(Failure { at, kind, count: 1 });
        }
        self.errors.sort_by_key(|e| std::cmp::Reverse(e.at));
        self.errors.truncate(LIMIT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, IndexExclusion};

    fn finish(index: &Index, metrics: &ScanMetrics, generation: i64, commit: bool) {
        let mut db = index.conn();
        let tx = db.transaction().unwrap();
        let at = 1700000000 + generation;
        set_meta(&tx, "generation", generation).unwrap();
        set_meta(&tx, "last_scan_at", at).unwrap();
        metrics.publish(&tx, generation, at).unwrap();
        if commit {
            tx.commit().unwrap();
        }
    }

    #[test]
    fn index_health_counts_pruned_entries_and_commits_with_generation() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("health.db")).unwrap();
        let blank = index.index_health().unwrap();
        assert_eq!(
            (blank.files, blank.last_scan_at, blank.exclusion_hits),
            (0, None, None)
        );
        assert!(blank.errors.is_empty());
        let roots = vec!["/virtual".into()];
        let cfg = Config {
            roots: roots.clone(),
            index_exclusions: vec![
                IndexExclusion::Path("/virtual/Build".into()),
                IndexExclusion::Folder("Build".into()),
                IndexExclusion::Extension("pdf".into()),
            ],
            ..Default::default()
        };
        let filter = cfg.filter_for(&roots);
        let metrics = ScanMetrics::default();
        assert!(!metrics.allow_directory(&filter, Path::new("/virtual/Build"), false));
        assert!(!metrics.allow_directory(&filter, Path::new("/extra/Build"), true));
        assert!(!metrics.allow_directory(&filter, Path::new("/virtual/.hidden"), false));
        assert!(metrics.allow_directory(&filter, Path::new("/virtual/Builder"), false));
        for name in ["a.PDF", ".b.pdf.icloud", "keep.txt", "ignore.dylib"] {
            let path = Path::new("/virtual").join(name);
            assert_eq!(
                metrics.classify(&filter, &path),
                filter.classify_file(&path)
            );
        }
        metrics.walk.store(2, Relaxed);
        metrics.metadata.store(1, Relaxed);
        index.conn().execute_batch(
            "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             VALUES('/virtual/keep.txt','keep.txt','/virtual','txt',0,8,1,1,1,1,1)",
        ).unwrap();
        finish(&index, &metrics, 1, true);
        finish(&index, &ScanMetrics::default(), 2, false);
        let first = index.index_health().unwrap();
        assert_eq!(
            (first.files, first.last_scan_at, first.exclusion_hits),
            (1, Some(1700000001), Some(4))
        );
        assert_eq!(first.errors.len(), 2);
        assert_eq!(
            (first.errors[0].kind, first.errors[0].count),
            (Issue::Walk, 2)
        );
        assert_eq!(first.errors[1].kind, Issue::Metadata);
        finish(&index, &ScanMetrics::default(), 3, true);
        let next = index.index_health().unwrap();
        assert_eq!(next.exclusion_hits, Some(0));
        assert_eq!(next.errors.len(), 2);
        assert_eq!(next.errors[0].at, 1700000001);
        set_meta(&index.conn(), "generation", 4).unwrap();
        assert_eq!(index.index_health().unwrap().exclusion_hits, None);
    }

    #[test]
    fn index_health_older_index_keeps_scan_time_until_metrics_exist() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("legacy.db")).unwrap();
        set_meta(&index.conn(), "generation", 10).unwrap();
        set_meta(&index.conn(), "last_scan_at", 1700000010).unwrap();
        // A reserved generation alone does not prove that a scan finished.
        set_meta(&index.conn(), "scan_generation", 11).unwrap();
        let old = index.index_health().unwrap();
        assert_eq!(old.last_scan_at, Some(1700000010));
        assert_eq!(old.exclusion_hits, None);
        assert!(old.errors.is_empty());
        finish(&index, &ScanMetrics::default(), 12, true);
        let new = index.index_health().unwrap();
        assert_eq!(new.last_scan_at, Some(1700000012));
        assert_eq!(new.exclusion_hits, Some(0));
    }

    #[test]
    fn index_health_bounds_and_sanitizes_failures() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("errors.db")).unwrap();
        set_meta(&index.conn(), KEY, "invalid").unwrap();
        assert!(
            index.index_health().is_err(),
            "corrupt metadata is not a clean report"
        );
        let metrics = ScanMetrics::default();
        metrics.roots.store(3, Relaxed);
        for generation in 1..=15 {
            finish(&index, &metrics, generation, true);
        }
        let mut snapshot = index.index_health().unwrap();
        assert_eq!(snapshot.errors.len(), LIMIT);
        assert_eq!(snapshot.errors[0].count, 3);
        snapshot.include_failures(
            [
                (1700000019, "Content indexing", "disk-full"),
                (1700000018, "Scan worker", "/virtual/untrusted"),
                (1700000017, "Scan indexing", "permission"),
                (1700000016, "Scan indexing", "busy"),
            ]
            .into_iter(),
        );
        assert_eq!(snapshot.errors.len(), LIMIT);
        assert_eq!(snapshot.errors[0].kind, Issue::Failed);
        assert_eq!(snapshot.errors[1].kind, Issue::Permission);
        assert_eq!(snapshot.errors[2].kind, Issue::Busy);
        assert_eq!(snapshot.errors[3].kind, Issue::Root);
        assert_eq!(snapshot.errors[9].at, 1700000009);
        assert!(!serde_json::to_string(&snapshot)
            .unwrap()
            .contains("/virtual"));
    }
}
