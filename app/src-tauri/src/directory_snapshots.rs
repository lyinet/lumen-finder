//! User-named directory baselines, independent of index refreshes and rebuilds.
//! Inspect metadata only. An incomplete traversal must never look like deletion.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

#[cfg(test)]
mod tests;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Busy,
    Storage,
    InvalidName,
    Unavailable,
    Stale,
}

impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Capture { root: String, name: String },
    Compare { id: i64 },
    Rename { id: i64, name: String },
    Delete { id: i64 },
}

#[derive(Debug, Serialize)]
pub struct Reply {
    snapshots: Vec<Summary>,
    selected: Option<i64>,
    changes: Option<Vec<Change>>,
}

#[derive(Debug, Serialize)]
struct Summary {
    id: i64,
    name: String,
    root: String,
    created: i64,
    count: i64,
}

// Split the timestamp to avoid losing the low nanoseconds in JavaScript.
#[derive(Debug, PartialEq, Serialize)]
struct Stamp {
    size: u64,
    seconds: i64,
    nanos: i64,
}

#[derive(Debug, Serialize)]
struct Change {
    path: String,
    kind: &'static str,
    before: Option<Stamp>,
    after: Option<Stamp>,
    // Only deleted files need an alternate Finder target.
    parent: Option<PathBuf>,
}

fn database(data: &Path) -> Result<Connection> {
    let path = data.join("directory-snapshots.sqlite3");
    match OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
    {
        Ok(_) => (),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
        Err(_) => return Err(Error::Storage),
    }
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        return Err(Error::Storage);
    }
    let db = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS snapshots (
             id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
             root TEXT NOT NULL, created INTEGER NOT NULL, file_count INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS entries (
             snapshot INTEGER NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
             relative TEXT NOT NULL, size INTEGER NOT NULL,
             seconds INTEGER NOT NULL, nanos INTEGER NOT NULL,
             PRIMARY KEY(snapshot, relative)
         ) WITHOUT ROWID;",
    )?;
    Ok(db)
}

fn checked_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err(Error::InvalidName);
    }
    Ok(name)
}

fn root_key(root: &Path) -> Result<(u64, u64)> {
    let meta = fs::symlink_metadata(root).map_err(|_| Error::Unavailable)?;
    if !meta.is_dir() {
        return Err(Error::Unavailable);
    }
    Ok((meta.dev(), meta.ino()))
}

// Never follow symlinks, including a replacement of a saved root or one
// of its ancestors. Omit app data even when capturing a parent of the store.
fn scan(
    data: &Path,
    root: &str,
    offline: &impl Fn(&Path) -> bool,
    mut visit: impl FnMut(&str, Option<Stamp>) -> Result<()>,
) -> Result<i64> {
    if root.contains('\0')
        || !root
            .strip_prefix('/')
            .is_some_and(|s| s.split('/').all(|part| !matches!(part, "" | "." | "..")))
    {
        return Err(Error::Unavailable);
    }
    let root = Path::new(root);
    if root.starts_with(data) || offline(root) {
        return Err(Error::Unavailable);
    }
    let mut current = PathBuf::new();
    for component in root.components() {
        current.push(component);
        root_key(&current)?;
    }
    let initial = root_key(root)?;
    let mut count = 0;
    let walker = WalkDir::new(root)
        .min_depth(1)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| e.path() != data);
    for item in walker {
        let entry = item.map_err(|_| Error::Unavailable)?;
        let kind = entry.file_type();
        if !kind.is_file() && !kind.is_dir() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .ok()
            .and_then(Path::to_str)
            .ok_or(Error::Unavailable)?;
        if kind.is_dir() {
            visit(relative, None)?;
        } else {
            let meta = entry.metadata().map_err(|_| Error::Unavailable)?;
            if !meta.is_file() {
                return Err(Error::Unavailable);
            }
            visit(
                relative,
                Some(Stamp {
                    size: meta.len(),
                    seconds: meta.mtime(),
                    nanos: meta.mtime_nsec(),
                }),
            )?;
            count += 1;
        }
    }
    if offline(root) || root_key(root)? != initial {
        return Err(Error::Unavailable);
    }
    Ok(count)
}

