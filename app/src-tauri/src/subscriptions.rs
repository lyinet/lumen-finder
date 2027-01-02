//! Net changes against a per-folder checkpoint in the local index. The watcher
//! and scans already publish into files. No journal replay or disk walk needed.
use lumen_core::Kind;
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Request {
    View { id: Option<i64> },
    Add { root: String },
    Seen { id: i64, revision: String },
    Remove { id: i64 },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Error {
    Scope,
    Duplicate,
    Stale,
    Storage,
    Busy,
}

impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}

#[derive(Serialize)]
struct Subscription {
    id: i64,
    root: String,
    since: i64,
}

#[derive(Serialize)]
struct Change {
    path: String,
    kind: Kind,
    event: String,
    before: Option<i64>,
    after: Option<i64>,
}

#[derive(Serialize)]
pub struct Reply {
    subscriptions: Vec<Subscription>,
    id: Option<i64>,
    revision: String,
    changes: Vec<Change>,
}

// The binary range includes the slash boundary, even for paths containing
// wildcard characters. Keep the original spelling for matching and display.
fn bounds(root: &str) -> (String, String) {
    let base = root.trim_end_matches('/');
    (format!("{base}/"), format!("{base}0"))
}

fn checkpoint(db: &Connection, id: i64, root: &str) -> Result<(), Error> {
    let (lo, hi) = bounds(root);
    db.execute("DELETE FROM subscription_files WHERE scope=?1", [id])?;
    db.execute(
        "INSERT INTO subscription_files(scope,path,kind,size,mtime,ctime,stamp,cloud)
        SELECT ?1,path,kind,size,mtime,ctime,stamp,cloud FROM files WHERE path>=?2 AND path<?3",
        params![id, lo, hi],
    )?;
    db.execute(
        "UPDATE subscriptions SET since=unixepoch(), version=version+1 WHERE id=?1",
        [id],
    )?;
    Ok(())
}

fn compare(db: &Connection, id: i64, root: &str) -> Result<(Vec<Change>, String), Error> {
    let (lo, hi) = bounds(root);
    let version: i64 =
        db.query_row("SELECT version FROM subscriptions WHERE id=?1", [id], |r| {
            r.get(0)
        })?;
    let mut hash = Sha256::new();
    hash.update(id.to_le_bytes());
    hash.update(version.to_le_bytes());
    let mut sql = db.prepare(
        "SELECT f.path,f.kind,CASE WHEN b.path IS NULL THEN 'added' ELSE 'modified' END,
                b.size,f.size,f.mtime,f.ctime,f.stamp,f.cloud
         FROM files f LEFT JOIN subscription_files b ON b.scope=?1 AND b.path=f.path
         WHERE f.path>=?2 AND f.path<?3 AND
         (b.path IS NULL OR (b.kind,b.size,b.mtime,b.ctime,b.stamp,b.cloud)
          IS NOT (f.kind,f.size,f.mtime,f.ctime,f.stamp,f.cloud))
         UNION ALL
         SELECT b.path,b.kind,'deleted',b.size,NULL,NULL,NULL,NULL,NULL
         FROM subscription_files b LEFT JOIN files f ON f.path=b.path
         WHERE b.scope=?1 AND f.path IS NULL ORDER BY 1",
    )?;
    let mut rows = sql.query(params![id, lo, hi])?;
    let mut changes = Vec::new();
    while let Some(row) = rows.next()? {
        let path: String = row.get(0)?;
        let kind = Kind::from_i64(row.get(1)?).ok_or(Error::Storage)?;
        let event: String = row.get(2)?;
        let after: Option<i64> = row.get(4)?;
        // Include high-resolution identity even if the visible byte count
        // didn't change. A new edit between reading and marking must survive.
        hash.update((path.len() as u64).to_le_bytes());
        hash.update(path.as_bytes());
        hash.update([kind as u8, event.as_bytes()[0]]);
        if let Some(size) = after {
            hash.update(size.to_le_bytes());
            for col in [5, 6, 8] {
                hash.update(row.get::<_, i64>(col)?.to_le_bytes());
            }
            let stamp: Option<Vec<u8>> = row.get(7)?;
            hash.update((stamp.as_ref().map_or(-1, |s| s.len() as i64)).to_le_bytes());
            if let Some(bytes) = stamp {
                hash.update(bytes);
            }
        }
        changes.push(Change {
            path,
            kind,
            event,
            before: row.get(3)?,
            after,
        });
    }
    Ok((changes, format!("{:x}", hash.finalize())))
}

pub fn run(index: &Path, request: Request) -> Result<Reply, Error> {
    // Never create a new, empty index if a rebuild moved the old file.
    let mut db = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS subscriptions(
        id INTEGER PRIMARY KEY AUTOINCREMENT, root TEXT UNIQUE NOT NULL,
        since INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS subscription_files(
        scope INTEGER NOT NULL, path TEXT NOT NULL, kind INTEGER NOT NULL, size INTEGER NOT NULL,
        mtime INTEGER NOT NULL, ctime INTEGER NOT NULL, stamp BLOB, cloud INTEGER NOT NULL,
        PRIMARY KEY(scope,path)) WITHOUT ROWID;",
    )?;
    let behavior = if matches!(request, Request::View { .. }) {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let mut seen = None;
    let selected = match request {
        Request::View { id } => id,
        Request::Add { root } => {
            if tx.execute(
                "INSERT OR IGNORE INTO subscriptions(root) VALUES(?1)",
                [&root],
            )? == 0
            {
                return Err(Error::Duplicate);
            }
            let id = tx.last_insert_rowid();
            checkpoint(&tx, id, &root)?;
            Some(id)
        }
        Request::Seen { id, revision } => {
            seen = Some(revision);
            Some(id)
        }
        Request::Remove { id } => {
            if tx.execute("DELETE FROM subscriptions WHERE id=?1", [id])? == 0 {
                return Err(Error::Stale);
            }
            tx.execute("DELETE FROM subscription_files WHERE scope=?1", [id])?;
            None
        }
    };
    let mut subscriptions = tx
        .prepare("SELECT id,root,since FROM subscriptions ORDER BY id")?
        .query_map([], |r| {
            Ok(Subscription {
                id: r.get(0)?,
                root: r.get(1)?,
                since: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let id = selected.or_else(|| subscriptions.first().map(|s| s.id));
    let (mut changes, mut revision) = (vec![], String::new());
    if let Some(id) = id {
        let scope = subscriptions
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or(Error::Stale)?;
        (changes, revision) = compare(&tx, id, &scope.root)?;
        if let Some(expected) = seen {
            if expected != revision {
                return Err(Error::Stale);
            }
            checkpoint(&tx, id, &scope.root)?;
            scope.since =
                tx.query_row("SELECT since FROM subscriptions WHERE id=?1", [id], |r| {
                    r.get(0)
                })?;
            changes.clear();
            revision.clear();
        }
    }
    tx.commit()?;
    Ok(Reply {
        subscriptions,
        id,
        revision,
        changes,
    })
}

#[cfg(test)]
mod tests;
