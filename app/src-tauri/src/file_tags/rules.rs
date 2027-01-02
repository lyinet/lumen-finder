//! Rules only read indexed metadata. All user-visible changes and their exact
//! undo deltas live in the same transaction as the existing path annotations.
use super::{clean_tag, database, selection, Error, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[cfg(test)]
mod tests;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    title: String,
    tags: Vec<String>,
    extensions: Vec<String>,
    min: Option<i64>,
    max: Option<i64>,
    path: String,
    name: String,
}

// Normalize only comparisons. Tags and undo entries must keep the index path
// byte-for-byte, including a decomposed spelling returned by a mounted volume.
fn comparison_key(text: &str) -> String {
    lumen_core::nfc(text).to_lowercase()
}

impl Rule {
    fn clean(mut self) -> Result<Self> {
        fn field(text: &str, limit: usize) -> Result<String> {
            let value = text.trim();
            if value.chars().count() > limit || value.chars().any(char::is_control) {
                return Err(Error::Invalid);
            }
            Ok(value.to_owned())
        }
        self.title = field(&self.title, 100)?;
        self.name = field(&self.name, 255)?;
        self.path = field(&self.path, 4096)?;
        self.tags = self
            .tags
            .iter()
            .map(|s| clean_tag(s).map(str::to_owned))
            .collect::<Result<_>>()?;
        self.tags.sort();
        self.tags.dedup();
        for ext in &mut self.extensions {
            let value = ext.trim();
            *ext = comparison_key(&field(value.strip_prefix('.').unwrap_or(value), 64)?);
            if ext.is_empty()
                || ext.contains(['.', '/', ',', '，'])
                || ext.chars().any(char::is_whitespace)
            {
                return Err(Error::Invalid);
            }
        }
        self.extensions.sort();
        self.extensions.dedup();
        if self.title.is_empty()
            || self.tags.is_empty()
            || [self.min, self.max]
                .into_iter()
                .flatten()
                .any(|n| !(0..=9_007_199_254_740_991).contains(&n))
            || self.min.zip(self.max).is_some_and(|(a, b)| a > b)
            || (self.min.is_none()
                && self.max.is_none()
                && self.extensions.is_empty()
                && self.name.is_empty()
                && self.path.is_empty())
        {
            return Err(Error::Invalid);
        }
        Ok(self)
    }

    pub fn matches(&self, index: &Connection) -> Result<Vec<String>> {
        // One read snapshot, independent of search pagination. Match literal
        // substrings in Rust so % and _ are ordinary text and Unicode folds too.
        let mut stmt = index
            .prepare("SELECT path,name,ext FROM files WHERE size BETWEEN ? AND ? ORDER BY path")?;
        let mut rows = stmt.query(params![self.min.unwrap_or(0), self.max.unwrap_or(i64::MAX)])?;
        let name = comparison_key(&self.name);
        let path = comparison_key(&self.path);
        let mut found = Vec::new();
        while let Some(row) = rows.next()? {
            if !self.extensions.is_empty()
                && self
                    .extensions
                    .binary_search(&comparison_key(&row.get::<_, String>(2)?))
                    .is_err()
            {
                continue;
            }
            if !name.is_empty() && !comparison_key(&row.get::<_, String>(1)?).contains(&name) {
                continue;
            }
            let file: String = row.get(0)?;
            if path.is_empty() || comparison_key(&file).contains(&path) {
                found.push(file);
            }
        }
        Ok(found)
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Create { rule: Rule },
    Enable { id: i64, enabled: bool },
    Delete { id: i64 },
    Preview { id: i64 },
    Apply { id: i64, paths: Vec<String> },
    Undo { id: i64 },
}

#[derive(Debug, Serialize)]
struct Saved {
    id: i64,
    enabled: bool,
    rule: Rule,
}

#[derive(Debug, Serialize)]
struct Batch {
    id: i64,
    title: String,
    tags: Vec<String>,
    applied: i64,
    matched: i64,
    added: i64,
    undone: bool,
}

#[derive(Debug, Serialize, Default)]
pub struct Reply {
    rules: Vec<Saved>,
    history: Vec<Batch>,
    paths: Vec<String>,
}

fn read_state(db: &Connection) -> Result<Reply> {
    let mut state = Reply::default();
    let mut rules = db.prepare("SELECT id,enabled,definition FROM tag_rules ORDER BY id DESC")?;
    let mut rows = rules.query([])?;
    while let Some(row) = rows.next()? {
        state.rules.push(Saved {
            id: row.get(0)?,
            enabled: row.get(1)?,
            rule: serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| Error::Storage)?,
        });
    }
    let mut log = db.prepare(
        "SELECT id,title,tags,applied,matched,added,undone FROM tag_batches ORDER BY id DESC",
    )?;
    let mut rows = log.query([])?;
    while let Some(row) = rows.next()? {
        state.history.push(Batch {
            id: row.get(0)?,
            title: row.get(1)?,
            tags: serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| Error::Storage)?,
            applied: row.get(3)?,
            matched: row.get(4)?,
            added: row.get(5)?,
            undone: row.get(6)?,
        });
    }
    Ok(state)
}

