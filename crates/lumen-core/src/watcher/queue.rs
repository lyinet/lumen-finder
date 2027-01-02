//! Session queue shared by successive desktop watchers. Keep the exact event
//! paths for the scanner (including both sides of a rename). A changed folder
//! is a subtree refresh, but a save must not walk its entire parent tree.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const MAX_PENDING: usize = 8_192;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Applied,
    Rescan,
    Failed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BatchResult {
    pub at: u64,
    pub paths: usize,
    pub upserted: usize,
    pub removed: usize,
    pub outcome: Outcome,
}

/// Only counts and outcomes cross the desktop bridge.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct QueueStatus {
    pub revision: u64,
    pub paused: bool,
    pub pending: usize,
    pub folders: usize,
    pub needs_rescan: bool,
    pub processing: bool,
    pub last: Option<BatchResult>,
}

#[derive(Default)]
struct State {
    by_parent: HashMap<PathBuf, HashSet<PathBuf>>,
    status: QueueStatus,
}

impl State {
    fn merge(&mut self, paths: impl Iterator<Item = PathBuf>, lost: bool) {
        self.status.needs_rescan |= lost;
        for path in paths {
            if path.as_os_str().is_empty() {
                continue;
            }
            let dir = path.parent().unwrap_or(&path);
            if self.status.pending == MAX_PENDING {
                if !self
                    .by_parent
                    .get(dir)
                    .is_some_and(|set| set.contains(&path))
                {
                    self.status.needs_rescan = true;
                    break;
                }
                continue;
            }
            if self
                .by_parent
                .entry(dir.to_owned())
                .or_default()
                .insert(path)
            {
                self.status.pending += 1;
            }
        }
        self.status.folders = self.by_parent.len();
    }

    fn changed(&mut self) -> QueueStatus {
        self.status.revision += 1;
        self.status
    }
}

pub(crate) struct Batch {
    pub paths: Vec<PathBuf>,
    pub needs_rescan: bool,
}

#[derive(Clone, Default)]
pub struct ChangeQueue(Arc<Mutex<State>>);

impl ChangeQueue {
    pub fn status(&self) -> QueueStatus {
        self.0.lock().unwrap().status
    }

    pub fn set_paused(&self, paused: bool) -> QueueStatus {
        let mut state = self.0.lock().unwrap();
        if state.status.paused == paused {
            return state.status;
        }
        state.status.paused = paused;
        state.changed()
    }

    /// A retiring watcher can still have paths in its quiet window or native
    /// channel. Hand them to the replacement without starting another write
    /// under the old scope.
    pub(crate) fn preserve(
        &self,
        paths: impl Iterator<Item = PathBuf>,
        lost: bool,
    ) -> Option<QueueStatus> {
        let mut state = self.0.lock().unwrap();
        let before = state.status;
        state.merge(paths, lost);
        (before != state.status).then(|| state.changed())
    }

    /// The watcher calls this on quiet ticks too, so resume needs no new event.
    /// Claiming a batch and checking pause share one lock. Neither filesystem
    /// work nor IPC holds it, even if a scan replaces the watcher mid-batch.
    pub(crate) fn advance(
        &self,
        paths: impl Iterator<Item = PathBuf>,
        lost: bool,
    ) -> (Option<QueueStatus>, Option<Batch>) {
        let mut state = self.0.lock().unwrap();
        let before = state.status;
        state.merge(paths, lost);
        if before.paused
            || before.processing
            || (state.status.pending == 0 && !state.status.needs_rescan)
        {
            return ((before != state.status).then(|| state.changed()), None);
        }

        let paths = state
            .by_parent
            .drain()
            .flat_map(|(_, paths)| paths)
            .collect();
        let needs_rescan = std::mem::take(&mut state.status.needs_rescan);
        state.status.pending = 0;
        state.status.folders = 0;
        state.status.processing = true;
        (
            Some(state.changed()),
            Some(Batch {
                paths,
                needs_rescan,
            }),
        )
    }

    pub(crate) fn finish(
        &self,
        batch: Batch,
        counts: Option<(usize, usize)>,
        volumes_changed: bool,
    ) -> QueueStatus {
        let mut state = self.0.lock().unwrap();
        let paths = batch.paths.len();
        let outcome = match counts {
            None => {
                // Preserve newer events too. Do not retry a failing write
                // every idle tick. The existing full-scan fallback still runs.
                state.merge(batch.paths.into_iter(), batch.needs_rescan);
                state.status.paused = true;
                Outcome::Failed
            }
            Some(_) if batch.needs_rescan || volumes_changed => Outcome::Rescan,
            Some(_) => Outcome::Applied,
        };
        let (upserted, removed) = counts.unwrap_or_default();
        state.status.processing = false;
        state.status.last = Some(BatchResult {
            at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            paths,
            upserted,
            removed,
            outcome,
        });
        state.changed()
    }
}

#[cfg(test)]
#[path = "queue/tests.rs"]
mod tests;
