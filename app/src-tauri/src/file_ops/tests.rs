use super::transfer::{Batch, Transfers};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

// Use only freshly allocated synthetic files, including a synthetic Trash.
struct Tree(PathBuf);

impl Tree {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "lumen-xfer-{}-{}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        for dir in ["a", "b", "out", "trash"] {
            fs::create_dir(root.join(dir)).unwrap();
        }
        for path in ["a/file.txt", "b/file.txt", "a/two", "b/other"] {
            fs::write(root.join(path), path).unwrap();
            // Finish fixture writes before taking the reviewed mtime/ctime.
            fs::File::open(root.join(path)).unwrap().sync_all().unwrap();
        }
        Self(root)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.path(name)).unwrap()
    }
    fn items(&self, paths: &[&str]) -> Vec<(i64, String)> {
        paths
            .iter()
            .enumerate()
            .map(|(i, p)| (i as i64 + 1, self.path(p).to_str().unwrap().to_owned()))
            .collect()
    }
    fn preview<'a>(
        &self,
        log: &'a mut Transfers,
        paths: &[&str],
        op: &str,
        policy: &str,
    ) -> &'a Batch {
        log.preview(
            self.items(paths),
            self.path("out").to_str().unwrap().into(),
            op,
            policy,
            |_, _| true,
            |_, _| false,
            key,
        )
        .unwrap()
    }
    fn commit<'a>(&self, log: &'a mut Transfers, rev: u64, undo: bool) -> &'a Batch {
        log.commit(
            rev,
            undo,
            |_, _| true,
            |_, _| false,
            |path| {
                super::exclusive(path, &self.path("trash").join(path.file_name().unwrap()))
                    .map_err(|_| "failed")
            },
        )
        .unwrap()
        .0
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}
fn statuses(batch: &Batch) -> Vec<&'static str> {
    batch.rows.iter().map(|r| r.status).collect()
}

#[test]
fn undo_move_then_undo_earlier_copy_keeps_the_original_review_guard() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let copy = disk
        .preview(
            &mut log,
            &["a/file.txt", "a/two", "b/other"],
            "copy",
            "skip",
        )
        .revision;
    assert_eq!(statuses(disk.commit(&mut log, copy, false)), ["done"; 3]);

    // An edit before the second review and an edit after restoration must
    // both survive undo. Only the first copy makes an unchanged round trip.
    fs::write(disk.path("out/two"), "edited before move").unwrap();
    fs::File::open(disk.path("out/two"))
        .unwrap()
        .sync_all()
        .unwrap();
    let moved = log
        .preview(
            disk.items(&["out/file.txt", "out/two", "out/other"]),
            disk.path("b").to_str().unwrap().into(),
            "move",
            "keepBoth",
            |_, _| true,
            |_, _| false,
            key,
        )
        .unwrap()
        .revision;
    assert_eq!(statuses(disk.commit(&mut log, moved, false)), ["done"; 3]);
    assert_eq!(
        statuses(disk.commit(&mut log, moved, true)),
        ["restored"; 3]
    );
    fs::write(disk.path("out/other"), "edited after restore").unwrap();
    assert_eq!(
        statuses(disk.commit(&mut log, copy, true)),
        ["restored", "changed", "changed"],
        "undo must recognize the unchanged copy restored by our own move"
    );
    assert_eq!(disk.read("a/file.txt"), "a/file.txt");
    assert_eq!(disk.read("trash/file.txt"), "a/file.txt");
    assert_eq!(disk.read("out/two"), "edited before move");
    assert_eq!(disk.read("out/other"), "edited after restore");
}

#[test]
fn dry_run_reserves_names_and_undo_protects_changed_copies() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    fs::write(disk.path("out/file.txt"), "existing").unwrap();
    let names = ["a/file.txt", "b/file.txt", "a/two"];
    assert_eq!(
        statuses(disk.preview(&mut log, &names, "copy", "skip")),
        ["conflict", "conflict", "ready"]
    );
    let preview = disk.preview(&mut log, &names, "copy", "keepBoth");
    let rev = preview.revision;
    assert_eq!(preview.rows[0].to, disk.path("out/file (2).txt"));
    assert_eq!(preview.rows[1].to, disk.path("out/file (3).txt"));
    assert_eq!(fs::read_dir(disk.path("out")).unwrap().count(), 1);
    assert!(log.history.is_empty());
    assert_eq!(
        statuses(disk.commit(&mut log, rev, false)),
        ["done", "done", "done"]
    );
    assert_eq!(disk.read("out/file (2).txt"), "a/file.txt");
    assert_eq!(disk.read("out/file (3).txt"), "b/file.txt");
    assert_eq!(disk.read("out/file.txt"), "existing");
    fs::write(disk.path("out/file (2).txt"), "edited copy").unwrap();
    assert_eq!(
        statuses(disk.commit(&mut log, rev, true)),
        ["changed", "restored", "restored"]
    );
    assert_eq!(disk.read("out/file (2).txt"), "edited copy");
    assert_eq!(disk.read("trash/file (3).txt"), "b/file.txt");
    assert_eq!(disk.read("a/file.txt"), "a/file.txt");
    assert!(!disk.path("out/two").exists());
}

