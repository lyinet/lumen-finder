//! "What was I doing in November last year?" — files grouped by the month
//! they were last changed, newest month first, with the kinds that made up
//! each month so the timeline reads like a diary at a glance.

use crate::index::{now, sql_int, FileRecord, Index};
use crate::kind::Kind;
use anyhow::{Context, Result};
use rusqlite::params;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct KindCount {
    pub kind: Kind,
    pub files: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthStat {
    /// "2025-11", in the Mac's local time zone.
    pub month: String,
    pub files: i64,
    pub bytes: i64,
    /// Every kind this month, biggest by file count first (the timeline
    /// draws the first few; a month's view counts its chips from all).
    pub kinds: Vec<KindCount>,
}

// Retain the existing one-day clock tolerance, including on detail pages.
const EARLIEST: i64 = 631_152_000;
const CLOCK_GRACE: i64 = 86_400;
const MONTH: &str = "strftime('%Y-%m', f.mtime, 'unixepoch', 'localtime')";

fn valid_month(m: &str) -> bool {
    let b = m.as_bytes();
    b.len() == 7 && b[4] == b'-' && b[..4].iter().all(u8::is_ascii_digit)
        && matches!(&b[5..], [b'0', b'1'..=b'9'] | [b'1', b'0'..=b'2'])
}

impl Index {
    /// Months that have files, newest first (at most `limit` months).
    pub fn timeline(&self, limit: usize) -> Result<Vec<MonthStat>> {
        let mut all = self.timeline_all(now())?;
        all.truncate(limit);
        Ok(all)
    }

    fn timeline_all(&self, at: i64) -> Result<Vec<MonthStat>> {
        self.memo_until("timeline", at, |conn| {
            let end = at + CLOCK_GRACE;
            // Almost every row qualifies. Read the table sequentially instead
            // of seeking from the date index to the table for every file.
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT {MONTH} AS m, f.kind, count(*), coalesce(sum(f.size),0) FROM files f NOT INDEXED
                 WHERE f.mtime > ?1 AND f.mtime < ?2
                 GROUP BY m, f.kind ORDER BY m DESC, f.kind"
            ))?;
            let rows = stmt.query_map([EARLIEST, end], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
            })?;
            let mut out: Vec<MonthStat> = Vec::new();
            for row in rows {
                let (month, kind, files, bytes) = row?;
                if out.last().map(|m| m.month != month).unwrap_or(true) {
                    out.push(MonthStat { month, files: 0, bytes: 0, kinds: Vec::new() });
                }
                let m = out.last_mut().unwrap();
                m.files += files;
                m.bytes += bytes;
                let kind = Kind::from_i64(kind).context("unknown indexed file kind")?;
                m.kinds.push(KindCount { kind, files });
            }
            for m in &mut out {
                m.kinds.sort_by_key(|k| std::cmp::Reverse(k.files));
            }
            let next: Option<i64> = conn.query_row(
                "SELECT min(mtime) FROM files WHERE mtime >= ?1", [end], |r| r.get(0),
            )?;
            Ok((out, next.map_or(i64::MAX, |t| t - CLOCK_GRACE + 1)))
        })
    }

    /// One month's files, newest first; `kind` narrows to one kind.
    pub fn month(&self, month: &str, kind: Option<Kind>, limit: usize, offset: usize) -> Result<Vec<FileRecord>> {
        if !valid_month(month) {
            return Ok(Vec::new());
        }
        let conn = self.conn();
        // Seek on files_mtime or files_kind_mtime before doing local-time
        // conversion. Pad UTC month bounds by a day for all time zones,
        // including DST transitions at midnight. The local check is exact.
        let filter = if kind.is_some() { "AND f.kind = ?4" } else { "" };
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT {} FROM files f
             WHERE f.mtime >= max(?1 + 1, unixepoch(?3 || '-01', '-1 day'))
             AND f.mtime < min(?2, unixepoch(?3 || '-01', '+1 month', '+1 day'))
             AND {MONTH} = ?3 {filter}
             ORDER BY f.mtime DESC, f.id ASC LIMIT ?5 OFFSET ?6",
            FileRecord::COLS
        ))?;
        let v = stmt
            // `as i64` turned usize::MAX into -1, which SQLite reads as "no
            // limit" / "no offset": a page far past the end came back as page one.
            .query_map(
                params![EARLIEST, now() + CLOCK_GRACE, month, kind.map(Kind::as_i64), sql_int(limit), sql_int(offset)],
                FileRecord::from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn month_pages_match_local_summary() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let at = 1_686_830_400; // mid-June 2023 in all time zones
        let files: Vec<_> = [at, at, at, at + CLOCK_GRACE, EARLIEST - 86_400 * 15]
            .into_iter().enumerate().map(|(i, mtime)| crate::index::NewFile {
                path: dir.path().join(format!("{i}.pdf")).to_string_lossy().into_owned(),
                name: format!("{i}.pdf"), name_py: String::new(), parent: "docs".into(),
                ext: "pdf".into(), kind: Kind::Pdf, size: 10, mtime, ctime: mtime, cloud: i == 0,
            }).collect();
        index.insert_files(&files).unwrap();
        let before = index.timeline_all(at).unwrap();
        assert_eq!((before.len(), before[0].files), (1, 3));
        let after = index.timeline_all(at + 1).unwrap();
        assert_eq!((after[0].files, after[0].bytes), (4, 40));
        let page = |offset| index.month("2023-06", Some(Kind::Pdf), 2, offset).unwrap();
        let names: Vec<_> = page(0).into_iter().chain(page(2)).map(|f| f.name).collect();
        assert_eq!(names, ["3.pdf", "0.pdf", "1.pdf", "2.pdf"]);
        assert!(index.month("1989-12", None, 10, 0).unwrap().is_empty());
        assert!(index.month("2023-06", Some(Kind::Image), 10, 0).unwrap().is_empty());
        assert_eq!(index.month("2023-06", None, 10, 0).unwrap().len(), 4);
    }

    #[test]
    fn month_format() {
        assert!(super::valid_month("2025-11"));
        assert!(!super::valid_month("2025-1"));
        assert!(!super::valid_month("2025-00"));
        assert!(!super::valid_month("2025-13"));
        assert!(!super::valid_month("2025-11' OR 1"));
    }
}
