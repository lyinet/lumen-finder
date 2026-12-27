//! Disk identity shared by the walker and delayed index writers. A scan
//! generation records coverage, not identity: a watcher can see many edits
//! to the same path in one generation.
use crate::config::volume_offline;
use crate::index::is_cloud;
use rusqlite::{params, Row, Transaction};
use std::fs::{self, Metadata};
use std::path::Path;

/// Keep the public timestamps in seconds. Use all available precision for
/// equality, including the change time when a writer restores mtime.
pub(crate) fn stamp(meta: &Metadata) -> Vec<u8> {
    #[cfg(unix)]
    let fields = {
        use std::os::unix::fs::MetadataExt;
        [
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.mtime() as u64,
            meta.mtime_nsec() as u64,
            meta.ctime() as u64,
            meta.ctime_nsec() as u64,
        ]
    };
    #[cfg(not(unix))]
    let fields = {
        let nanos = |time: std::io::Result<std::time::SystemTime>| {
            time.ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos() as u64)
        };
        [meta.len(), nanos(meta.modified()), nanos(meta.created())]
    };
    fields.into_iter().flat_map(u64::to_le_bytes).collect()
}

pub(crate) struct Version {
    pub id: i64,
    pub path: String,
    pub size: i64,
    pub mtime: i64,
    pub cloud: bool,
    pub stamp: Vec<u8>,
}

impl Version {
    /// First six columns of a job. Only stamped rows can produce new data.
    pub fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            path: row.get(1)?,
            size: row.get(2)?,
            mtime: row.get(3)?,
            cloud: row.get(4)?,
            stamp: row.get(5)?,
        })
    }

    /// None means we cannot check (notably a detached drive or a link to
    /// one). Leave the last complete snapshot intact in that case.
    pub fn on_disk(&self) -> Option<bool> {
        let path = Path::new(&self.path);
        if volume_offline(path) {
            return None;
        }
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(e)
                if e.kind() == std::io::ErrorKind::NotFound
                    && path.parent().is_some_and(Path::is_dir)
                    && !volume_offline(path) =>
            {
                return Some(false);
            }
            Err(_) => return None,
        };
        Some(meta.is_file() && is_cloud(path, &meta) == self.cloud && stamp(&meta) == self.stamp)
    }

    /// Call inside the same IMMEDIATE transaction as the write. An old job
    /// may neither publish to a newer row nor mark that row for another scan.
    pub fn validate(&self, tx: &Transaction<'_>) -> rusqlite::Result<bool> {
        let mut same = tx.prepare_cached(
            "SELECT 1 FROM files WHERE id = ?1 AND path = ?2 AND size = ?3
             AND mtime = ?4 AND cloud = ?5 AND stamp = ?6",
        )?;
        if !same.exists(params![
            self.id, self.path, self.size, self.mtime, self.cloud, self.stamp
        ])? {
            return Ok(false);
        }
        match self.on_disk() {
            Some(true) => Ok(true),
            Some(false) => {
                // NULL waits for a fresh observation by a scan or the
                // watcher. files_version removes all derivatives atomically.
                tx.execute("UPDATE files SET stamp = NULL WHERE id = ?1", [self.id])?;
                Ok(false)
            }
            None => Ok(false),
        }
    }
}