#[test]
fn moves_are_exclusive_and_partial_undo_retries_only_remaining_rows() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let batch = disk.preview(
        &mut log,
        &["a/file.txt", "b/file.txt", "a/two", "b/other"],
        "move",
        "skip",
    );
    let rev = batch.revision;
    assert_eq!(statuses(batch), ["ready", "conflict", "ready", "ready"]);
    assert!(log.is_move(rev, false));
    fs::write(disk.path("out/other"), "late occupant").unwrap();
    let (report, changes) = log
        .commit(rev, false, |_, _| true, |_, _| false, |_| panic!())
        .unwrap();
    assert_eq!(statuses(report), ["done", "conflict", "done", "conflict"]);
    assert_eq!(
        changes,
        ["a/file.txt", "out/file.txt", "a/two", "out/two"].map(|name| disk.path(name))
    );
    assert_eq!(disk.read("out/other"), "late occupant");
    assert!(!disk.path("a/file.txt").exists());
    fs::write(disk.path("a/file.txt"), "new occupant").unwrap();
    let other = disk
        .preview(&mut log, &["b/other"], "copy", "keepBoth")
        .revision;
    disk.commit(&mut log, other, false);
    assert_eq!(log.history.len(), 2);
    assert_eq!(
        statuses(disk.commit(&mut log, rev, true)),
        ["conflict", "conflict", "restored", "conflict"]
    );
    assert!(log.history[1].rows[0].undoable);
    assert_eq!(disk.read("a/file.txt"), "new occupant");
    fs::remove_file(disk.path("a/file.txt")).unwrap();
    fs::write(disk.path("out/two"), "unrelated").unwrap();
    assert_eq!(
        statuses(disk.commit(&mut log, rev, true)),
        ["restored", "conflict", "restored", "conflict"]
    );
    assert_eq!(disk.read("a/file.txt"), "a/file.txt");
    assert_eq!(disk.read("out/two"), "unrelated");
    assert!(log
        .commit(rev, true, |_, _| true, |_, _| false, |_| panic!())
        .is_err());
}

#[test]
fn stale_revisions_source_replacements_and_new_conflicts_never_write() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let old = disk.preview(&mut log, &["a/two"], "move", "skip").revision;
    let rev = disk
        .preview(
            &mut log,
            &["a/file.txt", "a/two", "b/other"],
            "copy",
            "keepBoth",
        )
        .revision;
    assert!(log
        .commit(old, false, |_, _| true, |_, _| false, |_| panic!())
        .is_err());
    fs::write(disk.path("a/file.txt"), "changed").unwrap();
    fs::write(disk.path("out/two"), "occupied").unwrap();
    let (result, changes) = log
        .commit(rev, false, |id, _| id != 3, |_, _| false, |_| panic!())
        .unwrap();
    assert_eq!(statuses(result), ["changed", "conflict", "missing"]);
    assert!(changes.is_empty());
    assert_eq!(disk.read("out/two"), "occupied");
    assert!(!disk.path("out/two (2)").exists());
    assert!(log
        .commit(rev, false, |_, _| true, |_, _| false, |_| panic!())
        .is_err());
}

