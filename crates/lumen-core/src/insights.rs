//! The "where did all my stuff go" views: totals by kind, how scattered each
//! kind is, recent activity, space hogs, forgotten files and duplicates.

use crate::index::{now, FileRecord, Index, BULK_READ_CACHE_KIB, SUMMARY_CACHE_KIB};
use crate::kind::Kind;
use crate::version::Version;
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior::Immediate};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Serialize)]
pub struct KindStat {
    pub kind: Kind,
    pub files: i64,
    pub bytes: i64,
    /// Number of distinct folders holding this kind: "your PDFs live in 214 folders".
    pub folders: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FolderStat {
    pub path: String,
    pub files: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub kinds: Vec<KindStat>,
    pub top_folders: Vec<FolderStat>,
    pub added_7d: i64,
    pub changed_7d: i64,
    /// Created or modified in the rolling week, counting each file once.
    pub active_7d: i64,
    pub forgotten_files: i64,
    pub forgotten_bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DuplicateGroup {
    pub size: i64,
    pub files: Vec<FileRecord>,
    /// Bytes freed by keeping one copy.
    pub wasted: i64,
    /// The whole-content key used to form this group. Keep it in Rust,
    /// independent of both the UI and subsequent writes to the hash cache.
    #[serde(skip)]
    pub(crate) digest: String,
}

type HashCandidate = (Version, Option<String>);

/// Untouched for this long counts as forgotten.
pub const FORGOTTEN_AFTER_SECS: i64 = 2 * 365 * 86_400;
const FORGOTTEN_MIN_SIZE: i64 = 50 * 1024 * 1024;

// The parent index keeps each folder contiguous in binary path order.
// Count each kind once per folder without a DISTINCT set of every path.
fn folder_stats(conn: &Connection) -> Result<(Vec<KindStat>, Vec<FolderStat>)> {
    let mut kinds = Kind::ALL.map(|kind| KindStat {
        kind,
        files: 0,
        bytes: 0,
        folders: 0,
    });
    let mut seen = [false; Kind::ALL.len()];
    let mut top: Vec<FolderStat> = Vec::with_capacity(8);
    let mut retain = |folder: FolderStat| {
        // Earlier paths win ties, matching ORDER BY count(*) DESC, parent.
        let pos = top.partition_point(|f| f.files >= folder.files);
        if pos < 8 {
            if top.len() == 8 {
                top.pop();
            }
            top.insert(pos, folder);
        }
    };

    let mut stmt = conn.prepare_cached("SELECT parent, kind, size FROM files ORDER BY parent")?;
    let mut rows = stmt.query([])?;
    let mut current: Option<FolderStat> = None;
    while let Some(row) = rows.next()? {
        let path = row.get_ref(0)?.as_str()?;
        if current.as_ref().map(|f| f.path.as_str()) != Some(path) {
            if let Some(folder) = current.take() {
                retain(folder);
            }
            current = Some(FolderStat {
                path: path.to_owned(),
                files: 0,
                bytes: 0,
            });
            seen.fill(false);
        }
        let folder = current.as_mut().unwrap();
        let kind = Kind::from_i64(row.get(1)?).context("unknown indexed file kind")? as usize;
        let size: i64 = row.get(2)?;
        folder.files += 1;
        folder.bytes = folder
            .bytes
            .checked_add(size)
            .context("folder size overflow")?;
        let stat = &mut kinds[kind];
        stat.files += 1;
        stat.bytes = stat.bytes.checked_add(size).context("kind size overflow")?;
        if !seen[kind] {
            stat.folders += 1;
            seen[kind] = true;
        }
    }
    if let Some(folder) = current {
        retain(folder);
    }
    let mut kinds: Vec<_> = kinds.into_iter().filter(|k| k.files > 0).collect();
    kinds.sort_by_key(|k| (std::cmp::Reverse(k.bytes), k.kind.as_i64()));
    Ok((kinds, top))
}

impl Index {
    pub fn overview(&self) -> Result<Overview> {
        self.overview_at(now())
    }

    fn overview_at(&self, at: i64) -> Result<Overview> {
        self.memo_until("overview", at, |conn| {
            // The parent index can revisit many table pages when folders
            // are interleaved. Restore the smaller target even on read errors.
            conn.pragma_update(None, "cache_size", -BULK_READ_CACHE_KIB)?;
            let folders = folder_stats(conn);
            conn.pragma_update(None, "cache_size", -SUMMARY_CACHE_KIB)?;
            // Lowering the target alone can leave the old pages resident.
            conn.execute_batch("PRAGMA shrink_memory")?;
            let (kinds, top_folders) = folders?;

            // Future dates enter the week at their timestamp. A file exactly
            // seven days old leaves it one second later. The same strict
            // boundary applies to the two-year cutoff in forgotten().
            let week = 7 * 86_400;
            let (added_7d, changed_7d, active_7d, forgotten_files, forgotten_bytes, until) = conn.query_row(
                "SELECT count(*) FILTER (WHERE ctime BETWEEN ?1 AND ?2),
                        count(*) FILTER (WHERE mtime BETWEEN ?1 AND ?2),
                        count(*) FILTER (WHERE ctime BETWEEN ?1 AND ?2 OR mtime BETWEEN ?1 AND ?2),
                        count(*) FILTER (WHERE mtime < ?3 AND size >= ?4 AND cloud = 0),
                        coalesce(sum(size) FILTER (WHERE mtime < ?3 AND size >= ?4 AND cloud = 0), 0),
                        min(CASE WHEN ctime > ?2 THEN ctime ELSE ctime + ?5 END) FILTER (WHERE ctime >= ?1),
                        min(CASE WHEN mtime > ?2 THEN mtime ELSE mtime + ?5 END) FILTER (WHERE mtime >= ?1),
                        min(mtime) FILTER (WHERE mtime >= ?3 AND size >= ?4 AND cloud = 0)
                 FROM files",
                params![at - week, at, at - FORGOTTEN_AFTER_SECS, FORGOTTEN_MIN_SIZE, week + 1],
                |r| {
                    let created: Option<i64> = r.get(5)?;
                    let modified: Option<i64> = r.get(6)?;
                    let forgotten = r.get::<_, Option<i64>>(7)?.map(|t| t.saturating_add(FORGOTTEN_AFTER_SECS + 1));
                    let until = [created, modified, forgotten].into_iter().flatten().min().unwrap_or(i64::MAX);
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, until))
                },
            )?;
            let overview = Overview { kinds, top_folders, added_7d, changed_7d, active_7d, forgotten_files, forgotten_bytes };
            Ok((overview, until))
        })
    }

