//! Inspect the index without opening file contents. A report grants authority
//! over verified records. Only the native scanner can build a repair plan.
use crate::{config::volume_offline, Index};
use rusqlite::{params, types::Value, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

mod reconcile;
pub use reconcile::{Plan, Summary};
mod undo;
pub use undo::{RepairUndo, Restore};

type Outcome<T> = Result<T, &'static str>;
const FAILED: &str = "repairFailed";
const STALE: &str = "staleRepair";

// These are the non-derived rows removed by files' delete triggers or FK.
// The same list drives orphan detection, capture and restoration.
const DEPENDENTS: &[(&str, &str)] = &[
    ("content", "id"),
    ("vectors", "id"),
    ("name_vectors", "id"),
    ("opens", "id"),
    ("file_activity", "file_id"),
];

#[derive(Default, Serialize)]
pub struct Report {
    pub revision: u64,
    pub files: usize,
    pub skipped: usize,
    pub missing: Vec<String>,
    pub outdated: Vec<String>,
    pub unreadable: Vec<String>,
    pub duplicates: Vec<(String, String)>,
    pub orphans: Vec<Orphan>,
}

#[derive(Serialize)]
pub struct Orphan {
    pub table: &'static str,
    // Preserve SQLite's full integer range in JavaScript.
    pub id: String,
    pub path: Option<String>,
}

#[derive(Default)]
pub struct RepairReview {
    revision: u64,
    // Only candidates map to checkboxes. Bulk cleanup reviews additional
    // missing spellings explicitly without changing manual selection keys.
    candidates: Vec<Candidate>,
    missing_aliases: Vec<Candidate>,
    outdated: Vec<String>,
    summary: Option<Summary>,
    plan: Option<Plan>,
    ticket: u64,
}

struct Candidate {
    id: i64,
    path: String,
    // Keep the complete files row privately, including stamp, generations and
    // cloud state. A reused id or changed observation invalidates the review.
    record: Vec<Value>,
}

fn record(conn: &Connection, id: i64) -> rusqlite::Result<Option<Vec<Value>>> {
    conn.prepare_cached("SELECT * FROM files WHERE id=?")?
        .query_row([id], |row| {
            (0..row.as_ref().column_count())
                .map(|i| row.get(i))
                .collect()
        })
        .optional()
}

enum State {
    Present(std::fs::Metadata),
    Unreadable,
    Missing,
    Unverified,
    Outside,
}

// access() checks ACLs without opening file contents. The mode check also
// identifies a fully denied file when running a diagnostic as root.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn readable(path: &Path, meta: &std::fs::Metadata) -> bool {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::PermissionsExt;
    let Ok(name) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // A directory also needs search permission to verify any child.
    let mode = meta.permissions().mode();
    if mode & 0o444 == 0 || (meta.is_dir() && mode & 0o111 == 0) {
        return false;
    }
    let mask = if meta.is_dir() {
        libc::R_OK | libc::X_OK
    } else {
        libc::R_OK
    };
    // name is a live, NUL-terminated buffer throughout access().
    unsafe { libc::access(name.as_ptr(), mask) == 0 }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn readable(_: &Path, _: &std::fs::Metadata) -> bool {
    true
}

fn probe(path: &Path, cloud: bool, roots: &[PathBuf]) -> State {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return State::Unverified;
    };
    if cloud
        || !path.is_absolute()
        || path.components().any(|p| p == Component::ParentDir)
        || volume_offline(path)
    {
        return State::Unverified;
    }
    let Some(root) = roots
        .iter()
        .filter(|p| path.starts_with(p))
        .max_by_key(|p| p.as_os_str().len())
    else {
        return State::Outside;
    };
    if path == root {
        return State::Unverified;
    }
    // Check every ancestor from the innermost configured boundary. Never
    // traverse a nested link or infer deletion from an unavailable root.
    let mut parent = root.clone();
    let check_dir = |dir: &Path| match dir.symlink_metadata() {
        Ok(m) if m.is_dir() && readable(dir, &m) => None,
        Ok(m) if m.is_dir() => Some(State::Unreadable),
        Err(e) if e.kind() == ErrorKind::PermissionDenied => Some(State::Unreadable),
        Err(e) if e.kind() == ErrorKind::NotFound && dir != root => Some(State::Missing),
        _ => Some(State::Unverified),
    };
    if let Some(state) = check_dir(root) {
        return state;
    }
    for part in path
        .parent()
        .unwrap()
        .strip_prefix(root)
        .unwrap()
        .components()
    {
        parent.push(part);
        if let Some(state) = check_dir(&parent) {
            return state;
        }
    }
    match path.symlink_metadata() {
        Ok(m) if m.is_file() && !crate::index::is_cloud(path, &m) => {
            if readable(path, &m) {
                State::Present(m)
            } else {
                State::Unreadable
            }
        }
        Err(e) if e.kind() == ErrorKind::PermissionDenied => State::Unreadable,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if !name.starts_with('.') {
                let placeholder = path.with_file_name(format!(".{name}.icloud"));
                match placeholder.symlink_metadata() {
                    Err(e) if e.kind() == ErrorKind::NotFound => {}
                    Err(e) if e.kind() == ErrorKind::PermissionDenied => return State::Unreadable,
                    _ => return State::Unverified,
                }
            }
            State::Missing
        }
        _ => State::Unverified,
    }
}

