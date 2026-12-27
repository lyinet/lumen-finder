//! The "where did all my stuff go" views: totals by kind, how scattered each
//! kind is, recent activity, space hogs, forgotten files and duplicates.

use crate::index::{now, FileRecord, Index};
use crate::kind::Kind;
use crate::version::Version;
use anyhow::Result;
use rusqlite::{params, Connection, TransactionBehavior::Immediate};
use serde::Serialize;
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

/// Untouched for this long counts as forgotten.
pub const FORGOTTEN_AFTER_SECS: i64 = 2 * 365 * 86_400;
const FORGOTTEN_MIN_SIZE: i64 = 50 * 1024 * 1024;

impl Index {
    pub fn overview(&self) -> Result<Overview> {
        self.memo("overview", |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT kind, count(*), coalesce(sum(size),0), count(DISTINCT parent)
                 FROM files GROUP BY kind ORDER BY sum(size) DESC",
            )?;
            let kinds = stmt
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })?
                .flatten()
                .filter_map(|(k, files, bytes, folders)| {
                    Kind::from_i64(k).map(|kind| KindStat { kind, files, bytes, folders })
                })
                .collect();

            let mut stmt = conn.prepare_cached(
                "SELECT parent, count(*), sum(size) FROM files GROUP BY parent ORDER BY count(*) DESC LIMIT 8",
            )?;
            let top_folders = stmt
                .query_map([], |r| Ok(FolderStat { path: r.get(0)?, files: r.get(1)?, bytes: r.get(2)? }))?
                .flatten()
                .collect();

            let week = now() - 7 * 86_400;
            let (added_7d, changed_7d): (i64, i64) = conn.query_row(
                "SELECT coalesce(sum(ctime >= ?1),0), coalesce(sum(mtime >= ?1),0) FROM files",
                [week],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let (forgotten_files, forgotten_bytes): (i64, i64) = conn.query_row(
                "SELECT count(*), coalesce(sum(size),0) FROM files WHERE mtime < ?1 AND size >= ?2 AND cloud = 0",
                params![now() - FORGOTTEN_AFTER_SECS, FORGOTTEN_MIN_SIZE],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok(Overview { kinds, top_folders, added_7d, changed_7d, forgotten_files, forgotten_bytes })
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
        let mut conn = self.writer()?;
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
        let mut groups = Vec::new();
        for size in sizes {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let cands: Vec<(Version, Option<String>)> = {
                let mut stmt = conn.prepare_cached(
                    "SELECT id, path, size, mtime, cloud, stamp, hash FROM files
                     WHERE size = ?1 AND cloud = 0 AND stamp IS NOT NULL",
                )?;
                let rows = stmt.query_map([size], |r| Ok((Version::from_row(r)?, r.get(6)?)))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            // The cached value is the sampled fingerprint, followed by
            // ":<full hash>" once the file has matched another one's samples.
            let mut by_sample: std::collections::HashMap<String, Vec<(Version, Option<String>)>> = Default::default();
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
                let wasted = size * (files.len() as i64 - 1);
                groups.push(DuplicateGroup { size, files, wasted, digest });
            }
            if groups.len() >= max_groups {
                break;
            }
        }
        groups.sort_by_key(|g| std::cmp::Reverse(g.wasted));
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
        Some(cancel) => hash_contents(file, None, cancel)?,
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
    hash_contents(&mut std::fs::File::open(path)?, None, cancel)
}

/// Reproduce the detection key on an already checked, freshly opened file.
/// Small files use the size-prefixed fingerprint, large files the full hash.
pub(crate) fn duplicate_digest(file: &mut std::fs::File, size: u64) -> std::io::Result<String> {
    hash_contents(file, (size <= SAMPLE * 3).then_some(size), &AtomicBool::new(false))
}

fn hash_contents(f: &mut std::fs::File, prefix: Option<u64>, cancel: &AtomicBool) -> std::io::Result<String> {
    let mut h = blake3::Hasher::new();
    if let Some(size) = prefix {
        h.update(&size.to_le_bytes());
    }
    let mut buf = vec![0u8; if prefix.is_some() { SAMPLE as usize } else { 4 * 1024 * 1024 }];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = match f.read(&mut buf) {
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
        return duplicate_digest(f, size);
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
}
