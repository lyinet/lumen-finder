//! The index supplies membership, never the annotation database or a search page.
//! Read summary and page from one snapshot. No note body crosses the bridge.
use super::{clean_tag, database, metadata::valid_color, Error, Result, DATABASE};
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[cfg(test)]
mod tests;

const PAGE_SIZE: u64 = 50;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Axis {
    Tag,
    Color,
    Note,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    group_by: Axis,
    // None selects all. Empty tag/color selects the unmarked group.
    tag: Option<String>,
    color: Option<String>,
    has_note: Option<bool>,
    group: Option<String>,
    #[serde(default)]
    selected: Vec<String>,
    #[serde(default)]
    page: u32,
}

#[derive(Serialize)]
struct Group {
    key: String,
    count: u64,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct File {
    path: String,
    size: u64,
    tags: Vec<String>,
    color: Option<String>,
    has_note: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    indexed: u64,
    matched: u64,
    bytes: u64,
    tags: Vec<String>,
    groups: Vec<Group>,
    retained: Vec<String>,
    rows: Vec<File>,
    page: u64,
    page_size: u64,
}

// All predicates operate on one row per path, including a second tag selected
// from the group list. Joining tags here would inflate counts and split pages.
#[derive(Clone, Default)]
struct Filter {
    clauses: Vec<&'static str>,
    values: Vec<String>,
}

impl Filter {
    fn add(&mut self, axis: Axis, key: &str) -> Result<()> {
        let clause = match (axis, key) {
            (Axis::Tag, "") => "NOT EXISTS (SELECT 1 FROM ann.tags WHERE path=f.path)",
            (Axis::Tag, tag) if clean_tag(tag)? == tag => {
                self.values.push(tag.into());
                "f.path IN (SELECT path FROM ann.tags WHERE tag=?)"
            }
            (Axis::Color, "") => "NOT EXISTS (SELECT 1 FROM ann.colors WHERE path=f.path)",
            (Axis::Color, color) if valid_color(color) => {
                self.values.push(color.into());
                "f.path IN (SELECT path FROM ann.colors WHERE color=?)"
            }
            (Axis::Note, "with") => "EXISTS (SELECT 1 FROM ann.notes WHERE path=f.path)",
            (Axis::Note, "without") => "NOT EXISTS (SELECT 1 FROM ann.notes WHERE path=f.path)",
            _ => return Err(Error::Invalid),
        };
        self.clauses.push(clause);
        Ok(())
    }

    fn sql(&self) -> String {
        if self.clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", self.clauses.join(" AND "))
        }
    }
}

pub fn query(data: &Path, index: &Path, request: Request) -> Result<Reply> {
    let mut filter = Filter::default();
    if let Some(tag) = &request.tag {
        filter.add(Axis::Tag, tag)?;
    }
    if let Some(color) = &request.color {
        filter.add(Axis::Color, color)?;
    }
    if let Some(note) = request.has_note {
        filter.add(Axis::Note, if note { "with" } else { "without" })?;
    }

    // Initialize a new profile's annotation tables through the normal migration.
    // An independent read-only connection avoids locking the shared search handle.
    drop(database(data)?);
    let mut db = Connection::open_with_flags(
        index,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let annotations = data.join(DATABASE);
    db.execute(
        "ATTACH ? AS ann",
        [annotations.to_str().ok_or(Error::Storage)?],
    )?;
    let tx = db.transaction()?;
    let indexed = tx.query_row("SELECT count(*) FROM files", [], |row| row.get(0))?;
    let tags = tx
        .prepare(
            "SELECT DISTINCT t.tag FROM ann.tags t JOIN files f ON f.path=t.path ORDER BY t.tag",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let criteria = filter.sql();
    let (matched, bytes) = tx.query_row(
        &format!("SELECT count(*), coalesce(sum(f.size),0) FROM files f{criteria}"),
        params_from_iter(&filter.values),
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let (key, table) = match request.group_by {
        Axis::Tag => ("coalesce(a.tag,'')", "tags"),
        Axis::Color => ("coalesce(a.color,'')", "colors"),
        Axis::Note => (
            "CASE WHEN a.path IS NULL THEN 'without' ELSE 'with' END",
            "notes",
        ),
    };
    let groups: Vec<Group> = tx
        .prepare(&format!(
        "SELECT {key}, count(*), sum(f.size) FROM files f LEFT JOIN ann.{table} a ON a.path=f.path
         {criteria} GROUP BY 1 ORDER BY 2 DESC, 1"
    ))?
        .query_map(params_from_iter(&filter.values), |row| {
            Ok(Group {
                key: row.get(0)?,
                count: row.get(1)?,
                bytes: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;

    // Recheck the selection against the same filtered index snapshot. A file
    // can remain selected across groups and pages, even when not in this group.
    let retained = if request.selected.is_empty() {
        Vec::new()
    } else {
        let mut scope = filter.clone();
        scope
            .clauses
            .push("f.path IN (SELECT value FROM json_each(?))");
        scope
            .values
            .push(serde_json::to_string(&request.selected).map_err(|_| Error::Invalid)?);
        let mut stmt = tx.prepare(&format!("SELECT f.path FROM files f{}", scope.sql()))?;
        let found = stmt.query_map(params_from_iter(&scope.values), |row| row.get(0))?;
        found.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let count = if let Some(group) = &request.group {
        filter.add(request.group_by, group)?;
        groups
            .iter()
            .find(|g| g.key == *group)
            .map_or(0, |g| g.count)
    } else {
        matched
    };
    let page = u64::from(request.page).min(count.saturating_sub(1) / PAGE_SIZE);
    let offset = page * PAGE_SIZE;
    let criteria = filter.sql();
    let mut stmt = tx.prepare(&format!(
        "SELECT f.path, f.size, c.color, n.path IS NOT NULL FROM files f
         LEFT JOIN ann.colors c ON c.path=f.path LEFT JOIN ann.notes n ON n.path=f.path
         {criteria} ORDER BY f.path LIMIT {PAGE_SIZE} OFFSET {offset}"
    ))?;
    let mut page_tags = tx.prepare("SELECT tag FROM ann.tags WHERE path=? ORDER BY tag")?;
    let rows = stmt
        .query_map(params_from_iter(&filter.values), |row| {
            let path: String = row.get(0)?;
            let tags = page_tags
                .query_map([&path], |item| item.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(File {
                path,
                size: row.get(1)?,
                tags,
                color: row.get(2)?,
                has_note: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Reply {
        indexed,
        matched,
        bytes,
        tags,
        groups,
        retained,
        rows,
        page,
        page_size: PAGE_SIZE,
    })
}