#[test]
fn invalid_input_links_and_swapped_directories_fail_closed() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let out = disk.path("out").to_str().unwrap().to_owned();
    for (paths, folder, op, policy) in [
        (vec![], out.as_str(), "copy", "skip"),
        (vec!["a/two"], "../out", "copy", "skip"),
        (vec!["a/two"], out.as_str(), "copy", "replace"),
        (vec!["a/two"], out.as_str(), "other", "skip"),
    ] {
        assert!(log
            .preview(
                disk.items(&paths),
                folder.into(),
                op,
                policy,
                |_, _| true,
                |_, _| false,
                key
            )
            .is_err());
    }
    symlink(disk.path("a/two"), disk.path("a/link")).unwrap();
    symlink(disk.path("missing"), disk.path("out/file.txt")).unwrap();
    let batch = disk.preview(
        &mut log,
        &[
            "a/link",
            "a/file.txt",
            "a/missing",
            "a/two",
            "a/two",
            "a/../b/other",
        ],
        "move",
        "skip",
    );
    assert_eq!(
        statuses(batch),
        ["missing", "conflict", "missing", "ready", "invalid", "invalid"]
    );
    let rev = batch.revision;
    fs::rename(disk.path("out"), disk.path("old")).unwrap();
    fs::create_dir(disk.path("out")).unwrap();
    assert_eq!(
        disk.commit(&mut log, rev, false).rows[3].status,
        "folderChanged"
    );
    assert_eq!(disk.read("a/two"), "a/two");
}

#[test]
fn list_conflicts_and_failing_trash_preserve_the_undo_record() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let rev = disk.preview(&mut log, &["a/two"], "move", "skip").revision;
    let (report, paths) = log
        .commit(rev, false, |_, _| true, |_, _| true, |_| panic!())
        .unwrap();
    assert_eq!(statuses(report), ["conflict"]);
    assert!(paths.is_empty());
    let rev = disk.preview(&mut log, &["a/two"], "copy", "skip").revision;
    disk.commit(&mut log, rev, false);
    let (report, paths) = log
        .commit(rev, true, |_, _| false, |_, _| false, |_| Err("failed"))
        .unwrap();
    assert_eq!(statuses(report), ["failed"]);
    assert!(paths.is_empty() && report.rows[0].undoable);
    assert_eq!(statuses(disk.commit(&mut log, rev, true)), ["restored"]);
}

fn reviewed(tree: &Tree, paths: &[&str]) -> Vec<(i64, PathBuf, Option<super::Identity>)> {
    tree.items(paths)
        .into_iter()
        .map(|(id, name)| {
            let from = PathBuf::from(name);
            (id, from.clone(), super::identity(&from))
        })
        .collect()
}

#[test]
fn trash_uses_system_names_and_retries_only_conflicts() {
    let tree = Tree::new();
    let mut log = Transfers::default();
    let items = reviewed(&tree, &["a/file.txt", "b/file.txt", "a/two"]);
    let (batch, changed) = log.trash(items, |from| {
        let to = if from == tree.path("a/file.txt") {
            tree.path("trash/file.txt")
        } else if from == tree.path("b/file.txt") {
            tree.path("trash/file 2.txt")
        } else {
            return Err("permission");
        };
        super::exclusive(from, &to).unwrap();
        Ok(Some(to))
    });
    let revision = batch.revision;
    assert_eq!(batch.operation, "trash");
    assert_eq!(changed, [tree.path("a/file.txt"), tree.path("b/file.txt")]);
    assert_eq!(batch.rows[2].status, "permission");
    assert_eq!(tree.read("a/two"), "a/two");
    assert!(!log.is_move(revision, true)); // Never retarget pins into Trash.
    fs::write(tree.path("a/file.txt"), b"occupied").unwrap();
    let batch = tree.commit(&mut log, revision, true);
    assert_eq!(batch.rows[0].status, "conflict");
    assert!(batch.rows[0].undoable);
    assert_eq!(batch.rows[1].status, "restored");
    assert_eq!(tree.read("b/file.txt"), "b/file.txt");
    assert_eq!(tree.read("a/file.txt"), "occupied");
    fs::remove_file(tree.path("a/file.txt")).unwrap();
    let batch = tree.commit(&mut log, revision, true);
    assert!(batch.rows.iter().all(|r| !r.undoable));
    assert_eq!(tree.read("a/file.txt"), "a/file.txt");
    assert_eq!(log.history.len(), 1);
}

