//! One owner and at most one queued rerun per stage. The UI sees the same
//! revisioned snapshot on startup and on every change, including failures.
use lumen_core::{ContentProgress, ContentReport, ScanProgress, ScanReport, SemanticProgress, SemanticReport};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Job {
    Scan,
    Content,
    Semantic,
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
pub enum Progress {
    Scan(ScanProgress),
    Content(ContentProgress),
    Semantic(SemanticProgress),
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
pub enum Report {
    Scan(ScanReport),
    Content(ContentReport),
    Semantic(SemanticReport),
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    #[default]
    Idle,
    Running,
    Stopping,
    Done,
    Failed,
}

#[derive(Clone, Default, Serialize)]
pub struct Task {
    pub id: u64,
    pub status: Status,
    pub progress: Option<Progress>,
    pub report: Option<Report>,
    #[serde(skip)]
    cancel: Option<Arc<AtomicBool>>,
    #[serde(skip)]
    queued: bool,
}

impl Task {
    pub fn active(&self) -> bool {
        self.cancel.is_some()
    }

    pub fn stop(&mut self) {
        self.queued = false;
        if let Some(cancel) = &self.cancel {
            cancel.store(true, Ordering::Release);
            self.status = Status::Stopping;
        }
    }

    fn start(&mut self) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        *self = Self {
            id: self.id + 1,
            status: Status::Running,
            cancel: Some(cancel.clone()),
            ..Self::default()
        };
        cancel
    }

    /// Decide whether to loop while still holding the same mutex that
    /// accepts requests. Never expose an idle gap or reuse a stopped token.
    pub fn finish(&mut self, report: Option<Report>) -> Option<Arc<AtomicBool>> {
        if self.queued {
            return Some(self.start());
        }
        self.cancel = None;
        self.progress = None;
        self.status = if self.status == Status::Stopping {
            Status::Idle
        } else if report.is_none() {
            Status::Failed
        } else {
            Status::Done
        };
        self.report = report;
        None
    }

    pub fn spawn_failed(&mut self) {
        self.queued = false;
        self.finish(None);
    }
}

#[derive(Clone, Default, Serialize)]
pub struct Tasks {
    pub revision: u64,
    pub stopped: bool,
    pub watch_failed: bool,
    pub scan: Task,
    pub content: Task,
    pub semantic: Task,
}

impl Tasks {
    pub fn task(&mut self, job: Job) -> &mut Task {
        match job {
            Job::Scan => &mut self.scan,
            Job::Content => &mut self.content,
            Job::Semantic => &mut self.semantic,
        }
    }

    pub fn request(&mut self, job: Job, fresh: bool, manual: bool) -> Option<Arc<AtomicBool>> {
        if manual {
            self.stopped = false;
        } else if self.stopped {
            return None;
        }
        let task = self.task(job);
        if task.active() {
            task.queued |= fresh || task.status == Status::Stopping;
            None
        } else {
            Some(task.start())
        }
    }

    pub fn stop(&mut self) {
        self.stopped = true;
        self.scan.stop();
        self.content.stop();
        self.semantic.stop();
    }

    pub fn active(&self) -> bool {
        self.scan.active() || self.content.active() || self.semantic.active()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_cancels_all_owners_and_suppresses_queued_and_late_watch_events() {
        let mut tasks = Tasks::default();
        for job in [Job::Scan, Job::Content, Job::Semantic] {
            assert!(tasks.request(job, true, false).is_some());
            assert!(tasks.request(job, true, false).is_none());
        }
        tasks.stop();
        for job in [Job::Scan, Job::Content, Job::Semantic] {
            let task = tasks.task(job);
            assert!(task.cancel.as_ref().unwrap().load(Ordering::Acquire));
            assert!(task.finish(None).is_none());
            assert!(task.status == Status::Idle);
            assert!(tasks.request(job, true, false).is_none());
        }
        assert!(!tasks.active());
        assert!(tasks.request(Job::Scan, false, true).is_some());
        assert!(!tasks.stopped);
    }

    #[test]
    fn retry_during_shutdown_owns_a_fresh_cancellable_pass() {
        let mut tasks = Tasks::default();
        let first = tasks.request(Job::Semantic, true, false).unwrap();
        tasks.semantic.stop();
        assert!(tasks.request(Job::Semantic, true, false).is_none());
        let second = tasks.semantic.finish(None).unwrap();
        assert!(first.load(Ordering::Acquire));
        assert!(!second.load(Ordering::Acquire));
        assert_eq!(tasks.semantic.id, 2);
        tasks.stop();
        assert!(second.load(Ordering::Acquire));
    }

    #[test]
    fn errors_remain_visible_until_retry_and_join_does_not_queue_a_scan() {
        let mut tasks = Tasks::default();
        tasks.request(Job::Scan, false, true).unwrap();
        assert!(tasks.request(Job::Scan, false, true).is_none());
        assert!(tasks.scan.finish(None).is_none());
        assert!(tasks.scan.status == Status::Failed && !tasks.active());
        tasks.request(Job::Scan, false, true).unwrap();
        assert!(tasks.scan.status == Status::Running);
        tasks.request(Job::Scan, true, true);
        tasks.scan.spawn_failed();
        assert!(tasks.scan.status == Status::Failed && !tasks.active());
    }
}
