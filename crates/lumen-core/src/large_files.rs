//! Index-wide, metadata-only cleanup. A review owns the original disk stamps.
//! Neither the final confirmation nor the selection accepts paths from the UI.
use crate::{config::volume_offline, index::is_cloud, version::stamp, Index, Kind};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

#[derive(Clone, Serialize)]
pub struct LargeFile {
    pub key: usize,
    pub path: String,
    pub size: u64,
    #[serde(skip)]
    pub id: i64,
    #[serde(skip)]
    stamp: Vec<u8>,
}

impl LargeFile {
    /// Recheck the reviewed version even when a watcher has already indexed
    /// a replacement with the same row ID and length.
    pub fn unchanged(&self) -> bool {
        let path = Path::new(&self.path);
        if !path.is_absolute()
            || path
                .components()
                .any(|part| part.as_os_str() == ".Trash" || part.as_os_str() == ".Trashes")
            || volume_offline(path)
        {
            return false;
        }
        let Ok(meta) = path.symlink_metadata() else {
            return false;
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // Another name still owns the bytes, even after emptying Trash.
            if meta.nlink() != 1 {
                return false;
            }
        }
        meta.is_file()
            && meta.len() == self.size
            && !is_cloud(path, &meta)
            && stamp(&meta) == self.stamp
    }
}

#[derive(Serialize)]
pub struct LargeGroup {
    pub kind: Kind,
    pub bytes: u64,
    pub files: Vec<LargeFile>,
}

#[derive(Serialize)]
pub struct LargeScan {
    pub revision: u64,
    pub groups: Vec<LargeGroup>,
}

#[derive(Debug, Serialize)]
pub struct Estimate {
    pub ticket: u64,
    pub count: usize,
    pub bytes: u64,
}

#[derive(Default)]
pub struct LargeReview {
    serial: u64,
    scan: Option<LargeScan>,
    pending: Option<(u64, Vec<LargeFile>)>,
}

fn candidates(conn: &Connection, minimum_mib: u32) -> rusqlite::Result<Vec<(Kind, LargeFile)>> {
    let mut query = conn.prepare(
        "SELECT id, path, size, stamp, kind FROM files
         WHERE size >= ?1 AND cloud = 0 AND stamp IS NOT NULL
         ORDER BY size DESC, path",
    )?;
    let mut rows = query.query([i64::from(minimum_mib) * 1024 * 1024])?;
    let mut hits = Vec::new();
    while let Some(row) = rows.next()? {
        let Some(kind) = Kind::from_i64(row.get(4)?) else {
            continue;
        };
        hits.push((
            kind,
            LargeFile {
                key: hits.len(),
                id: row.get(0)?,
                path: row.get(1)?,
                size: row.get(2)?,
                stamp: row.get(3)?,
            },
        ));
    }
    Ok(hits)
}

impl LargeReview {
    pub fn scan(&mut self, index: &Index, minimum_mib: u32) -> Result<&LargeScan, &'static str> {
        self.scan = None;
        self.pending = None;
        if minimum_mib == 0 {
            return Err("invalidThreshold");
        }
        // Drop the SQLite guard before checking disk metadata on each volume.
        let hits = candidates(&index.conn(), minimum_mib).map_err(|_| "scanFailed")?;
        Ok(self.replace(hits))
    }

    fn replace(&mut self, hits: Vec<(Kind, LargeFile)>) -> &LargeScan {
        let mut groups = HashMap::new();
        for (kind, file) in hits {
            if !file.unchanged() {
                continue;
            }
            let group = groups.entry(kind).or_insert_with(|| LargeGroup {
                kind,
                bytes: 0,
                files: Vec::new(),
            });
            group.bytes = group.bytes.saturating_add(file.size);
            group.files.push(file);
        }
        let mut groups: Vec<_> = groups.into_values().collect();
        groups.sort_by_key(|g| (std::cmp::Reverse(g.bytes), g.kind.as_i64()));
        self.serial += 1;
        self.pending = None;
        self.scan.insert(LargeScan {
            revision: self.serial,
            groups,
        })
    }

    pub fn preview(&mut self, revision: u64, keys: &[usize]) -> Result<Estimate, &'static str> {
        self.pending = None;
        let scan = self
            .scan
            .as_ref()
            .filter(|s| s.revision == revision)
            .ok_or("staleCleanup")?;
        let mut wanted: HashSet<_> = keys.iter().copied().collect();
        if wanted.is_empty() || wanted.len() != keys.len() {
            return Err("invalidSelection");
        }
        let mut selected = Vec::new();
        let mut bytes = 0u64;
        for file in scan.groups.iter().flat_map(|g| &g.files) {
            if wanted.remove(&file.key) {
                bytes = bytes.checked_add(file.size).ok_or("invalidSelection")?;
                selected.push(file.clone());
            }
        }
        if !wanted.is_empty() {
            return Err("invalidSelection");
        }
        self.serial += 1;
        self.pending = Some((self.serial, selected));
        Ok(Estimate {
            ticket: self.serial,
            count: keys.len(),
            bytes,
        })
    }

    pub fn take(&mut self, ticket: u64) -> Result<Vec<LargeFile>, &'static str> {
        if !self.pending.as_ref().is_some_and(|(id, _)| *id == ticket) {
            return Err("staleCleanup");
        }
        self.scan = None;
        Ok(self.pending.take().unwrap().1)
    }
}

#[cfg(test)]
mod tests;