fn enabled_rule(db: &Connection, id: i64) -> Result<Rule> {
    let definition: String = db
        .query_row(
            "SELECT definition FROM tag_rules WHERE id=? AND enabled=1",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Stale)?;
    serde_json::from_str::<Rule>(&definition)
        .map_err(|_| Error::Storage)?
        .clean()
}

fn apply(db: &Connection, rule: &Rule, paths: &[String]) -> Result<()> {
    let paths = selection(paths)?;
    db.execute(
        "INSERT INTO tag_batches(title,tags,matched) VALUES(?,?,?)",
        params![
            rule.title,
            serde_json::to_string(&rule.tags).map_err(|_| Error::Storage)?,
            paths.len()
        ],
    )?;
    let batch = db.last_insert_rowid();
    let mut insert =
        db.prepare("INSERT INTO tags(path,tag) VALUES(?,?) ON CONFLICT(path,tag) DO NOTHING")?;
    let mut record = db.prepare("INSERT INTO tag_additions(batch,path,tag) VALUES(?,?,?)")?;
    let mut added = 0i64;
    for path in paths {
        for tag in &rule.tags {
            if insert.execute(params![path, tag])? == 1 {
                record.execute(params![batch, path, tag])?;
                added += 1;
            }
        }
    }
    db.execute(
        "UPDATE tag_batches SET added=? WHERE id=?",
        params![added, batch],
    )?;
    Ok(())
}

pub fn run(
    data: &Path,
    request: Request,
    lookup: impl FnOnce(&Rule) -> Result<Vec<String>>,
) -> Result<Reply> {
    let mut db = database(data)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS tag_rules(
            id INTEGER PRIMARY KEY AUTOINCREMENT, definition TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
         CREATE TABLE IF NOT EXISTS tag_batches(
            id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, tags TEXT NOT NULL,
            applied INTEGER NOT NULL DEFAULT (unixepoch()), matched INTEGER NOT NULL,
            added INTEGER NOT NULL DEFAULT 0, undone INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS tag_additions(
            batch INTEGER NOT NULL REFERENCES tag_batches(id), path TEXT NOT NULL, tag TEXT NOT NULL,
            PRIMARY KEY(path,tag), FOREIGN KEY(path,tag) REFERENCES tags(path,tag) ON DELETE CASCADE);
         CREATE INDEX IF NOT EXISTS by_batch ON tag_additions(batch);"
    )?;
    let behavior = match request {
        Request::List | Request::Preview { .. } => TransactionBehavior::Deferred,
        _ => TransactionBehavior::Immediate,
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let mut paths = Vec::new();
    match request {
        Request::List => (),
        Request::Create { rule } => {
            let json = serde_json::to_string(&rule.clean()?).map_err(|_| Error::Storage)?;
            tx.execute("INSERT INTO tag_rules(definition) VALUES(?)", [json])?;
        }
        Request::Enable { id, enabled } => {
            if tx.execute(
                "UPDATE tag_rules SET enabled=? WHERE id=?",
                params![enabled, id],
            )? != 1
            {
                return Err(Error::Stale);
            }
        }
        Request::Delete { id } => {
            if tx.execute("DELETE FROM tag_rules WHERE id=?", [id])? != 1 {
                return Err(Error::Stale);
            }
        }
        Request::Preview { id } => paths = lookup(&enabled_rule(&tx, id)?)?,
        Request::Apply {
            id,
            paths: expected,
        } => {
            let rule = enabled_rule(&tx, id)?;
            let actual = lookup(&rule)?;
            if actual != expected {
                return Err(Error::Stale);
            }
            apply(&tx, &rule, &actual)?;
        }
        Request::Undo { id } => {
            if tx.execute(
                "UPDATE tag_batches SET undone=1 WHERE id=? AND undone=0 AND added>0",
                [id],
            )? != 1
            {
                return Err(Error::Stale);
            }
            tx.execute(
                "DELETE FROM tags WHERE (path,tag) IN
                 (SELECT path,tag FROM tag_additions WHERE batch=?)",
                [id],
            )?;
        }
    }
    let mut result = read_state(&tx)?;
    result.paths = paths;
    tx.commit()?;
    Ok(result)
}
