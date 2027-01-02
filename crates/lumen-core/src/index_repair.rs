//! Inspect the index without opening file contents. A report grants authority
//! over specific missing rows only. Paths from the webview are never accepted.
use crate::{config::volume_offline, Index};
use rusqlite::{params, types::Value, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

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
    candidates: Vec<Candidate>,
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

#[derive(PartialEq)]
enum State {
    Present,
    Missing,
    Unverified,
    Outside,
}

// An inaccessible volume, a cloud placeholder, or a missing root is not
// evidence of deletion. lstat also protects dangling links and their children.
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
    // A configured root is a boundary, even when another root contains it.
    // Starting the ancestor walk at its parent would bypass that boundary.
    if path == root {
        return State::Unverified;
    }
    match path.symlink_metadata() {
        Ok(m) if m.is_file() => State::Present,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            // iCloud can evict a local file before the next index update.
            // Only a definite absence of its sibling placeholder is safe.
            if !name.starts_with('.') {
                let placeholder = path.with_file_name(format!(".{name}.icloud"));
                match placeholder.symlink_metadata() {
                    Err(e) if e.kind() == ErrorKind::NotFound => {}
                    _ => return State::Unverified,
                }
            }
            // The first existing ancestor must be a directory. Do not walk
            // past the selected root if the entire tree has disappeared.
            for dir in path.ancestors().skip(1) {
                match dir.symlink_metadata() {
                    Ok(m) if m.is_dir() => return State::Missing,
                    Err(e) if e.kind() == ErrorKind::NotFound && dir != root => continue,
                    _ => break,
                }
            }
            State::Unverified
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
        // Use a separate connection so a slow metadata check cannot hold up
        // the shared foreground reader. All tables use the same WAL snapshot.
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn.transaction().map_err(|_| FAILED)?;
        let mut report = Report {
            revision: self.revision,
            ..Report::default()
        };
        let mut candidates = Vec::new();
        inspect(&tx, roots, &mut report, &mut candidates).map_err(|_| FAILED)?;
        self.candidates = candidates;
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
        let candidates = std::mem::take(&mut self.candidates);
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| FAILED)?;
        let mut undo = RepairUndo::begin(&tx).map_err(|_| FAILED)?;
        for &key in keys {
            let file = &candidates[key];
            if record(&tx, file.id).map_err(|_| FAILED)?.as_ref() != Some(&file.record)
                || probe(Path::new(&file.path), false, roots) != State::Missing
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

fn inspect(
    conn: &Connection,
    roots: &[PathBuf],
    report: &mut Report,
    candidates: &mut Vec<Candidate>,
) -> rusqlite::Result<()> {
    // files.path is UNIQUE as text. Path equality also folds repeated
    // separators and ".". Never equate different hard links or case variants
    // solely because names, bytes, hashes or inode numbers match.
    let mut owners = HashMap::<PathBuf, String>::new();
    let mut stmt = conn.prepare("SELECT id,path,cloud FROM files ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        report.files += 1;
        let id = row.get(0)?;
        let path: String = row.get(1)?;
        let p = Path::new(&path);
        if let Some(owner) = owners.get(p) {
            report.duplicates.push((path, owner.clone()));
            continue;
        }
        owners.insert(p.to_owned(), path.clone());
        match probe(p, row.get(2)?, roots) {
            State::Missing => {
                report.missing.push(path.clone());
                candidates.push(Candidate {
                    id,
                    path,
                    record: record(conn, id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?,
                });
            }
            State::Unverified => report.skipped += 1,
            State::Outside => report.orphans.push(Orphan {
                table: "files",
                id: id.to_string(),
                path: Some(path),
            }),
            State::Present => {}
        }
    }
    detached(conn, &mut report.orphans)
}

#[cfg(test)]
mod tests;
