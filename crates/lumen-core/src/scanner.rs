//! Full and incremental scans. Every scan is a new "generation": files seen
//! get stamped with it, files whose disk identity or timestamps moved are marked changed,
//! and rows not seen at the end are files that left the disk.

use crate::config::{Config, PathFilter};
use crate::index::{
    get_meta_i64, now, remove_tree, reserve_generation, set_meta, FileBatch, Index, NewFile,
};
use anyhow::Result;
use crossbeam_channel::bounded;
use rusqlite::TransactionBehavior::Immediate;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const BATCH: usize = 4_000;
const FIRST_BATCH: usize = 256;

#[derive(Debug, Clone, Serialize)]
pub struct ScanProgress {
    pub phase: ScanPhase,
    pub dirs: u64,
    pub files_found: u64,
    /// File rows written by this pass in transactions already committed.
    /// The walk can be many thousands of files ahead of the writer.
    pub files_indexed: u64,
    pub bytes_found: u64,
    pub elapsed_ms: u64,
    /// The folder being walked right now, for the live "sonar" readout.
    pub current: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScanPhase {
    Waiting,
    Walking,
    Finishing,
    Done,
    Cancelled,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ScanReport {
    pub generation: i64,
    pub full: bool,
    pub cancelled: bool,
    pub files: i64,
    pub bytes: i64,
    pub added: i64,
    pub changed: i64,
    pub removed: i64,
    pub dirs: u64,
    pub elapsed_ms: u64,
}

#[derive(Default)]
struct Counters {
    health: crate::index_health::ScanMetrics,
    dirs: AtomicU64,
    files: AtomicU64,
    indexed: AtomicU64,
    bytes: AtomicU64,
    current: Mutex<String>,
    /// Folders the walk could not read (permission denied): their files are
    /// unseen, not gone.
    denied: Mutex<Vec<PathBuf>>,
}

/// Reconcile the entire index with the configured roots, including automatic
/// sources. Removing a root from the configuration removes its online rows.
/// Use `scan_roots` for a one-off refresh of only part of the index.
/// Both calls serialize walks of the same database. Progress callbacks
/// run under the lock and must not synchronously start another walk.
pub fn scan(
    index: &Index,
    cfg: &Config,
    cancel: Arc<AtomicBool>,
    on_progress: impl FnMut(&ScanProgress),
) -> Result<ScanReport> {
    scan_configured(index, || cfg.clone(), cancel, on_progress)
}

/// Resolve the authoritative roots after acquiring the lock. A queued
/// scan must not sweep folders added while another process was walking.
pub fn scan_configured(
    index: &Index,
    load: impl FnOnce() -> Config,
    cancel: Arc<AtomicBool>,
    on_progress: impl FnMut(&ScanProgress),
) -> Result<ScanReport> {
    scan_locked(index, load, false, cancel, on_progress)
}

/// Refresh only the given folders. A partial scan has a unique generation
/// for the watcher, but cannot publish a last successful whole-index scan.
pub fn scan_roots(
    index: &Index,
    cfg: &Config,
    roots: &[PathBuf],
    cancel: Arc<AtomicBool>,
    on_progress: impl FnMut(&ScanProgress),
) -> Result<ScanReport> {
    scan_locked(index, || selected_config(cfg, roots), true, cancel, on_progress)
}

pub(crate) fn selected_config(cfg: &Config, roots: &[PathBuf]) -> Config {
    Config {
        roots: roots.to_vec(),
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..cfg.clone()
    }
}

// A nested root may be inside a skipped folder or behind a link. A
// watcher can still stamp its files with this scan's generation.
pub(crate) fn scope_covers(path: &Path, filter: &PathFilter, roots: &[PathBuf]) -> bool {
    filter.allow_path_chain(path, roots)
        && !path.ancestors()
            .take_while(|dir| !roots.iter().any(|r| dir == r))
            .skip(1)
            .any(Path::is_symlink)
}

// SQLite serializes individual batches. Serialize the walks too so a CLI
// refresh cannot take over a desktop scan's generation between two batches.
// Keep the sidecar (unlinking a locked file would allow two lock owners).
fn scan_lock(index: &Index) -> std::io::Result<std::fs::File> {
    let mut path = index.path().canonicalize()?.into_os_string();
    path.push(".scan.lock");
    std::fs::File::options().read(true).write(true).create(true).truncate(false).open(path)
}

fn scan_locked(
    index: &Index,
    load: impl FnOnce() -> Config,
    partial: bool,
    cancel: Arc<AtomicBool>,
    mut on_progress: impl FnMut(&ScanProgress),
) -> Result<ScanReport> {
    let lock = scan_lock(index)?;
    let mut waiting = false;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) => {
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                if !waiting {
                    on_progress(&snapshot(&Counters::default(), ScanPhase::Waiting, Instant::now()));
                    waiting = true;
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
        }
    }
    // The lock can become available while a cancelled waiter sleeps. Never
    // load its settings or reserve a generation just because try_lock won.
    if cancel.load(Ordering::Acquire) {
        on_progress(&snapshot(&Counters::default(), ScanPhase::Cancelled, Instant::now()));
        return Ok(ScanReport { cancelled: true, ..Default::default() });
    }
    let cfg = load();
    // Re-check after waiting for other processes. An empty recovery scope
    // must never be mistaken for an intentional removal of every root.
    if cfg.scope_needs_review && !partial {
        on_progress(&snapshot(&Counters::default(), ScanPhase::Cancelled, Instant::now()));
        return Ok(ScanReport { cancelled: true, ..Default::default() });
    }
    scan_inner(index, &cfg, partial, cancel, on_progress)
}

fn scan_inner(
    index: &Index,
    cfg: &Config,
    partial: bool,
    cancel: Arc<AtomicBool>,
    mut on_progress: impl FnMut(&ScanProgress),
) -> Result<ScanReport> {
    let started = Instant::now();
    // Snapshot offline roots before enumeration and potentially long migrations.
    // A drive that returns mid-scan may have been omitted from the walk.
    let mut offline: Vec<PathBuf> = cfg.roots.iter().filter(|r| root_offline(r)).cloned().collect();
    let roots = cfg.effective_roots();
    let filter = cfg.filter_for(&roots);
    let mut writer = index.writer()?;
    if partial {
        select_scope(&writer, &roots)?;
    } else {
        precompose_names_once(&mut writer)?;
        fold_names_once(&mut writer, &cancel)?;
        crate::index::backfill_cjk(&mut writer, &cancel)?;
    }
    let tx = writer.transaction_with_behavior(Immediate)?;
    let full = !partial && get_meta_i64(&tx, "generation")?.is_none();
    let gen = reserve_generation(&tx)?;
    tx.commit()?;

    let counters = Arc::new(Counters::default());
    if !partial {
        // effective_roots omits missing and inaccessible configured roots.
        // Nested roots folded into an ancestor are still valid directories.
        let unavailable = cfg.roots.iter().filter(|path| !path.is_dir()).count();
        counters.health.roots.store(unavailable as u64, Ordering::Relaxed);
    }
    on_progress(&snapshot(&counters, ScanPhase::Walking, started));
    let (tx, rx) = bounded::<NewFile>(BATCH * 4);

    // Walkers: one parallel walk across all roots.
    let walk = {
        let counters = counters.clone();
        let cancel = cancel.clone();
        let filter = filter.clone();
        let roots = roots.clone();
        std::thread::spawn(move || walk_parallel(&roots, &filter, &counters, &cancel, tx))
    };

    // Writer: this thread, batching inserts, reporting progress as it goes.
    let mut last_tick = Instant::now();
    let mut last_commit = last_tick;
    let mut batch = Vec::with_capacity(BATCH);
    loop {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let end = match rx.recv_timeout(Duration::from_millis(80)) {
            Ok(f) => {
                batch.push(f);
                false
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => false,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => true,
        };
        // A short first transaction makes a new index useful quickly. Also
        // bound the wait on slow volumes, even if no further rows arrive.
        let first = counters.indexed.load(Ordering::Relaxed) == 0;
        let (limit, delay) = if first { (FIRST_BATCH, 300) } else { (BATCH, 1_000) };
        let flush = !batch.is_empty()
            && (end || batch.len() >= limit || last_commit.elapsed() >= Duration::from_millis(delay));
        if flush {
            let (written, _) =
                write_rows(&mut writer, &mut batch, &filter, WriteSource::Scan(gen))?;
            counters
                .indexed
                .fetch_add(written as u64, Ordering::Relaxed);
            batch.clear();
            last_commit = Instant::now();
        }
        if (first && flush) || last_tick.elapsed() >= Duration::from_millis(100) {
            last_tick = Instant::now();
            on_progress(&snapshot(&counters, ScanPhase::Walking, started));
        }
        if end {
            break;
        }
    }
    drop(rx); // release walkers blocked on a full queue after cancellation
    // An interrupted walk must never authorize a sweep.
    let walk_failed = walk.join().is_err();

    on_progress(&snapshot(&counters, ScanPhase::Finishing, started));
    let mut cancelled = walk_failed || cancel.load(Ordering::Relaxed);

    let mut removed = 0i64;
    if !cancelled {
        // Files not stamped this generation are gone, except under roots that
        // are configured but not reachable right now (an unplugged drive, a
        // link to one): those are kept and shown as offline. A root that was
        // deleted is not offline: before, its files stayed in search forever.
        offline.extend(cfg.roots.iter().filter(|r| root_offline(r)).cloned());
        // Folders the walk was not allowed into keep what they had.
        offline.extend(counters.denied.lock().map(|d| d.clone()).unwrap_or_default());
        let tx = writer.transaction_with_behavior(Immediate)?;
        if get_meta_i64(&tx, "scan_generation")? != Some(gen) || cancel.load(Ordering::Relaxed) {
            cancelled = true;
        } else {
            removed = sweep_stale(&tx, gen, partial, &offline, &roots, &filter, cfg.include_external)?;
            if !partial {
                set_meta(&tx, "generation", gen)?;
                let completed_at = now();
                set_meta(&tx, "last_scan_at", completed_at)?;
                counters.health.publish(&tx, gen, completed_at)?;
                set_meta(&tx, "last_scan_ms", started.elapsed().as_millis())?;
            }
            tx.commit()?;
            writer.execute_batch("PRAGMA optimize;")?;
        }
    }

    let scope = if partial {
        "WHERE id IN temp.lumen_scope AND seen_gen = ?1"
    } else {
        ""
    };
    let (files, bytes, added, changed): (i64, i64, i64, i64) = writer.query_row(
        &format!("SELECT count(*), coalesce(sum(size),0),
                coalesce(sum(first_gen = ?1), 0),
                coalesce(sum(changed_gen = ?1 AND first_gen < ?1), 0)
         FROM files {scope}"),
        [gen],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;

    let phase = if cancelled { ScanPhase::Cancelled } else { ScanPhase::Done };
    on_progress(&snapshot(&counters, phase, started));
    Ok(ScanReport {
        generation: gen,
        full,
        cancelled,
        files,
        bytes,
        added,
        changed,
        removed,
        dirs: counters.dirs.load(Ordering::Relaxed),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

// Only called after the generation and cancellation checks, inside the
// finishing transaction. An explicitly excluded stale row can be removed
// without inferring that an unreadable or offline file has disappeared.
fn sweep_stale(
    tx: &rusqlite::Transaction<'_>,
    gen: i64,
    partial: bool,
    offline: &[PathBuf],
    roots: &[PathBuf],
    filter: &PathFilter,
    include_external: bool,
) -> Result<i64> {
    let mut removed = 0;
    let has_volume_rows = !partial && tx.prepare(
        "SELECT 1 FROM files WHERE seen_gen < ?1 AND path LIKE '/Volumes/%' LIMIT 1"
    )?.exists([gen])?;
    if !partial && offline.is_empty() && !has_volume_rows {
        removed = tx.execute("DELETE FROM files WHERE seen_gen < ?1", [gen])? as i64;
    } else {
        let mut stmt = tx.prepare(if partial {
            "SELECT path FROM files WHERE seen_gen < ?1 AND id IN temp.lumen_scope"
        } else {
            "SELECT path FROM files WHERE seen_gen < ?1"
        })?;
        let stale = stmt.query_map([gen], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        drop(stmt);
        let mut del = tx.prepare_cached("DELETE FROM files WHERE path = ?1")?;
        for p in stale {
            let path = Path::new(&p);
            // A confirmed rule also covers previously indexed offline
            // paths and nested roots. Partial scans only select rows
            // in their own scope. This never removes a file on disk.
            if filter.explicitly_excluded(path, false) {
                removed += del.execute([p])? as i64;
                continue;
            }
            // Preserve separate roots behind excluded folders or
            // nested links, which this walk never entered.
            if partial && !scope_covers(path, filter, roots) {
                continue;
            }
            if offline.iter().any(|o| path.starts_with(o)) || crate::config::volume_offline(path) {
                continue;
            }
            if include_external && crate::config::volume_root(path).is_some()
                && !roots.iter().any(|r| path.starts_with(r))
            {
                continue; // reconnected since we enumerated drives
            }
            removed += del.execute([p])? as i64;
        }
    }
    Ok(removed)
}

/// Use the binary path index, including the separator. LIKE would fold case
/// and treat '%' and '_' in folder names as wildcards. The view resolves
/// ids in the caller's transaction so a concurrent id reuse is harmless.
pub(crate) fn select_scope(conn: &rusqlite::Connection, roots: &[PathBuf]) -> Result<()> {
    conn.execute_batch(
        "CREATE TEMP TABLE lumen_roots (root TEXT PRIMARY KEY, lower_path TEXT, upper_path TEXT);
         CREATE TEMP VIEW lumen_scope AS
         SELECT f.id FROM lumen_roots r CROSS JOIN files f
         WHERE f.path = r.root OR (f.path >= r.lower_path AND f.path < r.upper_path);",
    )?;
    let mut add = conn.prepare("INSERT OR IGNORE INTO temp.lumen_roots VALUES (?1, ?2, ?3)")?;
    for root in roots {
        let Some(path) = root.to_str() else { continue };
        let path = path.trim_end_matches('/');
        add.execute(rusqlite::params![path, format!("{path}/"), format!("{path}0")])?;
    }
    Ok(())
}

/// Names and folders are stored precomposed since 0.8.2 (see `crate::nfc`).
/// A rescan does not rewrite the name of a row it already has, so rows from
/// before keep a decomposed name, which a typed query never finds: fix them
/// once, on the scan's own (background) connection.
fn precompose_names_once(conn: &mut rusqlite::Connection) -> Result<()> {
    if get_meta_i64(conn, "nfc_v1")?.is_some() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut read = tx.prepare("SELECT id, name, parent FROM files")?;
        let fix: Vec<(i64, String, String)> = read
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|r| r.ok())
            .filter_map(|(id, name, parent): (i64, String, String)| {
                let (n, p) = (crate::nfc(&name), crate::nfc(&parent));
                (n != name.as_str() || p != parent.as_str()).then(|| (id, n.into_owned(), p.into_owned()))
            })
            .collect();
        let mut put = tx.prepare("UPDATE files SET name = ?2, name_py = ?3, parent = ?4 WHERE id = ?1")?;
        for (id, name, parent) in fix {
            put.execute(rusqlite::params![id, name, crate::name_key(&name), parent])?;
        }
        // An older watcher could add a twin row for a file under the other
        // spelling of its path, and the user may have opened it from either.
        // The scan keeps only the spelling the folder lists, so first give
        // every twin the pair's open history: whichever stays keeps it.
        use rusqlite::OptionalExtension;
        use unicode_normalization::{is_nfc_quick, is_nfd_quick, IsNormalized};
        let mut twins: std::collections::HashMap<String, Vec<i64>> = std::collections::HashMap::new();
        let mut read = tx.prepare("SELECT id, path FROM files")?;
        let rows = read.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for (id, path) in rows.filter_map(|r| r.ok()) {
            let two_forms = !path.is_ascii()
                && !(is_nfc_quick(path.chars()) == IsNormalized::Yes && is_nfd_quick(path.chars()) == IsNormalized::Yes);
            if two_forms {
                twins.entry(crate::nfc(&path).into_owned()).or_default().push(id);
            }
        }
        let mut total = tx.prepare(
            "SELECT sum(count), max(last) FROM opens WHERE id IN (SELECT value FROM json_each(?1)) HAVING count(*) > 0",
        )?;
        let mut put = tx.prepare("INSERT OR REPLACE INTO opens(id, count, last) VALUES (?1, ?2, ?3)")?;
        for ids in twins.values().filter(|v| v.len() > 1) {
            let both: Option<(i64, i64)> =
                total.query_row([serde_json::to_string(ids)?], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            if let Some((count, last)) = both {
                for id in ids {
                    put.execute(rusqlite::params![id, count, last])?;
                }
            }
        }
    }
    set_meta(&tx, "nfc_v1", 1)?;
    tx.commit()?;
    Ok(())
}

/// Names with accents are found without them since 0.9: their folded
/// spelling goes in name_py (see `crate::name_key`). A rescan does not
/// rewrite name_py for a row it already has, so add it to older rows once,
/// in batches committed one by one (a scan cancelled half way resumes at
/// the next one). ASCII names never change, so only the others are read.
fn fold_names_once(conn: &mut rusqlite::Connection, cancel: &AtomicBool) -> Result<()> {
    const DONE: &str = "fold_v1";
    const AT: &str = "fold_at";
    if get_meta_i64(conn, DONE)?.is_some() {
        return Ok(());
    }
    let mut at = get_meta_i64(conn, AT)?.unwrap_or(0);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let (last, rows): (Option<i64>, Vec<(i64, String, String)>) = {
            let mut stmt = conn.prepare_cached("SELECT id, name, name_py FROM files WHERE id > ?1 ORDER BY id LIMIT 4000")?;
            let all: Vec<(i64, String, String)> =
                stmt.query_map([at], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
            (all.last().map(|r| r.0), all.into_iter().filter(|(_, name, _)| !name.is_ascii()).collect())
        };
        let Some(last) = last else { break };
        let tx = conn.transaction()?;
        {
            let mut put = tx.prepare_cached("UPDATE files SET name_py = ?2 WHERE id = ?1 AND name = ?3")?;
            for (id, name, old) in rows {
                let key = crate::name_key(&name);
                if key != old {
                    put.execute(rusqlite::params![id, key, name])?;
                }
            }
        }
        set_meta(&tx, AT, last)?;
        tx.commit()?;
        at = last;
    }
    set_meta(conn, DONE, 1)?;
    Ok(())
}

/// A configured root that is missing but may come back: on a drive that is
/// not mounted, or still present as an entry (a link to an unplugged drive,
/// a folder Lumen may not look at). Only a root that no longer exists at all
/// on a mounted disk is gone.
fn root_offline(root: &Path) -> bool {
    if crate::config::volume_offline(root) {
        return true;
    }
    if root.is_dir() {
        return false;
    }
    match std::fs::symlink_metadata(root) {
        Err(e) => e.kind() != std::io::ErrorKind::NotFound
            || root.ancestors().skip(1).any(|a| a.is_symlink() && !a.is_dir()),
        // Replaced by a plain file: the folder is gone, not unplugged (its
        // files used to be kept as "offline" forever).
        Ok(m) => !m.is_file(),
    }
}

/// Preserve unreadable subtrees, including I/O errors during a drive disconnect.
fn denied_dir(e: &ignore::Error) -> Option<PathBuf> {
    let mut path = None;
    let mut cur = e;
    loop {
        match cur {
            ignore::Error::WithPath { path: p, err } => {
                path.get_or_insert_with(|| p.clone());
                cur = err;
            }
            ignore::Error::WithDepth { err, .. } | ignore::Error::WithLineNumber { err, .. } => cur = err,
            ignore::Error::Io(io) if io.kind() != std::io::ErrorKind::NotFound => return path,
            _ => return None,
        }
    }
}

/// Metadata failed for a reason other than a missing file.
fn denied_io(e: &ignore::Error) -> bool {
    match e {
        ignore::Error::WithPath { err, .. } | ignore::Error::WithDepth { err, .. } | ignore::Error::WithLineNumber { err, .. } => denied_io(err),
        ignore::Error::Io(io) => io.kind() != std::io::ErrorKind::NotFound,
        _ => false,
    }
}

fn snapshot(c: &Counters, phase: ScanPhase, started: Instant) -> ScanProgress {
    ScanProgress {
        phase,
        dirs: c.dirs.load(Ordering::Relaxed),
        files_found: c.files.load(Ordering::Relaxed),
        files_indexed: c.indexed.load(Ordering::Relaxed),
        bytes_found: c.bytes.load(Ordering::Relaxed),
        elapsed_ms: started.elapsed().as_millis() as u64,
        current: c.current.lock().map(|s| s.clone()).unwrap_or_default(),
    }
}

enum WriteSource<'a> {
    Scan(i64),
    Live(&'a Path),
}

/// The queue can be thousands of files behind the walk. Keep the computed
/// name keys, but derive every mutable field and the stamp from one fresh
/// stat after acquiring the SQLite writer lock.
fn write_rows(
    conn: &mut rusqlite::Connection,
    batch: &mut [NewFile],
    filter: &PathFilter,
    source: WriteSource<'_>,
) -> Result<(usize, usize)> {
    if batch.is_empty() {
        return Ok((0, 0));
    }
    if matches!(source, WriteSource::Live(_)) {
        conn.execute_batch(TOUCHED)?;
    }
    let tx = conn.transaction_with_behavior(Immediate)?;
    let mut writer = match source {
        WriteSource::Scan(gen) => {
            if get_meta_i64(&tx, "scan_generation")? != Some(gen) {
                return Ok((0, 0)); // another scan or a reset owns the index now
            }
            FileWriter {
                gen,
                files: FileBatch::new(&tx, Some(batch.len()))?,
                live: None,
            }
        }
        WriteSource::Live(root) if root_offline(root) => return Ok((0, 0)),
        WriteSource::Live(_) => FileWriter::live(&tx)?,
    };
    let counts = writer.write(&tx, batch, filter, source)?;
    writer.finish()?;
    tx.commit()?;
    Ok(counts)
}

struct LiveStatements<'a> {
    mark: rusqlite::CachedStatement<'a>,
    descendants: rusqlite::CachedStatement<'a>,
}

// A burst of atomic saves alternates missing temporary names and live files.
// Keep one writer per transaction, without grouping files across deletions.
struct FileWriter<'a> {
    gen: i64,
    files: FileBatch<'a>,
    live: Option<LiveStatements<'a>>,
}

impl<'a> FileWriter<'a> {
    fn live(tx: &'a rusqlite::Transaction<'_>) -> Result<Self> {
        // Watchers start before the first scan. Only a reservation can
        // authorize stamping rows with generation one.
        let gen = match get_meta_i64(tx, "scan_generation")? {
            Some(gen) => gen,
            None => get_meta_i64(tx, "generation")?.unwrap_or(0),
        };
        Ok(Self {
            gen,
            files: FileBatch::new(tx, None)?,
            live: Some(LiveStatements {
                mark: tx.prepare_cached(
                    "INSERT OR IGNORE INTO temp.lumen_touched(id) SELECT id FROM files WHERE path = ?1",
                )?,
                descendants: tx.prepare_cached(
                    "SELECT 1 FROM files WHERE path >= ?1 || '/' AND path < ?1 || '0' LIMIT 1",
                )?,
            }),
        })
    }

    fn write(
        &mut self,
        tx: &rusqlite::Transaction<'_>,
        batch: &mut [NewFile],
        filter: &PathFilter,
        source: WriteSource<'_>,
    ) -> Result<(usize, usize)> {
        let gen = self.gen;
        let (mut count, mut removed) = (0, 0);
        // A walk usually yields many siblings. Recheck their ancestor chain
        // on a parent change and at least once per live chunk, even within
        // a larger directory transaction. Never reuse it across transactions.
        let mut checked_parent = None;
        for (i, f) in batch.iter_mut().enumerate() {
            let path = Path::new(&f.path);
            if crate::config::volume_offline(path) {
                continue;
            }
            if let WriteSource::Live(root) = source {
                let parent = path.parent();
                if i % LIVE_BATCH == 0 || parent != checked_parent.as_deref() {
                    if nested_link(path, root) {
                        checked_parent = None;
                        continue;
                    }
                    checked_parent = parent.map(Path::to_path_buf);
                }
            }
            let meta = match std::fs::symlink_metadata(path) {
                Ok(m) if m.is_file() && filter.keep_size(path, &m) => m,
                Ok(_) => {
                    // Changed type or shrank while a watcher batch waited.
                    // Only the exact file row is known to be obsolete.
                    if self.live.is_some() {
                        removed += tx.execute("DELETE FROM files WHERE path = ?1", [&f.path])?;
                    }
                    continue;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    if self.live.is_some()
                        && path.parent().is_some_and(Path::is_dir)
                        && !crate::config::volume_offline(path)
                    {
                        removed += tx.execute("DELETE FROM files WHERE path = ?1", [&f.path])?;
                    }
                    continue;
                }
                Err(_) => {
                    // Do not sweep an unreadable file as missing.
                    tx.execute("UPDATE files SET seen_gen = ?1 WHERE path = ?2", rusqlite::params![gen, f.path])?;
                    continue;
                }
            };
            f.refresh(&meta);
            let written = self
                .files
                .upsert(f, gen, Some(&crate::version::stamp(&meta)))?;
            if let Some(live) = &mut self.live {
                // Even an unchanged file may still need content extraction.
                count += 1;
                live.mark.execute([&f.path])?;
                // Only run the delete and its triggers for a former folder.
                if live.descendants.exists([&f.path])? {
                    removed += tx
                        .prepare_cached(
                            "DELETE FROM files WHERE path >= ?1 || '/' AND path < ?1 || '0'",
                        )?
                        .execute([&f.path])?;
                }
            } else {
                count += written;
            }
        }
        Ok((count, removed))
    }

    fn finish(self) -> Result<()> {
        self.files.finish()
    }
}

fn walk_parallel(
    roots: &[PathBuf],
    filter: &PathFilter,
    counters: &Arc<Counters>,
    cancel: &Arc<AtomicBool>,
    tx: crossbeam_channel::Sender<NewFile>,
) {
    // Apply root exclusions even when the walker omits its entry callback
    // at depth zero. Keep the original scope for sweep_stale.
    let mut roots = roots.iter().filter(|r| counters.health.allow_directory(filter, r, true));
    let Some(first) = roots.next() else { return };
    let mut builder = ignore::WalkBuilder::new(first);
    for r in roots {
        builder.add(r);
    }
    let dir_filter = filter.clone();
    let directory_counts = counters.clone();
    builder
        .standard_filters(false) // Lumen's own rules, not .gitignore's
        .follow_links(false)
        .same_file_system(false)
        .threads(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(12))
        .filter_entry(move |e| {
            if e.depth() == 0 {
                return true;
            }
            match e.file_type() {
                Some(t) if t.is_dir() => directory_counts.health.allow_directory(&dir_filter, e.path(), false),
                _ => true,
            }
        });

    builder.build_parallel().run(|| {
        let tx = tx.clone();
        let filter = filter.clone();
        let counters = counters.clone();
        let cancel = cancel.clone();
        let mut local_dirs = 0u64;
        Box::new(move |res| {
            use ignore::WalkState;
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let entry = match res {
                Ok(e) => e,
                Err(e) => {
                    counters.health.walk.fetch_add(1, Ordering::Relaxed);
                    if let Some(dir) = denied_dir(&e) {
                        if let Ok(mut d) = counters.denied.lock() {
                            d.push(dir);
                        }
                    }
                    return WalkState::Continue;
                }
            };
            let Some(ft) = entry.file_type() else { return WalkState::Continue };
            if ft.is_dir() {
                counters.dirs.fetch_add(1, Ordering::Relaxed);
                local_dirs += 1;
                if local_dirs % 64 == 1 {
                    if let Ok(mut cur) = counters.current.try_lock() {
                        *cur = entry.path().to_string_lossy().into_owned();
                    }
                }
                return WalkState::Continue;
            }
            if !ft.is_file() {
                return WalkState::Continue;
            }
            let path = entry.path();
            let Some(kind) = counters.health.classify(&filter, path) else { return WalkState::Continue };
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(e) => {
                    counters.health.metadata.fetch_add(1, Ordering::Relaxed);
                    // Listed but not allowed to look at (a folder that can be
                    // read but not entered): unseen, not deleted.
                    if let Some(p) = denied_dir(&e).or_else(|| denied_io(&e).then(|| path.to_path_buf())) {
                        if let Ok(mut d) = counters.denied.lock() {
                            d.push(p);
                        }
                    }
                    return WalkState::Continue;
                }
            };
            if !filter.keep_size(path, &meta) {
                return WalkState::Continue;
            }
            if let Some(f) = NewFile::from_path(path, kind, &meta) {
                counters.files.fetch_add(1, Ordering::Relaxed);
                counters.bytes.fetch_add(meta.len(), Ordering::Relaxed);
                if tx.send(f).is_err() {
                    return WalkState::Quit;
                }
            }
            WalkState::Continue
        })
    });
}

/// Index one folder tree in place (used by the watcher when a folder is
/// created, moved in or restored from the Trash).
fn index_tree(
    conn: &mut rusqlite::Connection, dir: &Path, root: &Path, filter: &PathFilter,
) -> Result<(usize, usize)> {
    // Flushing the preceding paths may have waited for another writer.
    // A walk starts at dir and would otherwise follow a replaced ancestor.
    if filter.explicitly_excluded(dir, true)
        || root_offline(root)
        || crate::config::volume_offline(dir)
        || nested_link(dir, root)
        || !event_metadata(dir, root).is_ok_and(|m| m.is_dir())
    {
        return Ok((0, 0));
    }
    let mut files = Vec::new();
    let df = filter.clone();
    let walker = ignore::WalkBuilder::new(dir)
        .standard_filters(false)
        .follow_links(false)
        .filter_entry(move |e| {
            e.depth() == 0 || !e.file_type().map(|t| t.is_dir()).unwrap_or(false) || df.allow_dir(e.path())
        })
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(kind) = filter.classify_file(entry.path()) else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !filter.keep_size(entry.path(), &meta) {
            continue;
        }
        if let Some(f) = NewFile::from_path(entry.path(), kind, &meta) {
            files.push(f);
        }
    }
    let (mut n, mut removed) = (0, 0);
    for chunk in files.chunks_mut(BATCH) {
        let (added, gone) = write_rows(conn, chunk, filter, WriteSource::Live(root))?;
        n += added;
        removed += gone;
    }
    // A coalesced directory event may be the only notification of
    // deletions or a directory replaced in place. A walk error alone is
    // never proof of deletion. Recheck the unobserved rows on disk.
    let seen: std::collections::HashSet<&str> = files.iter().map(|f| f.path.as_str()).collect();
    let tx = conn.transaction_with_behavior(Immediate)?;
    let key = dir.to_string_lossy();
    let prefix = key.trim_end_matches('/');
    {
        let mut stmt = tx.prepare(
            "SELECT path FROM files WHERE path = ?1 OR (path >= ?2 AND path < ?3)",
        )?;
        let stale = stmt.query_map(
            rusqlite::params![key, format!("{prefix}/"), format!("{prefix}0")],
            |r| r.get::<_, String>(0),
        )?.filter(|r| !matches!(r, Ok(path) if seen.contains(path.as_str())))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut del = tx.prepare_cached("DELETE FROM files WHERE path = ?1")?;
        for path in stale {
            let p = Path::new(&path);
            if root_offline(root) || crate::config::volume_offline(p) || nested_link(p, root) {
                continue;
            }
            let gone = match std::fs::symlink_metadata(p) {
                Ok(m) => !m.is_file() || !filter.keep_size(p, &m),
                Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            };
            if gone {
                removed += del.execute([path])?;
            }
        }
    }
    tx.commit()?;
    Ok((n, removed))
}

/// Remember (on this connection only) which rows a live update just wrote,
/// so the watcher reads their words even when their mtime is old: a document
/// moved or renamed gets a new row, and its text used to stay unread (out of
/// content search) until the next full pass, since the watcher only reads
/// files saved in the last hour.
pub(crate) const TOUCHED: &str = "CREATE TEMP TABLE IF NOT EXISTS lumen_touched (id INTEGER PRIMARY KEY)";


/// One name in a folder, compared the way macOS compares names: by
/// precomposed form.
fn same_name(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    a == b || matches!((a.to_str(), b.to_str()), (Some(a), Some(b)) if crate::nfc(a) == crate::nfc(b))
}

/// A name that has a single Unicode spelling (ASCII, Chinese, most others):
/// no folder listing needed to know how the disk spells it.
fn one_form(name: &str) -> bool {
    use unicode_normalization::{is_nfc_quick, is_nfd_quick, IsNormalized};
    name.is_ascii()
        || (is_nfc_quick(name.chars()) == IsNormalized::Yes
            && is_nfd_quick(name.chars()) == IsNormalized::Yes)
}

/// A path from a file-system event, spelled as the walk spells it.
struct Spelled {
    /// The configured root, then each name as the folder lists it, as far as
    /// those names exist; then the rest as the event spelled it.
    path: PathBuf,
    /// How many of `path`'s trailing names were not found on disk.
    missing: usize,
    /// Spellings the event used that the folder does not list: rows stored
    /// under them are not files on disk (left by an older Lumen, or a twin
    /// that was removed on a disk that tells the forms apart).
    stale: Vec<PathBuf>,
}

impl Spelled {
    fn unchanged(p: &Path) -> Self {
        Self {
            path: p.to_path_buf(),
            missing: 0,
            stale: Vec::new(),
        }
    }
}

/// The walk stores the disk spelling, even when the disk also opens the
/// event's spelling. Cache one listing per folder per batch. Only names
/// that fail the same one_form check in spell_as_listed need a lookup.
#[derive(Default)]
struct Listing {
    /// Disk order matters when multiple names share an NFC form.
    pending: Vec<String>,
    exact_hits: usize,
    /// For long runs of exact hits, keep each spelling's directory position.
    exact: std::collections::HashMap<String, usize>,
    /// Fallback lookups share one candidate budget per directory.
    form_probes: usize,
    probed_candidates: usize,
    /// NFC → first listed spelling. None means the key itself was listed.
    by_form: std::collections::HashMap<String, Option<String>>,
    /// Additional spellings on disks where equivalent names can coexist.
    twins: std::collections::HashSet<String>,
    /// Only a complete listing can prove that a name which opens is an alias.
    stamp: Option<Vec<u8>>,
}

impl Listing {
    // Bound full scans per directory without normalizing unrelated names.
    const MAX_EXACT_SCANS: usize = 64;
    // Bound both listing scans and repeated normalization before indexing.
    const MAX_FORM_PROBES: usize = 4;
    const MAX_FORM_CANDIDATES: usize = 64;

    fn read(dir: &Path) -> Listing {
        let mut l = Listing {
            stamp: dir.metadata().ok().map(|m| crate::version::stamp(&m)),
            ..Listing::default()
        };
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Listing::default();
        };
        for entry in entries {
            let Ok(e) = entry else {
                l.stamp = None;
                continue;
            };
            let Ok(name) = e.file_name().into_string() else {
                continue;
            };
            if !one_form(&name) {
                l.pending.push(name);
            }
        }
        l
    }

    fn index_name(&mut self, name: String) {
        use std::borrow::Cow;
        use std::collections::hash_map::Entry;

        // The ASCII suffix starts a new normalization segment. At the other
        // end, keep the last ASCII starter with any following combining marks.
        let bytes = name.as_bytes();
        let end = bytes
            .iter()
            .rposition(|b| !b.is_ascii())
            .map_or(0, |i| i + 1);
        let start = bytes[..end]
            .iter()
            .position(|b| !b.is_ascii())
            .map_or(0, |i| i.saturating_sub(1));
        let (key, original) = match crate::nfc(&name[start..end]) {
            Cow::Borrowed(_) => (name, None),
            Cow::Owned(mut key) => {
                if start != 0 {
                    key.reserve(name.len() - (end - start));
                    key.insert_str(0, &name[..start]);
                }
                key.push_str(&name[end..]);
                (key, Some(name))
            }
        };
        match self.by_form.entry(key) {
            Entry::Vacant(entry) => {
                entry.insert(original);
            }
            Entry::Occupied(entry) => {
                self.twins
                    .insert(original.unwrap_or_else(|| entry.key().clone()));
            }
        }
    }

    fn index_exact(&mut self) {
        self.exact.reserve(self.pending.len());
        for name in std::mem::take(&mut self.pending) {
            // Keep positions dense even if read_dir repeated a name.
            let position = self.exact.len();
            self.exact.entry(name).or_insert(position);
        }
    }

    // ASCII starters at either end survive canonical decomposition. Compare
    // only while both sides are ASCII: e.g. a final Kelvin sign can become K.
    fn ascii_edges_match(name: &str, other: &str) -> bool {
        if let ([a, ..], [b, ..]) = (name.as_bytes(), other.as_bytes()) {
            if a != b && a.is_ascii() && b.is_ascii() {
                return false;
            }
        }
        for (a, b) in name.bytes().rev().zip(other.bytes().rev()) {
            if !a.is_ascii() || !b.is_ascii() {
                break;
            }
            if a != b {
                return false;
            }
        }
        true
    }

    // Keep references for one pass over the listing. Return None on overflow
    // before normalizing anything, since the full index will do that work.
    fn collect_candidates<'a>(
        name: &str,
        names: impl Iterator<Item = (usize, &'a String)>,
        slots: &mut [(usize, &'a str)],
    ) -> Option<usize> {
        let mut count = 0;
        for (pos, other) in names {
            if Self::ascii_edges_match(name, other) {
                *slots.get_mut(count)? = (pos, other.as_str());
                count += 1;
            }
        }
        Some(count)
    }

    fn index_forms(&mut self) {
        if !self.exact.is_empty() {
            // Hash iteration order must not decide which equivalent wins.
            self.pending.resize_with(self.exact.len(), String::new);
            for (name, position) in std::mem::take(&mut self.exact) {
                self.pending[position] = name;
            }
        }
        self.by_form.reserve(self.pending.len());
        for name in std::mem::take(&mut self.pending) {
            self.index_name(name);
        }
    }

    /// Prefer an exact match, then the first listed equivalent.
    fn find<'a>(&'a mut self, name: &'a std::ffi::OsStr) -> Option<&'a std::ffi::OsStr> {
        let name = name.to_str()?;
        if !self.pending.is_empty() && self.exact_hits == Self::MAX_EXACT_SCANS {
            self.index_exact();
        }
        if self.pending.iter().any(|s| s == name) {
            self.exact_hits += 1;
            return Some(name.as_ref());
        }
        if self.exact.contains_key(name) {
            return Some(name.as_ref());
        }
        if !self.pending.is_empty() || !self.exact.is_empty() {
            if self.form_probes < Self::MAX_FORM_PROBES {
                let names = self
                    .pending
                    .iter()
                    .enumerate()
                    .chain(self.exact.iter().map(|(s, &pos)| (pos, s)));
                let remaining = Self::MAX_FORM_CANDIDATES - self.probed_candidates;
                let mut candidates = [(0, ""); Self::MAX_FORM_CANDIDATES];
                let slots = &mut candidates[..remaining];
                if let Some(count) = Self::collect_candidates(name, names, slots) {
                    self.form_probes += 1;
                    self.probed_candidates += count;
                    if count == 0 {
                        return None;
                    }
                    let key = crate::nfc(name);
                    let &(pos, spelling) = slots[..count]
                        .iter()
                        .filter(|(_, s)| crate::nfc(s) == key)
                        .min_by_key(|(pos, _)| *pos)?;
                    // Borrow the winner separately so the overflow path can
                    // still consume the listing when building the full index.
                    let first = if self.pending.is_empty() {
                        self.exact.get_key_value(spelling)?.0
                    } else {
                        &self.pending[pos]
                    };
                    return Some(first.as_ref());
                }
            }
            self.index_forms();
        }
        if self.by_form.is_empty() {
            return None;
        }
        if let Some(twin) = self.twins.get(name) {
            return Some(twin.as_ref());
        }
        let (key, original) = self.by_form.get_key_value(&*crate::nfc(name))?;
        Some(original.as_ref().unwrap_or(key).as_ref())
    }
}

type Listings = std::collections::HashMap<PathBuf, Listing>;

fn needs_spelling(p: &Path) -> bool {
    !p.as_os_str().as_encoded_bytes().is_ascii() && p.to_str().is_some()
}

fn spell_as_listed(p: &Path, roots: &[PathBuf], listings: &mut Listings) -> Spelled {
    if !needs_spelling(p) {
        return Spelled::unchanged(p);
    }
    // Keep the iterator at the first name below the chosen root. A root
    // can match in another Unicode form even inside a literal outer root.
    let matched = roots
        .iter()
        .filter_map(|root| {
            let mut names = p.iter();
            root.iter()
                .all(|a| names.next().is_some_and(|b| same_name(a, b)))
                .then_some((root, names))
        })
        .max_by_key(|(root, _)| root.as_os_str().len());
    let Some((root, names)) = matched else {
        return Spelled::unchanged(p);
    };
    let mut out = root.clone();
    let mut stale = Vec::new();
    let mut missing = 0;
    for name in names {
        if missing > 0 {
            out.push(name);
            missing += 1;
            continue;
        }
        if name.to_str().is_none_or(one_form) {
            out.push(name);
            continue;
        }
        let listed = listings.entry(out.clone()).or_insert_with(|| Listing::read(&out));
        match listed.find(name) {
            Some(real) if real == name => out.push(name),
            Some(real) => {
                stale.push(out.join(name));
                out.push(real);
            }
            None => {
                out.push(name);
                missing = 1;
            }
        }
    }
    Spelled { path: out, missing, stale }
}

/// Other spellings of a path whose last `missing` names are gone: the walk
/// may have stored them either way.
fn alternate_spellings(p: &Path, missing: usize) -> Vec<PathBuf> {
    use unicode_normalization::UnicodeNormalization;
    let mut out = Vec::new();
    if missing == 0 {
        return out;
    }
    let comps: Vec<&std::ffi::OsStr> = p.iter().collect();
    if missing > comps.len() {
        return out;
    }
    let (head, tail) = comps.split_at(comps.len() - missing);
    let Some(tail) = tail.iter().map(|c| c.to_str()).collect::<Option<Vec<&str>>>() else { return out };
    let base: PathBuf = head.iter().collect();
    for form in [tail.join("/").nfc().collect::<String>(), tail.join("/").nfd().collect::<String>()] {
        let q = base.join(form);
        if q != p && !out.contains(&q) {
            out.push(q);
        }
    }
    out
}

/// Root selection state for one batch of file-system events.
struct EventRoots<'a> {
    roots: &'a [PathBuf],
    targets: Option<Vec<(PathBuf, &'a PathBuf)>>,
    max_depth: Option<usize>,
    sibling: Option<(&'a Path, bool, usize)>,
}

impl<'a> EventRoots<'a> {
    fn new(roots: &'a [PathBuf], paths: &[PathBuf]) -> Self {
        let max_depth = if paths.len() > 1 {
            roots.iter().map(|r| r.components().count()).max()
        } else {
            None
        };
        Self {
            roots,
            targets: None,
            max_depth,
            sibling: None,
        }
    }

    fn root_for(&self, path: &Path) -> Option<usize> {
        self.roots
            .iter()
            .enumerate()
            .filter(|(_, root)| path.starts_with(root))
            .max_by_key(|(_, root)| root.as_os_str().len())
            .map(|(i, _)| i)
    }

    // FSEvents can report a linked root under its real location. Only
    // events outside every literal root need the target map.
    fn as_under_root<'p>(&mut self, p: &'p Path) -> std::borrow::Cow<'p, Path> {
        use std::borrow::Cow;
        let targets = self.targets.get_or_insert_with(|| {
            self.roots
                .iter()
                .filter_map(|root| {
                    let target = std::fs::canonicalize(root).ok()?;
                    (target != *root).then_some((target, root))
                })
                .collect()
        });
        targets
            .iter()
            .filter_map(|(target, root)| {
                let tail = p.strip_prefix(target).ok()?;
                Some((target.as_os_str().len(), root, tail))
            })
            .max_by_key(|(len, _, _)| *len)
            .map_or(Cow::Borrowed(p), |(_, root, tail)| {
                Cow::Owned(root.join(tail))
            })
    }

    fn resolve(&mut self, p: &'a Path, listings: &mut Listings) -> Option<(usize, Spelled)> {
        // A Unicode event can select an inner root in another spelling
        // where an ASCII event only sees a literal outer root.
        let parent = self.max_depth.and_then(|_| p.parent());
        let unicode = parent.is_some() && needs_spelling(p);
        if let (Some(dir), Some((prev, was_unicode, i))) = (parent, self.sibling) {
            if dir.as_os_str() == prev.as_os_str() && unicode == was_unicode {
                let spelled = if unicode {
                    spell_as_listed(p, std::slice::from_ref(&self.roots[i]), listings)
                } else {
                    Spelled::unchanged(p)
                };
                return Some((i, spelled));
            }
        }

        let direct = self.root_for(p);
        let spelled = if direct.is_some() {
            spell_as_listed(p, self.roots, listings)
        } else {
            spell_as_listed(&self.as_under_root(p), self.roots, listings)
        };
        if spelled.path.as_os_str() != p.as_os_str() {
            return Some((self.root_for(&spelled.path)?, spelled));
        }
        let i = direct?;
        // Only cache an unchanged match below the deepest root. Otherwise
        // the next sibling could itself be a separately configured root.
        if let (Some(dir), Some(depth)) = (parent, self.max_depth) {
            if dir.components().count() >= depth {
                self.sibling = Some((dir, unicode, i));
            }
        }
        Some((i, spelled))
    }
}

// Keep disk discovery outside the writer lock. Preserve event order even
// across deletes: SQLite may reuse the deleted id for the very next file.
const LIVE_BATCH: usize = 256;

enum LiveChange<'a> {
    Files {
        root: &'a Path,
        files: Vec<NewFile>,
    },
    Missing {
        path: PathBuf,
        root: &'a Path,
        missing: usize,
    },
    Excluded {
        path: PathBuf,
        root: &'a Path,
    },
    Stale {
        path: PathBuf,
        root: &'a Path,
        alias_parent: Option<Vec<u8>>,
    },
}

// An explicit root may be a link, but a folder below it may have become
// one while the rest of the batch was being collected.
fn nested_link(path: &Path, root: &Path) -> bool {
    path != root
        && path
            .ancestors()
            .skip(1)
            .take_while(|p| *p != root)
            .any(Path::is_symlink)
}

fn event_metadata(path: &Path, root: &Path) -> std::io::Result<std::fs::Metadata> {
    if path == root {
        std::fs::metadata(path)
    } else {
        std::fs::symlink_metadata(path)
    }
}

// A normalization-insensitive disk can open both spellings. Trust the
// original listing only for an alias that already opened then, and only
// while its parent is unchanged. Never enumerate a folder under the lock.
fn still_stale(path: &Path, alias_parent: Option<&[u8]>) -> bool {
    match std::fs::symlink_metadata(path) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(_) => alias_parent.is_some_and(|stamp| {
            path.parent()
                .and_then(|p| p.metadata().ok())
                .is_some_and(|m| crate::version::stamp(&m) == stamp)
        }),
    }
}

fn flush_live(
    conn: &mut rusqlite::Connection,
    changes: &mut Vec<LiveChange<'_>>,
    filter: &PathFilter,
    counts: &mut (usize, usize),
) -> Result<()> {
    if changes.is_empty() {
        return Ok(());
    }
    if changes
        .iter()
        .any(|change| matches!(change, LiveChange::Files { .. }))
    {
        conn.execute_batch(TOUCHED)?;
    }
    let tx = conn.transaction_with_behavior(Immediate)?;
    let (mut upserted, mut removed) = *counts;
    let mut indexed = None;
    // A missing path or an unlisted spelling often has no rows. Check
    // under the writer lock, including children of a former directory.
    let mut has_rows = |key: &str| -> rusqlite::Result<bool> {
        let probe = match &mut indexed {
            Some(stmt) => stmt,
            None => indexed.insert(tx.prepare_cached(
                "SELECT 1 FROM files WHERE path = ?1 UNION ALL
                 SELECT 1 FROM files WHERE path >= ?1 || '/' AND path < ?1 || '0' LIMIT 1",
            )?),
        };
        probe.exists([key.trim_end_matches('/')])
    };
    let mut writer = None;
    for change in changes.drain(..) {
        match change {
            LiveChange::Files { root, mut files } => {
                if root_offline(root) {
                    continue;
                }
                let batch = match &mut writer {
                    Some(batch) => batch,
                    None => writer.insert(FileWriter::live(&tx)?),
                };
                let (added, gone) =
                    batch.write(&tx, &mut files, filter, WriteSource::Live(root))?;
                upserted += added;
                removed += gone;
            }
            LiveChange::Missing {
                path,
                root,
                missing,
            } => {
                let aliases = alternate_spellings(&path, missing);
                for q in std::iter::once(&path).chain(&aliases) {
                    let key = q.to_string_lossy();
                    if has_rows(&key)?
                        && !root_offline(root)
                        && !nested_link(&path, root)
                        && std::fs::symlink_metadata(q)
                            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
                    {
                        removed += remove_tree(&tx, &key)?;
                    }
                }
            }
            LiveChange::Excluded { path, root } => {
                if !root_offline(root)
                    && !nested_link(&path, root)
                    && event_metadata(&path, root).is_ok_and(|m| {
                        !m.is_dir()
                            && (!m.is_file()
                                || !filter.keep_size(&path, &m)
                                || filter.classify_file(&path).is_none())
                    })
                {
                    removed += remove_tree(&tx, &path.to_string_lossy())?;
                }
            }
            LiveChange::Stale {
                path,
                root,
                alias_parent,
            } => {
                let key = path.to_string_lossy();
                if has_rows(&key)?
                    && !root_offline(root)
                    && !nested_link(&path, root)
                    && still_stale(&path, alias_parent.as_deref())
                {
                    removed += remove_tree(&tx, &key)?;
                }
            }
        }
    }
    drop(indexed);
    // Deleted rows lose their pending CJK entry even if another file
    // reuses the id. Index only the surviving names before commit.
    writer.map_or(Ok(()), FileWriter::finish)?;
    tx.commit()?;
    *counts = (upserted, removed);
    Ok(())
}

/// Reconcile explicit file operations through the same filters as the watcher.
pub fn refresh_paths(index: &Index, cfg: &Config, paths: &[PathBuf]) -> Result<(usize, usize)> {
    let roots = cfg.effective_roots();
    let mut conn = index.writer()?;
    let counts = apply_paths(&mut conn, paths, &cfg.filter_for(&roots), &roots)?;
    index.forget_memos();
    Ok(counts)
}

mod rename_aliases;

/// Successful rename pairs, in source/destination order for both apply and undo.
pub fn refresh_renames(index: &Index, cfg: &Config, paths: &[PathBuf]) -> Result<(usize, usize)> {
    let (upserted, mut removed) = refresh_paths(index, cfg, paths)?;
    let stale = rename_aliases::stale(paths);
    if !stale.is_empty() {
        let mut conn = index.writer()?;
        let tx = conn.transaction_with_behavior(Immediate)?;
        for path in stale {
            removed += tx.execute("DELETE FROM files WHERE path = ?1", [path])?;
        }
        tx.commit()?;
        index.forget_memos();
    }
    Ok((upserted, removed))
}

/// Apply a set of changed paths reported by the file system.
pub(crate) fn apply_paths(
    conn: &mut rusqlite::Connection,
    paths: &[PathBuf],
    filter: &PathFilter,
    roots: &[PathBuf],
) -> Result<(usize, usize)> {
    let mut counts = (0, 0);
    let mut changes = Vec::new();
    let mut listings = std::collections::HashMap::new();
    let mut allowed_parents = std::collections::HashMap::new();
    let mut offline_roots = vec![None; roots.len()];
    let mut event_roots = EventRoots::new(roots, paths);
    for (i, p) in paths.iter().enumerate() {
        if i != 0 && i % LIVE_BATCH == 0 {
            flush_live(conn, &mut changes, filter, &mut counts)?;
        }
        let Some((root_index, spelled)) = event_roots.resolve(p, &mut listings) else {
            continue;
        };
        let root = &roots[root_index];
        let p = &spelled.path;
        let allowed = p.parent().map_or_else(
            || filter.allow_path_chain_from_root(p, root),
            |parent| {
                *allowed_parents
                    .entry((root_index, parent.to_path_buf()))
                    .or_insert_with(|| filter.allow_path_chain_from_root(p, root))
            },
        );
        if !allowed {
            continue;
        }
        // Check before removing stale Unicode spellings too. A batch may
        // contain both a mount notification and events from the old drive.
        let root_is_offline = *offline_roots[root_index].get_or_insert_with(|| root_offline(root));
        if root_is_offline || crate::config::volume_offline(p) {
            continue;
        }
        if nested_link(p, root) {
            continue;
        }
        for path in spelled.stale {
            let alias_parent = path
                .parent()
                .and_then(|p| listings.get(p))
                .and_then(|l| l.stamp.as_ref())
                .filter(|_| std::fs::symlink_metadata(&path).is_ok())
                .cloned();
            changes.push(LiveChange::Stale {
                path,
                root,
                alias_parent,
            });
        }
        // Resolve event paths against today's disk, regardless of event order.
        // Like a walk, follow an explicit root link but no nested links.
        match event_metadata(p, root) {
            Ok(meta) if meta.is_dir() => {
                if p == root || filter.allow_dir(p) {
                    // A directory walk has its own transactions and reconciliation.
                    flush_live(conn, &mut changes, filter, &mut counts)?;
                    let (added, gone) = index_tree(conn, p, root, filter)?;
                    counts.0 += added;
                    counts.1 += gone;
                }
            }
            Ok(meta) => {
                let file = if meta.is_file() && filter.keep_size(p, &meta) {
                    filter
                        .classify_file(p)
                        .and_then(|kind| NewFile::from_path(p, kind, &meta))
                } else {
                    None
                };
                if let Some(file) = file {
                    match changes.last_mut() {
                        Some(LiveChange::Files { root: prev, files }) if *prev == root => {
                            files.push(file)
                        }
                        _ => changes.push(LiveChange::Files {
                            root,
                            files: vec![file],
                        }),
                    }
                } else {
                    changes.push(LiveChange::Excluded {
                        path: spelled.path,
                        root,
                    });
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                changes.push(LiveChange::Missing {
                    path: spelled.path,
                    root,
                    missing: spelled.missing,
                });
            }
            Err(_) => {} // I/O errors and revoked access are not deletions.
        }
    }
    flush_live(conn, &mut changes, filter, &mut counts)?;
    Ok(counts)
}

#[cfg(test)]
mod live_tests;

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn index_exclusion_impact_matches_scan_sweep_and_keeps_other_offline_rows() {
        use crate::config::IndexExclusion::{Extension, Folder, Path as Prefix};
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("exclusions.db")).unwrap();
        let roots = vec![PathBuf::from("/virtual")];
        let cfg = Config {
            roots: roots.clone(),
            index_exclusions: vec![
                Prefix("/virtual/logs".into()), Folder("Build".into()), Extension("pdf".into()),
            ],
            ..Config::default()
        };
        let filter = cfg.filter_for(&roots);
        let paths = [
            "/virtual/logs/Build/a.pdf", "/virtual/logs/a.txt", "/virtual/Build/b.txt",
            "/virtual/a.PDF", "/virtual/logs-old/c.txt", "/virtual/offline/keep.txt",
        ];
        for path in paths {
            index.conn().execute(
                "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 VALUES (?1,'f','/virtual','txt',0,8,1,1,1,1,1)", [path],
            ).unwrap();
        }
        assert_eq!(index.exclusion_impact(&cfg.index_exclusions).unwrap(), 4);
        assert_eq!(index.file_count().unwrap(), 6);
        let mut db = index.conn();
        let tx = db.transaction().unwrap();
        // Stamp only files admitted by the real walk filter. The last row
        // is an unavailable file that would not be seen on this pass.
        for path in &paths[..5] {
            if filter.classify_file(Path::new(path)).is_some() {
                tx.execute("UPDATE files SET seen_gen=2 WHERE path=?1", [path]).unwrap();
            }
        }
        let offline = [PathBuf::from("/virtual/offline"), PathBuf::from("/virtual/logs")];
        assert_eq!(sweep_stale(&tx, 2, false, &offline, &roots, &filter, false).unwrap(), 4);
        tx.commit().unwrap();
        drop(db);
        assert_eq!(index.file_count().unwrap(), 2);
        assert_eq!(index.exclusion_impact(&cfg.index_exclusions).unwrap(), 0);
    }

