use super::super::content;
use super::*;
use std::os::unix::fs::symlink;
use std::time::{Duration, UNIX_EPOCH};

fn pair() -> (PathBuf, PathBuf) {
    let root = private_dir(&std::env::temp_dir(), "lumen-sync-test-")
        .unwrap()
        .root;
    let a = root.join("a");
    let b = root.join("b");
    fs::create_dir(&a).unwrap();
    fs::create_dir(&b).unwrap();
    (a, b)
}

fn put(root: &Path, rel: &str, text: &str, secs: u64) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, text).unwrap();
    let f = fs::File::open(path).unwrap();
    f.sync_all().unwrap();
    f.set_modified(UNIX_EPOCH + Duration::new(secs, 12345))
        .unwrap();
}

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn undo(log: &mut Transfers, rev: u64) -> &Batch {
    log.commit(
        rev,
        true,
        |_, _| false,
        |_, _| false,
        |_| panic!("never discard"),
    )
    .unwrap()
    .0
}

#[test]
fn compare_copy_and_undo_exact_tree() {
    let (a, b) = pair();
    for (name, text, time) in [
        ("new/sub/文.txt", "text", 20),
        ("older", "old", 10),
        ("same", "same", 10),
        ("tie", "longer", 10),
        ("update", "new", 20),
    ] {
        put(&a, name, text, time);
    }
    for (name, text, time) in [
        ("keep", "local", 10),
        ("older", "keep me", 20),
        ("same", "same", 10),
        ("tie", "short", 10),
        ("update", "old", 10),
    ] {
        put(&b, name, text, time);
    }
    let before = identity(&b.join("update")).unwrap();
    let mut p = Planner::default();
    let plan = p.preview(a.clone(), b.clone()).unwrap();
    assert_eq!(
        plan.rows
            .iter()
            .map(|e| (e.relative.to_str().unwrap(), e.kind))
            .collect::<Vec<_>>(),
        [
            ("keep", "targetOnly"),
            ("new/sub/文.txt", "sourceOnly"),
            ("older", "targetNewer"),
            ("same", "same"),
            ("tie", "conflict"),
            ("update", "newer")
        ]
    );
    assert!(!b.join("new").exists());
    assert_eq!(identity(&b.join("update")), Some(before));
    let rev = plan.revision;
    let mut log = Transfers::default();
    let (batch, changed) = p.commit(rev, &mut log).unwrap();
    let ticket = batch.revision;
    let vault = batch.recovery_path().unwrap().to_owned();
    assert_eq!(
        batch.rows.iter().map(|r| r.status).collect::<Vec<_>>(),
        [
            "targetOnly",
            "done",
            "targetNewer",
            "same",
            "conflict",
            "done"
        ]
    );
    assert_eq!(changed, [b.join("new/sub/文.txt"), b.join("update")]);
    assert_eq!(read(&b, "new/sub/文.txt"), "text");
    assert_eq!(read(&b, "update"), "new");
    assert_eq!(read(&b, "older"), "keep me");
    assert_eq!(read(&b, "tie"), "short");
    assert_eq!(read(&vault, "originals/update"), "old");
    assert_eq!(p.commit(rev, &mut log).err(), Some("stale"));
    assert_eq!(
        p.preview(a.clone(), b.clone())
            .unwrap()
            .rows
            .iter()
            .filter(|e| e.kind == "same")
            .count(),
        3
    );
    assert_eq!(
        undo(&mut log, ticket)
            .rows
            .iter()
            .filter(|r| r.status == "restored")
            .count(),
        2
    );
    assert_eq!(
        content(identity(&b.join("update")).unwrap()),
        content(before)
    );
    assert!(!b.join("new").exists());
    assert_eq!(read(&b, "update"), "old");
    assert_eq!(read(&b, "keep"), "local");
    assert_eq!(read(&vault, "copies/update"), "new");
    assert_eq!(read(&a, "new/sub/文.txt"), "text");
}