#[test]
fn trash_rejects_replacements_and_never_guesses_a_restore_path() {
    let tree = Tree::new();
    let mut log = Transfers::default();
    let items = reviewed(&tree, &["a/file.txt", "b/other", "a/two"]);
    fs::write(tree.path("a/file.txt"), b"changed before confirmation").unwrap();
    let (batch, changed) = log.trash(items, |from| {
        let to = tree.path("trash").join(from.file_name().unwrap());
        super::exclusive(from, &to).unwrap();
        Ok((from != tree.path("a/two")).then_some(to))
    });
    let revision = batch.revision;
    assert_eq!(batch.rows[0].status, "changed");
    assert_eq!(batch.rows[2].status, "manualRestore");
    assert!(!batch.rows[2].undoable);
    assert_eq!(changed.len(), 2);
    fs::write(tree.path("trash/other"), b"edited in Trash").unwrap();
    let batch = tree.commit(&mut log, revision, true);
    assert_eq!(batch.rows[1].status, "changed");
    assert!(!tree.path("b/other").exists());
    assert_eq!(tree.read("trash/other"), "edited in Trash");
    assert_eq!(tree.read("trash/two"), "a/two");
    assert_eq!(tree.read("a/file.txt"), "changed before confirmation");
}

#[test]
fn duplicate_cleanup_logs_partial_moves_and_retries_without_overwriting() {
    let tree = Tree::new();
    let mut log: Transfers = Transfers::default();
    let mut moves = super::transfer::TrashMoves::default();
    let from = tree.path("a/file.txt");
    let kept = tree.path("b/file.txt");
    fs::copy(&kept, &from).unwrap();
    let to = tree.path("trash/file 2.txt");
    moves
        .duplicate(from.to_str().unwrap(), |source| {
            super::exclusive(source, &to).unwrap();
            Ok(Some(to.clone()))
        })
        .unwrap();
    assert_eq!(
        moves.duplicate(tree.path("a/two").to_str().unwrap(), |_| Err("permission")),
        Err("permission")
    );
    let (batch, changed) = log.record_duplicates(moves).unwrap();
    let rev = batch.revision;
    assert_eq!(batch.operation, "duplicates");
    assert_eq!(changed, [from.clone()]);
    assert_eq!(batch.rows[0].to, to);
    assert!(batch.rows[0].undoable);
    assert_eq!(batch.rows[1].status, "permission");
    assert!(!batch.rows[1].undoable);
    assert!(!log.is_move(rev, true));
    assert!(log.record_duplicates(Default::default()).is_none());
    assert_eq!(log.history.len(), 1);
    fs::write(&from, b"new occupant").unwrap();
    assert_eq!(tree.commit(&mut log, rev, true).rows[0].status, "conflict");
    assert_eq!(tree.read("a/file.txt"), "new occupant");
    fs::remove_file(&from).unwrap();
    let (batch, refreshed) = log
        .commit(rev, true, |_, _| false, |_, _| false, |_| panic!())
        .unwrap();
    assert_eq!(refreshed, [from]);
    assert_eq!(batch.rows[0].status, "restored");
    assert_eq!(batch.rows[1].status, "permission");
    assert_eq!(tree.read("a/file.txt"), tree.read("b/file.txt"));
    assert_eq!(tree.read("a/two"), "a/two");
    assert!(!to.exists());
}

#[test]
fn duplicate_cleanup_counts_unlocatable_moves_but_never_restores_edits() {
    let tree = Tree::new();
    let mut log: Transfers = Transfers::default();
    let mut moves = super::transfer::TrashMoves::default();
    for name in ["a/two", "b/other"] {
        moves
            .duplicate(tree.path(name).to_str().unwrap(), |source| {
                let to = tree.path("trash").join(source.file_name().unwrap());
                super::exclusive(source, &to).unwrap();
                Ok((name == "b/other").then_some(to))
            })
            .unwrap();
    }
    let (batch, changed) = log.record_duplicates(moves).unwrap();
    let rev = batch.revision;
    assert_eq!(changed.len(), 2);
    assert_eq!(batch.rows[0].status, "manualRestore");
    assert!(!batch.rows[0].undoable);
    fs::write(tree.path("trash/other"), b"edited in trash").unwrap();
    let batch = tree.commit(&mut log, rev, true);
    assert_eq!(batch.rows[1].status, "changed");
    assert!(!tree.path("b/other").exists());
    assert_eq!(tree.read("trash/other"), "edited in trash");
    assert_eq!(tree.read("trash/two"), "a/two");
}

fn action_origin(stamp: Option<String>) -> super::transfer::CollectionOrigin {
    super::transfer::CollectionOrigin {
        id: "action-test".into(),
        name: Some("Test collection".into()),
        policy: "keepBoth".into(),
        automatic: stamp.is_some(),
        target_stamp: stamp.unwrap_or_default(),
        rule: "test".into(),
    }
}