fn detached(conn: &Connection, out: &mut Vec<Orphan>) -> rusqlite::Result<()> {
    let extra = [
        ("files_cjk", "rowid"),
        ("cjk_pending", "id"),
        ("content_fts", "rowid"),
    ];
    for &(table, key) in DEPENDENTS.iter().chain(&extra) {
        let owner = if table == "content_fts" {
            "content"
        } else {
            "files"
        };
        let sql = format!(
            "SELECT d.{key} FROM {table} d WHERE NOT EXISTS
            (SELECT 1 FROM {owner} p WHERE p.id=d.{key}) ORDER BY d.{key}"
        );
        let mut stmt = conn.prepare(&sql)?;
        for id in stmt.query_map([], |r| r.get::<_, i64>(0))? {
            out.push(Orphan {
                table,
                id: id?.to_string(),
                path: None,
            });
        }
    }
    Ok(())
}

impl RepairReview {
    pub fn scan(&mut self, index: &Index, roots: &[PathBuf]) -> Outcome<Report> {
        self.revision += 1;
        self.candidates.clear();
        self.missing_aliases.clear();
        self.outdated.clear();
        self.summary = None;
        self.plan = None;
        // Use a separate connection so a slow metadata check cannot hold up
        // the shared foreground reader. All tables use the same WAL snapshot.
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn.transaction().map_err(|_| FAILED)?;
        let mut report = Report {
            revision: self.revision,
            ..Report::default()
        };
        let mut candidates = Vec::new();
        let mut missing_aliases = Vec::new();
        inspect(
            &tx,
            roots,
            &mut report,
            &mut candidates,
            &mut missing_aliases,
        )
        .map_err(|_| FAILED)?;
        self.candidates = candidates;
        self.missing_aliases = missing_aliases;
        self.outdated = report.outdated.clone();
        self.summary = Some(Summary::from(&report));
        Ok(report)
    }

    pub fn clean(
        &mut self,
        index: &Index,
        roots: &[PathBuf],
        revision: u64,
        keys: &[usize],
    ) -> Outcome<RepairUndo> {
        if self.revision != revision || revision == 0 {
            return Err(STALE);
        }
        let mut unique = HashSet::new();
        if keys.is_empty()
            || keys
                .iter()
                .any(|&k| k >= self.candidates.len() || !unique.insert(k))
        {
            return Err("invalidSelection");
        }
        self.revision += 1;
        self.plan = None;
        self.summary = None;
        self.missing_aliases.clear();
        let candidates = std::mem::take(&mut self.candidates);
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| FAILED)?;
        let mut undo = RepairUndo::begin(&tx).map_err(|_| FAILED)?;
        for &key in keys {
            let file = &candidates[key];
            if record(&tx, file.id).map_err(|_| FAILED)?.as_ref() != Some(&file.record)
                || !matches!(probe(Path::new(&file.path), false, roots), State::Missing)
            {
                return Err(STALE);
            }
            undo.capture(&tx, file)?;
            if tx
                .execute(
                    "DELETE FROM files WHERE id=?1 AND path=?2",
                    params![file.id, file.path],
                )
                .map_err(|_| FAILED)?
                != 1
            {
                return Err(STALE);
            }
        }
        undo::publish(&tx).map_err(|_| FAILED)?;
        tx.commit().map_err(|_| FAILED)?;
        index.forget_memos();
        Ok(undo)
    }
}

fn outdated(meta: &std::fs::Metadata, size: i64, mtime: i64, stamp: Option<&[u8]>) -> bool {
    meta.len() as i64 != size
        || meta.modified().ok().map(crate::index::unix) != Some(mtime)
        || stamp != Some(crate::version::stamp(meta).as_slice())
}

fn inspect(
    conn: &Connection,
    roots: &[PathBuf],
    report: &mut Report,
    candidates: &mut Vec<Candidate>,
    missing_aliases: &mut Vec<Candidate>,
) -> rusqlite::Result<()> {
    // files.path is UNIQUE as text. Path equality also folds repeated
    // separators and ".". Never equate different hard links or case variants
    // solely because names, bytes, hashes or inode numbers match.
    let mut owners = HashMap::<PathBuf, bool>::new();
    let mut stmt = conn.prepare("SELECT id,path,cloud,size,mtime,stamp FROM files ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        report.files += 1;
        let id = row.get(0)?;
        let path: String = row.get(1)?;
        let p = Path::new(&path);
        let cloud = row.get(2)?;
        let snapshot = || -> rusqlite::Result<Candidate> {
            Ok(Candidate {
                id,
                path: path.clone(),
                record: record(conn, id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?,
            })
        };
        // Keep the original SQLite spelling as the map key. Path equality
        // detects aliases, while DELETE and snapshot validation use raw text.
        if let Some((owner, owner_missing)) = owners.get_key_value(p) {
            if *owner_missing && matches!(probe(p, cloud, roots), State::Missing) {
                missing_aliases.push(snapshot()?);
            }
            report
                .duplicates
                .push((path, owner.to_string_lossy().into_owned()));
            continue;
        }
        let state = probe(p, cloud, roots);
        owners.insert(p.to_owned(), matches!(state, State::Missing));
        match state {
            State::Missing => {
                candidates.push(snapshot()?);
                report.missing.push(path);
            }
            State::Unverified => report.skipped += 1,
            State::Outside => report.orphans.push(Orphan {
                table: "files",
                id: id.to_string(),
                path: Some(path),
            }),
            State::Unreadable => report.unreadable.push(path),
            State::Present(meta) => {
                if outdated(
                    &meta,
                    row.get(3)?,
                    row.get(4)?,
                    row.get::<_, Option<Vec<u8>>>(5)?.as_deref(),
                ) {
                    report.outdated.push(path);
                }
            }
        }
    }
    detached(conn, &mut report.orphans)
}

#[cfg(test)]
mod tests;
