use super::*;
use crate::file_ops::transfer::Transfers;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::PathBuf;

struct Tree(PathBuf);

fn write_fixture(path: impl AsRef<Path>, bytes: &[u8]) {
    // Finish pending metadata updates before hash() takes the first ctime.
    fs::write(&path, bytes).unwrap();
    fs::File::open(path).unwrap().sync_all().unwrap();
}

impl Tree {
    fn new() -> Self {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("lumen-integrity-{}", nonce()));
        fs::create_dir(&base).unwrap();
        for dir in ["data", "files", "downloads", "files/sub"] {
            fs::create_dir(base.join(dir)).unwrap();
        }
        for file in ["abc", "sub/keep", "sub/remove"] {
            write_fixture(base.join("files").join(file), b"abc");
        }
        Self(base)
    }
    fn path(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().to_owned()
    }
    fn run(&self, request: Value) -> Result<(Value, Option<Activity>)> {
        run(
            &self.0.join("data"),
            serde_json::from_value(request).unwrap(),
            |id, path| id == 1 && path == self.path("files/abc"),
            |_| false,
            |_, _| true,
            || Ok(self.0.join("downloads")),
        )
    }
    fn folder(&self) -> Value {
        self.run(json!({"kind":"create","name":"測試","items":[],"folder":self.path("files")}))
            .unwrap()
            .0
    }
}
impl Drop for Tree {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn folder_detects_same_size_tamper_deletion_and_new_nested_file() {
    let tree = Tree::new();
    symlink(tree.path("files"), tree.path("files/sub/loop")).unwrap();
    let saved = tree.folder();
    let manifest = &saved["current"]["manifest"];
    assert_eq!(manifest["files"].as_array().unwrap().len(), 3);
    assert_eq!(
        manifest["files"][0]["sha256"],
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    let verify = json!({"kind":"verify","id":saved["current"]["id"]});
    let before = fs::read(tree.path("data/integrity.json")).unwrap();
    assert_eq!(
        fs::metadata(tree.path("data/integrity.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(tree.run(json!({"kind":"open"})).unwrap().0, saved);
    let pristine = tree.run(verify.clone()).unwrap().0;
    assert!(pristine["report"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row[1] == "intact"));
    write_fixture(tree.path("files/abc"), b"abd");
    fs::remove_file(tree.path("files/sub/remove")).unwrap();
    write_fixture(tree.path("files/sub/new"), b"");
    let (reply, event) = tree.run(verify.clone()).unwrap();
    assert_eq!(
        reply["report"],
        json!([
            [tree.path("files/abc"), "damaged"],
            [tree.path("files/sub/keep"), "intact"],
            [tree.path("files/sub/remove"), "missing"],
            [tree.path("files/sub/new"), "added"]
        ])
    );
    assert_eq!(fs::read(tree.path("data/integrity.json")).unwrap(), before);
    let event = event.unwrap();
    let mut log: Transfers = Transfers::default();
    log.record_integrity(event.operation, event.name, event.rows);
    let batch = &log.history[0];
    assert_eq!(batch.operation, "integrityVerify");
    assert!(batch.rows.iter().all(|row| !row.undoable));
    assert_eq!(batch.rows[0].status, "damaged");
    assert_eq!(
        log.commit(batch.revision, true, |_, _| true, |_, _| false, |_| Ok(()))
            .err(),
        Some("staleTransfer")
    );
    fs::rename(tree.path("files"), tree.path("gone")).unwrap();
    assert!(tree.run(verify).unwrap().0["report"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row[1] == "missing"));
}

#[test]
fn selected_file_export_import_preserves_baseline_and_does_not_watch_siblings() {
    let tree = Tree::new();
    let path = tree.path("files/abc");
    let create = |id| json!({"kind":"create","name":"file","items":[[id,path]],"folder":null});
    assert_eq!(tree.run(create(2)).err(), Some("unavailable"));
    let (reply, activity) = tree.run(create(1)).unwrap();
    assert_eq!(activity.unwrap().operation, "integrityCreate");
    let id = &reply["current"]["id"];
    for expected in ["lumen-sha256.json", "lumen-sha256-1.json"] {
        let out = tree.run(json!({"kind":"export","id":id})).unwrap();
        assert_eq!(out.0["download"], expected);
        assert_eq!(out.1.unwrap().operation, "integrityExport");
    }
    let raw = fs::read_to_string(tree.path("downloads/lumen-sha256.json")).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&raw).unwrap(),
        reply["current"]["manifest"]
    );
    tree.run(json!({"kind":"delete","id":id})).unwrap();
    assert_eq!(
        tree.run(json!({"kind":"verify","id":id})).err(),
        Some("stale")
    );
    write_fixture(&path, b"xyz");
    let imported = tree.run(json!({"kind":"import","json":raw})).unwrap();
    assert_eq!(imported.1.unwrap().operation, "integrityImport");
    let verify = json!({"kind":"verify","id":imported.0["current"]["id"]});
    assert_eq!(
        tree.run(verify.clone()).unwrap().0["report"],
        json!([[path, "damaged"]])
    );
    fs::remove_file(&path).unwrap();
    assert_eq!(
        tree.run(verify).unwrap().0["report"],
        json!([[path, "missing"]])
    );
}

#[test]
fn invalid_imports_cannot_expand_scope_or_replace_saved_data() {
    let tree = Tree::new();
    let saved = tree.folder();
    let manifest = &saved["current"]["manifest"];
    for (field, bad) in [
        ("/files/0/path", json!(tree.path("files2/abc"))),
        ("/files/0/path", json!(tree.path("files/../x"))),
        ("/files/0/path", json!("relative")),
        ("/files/0/path", manifest["files"][1]["path"].clone()),
        ("/files/0/sha256", json!("abc")),
        ("/version", json!(2)),
        ("/algorithm", json!("other")),
    ] {
        let mut doc = manifest.clone();
        *doc.pointer_mut(field).unwrap() = bad;
        assert_eq!(
            tree.run(json!({"kind":"import","json":doc.to_string()}))
                .err(),
            Some("invalid")
        );
    }
    assert_eq!(tree.run(json!({"kind":"open"})).unwrap().0, saved);
}

#[test]
fn empty_folder_tracks_additions_and_rejects_redirected_or_unavailable_roots() {
    let tree = Tree::new();
    fs::create_dir(tree.path("empty")).unwrap();
    let saved = tree
        .run(json!({"kind":"create","name":"empty","items":[],"folder":tree.path("empty")}))
        .unwrap()
        .0;
    let verify = json!({"kind":"verify","id":saved["current"]["id"]});
    write_fixture(tree.path("empty/new"), b"added");
    assert_eq!(
        tree.run(verify.clone()).unwrap().0["report"],
        json!([[tree.path("empty/new"), "added"]])
    );
    for offline in [true, false] {
        assert_eq!(
            run(
                &tree.0.join("data"),
                serde_json::from_value(verify.clone()).unwrap(),
                |_, _| false,
                |_| offline,
                |_, _| false,
                || unreachable!()
            )
            .err(),
            Some("unavailable")
        );
    }
    fs::rename(tree.path("empty"), tree.path("old")).unwrap();
    // A vanished empty root has no baseline rows to report as missing.
    // Reporting four zeroes here would be indistinguishable from success.
    assert_eq!(tree.run(verify.clone()).err(), Some("unavailable"));
    symlink(tree.path("files"), tree.path("empty")).unwrap();
    assert_eq!(tree.run(verify).err(), Some("unavailable"));
}

#[test]
fn disconnect_after_initial_probe_for_folder() {
    disconnect_after_probe(true);
}

#[test]
fn disconnect_after_initial_probe_for_selection() {
    disconnect_after_probe(false);
}

fn disconnect_after_probe(folder: bool) {
    let tree = Tree::new();
    let root = tree.0.join("files");
    let target = if folder {
        root.clone()
    } else {
        root.join("abc")
    };
    let saved = if folder {
        tree.folder()
    } else {
        tree.run(json!({"kind":"create","name":"test","items":[[1,target]],"folder":null}))
            .unwrap()
            .0
    };
    let request = Request::Verify {
        id: saved["current"]["id"].as_str().unwrap().into(),
    };
    let detached = tree.0.join("detached");
    let result = run(
        &tree.0.join("data"),
        request,
        |_, _| unreachable!(),
        |path| {
            assert_eq!(path, target);
            let offline = detached.exists();
            if !offline {
                // A volume disappears just after the first online observation.
                fs::rename(&root, &detached).unwrap();
            }
            offline
        },
        |_, _| true,
        || unreachable!(),
    );
    let outcome = result.map(|(_, event)| {
        event
            .unwrap()
            .rows
            .into_iter()
            .map(|(_, status)| status)
            .collect::<Vec<_>>()
    });
    assert_eq!(outcome, Err("unavailable"));
}