#[test]
fn collection_action_preview_excludes_outputs_and_records_the_reviewed_copy() {
    let tree = Tree::new();
    let mut log: Transfers = Transfers::default();
    fs::create_dir(tree.path("out/sub")).unwrap();
    fs::write(tree.path("out/sub/child"), "nested").unwrap();
    fs::write(tree.path("out/file.txt"), "occupied").unwrap();
    let preview = log
        .preview_scoped(
            tree.items(&["a/file.txt", "b/file.txt", "out/file.txt", "out/sub/child"]),
            tree.path("out").to_str().unwrap().into(),
            "copy",
            "keepBoth",
            |_, _| true,
            |_, _| false,
            key,
            Some(action_origin(None)),
        )
        .unwrap();
    let revision = preview.revision;
    assert_eq!(
        statuses(preview),
        ["ready", "ready", "inTarget", "inTarget"]
    );
    assert!(!tree.path("out/file (2).txt").exists());
    assert_eq!(tree.read("out/file.txt"), "occupied");
    assert!(log.history.is_empty());
    assert!(log.pending_collection(revision).is_some());
    let batch = tree.commit(&mut log, revision, false);
    assert_eq!(batch.collection.as_ref().unwrap().id, "action-test");
    assert_eq!(statuses(batch), ["done", "done", "inTarget", "inTarget"]);
    assert_eq!(tree.read("out/file (2).txt"), "a/file.txt");
    assert_eq!(tree.read("out/file (3).txt"), "b/file.txt");
    assert!(log.pending_collection(revision).is_none());
    assert_eq!(
        statuses(tree.commit(&mut log, revision, true)),
        ["restored", "restored", "inTarget", "inTarget"]
    );
    assert_eq!(tree.read("out/sub/child"), "nested");
    assert_eq!(tree.read("out/file.txt"), "occupied");
    assert_eq!(tree.read("a/file.txt"), "a/file.txt");
    assert!(!tree.path("out/file (2).txt").exists());
    assert_eq!(log.history.len(), 1);
}

#[test]
fn collection_action_automatic_move_requires_the_same_destination_and_supports_undo() {
    let tree = Tree::new();
    let mut log: Transfers = Transfers::default();
    let target = tree.path("out").to_str().unwrap().to_owned();
    let empty = log
        .preview_scoped(
            Vec::new(),
            target.clone(),
            "move",
            "keepBoth",
            |_, _| true,
            |_, _| false,
            key,
            Some(action_origin(None)),
        )
        .unwrap();
    let stamp = empty.collection.as_ref().unwrap().target_stamp.clone();
    assert!(empty.rows.is_empty());
    let preview = log
        .preview_scoped(
            tree.items(&["a/two"]),
            target.clone(),
            "move",
            "keepBoth",
            |_, _| true,
            |_, _| false,
            key,
            Some(action_origin(Some(stamp.clone()))),
        )
        .unwrap();
    let revision = preview.revision;
    assert_eq!(tree.read("a/two"), "a/two");
    let batch = tree.commit(&mut log, revision, false);
    assert!(batch.collection.as_ref().unwrap().automatic);
    assert_eq!(tree.read("out/two"), "a/two");
    assert!(!tree.path("a/two").exists());
    assert_eq!(
        statuses(tree.commit(&mut log, revision, true)),
        ["restored"]
    );
    assert_eq!(tree.read("a/two"), "a/two");
    fs::rename(tree.path("out"), tree.path("old")).unwrap();
    fs::create_dir(tree.path("out")).unwrap();
    let swapped = log.preview_scoped(
        tree.items(&["a/two"]),
        target,
        "move",
        "keepBoth",
        |_, _| true,
        |_, _| false,
        key,
        Some(action_origin(Some(stamp))),
    );
    assert_eq!(swapped.err(), Some("folderChanged"));
    assert_eq!(log.history.len(), 1);
    assert!(!tree.path("out/two").exists());
}