    #[test]
    fn index_health_walk_counts_pruned_folders_once_and_ignores_partial_scans() {
        use crate::config::IndexExclusion::{Extension, Folder};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        std::fs::create_dir_all(root.join("Build")).unwrap();
        for name in ["Build/one.pdf", "Build/two.txt", "three.PDF", "keep.txt"] {
            std::fs::write(root.join(name), b"sample").unwrap();
        }
        let index = Index::open(dir.path().join("health.db")).unwrap();
        let cfg = Config {
            roots: vec![root.clone(), dir.path().join("missing")],
            include_external: false,
            include_icloud: false,
            include_cloud_storage: false,
            index_exclusions: vec![Folder("Build".into()), Extension("pdf".into())],
            ..Default::default()
        };
        let cancel = || Arc::new(AtomicBool::new(false));
        scan(&index, &cfg, cancel(), |_| {}).unwrap();
        let read = || serde_json::to_value(index.index_health().unwrap()).unwrap();
        let before = read();
        assert_eq!(before["files"], 1);
        assert_eq!(before["exclusion_hits"], 2);
        assert_eq!(before["errors"][0]["kind"], "root");
        std::fs::write(root.join("four.pdf"), b"sample").unwrap();
        scan_roots(&index, &cfg, &[root], cancel(), |_| {}).unwrap();
        assert_eq!(read(), before);
        scan(&index, &cfg, Arc::new(AtomicBool::new(true)), |_| {}).unwrap();
        assert_eq!(read(), before);
        scan(&index, &cfg, cancel(), |_| {}).unwrap();
        assert_eq!(read()["exclusion_hits"], 3);
    }