fn capture(
    db: &mut Connection,
    data: &Path,
    root: &str,
    name: &str,
    offline: &impl Fn(&Path) -> bool,
) -> Result<i64> {
    let name = checked_name(name)?;
    let tx = db.transaction()?;
    let now = UNIX_EPOCH
        .elapsed()
        .map_err(|_| Error::Storage)?
        .as_millis() as i64;
    tx.execute(
        "INSERT INTO snapshots(name, root, created, file_count) VALUES (?1, ?2, ?3, 0)",
        params![name, root, now],
    )?;
    let id = tx.last_insert_rowid();
    let count = {
        let mut insert = tx.prepare(
            "INSERT INTO entries(snapshot, relative, size, seconds, nanos) VALUES (?1, ?2, ?3, ?4, ?5)")?;
        scan(data, root, offline, |relative, stamp| {
            if let Some(s) = stamp {
                insert.execute(params![id, relative, s.size, s.seconds, s.nanos])?;
            }
            Ok(())
        })?
    };
    tx.execute(
        "UPDATE snapshots SET file_count = ?1 WHERE id = ?2",
        params![count, id],
    )?;
    tx.commit()?;
    Ok(id)
}

fn compare(
    db: &Connection,
    data: &Path,
    id: i64,
    offline: &impl Fn(&Path) -> bool,
) -> Result<Vec<Change>> {
    let root: String = db
        .query_row("SELECT root FROM snapshots WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?
        .ok_or(Error::Stale)?;
    let mut previous = BTreeMap::new();
    {
        let mut query =
            db.prepare("SELECT relative, size, seconds, nanos FROM entries WHERE snapshot = ?1")?;
        let mut rows = query.query([id])?;
        while let Some(r) = rows.next()? {
            previous.insert(
                r.get::<_, String>(0)?,
                Stamp {
                    size: r.get(1)?,
                    seconds: r.get(2)?,
                    nanos: r.get(3)?,
                },
            );
        }
    }
    let mut changes = Vec::new();
    let mut folders = HashSet::new();
    scan(data, &root, offline, |relative, stamp| {
        let Some(after) = stamp else {
            folders.insert(PathBuf::from(relative));
            return Ok(());
        };
        let before = previous.remove(relative);
        if before.as_ref() != Some(&after) {
            changes.push(Change {
                path: format!("{root}/{relative}"),
                kind: if before.is_some() {
                    "modified"
                } else {
                    "added"
                },
                before,
                after: Some(after),
                parent: None,
            });
        }
        Ok(())
    })?;
    for (relative, before) in previous {
        let parent = Path::new(&relative)
            .ancestors()
            .skip(1)
            .find(|dir| folders.contains(*dir))
            .unwrap_or(Path::new(""));
        changes.push(Change {
            path: format!("{root}/{relative}"),
            kind: "deleted",
            before: Some(before),
            after: None,
            parent: Some(if parent.as_os_str().is_empty() {
                PathBuf::from(&root)
            } else {
                Path::new(&root).join(parent)
            }),
        });
    }
    changes.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(changes)
}

pub fn run(data: &Path, request: Request, offline: impl Fn(&Path) -> bool) -> Result<Reply> {
    let mut db = database(data)?;
    let mut changes = None;
    let selected = match request {
        Request::List => None,
        Request::Capture { root, name } => Some(capture(&mut db, data, &root, &name, &offline)?),
        Request::Compare { id } => {
            changes = Some(compare(&db, data, id, &offline)?);
            Some(id)
        }
        Request::Rename { id, name } => {
            if db.execute(
                "UPDATE snapshots SET name = ?1 WHERE id = ?2",
                params![checked_name(&name)?, id],
            )? == 0
            {
                return Err(Error::Stale);
            }
            Some(id)
        }
        Request::Delete { id } => {
            if db.execute("DELETE FROM snapshots WHERE id = ?1", [id])? == 0 {
                return Err(Error::Stale);
            }
            None
        }
    };
    let mut query =
        db.prepare("SELECT id, name, root, created, file_count FROM snapshots ORDER BY id DESC")?;
    let snapshots = query
        .query_map([], |r| {
            Ok(Summary {
                id: r.get(0)?,
                name: r.get(1)?,
                root: r.get(2)?,
                created: r.get(3)?,
                count: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Reply {
        snapshots,
        selected,
        changes,
    })
}
