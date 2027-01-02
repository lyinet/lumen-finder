//! Bounded display history. Only Transfers and the rename verifier own live
//! undo state. Never reconstruct a Batch or a file operation from this store.
use super::{Batch, Transfers, HISTORY};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn transfer_view<R>(batch: &Batch<R>) -> Value {
    let rows: Vec<_> = batch
        .rows
        .iter()
        .map(|row| {
            json!({
                "from": row.from, "to": row.to, "status": row.status, "undoable": row.undoable,
            })
        })
        .collect();
    json!({
        "revision": batch.revision, "at": batch.at, "target": batch.target,
        "renameRevision": batch.rename.as_ref().map(|r| r.revision), "fileCount": batch.file_count,
        "unrestored": batch.rename.as_ref().map(|r| r.unrestored)
            .unwrap_or_else(|| batch.rows.iter().filter(|row| row.undoable).count()),
        "operation": batch.operation, "rows": rows, "recovery": batch.recovery_path(),
        "collection": batch.collection.as_ref().map(|c| json!({
            "id": c.id, "name": c.name, "policy": c.policy, "automatic": c.automatic,
            "targetStamp": c.target_stamp,
        })),
        "delayed": batch.delayed, "listsFailed": batch.lists_failed, "undoAttempted": batch.undo_attempted,
    })
}

// A separate disk schema excludes tickets, fingerprints, rule snapshots,
// restore data and per-row permissions, including on untrusted reads.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    at: u64,
    target: String,
    operation: String,
    file_count: usize,
    // Keep the result of a partial undo independently of live permission.
    unrestored: usize,
    rows: Vec<Detail>,
    recovery: Option<String>,
    collection: Option<Origin>,
    delayed: bool,
    lists_failed: bool,
    undo_attempted: bool,
}

#[derive(Serialize, Deserialize)]
struct Detail {
    from: String,
    to: String,
    status: String,
}

#[derive(Serialize, Deserialize)]
struct Origin {
    id: String,
    name: Option<String>,
    policy: String,
    automatic: bool,
}

pub struct Journal {
    path: PathBuf,
    db: Option<(Connection, Vec<u8>)>,
    failed: bool,
}

impl Journal {
    pub fn new(data: &Path) -> Self {
        Self {
            path: data.join("operations.sqlite3"),
            db: None,
            failed: false,
        }
    }

    fn connect(&mut self) -> rusqlite::Result<&mut (Connection, Vec<u8>)> {
        if self.db.is_none() {
            let db = Connection::open(&self.path)?;
            db.execute_batch(
                "CREATE TABLE IF NOT EXISTS operations (
                id INTEGER PRIMARY KEY, session BLOB NOT NULL, revision INTEGER NOT NULL,
                snapshot TEXT NOT NULL, UNIQUE(session, revision)
            )",
            )?;
            let session = db.query_row("SELECT randomblob(16)", [], |row| row.get(0))?;
            self.db = Some((db, session));
        }
        Ok(self.db.as_mut().unwrap())
    }

    fn write(&mut self, revision: u64, snapshot: String) -> rusqlite::Result<()> {
        let (db, session) = self.connect()?;
        let tx = db.transaction()?;
        // Preserve insertion order when undoing an older batch, including
        // when several operations finish in the same second.
        tx.execute(
            "INSERT INTO operations(session, revision, snapshot) VALUES (?1, ?2, ?3)
            ON CONFLICT(session, revision) DO UPDATE SET snapshot=excluded.snapshot",
            params![session.as_slice(), revision, snapshot],
        )?;
        tx.execute(
            "DELETE FROM operations WHERE id IN
            (SELECT id FROM operations ORDER BY id DESC LIMIT -1 OFFSET ?1)",
            [HISTORY],
        )?;
        tx.commit()
    }

    pub fn publish<R>(&mut self, batch: &Batch<R>) -> Value {
        let mut view = transfer_view(batch);
        let encoded = Snapshot::deserialize(&view).and_then(|row| serde_json::to_string(&row));
        if !encoded.is_ok_and(|text| self.write(batch.revision, text).is_ok()) {
            // File changes already happened. Keep them undoable in memory
            // and surface the storage problem without requesting a retry.
            self.failed = true;
            view["storageFailed"] = true.into();
        }
        view
    }

    fn previous(&mut self, limit: usize) -> rusqlite::Result<Vec<String>> {
        let (db, session) = self.connect()?;
        let mut stmt = db.prepare(
            "SELECT snapshot FROM operations WHERE session <> ?1
            ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![session.as_slice(), limit], |row| row.get(0))?;
        rows.collect()
    }

    pub fn entries<R>(&mut self, live: &Transfers<R>) -> Result<Vec<Value>, &'static str> {
        let mut entries: Vec<_> = live.history.iter().map(transfer_view).collect();
        if entries.len() < HISTORY {
            match self.previous(HISTORY - entries.len()) {
                Ok(rows) => {
                    for text in rows {
                        match serde_json::from_str::<Snapshot>(&text) {
                            Ok(record) if record.at <= 8_640_000_000_000 => {
                                let mut view = json!(record);
                                view["historical"] = true.into();
                                entries.push(view);
                            }
                            _ => self.failed = true,
                        }
                    }
                }
                Err(_) => self.failed = true,
            }
        }
        if self.failed {
            entries.first_mut().ok_or("logStorage")?["storageFailed"] = true.into();
        }
        Ok(entries)
    }
}