    fn records(&self, sql_tail: &str, args: impl rusqlite::Params) -> Result<Vec<FileRecord>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached(&format!("SELECT {} FROM files f {sql_tail}", FileRecord::COLS))?;
        let v = stmt.query_map(args, FileRecord::from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(v)
    }

    pub fn recent(&self, limit: usize) -> Result<Vec<FileRecord>> {
        self.records("ORDER BY f.mtime DESC LIMIT ?1", [limit as i64])
    }

    /// The biggest files on this Mac. Files only in the cloud (dataless
    /// Dropbox/OneDrive/Google Drive files keep their full size) take no
    /// space here, and trashing one would delete it from the service, so
    /// they are left out (v0.9), as in `forgotten` and the overview's count.
    pub fn largest(&self, limit: usize) -> Result<Vec<FileRecord>> {
        self.records("WHERE f.cloud = 0 ORDER BY f.size DESC LIMIT ?1", [limit as i64])
    }

    /// Big files nobody has touched in two years, on this Mac (not only in
    /// the cloud; see `largest`).
    pub fn forgotten(&self, limit: usize) -> Result<Vec<FileRecord>> {
        self.records(
            "WHERE f.mtime < ?1 AND f.size >= ?2 AND f.cloud = 0 ORDER BY f.size DESC LIMIT ?3",
            params![now() - FORGOTTEN_AFTER_SECS, FORGOTTEN_MIN_SIZE, limit as i64],
        )
    }

