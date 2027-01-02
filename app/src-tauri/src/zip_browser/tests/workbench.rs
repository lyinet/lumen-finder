use super::super::workbench::{Request as Action, Workbench};
use super::*;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Default)]
struct Harness {
    workbench: Workbench,
    transfers: crate::file_ops::transfer::Transfers,
}

fn send(w: &mut Harness, request: Value) -> Result<Value> {
    let action: Action = serde_json::from_value(request).unwrap();
    let commit = matches!(action, Action::Commit { .. });
    let batch = w.workbench.run(action, |_, _| true, &mut vec![])?;
    if commit {
        batch.record(&mut w.transfers);
    }
    Ok(json!({"batch":batch}))
}

fn undo(w: &mut Harness, rev: u64) -> Vec<(&'static str, bool)> {
    let (batch, _) = w
        .transfers
        .commit(
            rev,
            true,
            |_, _| false,
            |_, _| false,
            |p| std::fs::remove_file(p).map_err(|_| "failed"),
        )
        .unwrap();
    batch
        .rows
        .iter()
        .map(|row| (row.status, row.undoable))
        .collect()
}

fn plan(tree: &Tree, paths: &[&str], operation: &str, policy: &str) -> Value {
    let items: Vec<_> = paths
        .iter()
        .enumerate()
        .map(|(i, p)| (i + 1, tree.0.join(p)))
        .collect();
    json!({"action":"preview","items":items,"target":tree.out(),"operation":operation,"policy":policy,"name":"bundle.zip"})
}

fn save(path: impl AsRef<Path>, bytes: &[u8]) {
    let mut f = File::create(path).unwrap();
    f.write_all(bytes).unwrap();
    f.sync_all().unwrap();
}

fn apply(w: &mut Harness, preview: &Value) -> Value {
    send(
        w,
        json!({"action":"commit","revision":preview["batch"]["revision"]}),
    )
    .unwrap()
}

#[test]
fn preview_matches_actual_members_sizes_and_bytes_then_log_undo() {
    let tree = Tree::new(b"");
    let mut w = Harness::default();
    let text = (0..2000)
        .map(|i| format!("number {i}\n"))
        .collect::<String>();
    let data = [
        ("文档.txt", text.as_bytes()),
        ("empty", &[][..]),
        ("data.bin", &[0, 1, 2, 3][..]),
        ("repeat", &[7; 40000][..]),
    ];
    for (name, bytes) in data {
        save(tree.0.join(name), bytes);
    }
    let preview = send(
        &mut w,
        plan(
            &tree,
            &["文档.txt", "empty", "data.bin", "repeat"],
            "pack",
            "skip",
        ),
    )
    .unwrap();
    tree.assert_empty();
    let done = apply(&mut w, &preview);
    assert_eq!(done["batch"]["state"], "done", "{done}");
    let target = tree.out().join("bundle.zip");
    let file = File::open(&target).unwrap();
    assert_eq!(file.metadata().unwrap().len(), preview["batch"]["bytes"]);
    let mut archive = zip::ZipArchive::new(file).unwrap();
    assert_eq!(archive.len(), data.len());
    for (i, (name, bytes)) in data.iter().enumerate() {
        let row = &preview["batch"]["rows"][i];
        let mut f = archive.by_index(i).unwrap();
        assert_eq!(f.name(), *name);
        assert_eq!(f.name(), row["name"].as_str().unwrap());
        assert_eq!(f.size(), row["size"]);
        assert_eq!(f.compressed_size(), row["packed"]);
        let mut result = Vec::new();
        f.read_to_end(&mut result).unwrap();
        assert_eq!(&result, bytes);
        assert_eq!(fs::read(tree.0.join(name)).unwrap(), *bytes);
    }
    assert!(preview["batch"]["rows"][0]["packed"].as_u64().unwrap() < text.len() as u64);
    let record = &w.transfers.history[0];
    assert_eq!(record.operation, "pack");
    assert_eq!(record.file_count, data.len());
    assert_eq!(record.rows.len(), 1);
    assert!(record.rows[0].undoable);
    assert_eq!(undo(&mut w, 1), vec![("restored", false)]);
    tree.assert_empty();
    for (name, bytes) in data {
        assert_eq!(fs::read(tree.0.join(name)).unwrap(), bytes);
    }
}

#[test]
fn rejects_duplicate_names_preexisting_and_late_targets_and_stale_sources() {
    let tree = Tree::new(b"");
    let mut w = Harness::default();
    fs::create_dir(tree.0.join("dir")).unwrap();
    save(tree.0.join("é.txt"), b"original");
    save(tree.0.join("dir/E\u{301}.TXT"), b"duplicate");
    assert_eq!(
        send(
            &mut w,
            plan(&tree, &["é.txt", "dir/E\u{301}.TXT"], "pack", "skip")
        )
        .unwrap_err(),
        Error::Exists
    );
    let request = plan(&tree, &["é.txt"], "pack", "skip");
    let mut bad = request.clone();
    bad["name"] = json!("../escape.zip");
    assert_eq!(send(&mut w, bad).unwrap_err(), Error::Unsafe);
    let first = send(&mut w, request.clone()).unwrap();
    save(tree.0.join("é.txt"), b"updated source");
    assert_eq!(apply(&mut w, &first)["batch"]["error"], "changed");
    tree.assert_empty();
    let second = send(&mut w, request.clone()).unwrap();
    save(tree.out().join("bundle.zip"), b"keep");
    assert_eq!(apply(&mut w, &second)["batch"]["error"], "exists");
    assert_eq!(send(&mut w, request).unwrap_err(), Error::Exists);
    assert_eq!(fs::read(tree.out().join("bundle.zip")).unwrap(), b"keep");
}

