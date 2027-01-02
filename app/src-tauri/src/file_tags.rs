//! Path annotations live outside the rebuildable index. Never stat an annotated
//! path: missing files and detached volumes retain their annotations.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

pub mod board;
pub mod metadata;
pub mod rules;
#[cfg(test)]
mod tests;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Invalid,
    Stale,
    Storage,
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
    Colors {
        paths: Vec<String>,
    },
    Read {
        paths: Vec<String>,
    },
    Edit {
        paths: Vec<String>,
        add: Vec<String>,
        remove: Vec<String>,
        // None preserves every note, Some("") explicitly clears it.
        note: Option<String>,
    },
}

#[derive(Debug, Serialize, Default)]
pub struct Reply {
    tags: Vec<String>,
    note: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    colors: Vec<(String, String)>,
}

const DATABASE: &str = "file-tags.sqlite3";

fn database(data: &Path) -> Result<Connection> {
    let path = data.join(DATABASE);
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
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    // A manual removal must also retire any rule's claim on that exact tag.
    // If it is later added again, undoing the old batch must leave it alone.
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS tags(path TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(path,tag));
         CREATE INDEX IF NOT EXISTS by_tag ON tags(tag,path);
         CREATE TABLE IF NOT EXISTS notes(path TEXT PRIMARY KEY, note TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS colors(path TEXT PRIMARY KEY, color TEXT NOT NULL);"
    )?;
    Ok(db)
}

fn clean_tag(value: &str) -> Result<&str> {
    let tag = value.trim();
    if tag.is_empty()
        || tag.chars().count() > 64
        || tag.contains([',', '，'])
        || tag.chars().any(char::is_control)
    {
        return Err(Error::Invalid);
    }
    Ok(tag)
}

fn selection(paths: &[String]) -> Result<BTreeSet<&str>> {
    if paths.is_empty()
        || paths
            .iter()
            .any(|p| !Path::new(p).is_absolute() || p.contains('\0'))
    {
        return Err(Error::Invalid);
    }
    Ok(paths.iter().map(String::as_str).collect())
}

pub fn matching_paths(data: &Path, tag: &str) -> Result<Vec<String>> {
    let db = database(data)?;
    let mut query = db.prepare("SELECT path FROM tags WHERE tag=? ORDER BY path")?;
    let rows = query.query_map([clean_tag(tag)?], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn run(data: &Path, request: Request) -> Result<Reply> {
    let mut db = database(data)?;
    let mut result = Reply::default();
    match request {
        Request::Colors { paths } => {
            let tx = db.transaction()?;
            let mut query = tx.prepare("SELECT color FROM colors WHERE path=?")?;
            for path in selection(&paths)? {
                if let Some(color) = query.query_row([path], |r| r.get(0)).optional()? {
                    result.colors.push((path.to_string(), color));
                }
            }
        }
        Request::List => {
            let mut query = db.prepare("SELECT DISTINCT tag FROM tags ORDER BY tag")?;
            result.tags = query
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }
        Request::Read { paths } => {
            let paths = selection(&paths)?;
            let tx = db.transaction()?;
            let mut tags = BTreeSet::new();
            let mut query = tx.prepare("SELECT tag FROM tags WHERE path=?")?;
            for path in &paths {
                for tag in query.query_map([path], |r| r.get::<_, String>(0))? {
                    tags.insert(tag?);
                }
            }
            result.tags = tags.into_iter().collect();
            if paths.len() == 1 {
                result.note = tx
                    .query_row(
                        "SELECT note FROM notes WHERE path=?",
                        [paths.first().unwrap()],
                        |r| r.get(0),
                    )
                    .optional()?;
            }
        }
        Request::Edit {
            paths,
            add,
            remove,
            note,
        } => {
            let paths = selection(&paths)?;
            let clean = |tags: &[String]| -> Result<BTreeSet<String>> {
                tags.iter()
                    .map(|s| clean_tag(s).map(str::to_owned))
                    .collect()
            };
            let add = clean(&add)?;
            let remove = clean(&remove)?;
            if !add.is_disjoint(&remove)
                || note
                    .as_ref()
                    .is_some_and(|n| n.contains('\0') || n.chars().count() > 4000)
            {
                return Err(Error::Invalid);
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            for path in paths {
                for tag in &remove {
                    tx.prepare_cached("DELETE FROM tags WHERE path=? AND tag=?")?
                        .execute(params![path, tag])?;
                }
                for tag in &add {
                    tx.prepare_cached("INSERT OR IGNORE INTO tags(path,tag) VALUES(?,?)")?
                        .execute(params![path, tag])?;
                }
                match note.as_deref() {
                    None => (),
                    Some("") => {
                        tx.prepare_cached("DELETE FROM notes WHERE path=?")?
                            .execute([path])?;
                    }
                    Some(value) => {
                        tx.prepare_cached("INSERT INTO notes(path,note) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET note=excluded.note")?
                            .execute(params![path, value])?;
                    }
                }
            }
            tx.commit()?;
        }
    }
    Ok(result)
}
