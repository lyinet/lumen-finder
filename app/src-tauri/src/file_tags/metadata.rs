//! A preview owns exact per-path values. Neither commit nor undo accepts
//! replacement values from the webview.
use super::{clean_tag, database, selection, Error, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    paths: Vec<String>,
    add: Vec<String>,
    remove: Vec<String>,
    // Absent keeps the value, an empty string clears it.
    note: Option<String>,
    #[serde(default)]
    append: bool,
    color: Option<String>,
}

#[derive(Clone, PartialEq, Serialize)]
struct Annotation {
    tags: BTreeSet<String>,
    note: Option<String>,
    color: Option<String>,
}

#[derive(Serialize)]
pub struct Change {
    pub path: String,
    before: Annotation,
    after: Annotation,
    pub changed: bool,
}

fn read(db: &Connection, path: &str) -> Result<Annotation> {
    let mut query = db.prepare_cached("SELECT tag FROM tags WHERE path=?")?;
    let tags = query
        .query_map([path], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let value = |sql| {
        db.prepare_cached(sql)?
            .query_row([path], |r| r.get(0))
            .optional()
    };
    Ok(Annotation {
        tags,
        note: value("SELECT note FROM notes WHERE path=?")?,
        color: value("SELECT color FROM colors WHERE path=?")?,
    })
}

pub(super) fn valid_color(value: &str) -> bool {
    matches!(
        value,
        "" | "red" | "orange" | "yellow" | "green" | "blue" | "purple" | "gray"
    )
}

pub fn preview(data: &Path, edit: Edit) -> Result<Vec<Change>> {
    let clean = |tags: Vec<String>| -> Result<BTreeSet<String>> {
        tags.iter()
            .map(|tag| clean_tag(tag).map(str::to_owned))
            .collect()
    };
    let add = clean(edit.add)?;
    let remove = clean(edit.remove)?;
    if !add.is_disjoint(&remove)
        || (edit.append && edit.note.as_deref().unwrap_or_default().is_empty())
        || !valid_color(edit.color.as_deref().unwrap_or_default())
    {
        return Err(Error::Invalid);
    }
    let mut db = database(data)?;
    let tx = db.transaction()?;
    let mut rows = Vec::new();
    for path in selection(&edit.paths)? {
        let before = read(&tx, path)?;
        let mut after = before.clone();
        after.tags.retain(|tag| !remove.contains(tag));
        after.tags.extend(add.iter().cloned());
        if let Some(note) = &edit.note {
            let value = match (&before.note, edit.append) {
                (Some(old), true) => format!("{old}\n{note}"),
                _ => note.clone(),
            };
            if value.contains('\0') || value.chars().count() > 4000 {
                return Err(Error::Invalid);
            }
            after.note = (!value.is_empty()).then_some(value);
        }
        if let Some(color) = &edit.color {
            after.color = (!color.is_empty()).then(|| color.clone());
        }
        rows.push(Change {
            path: path.into(),
            changed: before != after,
            before,
            after,
        });
    }
    Ok(rows)
}

// Compare even the unchanged rows at commit. Undo checks only the paths
// actually written. An intervening edit anywhere in that set vetoes the batch.
pub fn apply(data: &Path, rows: &[Change], undo: bool) -> Result<()> {
    if !rows.iter().any(|row| row.changed) {
        return Err(Error::Invalid);
    }
    let mut db = database(data)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for row in rows.iter().filter(|row| !undo || row.changed) {
        let (old, new) = if undo {
            (&row.after, &row.before)
        } else {
            (&row.before, &row.after)
        };
        let path = &row.path;
        if &read(&tx, path)? != old {
            return Err(Error::Stale);
        }
        // Preserve tag-rule ownership of unrelated tags.
        for tag in old.tags.difference(&new.tags) {
            tx.prepare_cached("DELETE FROM tags WHERE path=? AND tag=?")?
                .execute(params![path, tag])?;
        }
        for tag in new.tags.difference(&old.tags) {
            tx.prepare_cached("INSERT INTO tags(path,tag) VALUES(?,?)")?
                .execute(params![path, tag])?;
        }
        if old.note != new.note {
            if let Some(note) = &new.note {
                tx.prepare_cached("INSERT INTO notes(path,note) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET note=excluded.note")?.execute(params![path, note])?;
            } else {
                tx.prepare_cached("DELETE FROM notes WHERE path=?")?
                    .execute([path])?;
            }
        }
        if old.color != new.color {
            if let Some(color) = &new.color {
                tx.prepare_cached("INSERT INTO colors(path,color) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET color=excluded.color")?.execute(params![path, color])?;
            } else {
                tx.prepare_cached("DELETE FROM colors WHERE path=?")?
                    .execute([path])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}
