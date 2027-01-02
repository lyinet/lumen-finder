use super::*;
use rusqlite::{params_from_iter, types::ValueRef};

// A session retains at most 20 batches. Never keep an unbounded set of
// extracted bodies and embeddings in memory or send them to the frontend.
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Default)]
pub struct RepairUndo {
    epoch: String,
    rows: Vec<Option<Saved>>,
    bytes: usize,
}

struct Saved {
    id: i64,
    path: String,
    file: Vec<Value>,
    children: Vec<(&'static str, Vec<Value>)>,
}

#[derive(Debug, PartialEq)]
pub enum Restore {
    Restored,
    Conflict,
    Expired,
}

pub(super) fn publish(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO meta(key,value) VALUES('vec_rev',1)
        ON CONFLICT(key) DO UPDATE SET value=value+1",
        [],
    )?;
    Ok(())
}

impl RepairUndo {
    pub(super) fn begin(conn: &Connection) -> rusqlite::Result<Self> {
        // A reset, a change of OCR preference or clearing activity removes
        // this marker. Never reintroduce data cleared since the operation.
        conn.execute(
            "INSERT OR IGNORE INTO meta VALUES('repair_epoch',hex(randomblob(16)))",
            [],
        )?;
        let epoch = conn.query_row("SELECT value FROM meta WHERE key='repair_epoch'", [], |r| {
            r.get(0)
        })?;
        Ok(Self {
            epoch,
            ..Self::default()
        })
    }

    pub(super) fn capture(&mut self, conn: &Connection, file: &Candidate) -> Outcome<()> {
        let mut children = Vec::new();
        self.bytes += file.path.len() * 3 + 1024;
        for &(table, key) in DEPENDENTS {
            let sql = format!("SELECT * FROM {table} WHERE {key}=?");
            let mut stmt = conn.prepare_cached(&sql).map_err(|_| FAILED)?;
            let mut rows = stmt.query([file.id]).map_err(|_| FAILED)?;
            if let Some(row) = rows.next().map_err(|_| FAILED)? {
                let mut values = Vec::new();
                for i in 0..row.as_ref().column_count() {
                    self.bytes += match row.get_ref(i).map_err(|_| FAILED)? {
                        ValueRef::Text(v) | ValueRef::Blob(v) => v.len(),
                        _ => 32,
                    };
                    if self.bytes > MAX_BYTES {
                        return Err("repairTooLarge");
                    }
                    values.push(row.get(i).map_err(|_| FAILED)?);
                }
                children.push((table, values));
            }
        }
        if self.bytes > MAX_BYTES {
            return Err("repairTooLarge");
        }
        self.rows.push(Some(Saved {
            id: file.id,
            path: file.path.clone(),
            file: file.record.clone(),
            children,
        }));
        Ok(())
    }

    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.rows.iter().flatten().map(|r| r.path.as_str())
    }

    pub fn restore(&mut self, index: &Index, roots: &[PathBuf]) -> Outcome<Vec<Restore>> {
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| FAILED)?;
        let current = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key='repair_epoch' AND value=?)",
                [&self.epoch],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|_| FAILED)?;
        let mut results = Vec::new();
        let mut changed = false;
        for row in &self.rows {
            results.push(match row {
                None => Restore::Restored,
                Some(_) if !current => Restore::Expired,
                Some(saved)
                    if !matches!(probe(Path::new(&saved.path), false, roots), State::Missing)
                        || saved.occupied(&tx).map_err(|_| FAILED)? =>
                {
                    Restore::Conflict
                }
                Some(saved) => {
                    saved.insert(&tx).map_err(|_| FAILED)?;
                    changed = true;
                    Restore::Restored
                }
            });
        }
        if changed {
            publish(&tx).map_err(|_| FAILED)?;
        }
        tx.commit().map_err(|_| FAILED)?;
        // Keep conflicts retryable. SQL failures above consume no undo data.
        for (row, result) in self.rows.iter_mut().zip(&results) {
            if *result != Restore::Conflict {
                *row = None;
            }
        }
        if changed {
            index.forget_memos();
        }
        Ok(results)
    }
}

impl Saved {
    fn occupied(&self, conn: &Connection) -> rusqlite::Result<bool> {
        if conn
            .prepare_cached("SELECT 1 FROM files WHERE id=?1 OR path=?2")?
            .exists(params![self.id, self.path])?
        {
            return Ok(true);
        }
        // Refuse to attach a pre-existing orphan to an unrelated old id.
        let extra = [
            ("files_cjk", "rowid"),
            ("cjk_pending", "id"),
            ("content_fts", "rowid"),
        ];
        for &(table, key) in DEPENDENTS.iter().chain(&extra) {
            let query = format!("SELECT 1 FROM {table} WHERE {key}=?");
            if conn.prepare_cached(&query)?.exists([self.id])? {
                return Ok(true);
            }
        }
        for (table, values) in &self.children {
            if *table == "file_activity"
                && conn
                    .prepare_cached("SELECT 1 FROM file_activity WHERE seq=?")?
                    .exists([&values[0]])?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn insert(&self, conn: &Connection) -> rusqlite::Result<()> {
        // The schema is fixed for the lifetime of this in-memory log. Restore
        // SELECT * in the original column order, including older migrations.
        for (table, values) in
            std::iter::once(("files", &self.file)).chain(self.children.iter().map(|(t, v)| (*t, v)))
        {
            let slots = vec!["?"; values.len()].join(",");
            conn.prepare_cached(&format!("INSERT INTO {table} VALUES({slots})"))?
                .execute(params_from_iter(values))?;
        }
        // files_ai has restored the trigram index. Rebuild only this file's
        // short tokens, leaving unrelated pending work completely untouched.
        let (name, parent): (String, String) =
            conn.query_row("SELECT name,parent FROM files WHERE id=?", [self.id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        let (mut a, mut b) = (String::new(), String::new());
        crate::cjk::short_tokens(&name, &mut a);
        crate::cjk::short_tokens(&parent, &mut b);
        if !a.is_empty() || !b.is_empty() {
            conn.execute(
                "INSERT INTO files_cjk(rowid,name,parent) VALUES(?,?,?)",
                params![self.id, a, b],
            )?;
        }
        conn.execute("DELETE FROM cjk_pending WHERE id=?", [self.id])?;
        if let Some(body) = conn
            .query_row(
                "SELECT body FROM content WHERE id=? AND body<>''",
                [self.id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            conn.execute(
                "INSERT INTO content_fts(rowid,toks) VALUES(?,?)",
                params![self.id, crate::cjk::index_text(&body)],
            )?;
        }
        Ok(())
    }
}
