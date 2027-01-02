//! One hop of the relationship graph, evaluated against a single index
//! snapshot. These are naming clues, never proof of the origin of a file.
use regex::Regex;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::LazyLock;

#[cfg(test)]
mod tests;

const PAGE_SIZE: usize = 40;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Filter {
    #[default]
    All,
    Format,
    Derived,
    Folder,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    path: String,
    #[serde(default)]
    filter: Filter,
    #[serde(default)]
    page: u32,
}

#[derive(Default, Serialize)]
struct Counts {
    all: usize,
    format: usize,
    derived: usize,
    folder: usize,
}

#[derive(Serialize)]
struct Neighbor {
    path: String,
    format: bool,
    derived: Option<&'static str>,
    folder: bool,
    cloud: bool,
    offline: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    counts: Counts,
    rows: Vec<Neighbor>,
    page: usize,
    page_size: usize,
}

struct Name {
    stem: String,
    // Byte offsets in the normalized stem, one per complete suffix removed.
    ancestor_ends: Vec<usize>,
    ext: String,
}

// Only strip whole suffixes. In particular "map" and "maple" are unrelated.
// A chain such as report-v2_final-export is in the same family as report.
static SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?:[ ._-]+(?:exported|export|final|edited|edit|copy|converted|preview|resized|",
        r"v(?:ersion)?[ _-]?[0-9]+(?:\.[0-9]+)*|导出|導出|輸出|副本|终版|終版|修改版)",
        r"(?:[ _-]?[0-9]+)?|[ ]*[(（][0-9]+[)）]|@[1-9][0-9]*x)$"
    ))
    .unwrap()
});

impl Name {
    fn parse(name: &str) -> Self {
        let folded = lumen_core::nfc(name).to_lowercase();
        let (stem, ext) = folded
            .rsplit_once('.')
            .filter(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
            .unwrap_or((&folded, ""));
        let mut ancestor_ends = Vec::new();
        let mut root = stem;
        while let Some(m) = SUFFIX.find(root) {
            if root[..m.start()].trim().is_empty() {
                break;
            }
            root = &root[..m.start()];
            ancestor_ends.push(root.len());
        }
        Self {
            stem: stem.into(),
            ancestor_ends,
            ext: ext.into(),
        }
    }

    fn root(&self) -> &str {
        let end = self
            .ancestor_ends
            .last()
            .copied()
            .unwrap_or(self.stem.len());
        &self.stem[..end]
    }

    fn descends_from(&self, other: &Self) -> bool {
        // A shared prefix alone would make v20 a child of v2.
        self.ancestor_ends.contains(&other.stem.len()) && self.stem.starts_with(&other.stem)
    }

    fn derived(&self, other: &Self) -> Option<&'static str> {
        if self.root() != other.root() {
            return None;
        }
        if self.stem != other.stem {
            return Some(if other.descends_from(self) {
                "output"
            } else if self.descends_from(other) {
                "source"
            } else {
                "version"
            });
        }
        if exports(&self.ext, &other.ext) {
            Some("output")
        } else if exports(&other.ext, &self.ext) {
            Some("source")
        } else {
            None
        }
    }
}

fn exports(from: &str, to: &str) -> bool {
    match from {
        "doc" | "docx" | "pages" | "ppt" | "pptx" | "key" | "odt" | "md" => to == "pdf",
        "xlsx" | "xls" | "numbers" => matches!(to, "pdf" | "csv"),
        "psd" | "ai" | "svg" | "fig" | "sketch" | "raw" | "dng" => {
            matches!(to, "pdf" | "png" | "jpg" | "jpeg" | "webp")
        }
        "wav" | "aiff" | "flac" => matches!(to, "mp3" | "aac" | "m4a"),
        "mov" | "prproj" | "fcpxml" => matches!(to, "mp4" | "webm"),
        _ => false,
    }
}

// An ASCII run in the shared root is a necessary substring of every
// format/version candidate. Short or non-ASCII roots use the full scan.
fn candidates(db: &Connection, root: &str) -> rusqlite::Result<Option<String>> {
    let key = root
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .max_by_key(|s| s.len());
    let Some(key) = key.filter(|key| key.len() >= 3) else {
        return Ok(None);
    };
    let indexed: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='files_fts')",
        [],
        |r| r.get(0),
    )?;
    Ok(indexed.then(|| format!("name : \"{key}\"")))
}

fn read(db: &Connection, request: Request) -> rusqlite::Result<Option<Reply>> {
    let Some((name, parent)) = db
        .query_row(
            "SELECT name, parent FROM files WHERE path=?1",
            [&request.path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    let anchor = Name::parse(&name);
    let needle = candidates(db, anchor.root())?;
    let mut statement = db.prepare(if needle.is_some() {
        "SELECT path, name, parent, cloud FROM files WHERE id IN (
         SELECT id FROM files WHERE parent=?1 UNION ALL
         SELECT rowid FROM files_fts WHERE files_fts MATCH ?2)"
    } else {
        "SELECT path, name, parent, cloud FROM files"
    })?;
    let mut cursor = match needle {
        Some(ref key) => statement.query([&parent, key])?,
        None => statement.query([])?,
    };
    let mut counts = Counts::default();
    let mut rows = Vec::new();
    while let Some(row) = cursor.next()? {
        let path = row.get_ref(0)?.as_str()?;
        if path == request.path || !lumen_core::config::valid_file_path(path) {
            continue;
        }
        let other = Name::parse(row.get_ref(1)?.as_str()?);
        let folder = row.get_ref(2)?.as_str()? == parent;
        let format = anchor.stem == other.stem
            && anchor.ext != other.ext
            && !anchor.ext.is_empty()
            && !other.ext.is_empty();
        let derived = anchor.derived(&other);
        if !format && !folder && derived.is_none() {
            continue;
        }
        counts.all += 1;
        counts.format += usize::from(format);
        counts.derived += usize::from(derived.is_some());
        counts.folder += usize::from(folder);
        let matches = match request.filter {
            Filter::All => true,
            Filter::Format => format,
            Filter::Derived => derived.is_some(),
            Filter::Folder => folder,
        };
        if matches {
            rows.push(Neighbor {
                path: path.into(),
                format,
                derived,
                folder,
                cloud: row.get(3)?,
                offline: false,
            });
        }
    }
    // Show name-based edges first, then other siblings. Full paths break ties.
    rows.sort_unstable_by(|a, b| {
        let rank = |r: &Neighbor| (!r.format, r.derived.is_none(), !r.folder);
        rank(a).cmp(&rank(b)).then_with(|| a.path.cmp(&b.path))
    });
    let page = (request.page as usize).min(rows.len().saturating_sub(1) / PAGE_SIZE);
    let rows = rows
        .into_iter()
        .skip(page * PAGE_SIZE)
        .take(PAGE_SIZE)
        .collect();
    Ok(Some(Reply {
        counts,
        rows,
        page,
        page_size: PAGE_SIZE,
    }))
}

pub fn query(
    index: &Path,
    request: Request,
    offline: impl Fn(&Path) -> bool,
) -> Result<Reply, String> {
    if !lumen_core::config::valid_file_path(&request.path) {
        return Err("missing".into());
    }
    let mut db = Connection::open_with_flags(
        index,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|_| "storage")?;
    let result = {
        let tx = db.transaction().map_err(|_| "storage")?;
        read(&tx, request)
    };
    let mut reply = result.map_err(|_| "storage")?.ok_or("missing")?;
    for row in &mut reply.rows {
        row.offline = offline(Path::new(&row.path));
    }
    Ok(reply)
}