    /// Same-content files. Candidates share a size; content is compared by a
    /// sampled BLAKE3 fingerprint followed by a full hash for large matches.
    /// Cached results are for discovery only. Recheck before moving a copy.
    pub fn duplicates(&self, min_size: i64, max_groups: usize) -> Result<Vec<DuplicateGroup>> {
        self.duplicates_cancellable(min_size, max_groups, &AtomicBool::new(false))
    }

    /// `duplicates`, stopping as soon as `cancel` is set (v0.9): the first
    /// look at many huge files of one size hashes every byte of them, which
    /// could not be stopped before. Hashes already finished stay cached, so
    /// the next look resumes. When cancelled, the groups found so far are
    /// returned (complete groups only); the caller knows it asked to stop.
    pub fn duplicates_cancellable(&self, min_size: i64, max_groups: usize, cancel: &AtomicBool) -> Result<Vec<DuplicateGroup>> {
        let conn = self.writer()?;
        let sizes: Vec<i64> = {
            let mut stmt = conn.prepare(
                "SELECT size FROM files WHERE size >= ?1 AND cloud = 0 AND stamp IS NOT NULL GROUP BY size HAVING count(*) > 1
                 ORDER BY size DESC LIMIT ?2",
            )?;
            // max_groups comes from callers: usize::MAX * 4 must not overflow.
            let cap = i64::try_from(max_groups.saturating_mul(4)).unwrap_or(i64::MAX);
            let v = stmt.query_map(params![min_size.max(1), cap], |r| r.get(0))?.flatten().collect();
            v
        };
        Self::duplicate_groups(conn, sizes, max_groups, cancel, |conn, size| {
            let mut stmt = conn.prepare_cached(
                "SELECT id, path, size, mtime, cloud, stamp, hash FROM files
                 WHERE size = ?1 AND cloud = 0 AND stamp IS NOT NULL",
            )?;
            let rows = stmt.query_map([size], |r| Ok((Version::from_row(r)?, r.get(6)?)))?;
            rows.collect()
        })
    }

    /// Search results are a separate scope from the large-file cleanup view.
    /// Only the index supplies paths to open, versions and cached fingerprints.
    /// Never hash a same-size neighbour from outside the requested results.
    pub fn duplicates_for_paths(&self, paths: &[String], cancel: &AtomicBool) -> Result<Vec<DuplicateGroup>> {
        let conn = self.writer()?;
        let mut buckets: BTreeMap<i64, Vec<HashCandidate>> = BTreeMap::new();
        {
            let mut seen = HashSet::new();
            let mut stmt = conn.prepare_cached(
                "SELECT id, path, size, mtime, cloud, stamp, hash FROM files
                 WHERE path = ?1 AND size > 0 AND cloud = 0 AND stamp IS NOT NULL",
            )?;
            for path in paths {
                if cancel.load(Ordering::Relaxed) {
                    return Ok(Vec::new());
                }
                if !seen.insert(path) {
                    continue;
                }
                let candidate = stmt
                    .query_row([path.as_str()], |r| Ok((Version::from_row(r)?, r.get(6)?)))
                    .optional()?;
                if let Some((version, hash)) = candidate {
                    buckets.entry(version.size).or_default().push((version, hash));
                }
            }
        }
        buckets.retain(|_, members| members.len() > 1);
        let sizes = buckets.keys().rev().copied().collect();
        Self::duplicate_groups(conn, sizes, usize::MAX, cancel, |_, size| Ok(buckets.remove(&size).unwrap()))
    }

