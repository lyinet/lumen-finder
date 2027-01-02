//! Live incremental updates. On macOS `notify` sits on FSEvents, so watching a
//! whole home folder costs one stream, not a handle per directory. Events are
//! coalesced for a short quiet period, then applied in bounded transactions.

use crate::config::Config;
use crate::index::Index;
use crate::scanner::apply_paths;
use anyhow::{anyhow, Result};
use notify::{RecursiveMode, Watcher as _};
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

pub mod queue;
use queue::{Batch, ChangeQueue, QueueStatus, MAX_PENDING};

// Keep the idle wake rate for sleep/loss checks. Only an active batch
// needs a short quiet period, and a steady stream must not reset its age.
const IDLE: Duration = Duration::from_millis(700);
// Repeated notifications for one save can settle sooner. As soon as a
// second path arrives, keep the longer window for renames and bulk copies.
const SINGLE_QUIET: Duration = Duration::from_millis(25);
const QUIET: Duration = Duration::from_millis(100);
const MAX_HOLD: Duration = Duration::from_millis(700);
// A wall-clock gap this large means the process was very likely asleep, or
// the watcher thread was suspended while the Mac changed state. FSEvents can
// coalesce away changes made during that gap, so ask the scanner to reconcile
// the authoritative roots once the thread is running again.
const SLEEP_GAP: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
pub struct ChangeBatch {
    pub upserted: usize,
    pub removed: usize,
    /// Documents whose words were (re)read after this batch.
    pub content_read: u64,
    /// Per-file extraction failures from the inline watcher pass. The app
    /// queues a visible background retry when this is non-zero.
    pub content_failed: u64,
    /// A drive was plugged in or ejected, or a sync folder appeared in or
    /// left ~/Library/CloudStorage: the app rescans to pick it up.
    pub volumes_changed: bool,
    /// The native event stream lost events, or a batch could not be applied.
    pub needs_rescan: bool,
    /// More documents arrived than one batch reads (a big folder moved in):
    /// the app starts a background reading pass for the rest.
    pub content_left: bool,
}

pub struct Watcher {
    stop: Arc<AtomicBool>,
    /// Wakes the thread out of its quiet-period wait when stopping.
    wake: crossbeam_channel::Sender<PathBuf>,
    /// Closed (disconnected) when the thread has finished.
    done: crossbeam_channel::Receiver<()>,
    _inner: notify::RecommendedWatcher,
    thread: Option<std::thread::JoinHandle<()>>,
}

struct QueueMonitor {
    queue: ChangeQueue,
    publish: Box<dyn Fn(QueueStatus) + Send>,
}

/// Which drives coming or going call for a rescan: any drive when external
/// drives are indexed, otherwise the drives a configured root lives on. Only
/// the first case used to watch /Volumes, so a root on a drive that was
/// unplugged at launch stayed offline after the drive came back, until the
/// next launch.
pub(crate) struct DriveWatch {
    all: bool,
    drives: Vec<PathBuf>,
}

impl DriveWatch {
    pub(crate) fn new(cfg: &Config) -> DriveWatch {
        let drives = cfg.roots.iter().filter_map(|r| crate::config::volume_root(r)).collect();
        DriveWatch { all: cfg.include_external, drives }
    }

    fn any(&self) -> bool {
        self.all || !self.drives.is_empty()
    }

    /// `path` is an event's path: a drive mounted or ejected shows up as an
    /// event on /Volumes/<name>.
    pub(crate) fn matters(&self, path: &std::path::Path) -> bool {
        // Compared by precomposed form, as macOS compares names: the root's
        // drive name and the event's may be spelled in different forms.
        let same = |d: &PathBuf| d == path || matches!((d.to_str(), path.to_str()), (Some(a), Some(b)) if crate::nfc(a) == crate::nfc(b));
        if path == std::path::Path::new(crate::config::VOLUMES) {
            // Some FSEvents versions report the watched directory itself for
            // a mount transition. Non-recursive watching keeps this from
            // matching ordinary file changes below the directory.
            return self.any();
        }
        path.parent() == Some(std::path::Path::new(crate::config::VOLUMES)) && (self.all || self.drives.iter().any(same))
    }
}

/// Sync folders coming or going in ~/Library/CloudStorage (v0.9): a service
/// signed in to (or out of) while Lumen runs adds (or removes) a folder there,
/// which is a new root, like a drive plugged in. Its files were never picked
/// up until the next launch.
pub(crate) struct StorageWatch {
    /// ~/Library/CloudStorage, when sync folders are indexed.
    dir: Option<PathBuf>,
    /// Folders the user excluded: one of them appearing changes nothing.
    excluded: Vec<PathBuf>,
}

