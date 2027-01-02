//! Query the same files table as subscriptions. Never walk a chosen tree
//! to infer membership. The index owns version-stamp validation.
use super::{Filters, Issue, Kind};
use rusqlite::{params, Connection, OpenFlags};
use std::path::{Path, PathBuf};

pub struct IndexReview<'a> {
    pub path: &'a Path,
    pub current: &'a dyn Fn(i64, &str) -> bool,
}

pub(super) struct Candidate {
    pub id: i64,
    pub path: PathBuf,
    pub kind: Kind,
    pub size: u64,
    pub mtime: i64,
}

impl IndexReview<'_> {
    pub(super) fn candidates(
        &self,
        root: &Path,
        filters: &Filters,
        cutoff: i64,
    ) -> Result<Vec<Candidate>, Issue> {
        let root = root.to_str().ok_or("invalidFolder")?.trim_end_matches('/');
        let db = Connection::open_with_flags(self.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "indexError")?;
        let mut query = db
            .prepare(
                "SELECT id,path,kind,size,mtime FROM files
             WHERE path >= ?1 AND path < ?2 AND cloud=0 AND stamp IS NOT NULL
             AND mtime <= ?3 AND size >= ?4 AND (?5 IS NULL OR size <= ?5)
             AND (?6 IS NULL OR kind = ?6) ORDER BY path LIMIT 50001",
            )
            .map_err(|_| "indexError")?;
        let rows = query
            .query_map(
                params![
                    format!("{root}/"),
                    format!("{root}0"),
                    cutoff,
                    filters.min_bytes,
                    filters.max_bytes,
                    filters.kind.map(Kind::as_i64)
                ],
                |row| {
                    let kind = Kind::from_i64(row.get(2)?).ok_or(rusqlite::Error::InvalidQuery)?;
                    Ok(Candidate {
                        id: row.get(0)?,
                        path: PathBuf::from(row.get::<_, String>(1)?),
                        kind,
                        size: row.get(3)?,
                        mtime: row.get(4)?,
                    })
                },
            )
            .map_err(|_| "indexError")?;
        let mut out = Vec::new();
        for row in rows {
            if out.len() == 50_000 {
                return Err("limit");
            }
            out.push(row.map_err(|_| "indexError")?);
        }
        Ok(out)
    }
}