#[test]
fn metadata_tickets_and_log_keep_undo_private_and_atomic() {
    use super::transfer::journal::Journal;
    use crate::file_tags::{self, Error};
    use serde_json::json;

    let disk = Tree::new();
    let root = &disk.0;
    let mut log = Transfers::<()>::default();
    let mut journal = Journal::new(root);
    let edit = || {
        serde_json::from_value(json!({
            "paths": ["/virtual/a", "/virtual/b", "/virtual/a"],
            "add": ["test-tag"], "remove": [], "note": "synthetic-note",
            "append": true, "color": "purple"
        }))
        .unwrap()
    };
    let ticket = |log: &mut Transfers| {
        let review = log.preview_metadata(root, edit()).unwrap();
        assert_eq!(review["rows"].as_array().unwrap().len(), 2);
        review["ticket"].as_u64().unwrap()
    };
    let change_b = |note: &str| {
        let request =
            json!({"kind":"edit","paths":["/virtual/b"],"add":[],"remove":[],"note":note});
        file_tags::run(root, serde_json::from_value(request).unwrap()).unwrap();
    };
    let cancelled = ticket(&mut log);
    log.discard_metadata(cancelled);
    assert_eq!(
        log.commit_metadata(root, cancelled).err(),
        Some(Error::Stale)
    );
    let previous = ticket(&mut log);
    let stale = ticket(&mut log);
    log.discard_metadata(previous);
    assert_eq!(
        log.commit_metadata(root, previous).err(),
        Some(Error::Stale)
    );
    change_b("original-note");
    assert_eq!(log.commit_metadata(root, stale).err(), Some(Error::Stale));
    assert!(journal.entries(&log).unwrap().is_empty());
    assert!(file_tags::matching_paths(root, "test-tag")
        .unwrap()
        .is_empty());

    let current = ticket(&mut log);
    let view = journal.publish(log.commit_metadata(root, current).unwrap());
    let revision = view["revision"].as_u64().unwrap();
    assert_eq!(view["operation"], "metadata");
    assert_eq!(view["fileCount"], 2);
    assert!(!view.to_string().contains("synthetic-note"));
    assert_eq!(log.commit_metadata(root, current).err(), Some(Error::Stale));
    assert_eq!(
        log.commit(revision, true, |_, _| true, |_, _| false, |_| panic!())
            .err(),
        Some("staleTransfer")
    );
    let db = rusqlite::Connection::open(root.join("operations.sqlite3")).unwrap();
    let raw: String = db
        .query_row("SELECT snapshot FROM operations", [], |r| r.get(0))
        .unwrap();
    for field in [
        "synthetic-note",
        "original-note",
        "test-tag",
        "purple",
        "before",
        "after",
        "ticket",
        "undoable",
    ] {
        assert!(!raw.contains(field));
    }
    let old = Journal::new(root)
        .entries(&Transfers::<()>::default())
        .unwrap();
    assert_eq!(old[0]["historical"], true);
    assert!(old[0].get("revision").is_none());
    change_b("intervening");
    assert_eq!(log.undo_metadata(root, revision).err(), Some(Error::Stale));
    assert_eq!(
        file_tags::matching_paths(root, "test-tag").unwrap().len(),
        2
    );
    change_b("original-note\nsynthetic-note");
    journal.publish(log.undo_metadata(root, revision).unwrap());
    assert_eq!(log.undo_metadata(root, revision).err(), Some(Error::Stale));
    let entries = journal.entries(&log).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["unrestored"], 0);
    assert_eq!(entries[0]["rows"][1]["status"], "restored");
    assert!(file_tags::matching_paths(root, "test-tag")
        .unwrap()
        .is_empty());
}

#[test]
fn operation_log_reopens_without_replaying_tickets_and_rolls_by_batch() {
    use super::transfer::journal::Journal;
    let disk = Tree::new();
    let mut log = Transfers::default();
    let mut journal = Journal::new(&disk.0);
    let copy = disk
        .preview(&mut log, &["a/file.txt", "a/two"], "copy", "skip")
        .revision;
    assert!(journal.entries(&log).unwrap().is_empty());
    let view = journal.publish(disk.commit(&mut log, copy, false));
    assert_eq!(view["fileCount"], 2);
    assert_eq!(view["rows"][0]["undoable"], true);
    let mv = disk
        .preview(&mut log, &["b/other"], "move", "skip")
        .revision;
    journal.publish(disk.commit(&mut log, mv, false));
    journal.publish(disk.commit(&mut log, copy, true));
    assert_eq!(journal.entries(&log).unwrap().len(), 2);
    drop(journal);

    let mut journal = Journal::new(&disk.0);
    let mut log: Transfers = Transfers::default();
    let entries = journal.entries(&log).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["operation"], "move");
    assert_eq!(
        entries[0]["rows"][0]["from"],
        disk.path("b/other").to_str().unwrap()
    );
    assert_eq!(
        entries[0]["rows"][0]["to"],
        disk.path("out/other").to_str().unwrap()
    );
    assert_eq!(entries[1]["rows"][1]["status"], "restored");
    assert_eq!(entries[1]["undoAttempted"], true);
    for entry in entries {
        assert_eq!(entry["historical"], true);
        assert!(entry.get("revision").is_none());
        assert!(entry["rows"][0].get("undoable").is_none());
    }
    for i in 0..21 {
        journal.publish(log.record_integrity("integrityVerify", i.to_string(), vec![]));
    }
    drop(journal);
    let mut journal = Journal::new(&disk.0);
    let entries = journal.entries(&Transfers::<()>::default()).unwrap();
    assert_eq!(entries.len(), 20);
    assert_eq!(entries[0]["target"], "20");
    assert_eq!(entries[19]["target"], "1");
    let db = rusqlite::Connection::open(disk.path("operations.sqlite3")).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM operations", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        20
    );
}