    fn duplicate_groups(
        mut conn: Connection,
        sizes: Vec<i64>,
        max_groups: usize,
        cancel: &AtomicBool,
        mut candidates: impl FnMut(&Connection, i64) -> rusqlite::Result<Vec<HashCandidate>>,
    ) -> Result<Vec<DuplicateGroup>> {
        let mut groups = Vec::new();
        for size in sizes {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let cands = candidates(&conn, size)?;
            // The cached value is the sampled fingerprint, followed by
            // ":<full hash>" once the file has matched another one's samples.
            let mut by_sample: std::collections::HashMap<String, Vec<HashCandidate>> = Default::default();
            for (version, hash) in cands {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                // Cached samples and complete hashes need the same check as
                // a fresh read. Do not group an offline or evicted member.
                if version.on_disk() != Some(true) {
                    recheck_hash_source(&mut conn, &version)?;
                    continue;
                }
                let (sample, full) = match hash.as_deref().map(|h| h.split_once(':').unwrap_or((h, ""))) {
                    Some((s, f)) => (s.to_string(), (!f.is_empty()).then(|| f.to_string())),
                    None => match read_hash(&version, None) {
                        Ok(h) => {
                            if !cache_hash(&mut conn, &version, &h)? {
                                continue;
                            }
                            (h, None)
                        }
                        Err(_) => {
                            recheck_hash_source(&mut conn, &version)?;
                            continue;
                        }
                    },
                };
                by_sample.entry(sample).or_default().push((version, full));
            }
            // Samples only cover head, middle and tail: files that agree on
            // them are compared in full before they count as copies (two disk
            // images or recordings the same size often agree there).
            let mut by_hash: std::collections::HashMap<String, Vec<Version>> = Default::default();
            for (sample, members) in by_sample.into_iter().filter(|(_, v)| v.len() > 1) {
                for (version, full) in members {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let h = if size as u64 <= SAMPLE * 3 {
                        sample.clone() // the sample was the whole file
                    } else if let Some(f) = full {
                        f
                    } else {
                        match read_hash(&version, Some(cancel)) {
                            Ok(f) => {
                                if !cache_hash(&mut conn, &version, &format!("{sample}:{f}"))? {
                                    continue;
                                }
                                f
                            }
                            Err(_) => {
                                recheck_hash_source(&mut conn, &version)?;
                                continue;
                            }
                        }
                    };
                    by_hash.entry(h).or_default().push(version);
                }
            }
            // Stopped part way through this size: its groups may be missing
            // members, so none of them is reported.
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            for (digest, versions) in by_hash.into_iter().filter(|(_, v)| v.len() > 1) {
                let mut files = Vec::new();
                let tx = conn.transaction_with_behavior(Immediate)?;
                {
                    let mut get = tx.prepare_cached(&format!("SELECT {} FROM files f WHERE f.id = ?1", FileRecord::COLS))?;
                    for version in versions {
                        if version.validate(&tx)? {
                            files.push(get.query_row([version.id], FileRecord::from_row)?);
                        }
                    }
                }
                tx.commit()?;
                // A copy can leave the index while this runs (the watcher):
                // one file left is not a duplicate, and none would be -size wasted.
                if files.len() < 2 {
                    continue;
                }
                // Keep the default UI choice predictable. The view selects the
                // first member until the user chooses another one, so an
                // unordered query would silently change which path a batch
                // cleanup keeps after a rescan.
                files.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.id.cmp(&b.id)));
                let wasted = size * (files.len() as i64 - 1);
                groups.push(DuplicateGroup { size, files, wasted, digest });
            }
            if groups.len() >= max_groups {
                break;
            }
        }
        groups.sort_by(|a, b| {
            b.wasted
                .cmp(&a.wasted)
                .then_with(|| a.digest.cmp(&b.digest))
                .then_with(|| a.files[0].path.cmp(&b.files[0].path))
        });
        groups.truncate(max_groups);
        Ok(groups)
    }
}

