//! Local activity shares the index lifecycle and the existing open-count ranking.
use crate::index::{now, FileRecord, Index};
use anyhow::Result;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;

#[derive(Serialize)]
pub struct FileActivity {
    pub recent: Vec<RecentFile>,
    pub frequent: Vec<FrequentFile>,
}

#[derive(Serialize)]
pub struct RecentFile {
    #[serde(flatten)]
    pub file: FileRecord,
    pub opened: bool,
    pub at: i64,
}

#[derive(Serialize)]
pub struct FrequentFile {
    #[serde(flatten)]
    pub file: FileRecord,
    pub count: i64,
}

impl Index {
    pub fn record_open(&self, path: &str) -> Result<()> {
        self.record_activity(path, true)
    }

    pub fn record_search_result(&self, path: &str) -> Result<()> {
        self.record_activity(path, false)
    }

    fn record_activity(&self, path: &str, opened: bool) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id: Option<i64> = tx
            .query_row("SELECT id FROM files WHERE path = ?", [path], |r| r.get(0))
            .optional()?;
        let Some(id) = id else { return Ok(()) };
        let at = now();
        if opened {
            tx.execute(
                "INSERT INTO opens(id, count, last) VALUES (?1, 1, ?2)
                 ON CONFLICT(id) DO UPDATE SET count = count + 1, last = excluded.last",
                params![id, at],
            )?;
        }
        // A new sequence number breaks ties even for several actions in a second.
        tx.execute(
            "INSERT OR REPLACE INTO file_activity(file_id, opened, at) VALUES (?1, ?2, ?3)",
            params![id, opened, at],
        )?;
        tx.execute(
            "DELETE FROM file_activity WHERE seq <=
             (SELECT seq FROM file_activity ORDER BY seq DESC LIMIT 1 OFFSET 60)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn file_activity(&self) -> Result<FileActivity> {
        let conn = self.conn();
        let mut recent = conn.prepare(&format!(
            "SELECT {}, a.opened, a.at FROM file_activity a JOIN files f ON f.id = a.file_id
             ORDER BY a.seq DESC LIMIT 60",
            FileRecord::COLS
        ))?;
        let recent = recent
            .query_map([], |row| {
                Ok(RecentFile {
                    file: FileRecord::from_row(row)?,
                    opened: row.get("opened")?,
                    at: row.get("at")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut frequent = conn.prepare(&format!(
            "SELECT {}, o.count FROM opens o JOIN files f ON f.id = o.id
             LEFT JOIN file_activity a ON a.file_id = o.id WHERE o.count >= 2
             ORDER BY o.count DESC, o.last DESC, a.seq DESC, o.id DESC LIMIT 6",
            FileRecord::COLS
        ))?;
        let frequent = frequent
            .query_map([], |row| {
                Ok(FrequentFile {
                    file: FileRecord::from_row(row)?,
                    count: row.get("count")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(FileActivity { recent, frequent })
    }

    /// Clear both visible history and the personalization used by keyword search.
    pub fn clear_file_activity(&self) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("DELETE FROM file_activity; DELETE FROM opens; DELETE FROM meta WHERE key='repair_epoch';")?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::NewFile;
    use crate::Kind;

    #[test]
    fn file_activity_is_local_bounded_and_clearable() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = dir.path().join("synthetic.sqlite");
        let files: Vec<_> = (0..65)
            .map(|i| {
                let name = format!("sample-{i}.pdf");
                NewFile {
                    path: dir.path().join(&name).to_string_lossy().into_owned(),
                    parent: dir.path().to_string_lossy().into_owned(),
                    name,
                    name_py: String::new(),
                    kind: Kind::Pdf,
                    ext: "pdf".into(),
                    size: 10,
                    mtime: 1,
                    ctime: 1,
                    cloud: false,
                }
            })
            .collect();
        let index = Index::open(&db)?;
        index.insert_files(&files)?;
        index.record_search_result("unknown")?;
        assert!(index.file_activity()?.recent.is_empty());
        index.record_search_result(&files[1].path)?;
        index.record_open(&files[0].path)?;
        index.record_search_result(&files[1].path)?;
        let activity = index.file_activity()?;
        assert_eq!(activity.recent.len(), 2);
        assert!(!activity.recent[0].opened);
        assert!(activity.recent[1].opened);
        assert!(activity.frequent.is_empty());
        assert_eq!(index.recently_opened(10)?.len(), 1);
        index.record_open(&files[0].path)?;
        for file in &files[1..] {
            index.record_search_result(&file.path)?;
        }
        drop(index);
        let index = Index::open(&db)?;
        let activity = index.file_activity()?;
        assert_eq!(activity.recent.len(), 60);
        assert_eq!(activity.recent[0].file.path, files[64].path);
        assert_eq!(activity.frequent.len(), 1);
        assert_eq!(activity.frequent[0].count, 2);
        index.remove_path(&files[0].path)?;
        assert!(index.file_activity()?.frequent.is_empty());
        index.remove_path(&files[64].path)?;
        assert_eq!(index.file_activity()?.recent.len(), 59);
        index.record_open(&files[1].path)?;
        index.clear_file_activity()?;
        drop(index);
        let index = Index::open(&db)?;
        assert!(index.file_activity()?.recent.is_empty());
        assert!(index.recently_opened(10)?.is_empty());
        let remaining: i64 = index
            .conn()
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))?;
        assert_eq!(remaining, 63);
        // Simulate reopening the pre-activity schema with an older open count.
        index.record_open(&files[1].path)?;
        index
            .conn()
            .execute_batch("DROP TRIGGER files_ad_activity; DROP TABLE file_activity;")?;
        drop(index);
        let index = Index::open(&db)?;
        let seeded = index.file_activity()?;
        assert_eq!(seeded.recent.len(), 1);
        assert_eq!(seeded.recent[0].file.path, files[1].path);
        index.reset()?;
        assert!(index.file_activity()?.recent.is_empty());
        Ok(())
    }
}