#[test]
fn extracts_multiple_archives_with_both_policies_and_restores_only_created() {
    for policy in ["rename", "skip"] {
        let tree = Tree::new(&make_archive(
            &[("dir/", b""), ("dir/a.txt", b"A"), ("b.txt", b"B")],
            false,
        ));
        save(
            tree.0.join("two.zip"),
            &make_archive(&[("other/a.txt", b"C")], true),
        );
        save(tree.out().join("a.txt"), b"keep");
        let mut w = Harness::default();
        let preview = send(
            &mut w,
            plan(&tree, &["test.ZIP", "two.zip"], "extract", policy),
        )
        .unwrap();
        let done = apply(&mut w, &preview);
        assert_eq!(done["batch"]["state"], "done");
        assert_eq!(fs::read(tree.out().join("b.txt")).unwrap(), b"B");
        if policy == "rename" {
            assert_eq!(preview["batch"]["rows"][0]["target"], "a (2).txt");
            assert_eq!(fs::read(tree.out().join("a (2).txt")).unwrap(), b"A");
            assert_eq!(fs::read(tree.out().join("a (3).txt")).unwrap(), b"C");
        } else {
            assert_eq!(preview["batch"]["rows"][0]["status"], "skipped");
            assert_eq!(preview["batch"]["bytes"], 1);
            assert_eq!(fs::read_dir(tree.out()).unwrap().count(), 2);
        }
        assert_eq!(w.transfers.history[0].operation, "extract");
        assert!(undo(&mut w, 1)
            .iter()
            .all(|(state, pending)| matches!(*state, "restored" | "skipped") && !pending));
        assert_eq!(fs::read_dir(tree.out()).unwrap().count(), 1);
        assert_eq!(fs::read(tree.out().join("a.txt")).unwrap(), b"keep");
    }
}

#[test]
fn unsafe_late_member_rejects_entire_batch_and_symlink_target() {
    for path in ["../escape", "/abs", "a/../x", "a\\..\\x", "C:/x", "link"] {
        let tree = Tree::new(&make_archive(&[("first", b"ok"), (path, b"bad")], true));
        let mut w = Harness::default();
        assert_eq!(
            send(&mut w, plan(&tree, &["test.ZIP"], "extract", "rename")).unwrap_err(),
            Error::Unsafe
        );
        tree.assert_empty();
        assert!(!tree.0.join("escape").exists());
    }
    let tree = Tree::new(&make_archive(&[("one", b"ok")], true));
    symlink(tree.out(), tree.0.join("alias")).unwrap();
    let mut req = plan(&tree, &["test.ZIP"], "extract", "skip");
    req["target"] = json!(tree.0.join("alias"));
    assert!(send(&mut Harness::default(), req).is_err());
    tree.assert_empty();
}

#[test]
fn late_crc_failure_rolls_back_and_undo_preserves_external_edits() {
    let mut data = make_archive(&[("one", b"good"), ("two", b"unique bytes")], true);
    let pos = data.windows(12).position(|w| w == b"unique bytes").unwrap();
    data[pos] ^= 1;
    let tree = Tree::new(&data);
    let mut w = Harness::default();
    let req = plan(&tree, &["test.ZIP"], "extract", "skip");
    let first = send(&mut w, req.clone()).unwrap();
    let failed = apply(&mut w, &first);
    assert_eq!(failed["batch"]["error"], "invalid");
    assert_eq!(failed["batch"]["rows"][0]["status"], "restored");
    tree.assert_empty();
    data[pos] ^= 1;
    tree.replace(&data);
    let second = send(&mut w, req).unwrap();
    apply(&mut w, &second);
    assert!(w.transfers.history[0].rows.iter().all(|r| r.undoable));
    save(tree.out().join("one"), b"new ownership");
    assert_eq!(
        undo(&mut w, 2),
        vec![("changed", true), ("restored", false)]
    );
    assert_eq!(fs::read(tree.out().join("one")).unwrap(), b"new ownership");
    assert!(!tree.out().join("two").exists());
    assert_eq!(undo(&mut w, 2)[0], ("changed", true));
}

#[test]
fn only_the_reviewed_revision_and_directory_can_be_used() {
    let tree = Tree::new(&make_archive(&[("one", b"a")], true));
    let mut w = Harness::default();
    let request = plan(&tree, &["test.ZIP"], "extract", "skip");
    let canceled = send(&mut w, request.clone()).unwrap();
    let reviewed = send(&mut w, request.clone()).unwrap();
    let commit = |p: &Value| json!({"action":"commit","revision":p["batch"]["revision"]});
    assert_eq!(send(&mut w, commit(&canceled)).unwrap_err(), Error::Changed);
    assert!(serde_json::from_value::<Action>(
        json!({"action":"commit","revision":2,"target":"/elsewhere"})
    )
    .is_err());
    fs::rename(tree.out(), tree.0.join("old")).unwrap();
    fs::create_dir(tree.out()).unwrap();
    assert_eq!(send(&mut w, commit(&reviewed)).unwrap_err(), Error::Changed);
    tree.assert_empty();
    assert!(w.transfers.history.is_empty());
    let latest = send(&mut w, request).unwrap();
    w.transfers
        .record_integrity("integrityVerify", "fixture".into(), vec![]);
    apply(&mut w, &latest);
    assert_eq!(send(&mut w, commit(&latest)).unwrap_err(), Error::Changed);
    assert_eq!(w.transfers.history[0].revision, 2);
    assert_eq!(w.transfers.history[1].operation, "integrityVerify");
    assert_eq!(undo(&mut w, 2), vec![("restored", false)]);
    tree.assert_empty();
}
