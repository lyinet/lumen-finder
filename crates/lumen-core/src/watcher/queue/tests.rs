use super::*;

fn tick(queue: &ChangeQueue, paths: &[&str]) -> Option<Batch> {
    queue.advance(paths.iter().map(PathBuf::from), false).1
}

#[test]
fn idle_and_repeated_commands_do_not_publish_changes() {
    let queue = ChangeQueue::default();
    assert_eq!(queue.status(), QueueStatus::default());
    assert!(queue.advance(std::iter::empty(), false).0.is_none());
    let paused = queue.set_paused(true);
    assert_eq!(queue.set_paused(true), paused);
    assert!(tick(&queue, &[]).is_none());
    let resumed = queue.set_paused(false);
    assert!(!resumed.paused && resumed.revision > paused.revision);
    assert!(tick(&queue, &[]).is_none());
    assert_eq!(queue.status(), resumed);
}

#[test]
fn duplicate_paths_merge_across_ticks_and_watcher_replacement() {
    let queue = ChangeQueue::default();
    queue.set_paused(true);
    assert!(tick(&queue, &["/v/one/a", "/v/one/a", "/v/one/b"]).is_none());
    let before = queue.status();
    assert_eq!((before.folders, before.pending), (1, 2));
    assert!(tick(&queue, &["/v//one/./a", "/v/one/b/"]).is_none());
    assert_eq!(queue.status(), before);
    // Preserve both sides of renames, case-sensitive siblings and a changed
    // directory with its own child. The scanner resolves today's disk state.
    assert!(tick(&queue, &["/v/one/A", "/v/one", "/v/one-old/b"]).is_none());
    let replacement = queue.clone();
    assert_eq!(
        (replacement.status().folders, replacement.status().pending),
        (3, 5)
    );
    replacement.set_paused(false);
    let batch = tick(&replacement, &[]).unwrap();
    assert_eq!(batch.paths.len(), 5);
    assert!(batch.paths.contains(&PathBuf::from("/v/one")));
    assert!(queue.status().processing);
    let done = replacement.finish(batch, Some((3, 1)), false);
    assert!(!done.processing);
    assert_eq!((done.pending, done.folders), (0, 0));
    let last = done.last.unwrap();
    assert_eq!(last.outcome, Outcome::Applied);
    assert_eq!((last.paths, last.upserted, last.removed), (5, 3, 1));
    assert_eq!(queue.status(), done);
}

#[test]
fn retiring_watcher_keeps_quiet_window_and_channel_without_claiming_work() {
    let queue = ChangeQueue::default();
    let replacement = queue.clone();
    let window = [PathBuf::from("/v/a")];
    let tail = [PathBuf::from("/v/a"), PathBuf::from("/v/b"), PathBuf::new()];
    let saved = queue
        .preserve(window.into_iter().chain(tail), true)
        .unwrap();
    assert!(!saved.processing && saved.needs_rescan);
    assert_eq!((saved.pending, saved.folders), (2, 1));
    assert!(queue
        .preserve([PathBuf::new()].into_iter(), false)
        .is_none());
    let batch = tick(&replacement, &[]).unwrap();
    assert_eq!(batch.paths.len(), 2);
    assert!(batch.needs_rescan);
    replacement.finish(batch, Some((1, 1)), false);
    assert!(tick(&replacement, &[]).is_none());
}

#[test]
fn pause_during_apply_keeps_new_events_for_the_next_batch() {
    let queue = ChangeQueue::default();
    let batch = tick(&queue, &["/v/a"]).unwrap();
    assert!(tick(&queue, &["/v/a", "/v/b"]).is_none());
    queue.set_paused(true);
    let status = queue.finish(batch, Some((1, 0)), false);
    assert!(status.paused);
    assert_eq!(status.pending, 2);
    assert!(tick(&queue, &[]).is_none());
    queue.set_paused(false);
    let next = tick(&queue, &[]).unwrap();
    assert_eq!(next.paths.len(), 2);
    let done = queue.finish(next, Some((0, 0)), false);
    assert_eq!(done.last.unwrap().outcome, Outcome::Applied);
    assert!(tick(&queue, &[]).is_none());
}

#[test]
fn failed_write_pauses_and_requeues_without_a_retry_loop() {
    let queue = ChangeQueue::default();
    let batch = tick(&queue, &["/v/a", "/v/b"]).unwrap();
    assert!(tick(&queue, &["/v/b", "/w/c"]).is_none());
    let failed = queue.finish(batch, None, false);
    assert!(failed.paused && !failed.processing);
    assert_eq!(failed.last.unwrap().outcome, Outcome::Failed);
    assert_eq!((failed.pending, failed.folders), (3, 2));
    assert!(tick(&queue, &[]).is_none());
    assert_eq!(queue.status(), failed);
    queue.set_paused(false);
    let retry = tick(&queue, &[]).unwrap();
    let done = queue.finish(retry, Some((2, 1)), false);
    assert_eq!(done.last.unwrap().outcome, Outcome::Applied);
    assert_eq!(done.pending, 0);
}

#[test]
fn overflow_and_pathless_loss_survive_pause_until_reconciliation() {
    let queue = ChangeQueue::default();
    queue.set_paused(true);
    queue.advance(
        (0..MAX_PENDING).map(|i| PathBuf::from(format!("/v/{i}"))),
        false,
    );
    assert!(tick(&queue, &["/v/0"]).is_none());
    assert!(!queue.status().needs_rescan);
    assert!(tick(&queue, &["/v/overflow"]).is_none());
    assert!(queue.status().needs_rescan);
    assert_eq!(queue.status().pending, MAX_PENDING);
    queue.set_paused(false);
    let batch = tick(&queue, &[]).unwrap();
    assert!(batch.needs_rescan);
    assert_eq!(
        queue
            .finish(batch, Some((0, 0)), false)
            .last
            .unwrap()
            .outcome,
        Outcome::Rescan
    );
    queue.set_paused(true);
    queue.advance(std::iter::empty(), true);
    assert!(queue.status().needs_rescan);
    queue.set_paused(false);
    let gap = tick(&queue, &[]).unwrap();
    assert!(gap.paths.is_empty() && gap.needs_rescan);
    queue.finish(gap, Some((0, 0)), false);
    assert!(tick(&queue, &[]).is_none());
    let drive = tick(&queue, &["/Volumes/Virtual"]).unwrap();
    assert_eq!(
        queue
            .finish(drive, Some((0, 0)), true)
            .last
            .unwrap()
            .outcome,
        Outcome::Rescan
    );
}