impl StorageWatch {
    pub(crate) fn new(cfg: &Config) -> StorageWatch {
        let dir = if cfg.include_cloud_storage { crate::config::cloud_storage() } else { None };
        StorageWatch { dir, excluded: cfg.excluded_paths.clone() }
    }

    /// `path` is an event's path: a folder directly in ~/Library/CloudStorage
    /// (created, removed or renamed; hidden ones are the providers' own
    /// bookkeeping, and excluded ones stay out anyway).
    pub(crate) fn matters(&self, path: &std::path::Path) -> bool {
        let Some(dir) = &self.dir else { return false };
        if path.parent() != Some(dir.as_path()) {
            return false;
        }
        let hidden = path.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(true);
        // Gone now (removed or renamed away), or a real folder: a file
        // dropped next to the sync folders is not one.
        let folder = !path.exists() || path.is_dir();
        !hidden && folder && !self.excluded.iter().any(|e| path.starts_with(e))
    }

    /// The folder to watch for them when no root covers it already (home
    /// not scanned, only chosen folders).
    fn needs_own_watch(&self, roots: &[PathBuf]) -> Option<&PathBuf> {
        let dir = self.dir.as_ref()?;
        (dir.is_dir() && !roots.iter().any(|r| dir.starts_with(r))).then_some(dir)
    }
}

/// How long stopping waits for a batch being written before letting the
/// thread finish on its own (it stops at the next file).
const STOP_WAIT: Duration = Duration::from_secs(1);

fn enqueue(tx: &crossbeam_channel::Sender<PathBuf>, lost: &AtomicBool, paths: Vec<PathBuf>) {
    for path in paths {
        if tx.try_send(path).is_err() {
            lost.store(true, Ordering::Release);
            break;
        }
    }
}

fn sleep_gap_elapsed(last: std::time::SystemTime, now: std::time::SystemTime) -> bool {
    now.duration_since(last).is_ok_and(|elapsed| elapsed >= SLEEP_GAP)
}

fn receive_wait(age: Option<Duration>, paths: usize) -> Duration {
    match age {
        None => IDLE,
        Some(age) => {
            let quiet = if paths == 1 { SINGLE_QUIET } else { QUIET };
            quiet.min(MAX_HOLD.saturating_sub(age))
        }
    }
}