// The path may temporarily refer to a different file between the two
// path checks. Verify the handle actually supplying the bytes, too.
fn read_hash(version: &Version, full: Option<&AtomicBool>) -> std::io::Result<String> {
    if version.on_disk() != Some(true) {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut file = std::fs::File::open(&version.path)?;
    hash_opened(version, &mut file, full)
}

fn hash_opened(version: &Version, file: &mut std::fs::File, full: Option<&AtomicBool>) -> std::io::Result<String> {
    let verify = |f: &std::fs::File| -> std::io::Result<()> {
        let meta = f.metadata()?;
        if !meta.is_file() || crate::version::stamp(&meta) != version.stamp {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        Ok(())
    };
    verify(file)?;
    let digest = match full {
        Some(cancel) => full_digest(file, cancel)?,
        None => fingerprint(file, version.size as u64)?,
    };
    verify(file)?;
    Ok(digest)
}

fn recheck_hash_source(conn: &mut Connection, version: &Version) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(Immediate)?;
    version.validate(&tx)?;
    tx.commit()
}

fn cache_hash(conn: &mut Connection, version: &Version, hash: &str) -> rusqlite::Result<bool> {
    let tx = conn.transaction_with_behavior(Immediate)?;
    let valid = version.validate(&tx)?;
    if valid {
        tx.execute("UPDATE files SET hash = ?1 WHERE id = ?2", params![hash, version.id])?;
    }
    tx.commit()?;
    Ok(valid)
}

#[test]
fn search_duplicates_only_hash_matching_indexed_paths() {
    use crate::index::NewFile;
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    // Two groups of equal size and a same-size non-match. Even the large
    // fixtures agree on the sampled regions and differ only in a gap.
    let mut paths = Vec::new();
    for (name, byte) in [("a", 1), ("b", 2), ("c", 1), ("d", 2), ("e", 3), ("outside", 1), ("unindexed", 1)] {
        let p = dir.path().join(name);
        let mut bytes = vec![0u8; SAMPLE as usize * 6];
        bytes[SAMPLE as usize + 17] = byte;
        std::fs::write(&p, bytes).unwrap();
        if name != "unindexed" {
            let f = NewFile::from_path(&p, Kind::Document, &p.metadata().unwrap()).unwrap();
            index.insert_files(&[f]).unwrap();
        }
        if name != "outside" {
            paths.push(p.to_str().unwrap().to_owned());
        }
    }
    paths.push(paths[0].clone());
    let stop = AtomicBool::new(true);
    assert!(index.duplicates_for_paths(&paths, &stop).unwrap().is_empty());
    stop.store(false, Ordering::Relaxed);
    assert!(index.duplicates_for_paths(&paths[..2], &stop).unwrap().is_empty());
    for _ in 0..2 {
        let groups = index.duplicates_for_paths(&paths, &stop).unwrap();
        let mut names: Vec<Vec<&str>> = groups
            .iter()
            .map(|g| g.files.iter().map(|f| f.name.as_str()).collect())
            .collect();
        names.sort();
        assert_eq!(names, vec![vec!["a", "c"], vec!["b", "d"]]);
    }
    let conn = index.writer().unwrap();
    let untouched = "SELECT 1 FROM files WHERE name = 'outside' AND hash IS NULL";
    assert!(conn.prepare(untouched).unwrap().exists([]).unwrap());
    // Smaller than the cleanup view's 1 MiB threshold. Duplicate paths
    // alone never qualify, and a stale member cannot survive a second scan.
    let mut tiny = Vec::new();
    for name in ["one", "two"] {
        let p = dir.path().join(name);
        std::fs::write(&p, b"abc").unwrap();
        let f = NewFile::from_path(&p, Kind::Document, &p.metadata().unwrap()).unwrap();
        index.insert_files(&[f]).unwrap();
        tiny.push(p.to_str().unwrap().to_owned());
    }
    assert!(index.duplicates_for_paths(&[tiny[0].clone(), tiny[0].clone()], &stop).unwrap().is_empty());
    assert_eq!(index.duplicates_for_paths(&tiny, &stop).unwrap()[0].size, 3);
    std::fs::write(&tiny[1], b"abcd").unwrap();
    assert!(index.duplicates_for_paths(&tiny, &stop).unwrap().is_empty());
}

#[test]
fn late_hash_neither_overwrites_nor_invalidates_the_next_version() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let p = dir.path().join("a.txt");
    let insert = || {
        let f = crate::index::NewFile::from_path(&p, Kind::Document, &p.metadata().unwrap()).unwrap();
        index.insert_files(&[f]).unwrap();
    };
    std::fs::write(&p, b"first").unwrap();
    insert();
    let mut conn = index.writer().unwrap();
    let current = |conn: &Connection| {
        conn.query_row("SELECT id, path, size, mtime, cloud, stamp FROM files", [], Version::from_row).unwrap()
    };
    let old = current(&conn);
    // The path still matches but an intervening open returned another inode.
    let other = dir.path().join("other.txt");
    std::fs::write(&other, b"other").unwrap();
    let mut wrong = std::fs::File::open(other).unwrap();
    assert!(hash_opened(&old, &mut wrong, None).is_err());
    assert!(hash_opened(&old, &mut wrong, Some(&AtomicBool::new(false))).is_err());
    std::fs::write(&p, b"replacement").unwrap();
    insert();
    let new = current(&conn);
    assert!(cache_hash(&mut conn, &new, "new:full").unwrap());
    assert!(!cache_hash(&mut conn, &old, "old:full").unwrap());
    let saved: String = conn.query_row("SELECT hash FROM files WHERE stamp IS NOT NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(saved, "new:full");
    std::fs::write(&p, b"edited during hash").unwrap();
    assert!(!cache_hash(&mut conn, &new, "late").unwrap());
    assert!(conn.prepare("SELECT 1 FROM files WHERE stamp IS NULL AND hash IS NULL").unwrap().exists([]).unwrap());
}

const SAMPLE: u64 = 256 * 1024;

/// Every byte of the file, a few MB at a time, giving up (with an
/// `Interrupted` error, never a hash) once `cancel` is set.
#[cfg(test)]
pub(crate) fn full_hash(path: &str, cancel: &AtomicBool) -> std::io::Result<String> {
    full_digest(&mut std::fs::File::open(path)?, cancel)
}

fn full_digest(file: &mut std::fs::File, cancel: &AtomicBool) -> std::io::Result<String> {
    hash_contents(file, None, cancel, &mut vec![0; 4 * 1024 * 1024])
}

/// Allocate on the first read, after the review and metadata checks pass.
#[derive(Default)]
pub(crate) struct DuplicateBuffer(Vec<u8>);

impl DuplicateBuffer {
    /// Reproduce the detection key on a freshly opened file. Only small
    /// files use a size prefix. Both cases read every byte through EOF.
    pub(crate) fn duplicate_digest(
        &mut self,
        file: &mut std::fs::File,
        size: u64,
    ) -> std::io::Result<String> {
        // Reserve once so the 4 KiB alignment survives growth. Only initialize
        // the window needed so far. The size hint never limits total bytes read.
        const ALIGN: usize = 4096;
        if self.0.is_empty() {
            self.0 = Vec::with_capacity(SAMPLE as usize + ALIGN - 1);
        }
        let offset = self.0.as_ptr().align_offset(ALIGN);
        let end = offset + size.clamp(ALIGN as u64, SAMPLE) as usize;
        if self.0.len() < end {
            self.0.resize(end, 0);
        }
        let buf = &mut self.0[offset..end];
        let prefix = (size <= SAMPLE * 3).then_some(size);
        hash_contents(file, prefix, &AtomicBool::new(false), buf)
    }
}

fn hash_contents(
    f: &mut std::fs::File,
    prefix: Option<u64>,
    cancel: &AtomicBool,
    buf: &mut [u8],
) -> std::io::Result<String> {
    let mut h = blake3::Hasher::new();
    if let Some(size) = prefix {
        h.update(&size.to_le_bytes());
    }
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = match f.read(buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        h.update(&buf[..n]);
    }
    Ok(h.finalize().to_hex()[..32].to_string())
}

fn fingerprint(f: &mut std::fs::File, size: u64) -> std::io::Result<String> {
    if size <= SAMPLE * 3 {
        return DuplicateBuffer::default().duplicate_digest(f, size);
    }
    let mut h = blake3::Hasher::new();
    h.update(&size.to_le_bytes());
    let mut buf = vec![0u8; SAMPLE as usize];
    for off in [0, size / 2 - SAMPLE / 2, size - SAMPLE] {
        f.seek(SeekFrom::Start(off))?;
        f.read_exact(&mut buf)?;
        h.update(&buf);
    }
    Ok(h.finalize().to_hex()[..32].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overview_advances_without_index_writes() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let at = 1_780_000_000;
        let week = at - 7 * 86_400;
        let old = at - FORGOTTEN_AFTER_SECS;
        let size = FORGOTTEN_MIN_SIZE;
        let empty = index.overview_at(at).unwrap();
        assert!(empty.kinds.is_empty() && empty.top_folders.is_empty());
        let files = [
            (at, week, false),           // created and modified
            (at, week - 1, false),       // created only
            (week - 1, at, false),       // modified only
            (at + 2, at + 2, false),     // outside the window for now
            (old, old, false),           // exactly two years old
            (old - 1, old - 1, false),
            (old - 1, old - 1, true),    // cloud-only
        ];
        let files: Vec<_> = files.into_iter().enumerate().map(|(i, (ctime, mtime, cloud))| {
            crate::index::NewFile {
                path: dir.path().join(format!("{i}.pdf")).to_string_lossy().into_owned(),
                name: format!("{i}.pdf"), name_py: String::new(), parent: "docs".into(),
                ext: "pdf".into(), kind: Kind::Pdf, size, mtime, ctime, cloud,
            }
        }).collect();
        index.insert_files(&files).unwrap();
        let ov = index.overview_at(at).unwrap();
        assert_eq!((ov.added_7d, ov.changed_7d, ov.active_7d), (2, 2, 3));
        assert_eq!((ov.forgotten_files, ov.forgotten_bytes), (1, size));
        assert_eq!((ov.kinds[0].folders, ov.top_folders[0].bytes), (1, 7 * size));
        let later = index.overview_at(at + 1).unwrap();
        assert_eq!((later.changed_7d, later.active_7d, later.forgotten_files), (1, 3, 2));
        assert_eq!(index.overview_at(at + 2).unwrap().active_7d, 4);
        assert_eq!(index.overview_at(at).unwrap().forgotten_files, 1);
    }

    #[test]
    fn full_hash_stops_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("big.bin");
        let data: Vec<u8> = (0..9 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&p, &data).unwrap();
        let p = p.to_str().unwrap();
        let err = full_hash(p, &AtomicBool::new(true)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Interrupted);
        // Read in pieces, the hash is the whole file's, as before.
        let want = blake3::hash(&data).to_hex()[..32].to_string();
        assert_eq!(full_hash(p, &AtomicBool::new(false)).unwrap(), want);
    }

    #[test]
    fn duplicate_buffer_reuses_storage_and_reads_past_the_size_hint() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("copy");
        let data = vec![7; SAMPLE as usize + 1];
        std::fs::write(&path, &data).unwrap();
        let mut buffer = DuplicateBuffer::default();
        let mut storage = None;
        for size in [1, SAMPLE + 1, 4096] {
            let mut file = std::fs::File::open(&path).unwrap();
            let digest = buffer.duplicate_digest(&mut file, size).unwrap();
            let mut expected = blake3::Hasher::new();
            expected.update(&size.to_le_bytes());
            expected.update(&data);
            assert_eq!(digest, &expected.finalize().to_hex()[..32]);
            if let Some(ptr) = storage {
                assert_eq!(buffer.0.as_ptr(), ptr);
            } else {
                assert!(buffer.0.len() < SAMPLE as usize);
                storage = Some(buffer.0.as_ptr());
            }
        }
    }
}