    #[test]
    fn unreadable_is_not_removed() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let locked = home.join("locked");
        std::fs::create_dir_all(&locked).unwrap();
        let file = locked.join("plan.pdf");
        std::fs::write(&file, b"pdf").unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![home.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(index.file_count().unwrap(), 1);

        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let denied = std::fs::symlink_metadata(&file).is_err();
        let mut conn = index.writer().unwrap();
        let r = apply_paths(&mut conn, std::slice::from_ref(&file), &cfg.filter(), &cfg.effective_roots());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        if !denied {
            return; // running as root: permissions are not enforced
        }
        assert_eq!(r.unwrap(), (0, 0));
        assert_eq!(index.file_count().unwrap(), 1);
        // A path that is really gone is still removed.
        std::fs::remove_file(&file).unwrap();
        assert_eq!(apply_paths(&mut conn, &[file], &cfg.filter(), &cfg.effective_roots()).unwrap(), (0, 1));
    }

    #[test]
    fn root_that_went_away_is_left_to_the_rescan() {
        // An ejected drive's root disappears and the watcher hears about it:
        // its files used to be deleted from the index on the spot, though a
        // scan keeps an unplugged drive's files as offline.
        let dir = tempfile::tempdir().unwrap();
        // (/Volumes cannot be made here; a root that links to the drive is
        // the same case: the entry is there, what it points at is not.)
        let target = dir.path().join("mnt/Passport");
        std::fs::create_dir_all(target.join("Movies")).unwrap();
        std::fs::write(target.join("Movies/trip.mp4"), b"mp4").unwrap();
        let drive = dir.path().join("Passport");
        std::os::unix::fs::symlink(&target, &drive).unwrap();
        let file = drive.join("Movies/trip.mp4");
        let plain = dir.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(plain.join("a.pdf"), b"pdf").unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![drive.clone(), plain.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(index.file_count().unwrap(), 2);
        let (filter, roots) = (cfg.filter(), cfg.effective_roots());
        std::fs::rename(&target, dir.path().join("elsewhere")).unwrap(); // "unmounted"
        let mut conn = index.writer().unwrap();
        assert_eq!(apply_paths(&mut conn, &[drive.clone(), file.clone()], &filter, &roots).unwrap(), (0, 0));
        assert_eq!(index.file_count().unwrap(), 2);
        // A root folder deleted outright still loses its files.
        std::fs::remove_dir_all(&plain).unwrap();
        assert_eq!(apply_paths(&mut conn, std::slice::from_ref(&plain), &filter, &roots).unwrap(), (0, 1));
    }

    #[test]
    fn an_offline_mount_is_kept_then_reconciled_after_reconnect() {
        // Model an external mount with a symlink. Renaming its target makes
        // the configured root unreachable without deleting the saved scope,
        // then restoring the target models the same volume being mounted
        // again under the same name.
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("mounted/Passport");
        let root = dir.path().join("Volumes/Passport");
        std::fs::create_dir_all(target.join("Movies")).unwrap();
        std::fs::create_dir_all(root.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&target, &root).unwrap();
        std::fs::write(root.join("Movies/trip.mp4"), b"mp4").unwrap();

        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![root.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(index.file_count().unwrap(), 1);

        let away = dir.path().join("unmounted/Passport");
        std::fs::create_dir_all(away.parent().unwrap()).unwrap();
        std::fs::rename(&target, &away).unwrap();
        let offline = scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert!(!offline.cancelled);
        assert_eq!(index.file_count().unwrap(), 1, "disconnect must preserve the last complete rows");

        std::fs::rename(&away, &target).unwrap();
        std::fs::write(root.join("Movies/returning.pdf"), b"pdf").unwrap();
        let reconnected = scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert!(!reconnected.cancelled);
        assert_eq!(index.file_count().unwrap(), 2, "reconnect must reconcile the mounted tree");
        let names: Vec<String> = index
            .search(&crate::SearchRequest { query: "returning".into(), ..Default::default() })
            .unwrap()
            .hits
            .into_iter()
            .map(|hit| hit.name)
            .collect();
        assert_eq!(names, vec!["returning.pdf"]);
    }

    #[test]
    fn emptied_file_leaves_the_index_live() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let file = home.join("notes.txt");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(&file, b"some notes").unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![home.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        std::fs::write(&file, b"").unwrap();
        let mut conn = index.writer().unwrap();
        assert_eq!(apply_paths(&mut conn, &[file], &cfg.filter(), &cfg.effective_roots()).unwrap(), (0, 1));
        assert_eq!(index.file_count().unwrap(), 0);
    }

    #[test]
    fn event_in_the_other_unicode_form_is_the_same_file() {
        // The disk keeps "Résumé/Café.txt" decomposed (NFD); a file-system
        // event names it precomposed (NFC), or the other way round. That used
        // to add a second row for the same file, and a removal reported in
        // the other form left the old row behind.
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let folder_nfd = home.join("Re\u{301}sume\u{301}");
        let file_nfd = folder_nfd.join("Cafe\u{301}.txt");
        let file_nfc = home.join("R\u{e9}sum\u{e9}").join("Caf\u{e9}.txt");
        std::fs::create_dir_all(&folder_nfd).unwrap();
        std::fs::write(&file_nfd, b"some notes").unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![home.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        let (filter, roots) = (cfg.filter(), cfg.effective_roots());
        let mut conn = index.writer().unwrap();

        std::fs::write(&file_nfd, b"some longer notes").unwrap();
        assert_eq!(apply_paths(&mut conn, std::slice::from_ref(&file_nfc), &filter, &roots).unwrap(), (1, 0));
        assert_eq!(index.file_count().unwrap(), 1, "a second row for the same file");
        let size: i64 = conn.query_row("SELECT size FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(size, 17);
        // Its folder reported in the other form: same rows again.
        apply_paths(&mut conn, &[home.join("R\u{e9}sum\u{e9}")], &filter, &roots).unwrap();
        assert_eq!(index.file_count().unwrap(), 1);

        // A file of the other form that really is a different file (a disk
        // that tells the two apart) is not removed for the gone one.
        std::fs::write(folder_nfd.join("Caf\u{e9}.txt"), b"twin file").unwrap();
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(index.file_count().unwrap(), 2);
        std::fs::remove_file(folder_nfd.join("Caf\u{e9}.txt")).unwrap();
        apply_paths(&mut conn, std::slice::from_ref(&file_nfc), &filter, &roots).unwrap();
        assert_eq!(index.file_count().unwrap(), 1);
        let left: String = conn.query_row("SELECT path FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(left, file_nfd.to_string_lossy());

        // Removed, reported in the other form.
        std::fs::remove_file(&file_nfd).unwrap();
        assert_eq!(apply_paths(&mut conn, &[file_nfc], &filter, &roots).unwrap(), (0, 1));
        assert_eq!(index.file_count().unwrap(), 0, "the gone file stayed listed");
        // A rescan agrees.
        let r = scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(r.added + r.removed, 0);
    }

    #[test]
    fn root_named_in_the_other_unicode_form() {
        // The root folder itself has an accented name and events spell it
        // the other way: they used to fall outside every root and be dropped.
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("Docume\u{301}nts");
        std::fs::create_dir_all(&home).unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![home.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        std::fs::write(home.join("plan.pdf"), b"pdf").unwrap();
        let mut conn = index.writer().unwrap();
        let event = dir.path().join("Docum\u{e9}nts/plan.pdf");
        assert_eq!(apply_paths(&mut conn, &[event], &cfg.filter(), &cfg.effective_roots()).unwrap(), (1, 0));
        let p: String = conn.query_row("SELECT path FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(p, home.join("plan.pdf").to_string_lossy());
    }

    #[test]
    fn many_accented_events_in_a_big_folder_stay_quick() {
        // Unzipping a few thousand accented names into a big folder: each
        // event's name was matched against the whole listing (normalizing
        // every entry), seconds of the watcher holding the index.
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        for i in 0..20_000 {
            std::fs::write(home.join(format!("f{i}.txt")), b"").unwrap();
        }
        let mut events = Vec::new();
        for i in 0..2_000 {
            std::fs::write(home.join(format!("Cafe\u{301}{i}.txt")), b"x").unwrap();
            events.push(home.join(format!("Caf\u{e9}{i}.txt")));
        }
        let mut listings = std::collections::HashMap::new();
        let started = Instant::now();
        for p in &events {
            let s = spell_as_listed(p, std::slice::from_ref(&home), &mut listings);
            assert_eq!(s.missing, 0);
            assert_eq!(s.stale.len(), 1);
        }
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
    }

    #[test]
    fn root_that_is_a_link_gets_live_updates() {
        // FSEvents names changes by the real location, not the link the root
        // was chosen through.
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("real/Notes");
        std::fs::create_dir_all(&target).unwrap();
        let link = dir.path().join("Notes");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![link.clone()], ..Config::default() };
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        std::fs::write(target.join("plan.pdf"), b"pdf").unwrap();
        let event = std::fs::canonicalize(&target).unwrap().join("plan.pdf");
        let mut conn = index.writer().unwrap();
        assert_eq!(apply_paths(&mut conn, std::slice::from_ref(&event), &cfg.filter(), &cfg.effective_roots()).unwrap(), (1, 0));
        let p: String = conn.query_row("SELECT path FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(p, link.join("plan.pdf").to_string_lossy(), "stored as the scan stores it");
        std::fs::remove_file(target.join("plan.pdf")).unwrap();
        assert_eq!(apply_paths(&mut conn, &[event], &cfg.filter(), &cfg.effective_roots()).unwrap(), (0, 1));
    }

    #[test]
    fn link_into_another_root_updates_its_one_row() {
        // A root that links inside another root: FSEvents reports the real
        // path, and the file must have one row to update, not a stale twin.
        let dir = tempfile::tempdir().unwrap();
        let docs = dir.path().join("Documents");
        std::fs::create_dir_all(docs.join("Work")).unwrap();
        let link = dir.path().join("Work");
        std::os::unix::fs::symlink(docs.join("Work"), &link).unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let cfg = Config { roots: vec![docs.clone(), link.clone()], ..Config::default() };
        std::fs::write(docs.join("Work/plan.pdf"), b"pdf").unwrap();
        scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        std::fs::write(docs.join("Work/plan.pdf"), b"pdf, longer now").unwrap();
        let event = std::fs::canonicalize(docs.join("Work")).unwrap().join("plan.pdf");
        let mut conn = index.writer().unwrap();
        apply_paths(&mut conn, &[event], &cfg.filter(), &cfg.effective_roots()).unwrap();
        let rows: Vec<(String, i64)> = conn
            .prepare("SELECT path, size FROM files")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(rows, vec![(docs.join("Work/plan.pdf").to_string_lossy().into_owned(), 15)]);
    }
}

#[cfg(test)]
mod versions;