#[test]
fn changed_files_and_parent_swaps_are_never_published() {
    let (a, b) = pair();
    for file in ["add", "edit", "swap/child", "update"] {
        put(&a, file, "source", 30);
    }
    put(&b, "update", "old", 10);
    fs::create_dir(b.join("swap")).unwrap();
    let mut p = Planner::default();
    let rev = p.preview(a.clone(), b.clone()).unwrap().revision;
    put(&b, "add", "late", 10);
    put(&b, "update", "changed", 20);
    put(&a, "edit", "edited", 30);
    fs::rename(b.join("swap"), b.join("original")).unwrap();
    symlink(&a, b.join("swap")).unwrap();
    let mut log = Transfers::<()>::default();
    let (batch, changed) = p.commit(rev, &mut log).unwrap();
    assert!(changed.is_empty());
    assert_eq!(
        batch.rows.iter().map(|r| r.status).collect::<Vec<_>>(),
        ["conflict", "changed", "folderChanged", "changed"]
    );
    assert_eq!(read(&b, "add"), "late");
    assert_eq!(read(&b, "update"), "changed");
    assert!(!a.join("child").exists());
}

#[test]
fn undo_skips_later_edits_and_tampered_backups() {
    let (a, b) = pair();
    put(&a, "new", "A", 20);
    put(&a, "updated", "B", 20);
    put(&b, "updated", "C", 10);
    let mut p = Planner::default();
    let rev = p.preview(a, b.clone()).unwrap().revision;
    let mut log = Transfers::default();
    let (batch, _) = p.commit(rev, &mut log).unwrap();
    let ticket = batch.revision;
    put(batch.recovery_path().unwrap(), "originals/updated", "X", 10);
    put(&b, "new", "Y", 20);
    assert!(undo(&mut log, ticket)
        .rows
        .iter()
        .all(|r| r.status == "changed"));
    assert_eq!(read(&b, "new"), "Y");
    assert_eq!(read(&b, "updated"), "B");
}

#[test]
fn overlapping_roots_type_conflicts_and_links_are_blocked() {
    let (a, b) = pair();
    put(&a, "sub/file", "a", 20);
    put(&a, "other", "b", 20);
    put(&b, "other/file", "c", 20);
    symlink(&a, b.join("sub")).unwrap();
    let mut p = Planner::default();
    assert_eq!(p.preview(a.clone(), a.join("sub")).err(), Some("overlap"));
    assert_eq!(p.preview(a.clone(), a.clone()).err(), Some("overlap"));
    let plan = p.preview(a, b).unwrap();
    assert!(plan
        .rows
        .iter()
        .all(|e| matches!(e.kind, "conflict" | "targetOnly")));
    assert_eq!(
        plan.rows
            .iter()
            .find(|e| e.relative == Path::new("sub/file"))
            .unwrap()
            .kind,
        "conflict"
    );
    assert!(
        serde_json::from_str::<Request>(r#"{"action":"commit","revision":1,"target":"/x"}"#)
            .is_err()
    );
}

#[test]
fn conflicts_known_at_commit_do_not_leave_source_copies_in_recovery() {
    let (a, b) = pair();
    let skipped = ["add", "blocked/sub/file", "update"];
    for name in skipped {
        put(&a, name, "source", 30);
    }
    put(&a, "ok/sub/file", "allowed", 30);
    put(&b, "update", "old", 10);
    let mut planner = Planner::default();
    let revision = planner.preview(a.clone(), b.clone()).unwrap().revision;

    put(&b, "add", "created later", 40);
    put(&b, "update", "edited later", 40);
    fs::create_dir(b.join("blocked")).unwrap();
    let mut log = Transfers::<()>::default();
    let (batch, changed) = planner.commit(revision, &mut log).unwrap();
    assert_eq!(changed, [b.join("ok/sub/file")]);
    assert_eq!(
        batch.rows.iter().map(|r| r.status).collect::<Vec<_>>(),
        ["conflict", "conflict", "done", "changed"]
    );
    assert_eq!(read(&b, "ok/sub/file"), "allowed");
    assert_eq!(read(&b, "add"), "created later");
    assert_eq!(read(&b, "update"), "edited later");
    assert!(!b.join("blocked/sub").exists());
    let copies = batch.recovery_path().unwrap().join("copies");
    let unexpected: Vec<_> = skipped
        .into_iter()
        .filter(|name| copies.join(name).exists())
        .collect();
    assert!(unexpected.is_empty(), "staged skipped rows: {unexpected:?}");
}