#[test]
fn operation_log_storage_failure_preserves_live_undo() {
    let disk = Tree::new();
    let mut log = Transfers::default();
    let mut journal = super::transfer::journal::Journal::new(&disk.path("a/file.txt"));
    let mv = disk
        .preview(&mut log, &["b/other"], "move", "skip")
        .revision;
    let view = journal.publish(disk.commit(&mut log, mv, false));
    assert_eq!(view["storageFailed"], true);
    assert_eq!(
        journal.entries(&log).unwrap()[0]["rows"][0]["undoable"],
        true
    );
    assert_eq!(disk.commit(&mut log, mv, true).rows[0].status, "restored");
}

#[test]
fn operation_log_partial_undo_preserves_counts_but_never_restores_permissions() {
    use super::transfer::journal::Journal;
    let disk = Tree::new();
    let mut log = Transfers::default();
    let mut journal = Journal::new(&disk.0);
    let rev = disk
        .preview(&mut log, &["a/file.txt", "a/two"], "move", "skip")
        .revision;
    journal.publish(disk.commit(&mut log, rev, false));
    fs::write(disk.path("a/two"), b"occupied").unwrap();
    journal.publish(disk.commit(&mut log, rev, true));
    drop(journal);

    let mut journal = Journal::new(&disk.0);
    let entries = journal.entries(&Transfers::<()>::default()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["unrestored"], 1);
    assert_eq!(entries[0]["rows"][0]["status"], "restored");
    assert_eq!(entries[0]["rows"][1]["status"], "conflict");
    assert!(entries[0]["rows"][1].get("undoable").is_none());
    assert_eq!(disk.read("a/two"), "occupied");
}

#[test]
fn operation_log_superseded_rename_keeps_partial_undo_result() {
    use super::transfer::journal::Journal;
    let disk = Tree::new();
    let mut log = Transfers::<()>::default();
    let mut journal = Journal::new(&disk.0);
    let row = |name: &str, status, retry| {
        (
            disk.path(name),
            disk.path(&format!("{name}.new")),
            status,
            retry,
        )
    };
    let first = log
        .record_rename(
            7,
            false,
            vec![
                row("a/file.txt", "done", true),
                row("a/two", "done", true),
                row("b/file.txt", "conflict", false),
            ],
        )
        .unwrap();
    journal.publish(first);
    // The original conflict never moved. Only one of the two successful
    // renames failed to restore, even though both rows now say "conflict".
    let partial = log
        .record_rename(
            7,
            true,
            vec![
                row("a/file.txt", "restored", false),
                row("a/two", "conflict", true),
                row("b/file.txt", "conflict", false),
            ],
        )
        .unwrap();
    assert_eq!(journal.publish(partial)["unrestored"], 1);
    let newer = log
        .record_rename(8, false, vec![row("b/other", "done", true)])
        .unwrap();
    journal.publish(newer);
    let live = journal.entries(&log).unwrap();
    assert_eq!(live[0]["rows"][0]["undoable"], true);
    assert!(live[1]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["undoable"] == false));
    assert_eq!(live[1]["unrestored"], 1);
    drop(journal);
    let older = Journal::new(&disk.0)
        .entries(&Transfers::<()>::default())
        .unwrap();
    assert_eq!(older[1]["unrestored"], live[1]["unrestored"]);
    assert!(older[1].get("renameRevision").is_none());
}