// Return false on shutdown. On a quiet idle tick the caller still checks
// the loss flag: a native rescan request may have arrived without a path.
fn collect_batch(
    rx: &crossbeam_channel::Receiver<PathBuf>,
    stop: &AtomicBool,
    lost: &AtomicBool,
    last_tick: &mut SystemTime,
    pending: &mut HashSet<PathBuf>,
) -> bool {
    let mut first: Option<Instant> = None;
    while !stop.load(Ordering::Relaxed) {
        let wait = receive_wait(first.map(|t| t.elapsed()), pending.len());
        if wait.is_zero() {
            return true;
        }
        let received = rx.recv_timeout(wait);
        let now = SystemTime::now();
        if stop.load(Ordering::Relaxed) {
            // A real event may have won the race with the empty wake path.
            if let Ok(path) = received {
                pending.insert(path);
            }
            return false;
        }
        let last_wake = std::mem::replace(last_tick, now);
        if sleep_gap_elapsed(last_wake, now) {
            lost.store(true, Ordering::Release);
        }
        match received {
            Ok(path) => {
                first.get_or_insert_with(Instant::now);
                pending.insert(path);
                if pending.len() >= MAX_PENDING {
                    return true;
                }
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => return true,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => return false,
        }
    }
    false
}

impl Watcher {
    pub fn start(
        index: &Index,
        cfg: &Config,
        on_change: impl Fn(ChangeBatch) + Send + 'static,
    ) -> Result<Watcher> {
        Self::start_inner(index, cfg, false, None, on_change)
    }

    /// Deliver metadata promptly. The caller schedules pending extraction
    /// under the same progress, cancellation and power policy as a scan.
    pub fn start_deferred(
        index: &Index,
        cfg: &Config,
        on_change: impl Fn(ChangeBatch) + Send + 'static,
    ) -> Result<Watcher> {
        Self::start_inner(index, cfg, true, None, on_change)
    }

    /// Keep the desktop's pending changes and pause control across restarts.
    /// The active watcher's current filters are applied at dequeue time.
    pub fn start_queued(
        index: &Index,
        cfg: &Config,
        queue: ChangeQueue,
        publish: impl Fn(QueueStatus) + Send + 'static,
        on_change: impl Fn(ChangeBatch) + Send + 'static,
    ) -> Result<Watcher> {
        let monitor = QueueMonitor { queue, publish: Box::new(publish) };
        Self::start_inner(index, cfg, true, Some(monitor), on_change)
    }

    fn start_inner(
        index: &Index,
        cfg: &Config,
        defer_content: bool,
        monitor: Option<QueueMonitor>,
        on_change: impl Fn(ChangeBatch) + Send + 'static,
    ) -> Result<Watcher> {
        let (tx, rx) = crossbeam_channel::bounded::<PathBuf>(MAX_PENDING);
        let lost = Arc::new(AtomicBool::new(false));
        let signal = lost.clone();
        let wake = tx.clone();
        let (done_tx, done) = crossbeam_channel::bounded::<()>(0);
        let mut inner = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            match res {
                Ok(ev) if !ev.need_rescan() => {
                    if !ev.kind.is_access() {
                        enqueue(&tx, &signal, ev.paths);
                    }
                }
                // FSEvents may report loss with no path at all. The
                // consumer also checks the flag on quiet timeouts.
                _ => signal.store(true, Ordering::Release),
            }
        })?;
        let roots = cfg.effective_roots();
        let mut watched = 0usize;
        for r in &roots {
            match inner.watch(r, RecursiveMode::Recursive) {
                Ok(()) => watched += 1,
                Err(e) => log::warn!("cannot watch {}: {e}", r.display()),
            }
        }
        let volumes = PathBuf::from(crate::config::VOLUMES);
        let drives = DriveWatch::new(cfg);
        if drives.any() && volumes.is_dir() {
            match inner.watch(&volumes, RecursiveMode::NonRecursive) {
                Ok(()) => watched += 1,
                Err(e) => log::warn!("cannot watch {}: {e}", volumes.display()),
            }
        }
        let storage = StorageWatch::new(cfg);
        if let Some(dir) = storage.needs_own_watch(&roots) {
            match inner.watch(dir, RecursiveMode::NonRecursive) {
                Ok(()) => watched += 1,
                Err(e) => log::warn!("cannot watch {}: {e}", dir.display()),
            }
        }
        if watched == 0 {
            return Err(anyhow!("file watcher has no reachable roots"));
        }
        let content = cfg.content_search;
        let enabled = index.content_search.clone();
        let ocr_enabled = index.ocr_enabled.clone();
        let filter = cfg.filter_for(&roots);
        let mut conn = index.writer()?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let thread = std::thread::spawn(move || {
            let _done = done_tx;
            let mut pending: HashSet<PathBuf> = HashSet::new();
            let mut last_wake = SystemTime::now();
            while collect_batch(&rx, &stop2, &lost, &mut last_wake, &mut pending) {
                let lost_events = lost.swap(false, Ordering::AcqRel);
                let batch = if let Some(monitor) = &monitor {
                    let (status, batch) = monitor.queue.advance(pending.drain(), lost_events);
                    if let Some(status) = status {
                        (monitor.publish)(status);
                    }
                    let Some(batch) = batch else { continue };
                    batch
                } else {
                    if pending.is_empty() && !lost_events {
                        continue;
                    }
                    Batch { paths: pending.drain().collect(), needs_rescan: lost_events }
                };
                let needs_rescan = batch.needs_rescan;
                let volumes_changed = batch.paths.iter().any(|p| drives.matters(p) || storage.matters(p));
                let result = apply_paths(&mut conn, &batch.paths, &filter, &roots);
                if let Some(monitor) = &monitor {
                    (monitor.publish)(monitor.queue.finish(batch, result.as_ref().ok().copied(), volumes_changed));
                }
                match result {
                    Ok((upserted, removed)) if upserted + removed > 0 || volumes_changed || needs_rescan => {
                        let (mut content_read, mut content_failed, mut content_left) = (0, 0, false);
                        let pending = content && enabled.load(Ordering::Acquire) && upserted > 0 && !needs_rescan && !volumes_changed;
                        if defer_content && upserted > 0 {
                            content_left = pending;
                            // Only inline extraction needs this connection's list of touched ids.
                            let _ = conn.execute("DELETE FROM temp.lumen_touched", []);
                        } else if pending {
                            // Stopping the watcher stops its reading too: an
                            // image's OCR can take a minute, and restarting
                            // the watcher used to wait for every one of them.
                            match crate::content::index_pending(&mut conn, &stop2, &enabled, &ocr_enabled, false, None, |_| {}) {
                                Ok((r, _)) => (content_read, content_failed, content_left) = (r.read, r.failed, r.left),
                                Err(e) => {
                                    log::warn!("content update failed: {e}");
                                    content_failed = 1;
                                }
                            }
                        }
                        on_change(ChangeBatch { upserted, removed, content_read, content_failed, volumes_changed, needs_rescan, content_left })
                    }
                    Ok(_) => {}
                    Err(e) => {
                        log::warn!("watcher apply failed: {e}");
                        on_change(ChangeBatch {
                            upserted: 0,
                            removed: 0,
                            content_read: 0,
                            content_failed: 0,
                            volumes_changed,
                            needs_rescan: true,
                            content_left: false,
                        });
                    }
                }
            }
            if let Some(monitor) = monitor {
                // Limit the drain even if the native producer is still active.
                let tail = pending.into_iter().chain(rx.try_iter().take(MAX_PENDING));
                if let Some(status) = monitor.queue.preserve(tail, lost.load(Ordering::Acquire)) {
                    (monitor.publish)(status);
                }
            }
        });
        Ok(Watcher { stop, wake, done, _inner: inner, thread: Some(thread) })
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.wake.try_send(PathBuf::new());
        if let Some(t) = self.thread.take() {
            // Never block the caller (the app's restart, a settings change)
            // on a document still being parsed: wait briefly, then let the
            // thread end by itself.
            if let Err(crossbeam_channel::RecvTimeoutError::Disconnected) = self.done.recv_timeout(STOP_WAIT) {
                let _ = t.join();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn overflowing_the_path_queue_requests_reconciliation() {
        let (tx, rx) = crossbeam_channel::bounded(1);
        let lost = AtomicBool::new(false);
        enqueue(&tx, &lost, vec![PathBuf::from("a"), PathBuf::from("b")]);
        assert!(lost.swap(false, Ordering::AcqRel));
        assert_eq!(rx.try_recv().unwrap(), PathBuf::from("a"));
        enqueue(&tx, &lost, vec![PathBuf::from("c")]);
        assert!(!lost.load(Ordering::Acquire));
        assert_eq!(rx.try_recv().unwrap(), PathBuf::from("c"));
    }

    #[test]
    fn an_event_storm_is_bounded_and_requests_reconciliation() {
        let (tx, rx) = crossbeam_channel::bounded(32);
        let lost = AtomicBool::new(false);
        enqueue(
            &tx,
            &lost,
            (0..100_000).map(|n| PathBuf::from(format!("file-{n}"))).collect(),
        );
        assert!(lost.load(Ordering::Acquire), "a full queue must never silently drop an event storm");
        assert_eq!(rx.try_iter().count(), 32, "the queue remains bounded after the storm");
    }

    #[test]
    fn a_sleep_sized_wall_clock_gap_requests_reconciliation() {
        let now = std::time::SystemTime::now();
        assert!(sleep_gap_elapsed(now - SLEEP_GAP, now));
        assert!(!sleep_gap_elapsed(now - Duration::from_secs(29), now));
        assert!(!sleep_gap_elapsed(now, now - Duration::from_secs(1)));
    }

    #[test]
    fn drive_with_a_root_is_watched_without_external_drives() {
        let cfg = Config { roots: vec![PathBuf::from("/Users/a"), PathBuf::from("/Volumes/Passport/Movies")], include_external: false, ..Config::default() };
        let d = DriveWatch::new(&cfg);
        assert!(d.any());
        assert!(d.matters(Path::new("/Volumes")));
        assert!(d.matters(Path::new("/Volumes/Passport")));
        assert!(!d.matters(Path::new("/Volumes/Other")));
        assert!(!d.matters(Path::new("/Volumes/Passport/Movies/a.mp4")));
        let cfg = Config { roots: vec![PathBuf::from("/Users/a")], include_external: false, ..Config::default() };
        assert!(!DriveWatch::new(&cfg).any());
        let cfg = Config { roots: vec![PathBuf::from("/Users/a")], include_external: true, ..Config::default() };
        assert!(DriveWatch::new(&cfg).matters(Path::new("/Volumes/Other")));
    }

    #[test]
    fn drive_name_matches_in_either_unicode_form() {
        // The folder picker hands back one spelling of "Données", FSEvents
        // reports the mount in the other.
        let cfg = Config { roots: vec![PathBuf::from("/Volumes/Donne\u{301}es/Photos")], include_external: false, ..Config::default() };
        assert!(DriveWatch::new(&cfg).matters(Path::new("/Volumes/Donn\u{e9}es")));
    }
}

#[cfg(test)]
mod incremental;
