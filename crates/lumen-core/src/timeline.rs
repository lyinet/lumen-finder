//! "What was I doing in November last year?" — files grouped by the month
//! they were last changed, newest month first, with the kinds that made up
//! each month so the timeline reads like a diary at a glance.

use crate::index::{now, sql_int, FileRecord, Index};
use crate::kind::Kind;
use anyhow::{Context, Result};
use rusqlite::params;
use serde::Serialize;
use std::collections::BTreeMap;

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

#[derive(Default)]
struct MonthTotals {
    bytes: i64,
    counts: [i64; Kind::ALL.len()],
}

impl MonthTotals {
    fn into_stat(self, month: String) -> MonthStat {
        // Stable sorting keeps the old SQL kind order for tied counts.
        let mut kinds: Vec<_> = Kind::ALL
            .into_iter()
            .zip(self.counts)
            .filter(|&(_, files)| files > 0)
            .map(|(kind, files)| KindCount { kind, files })
            .collect();
        kinds.sort_by_key(|k| std::cmp::Reverse(k.files));
        MonthStat {
            month,
            files: self.counts.iter().sum(),
            bytes: self.bytes,
            kinds,
        }
    }
}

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
            // Keep SQLite's local calendar in sync with month(). GROUP BY
            // would buffer a sort record per file on this in-memory reader.
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT {MONTH}, f.kind, f.size FROM files f NOT INDEXED
                 WHERE f.mtime > ?1 AND f.mtime < ?2"
            ))?;
            let mut rows = stmt.query([EARLIEST, end])?;
            let mut months = BTreeMap::<String, MonthTotals>::new();
            while let Some(row) = rows.next()? {
                let month = row.get_ref(0)?.as_str()?;
                let kind = Kind::from_i64(row.get(1)?).context("unknown indexed file kind")?;
                let totals = match months.get_mut(month) {
                    Some(totals) => totals,
                    None => months.entry(month.to_owned()).or_default(),
                };
                totals.counts[kind as usize] += 1;
                totals.bytes = totals
                    .bytes
                    .checked_add(row.get(2)?)
                    .context("month size overflow")?;
            }
            let out = months
                .into_iter()
                .rev()
                .map(|(month, totals)| totals.into_stat(month))
                .collect();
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
