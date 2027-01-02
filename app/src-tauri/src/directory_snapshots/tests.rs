use super::*;
use serde_json::{json, Value};
use std::cell::Cell;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::time::Duration;

struct Tree(PathBuf);

impl Tree {
    fn new() -> Self {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "lumen-dir-{}-{}",
            std::process::id(),
            UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        for sub in ["data", "root", "root/sub", "root/sub/gone", "root-sibling"] {
            fs::create_dir(dir.join(sub)).unwrap();
        }
        Self(dir)
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().into()
    }

    fn file(&self, name: &str, content: &[u8], nanos: u32) {
        let path = self.0.join(name);
        fs::write(&path, content).unwrap();
        fs::File::open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::new(1_700_000_000, nanos))
            .unwrap();
    }

    fn run(&self, req: Value) -> Result<Value> {
        let response = run(
            &self.0.join("data"),
            serde_json::from_value(req).unwrap(),
            |_| false,
        )?;
        Ok(serde_json::to_value(response).unwrap())
    }

    fn capture(&self) -> Value {
        self.run(json!({"kind":"capture", "root":self.path("root"),"name":"  合成  " }))
            .unwrap()
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn exact_size_and_nanosecond_diff_including_new_and_removed_subtrees() {
    let tree = Tree::new();
    for name in [
        "root/size",
        "root/time",
        "root/sub/gone/删除.txt",
        "root/stable",
    ] {
        tree.file(name, b"aaa", 123_000_001);
    }
    tree.file("root-sibling/ignored", b"ignored", 0);
    symlink(tree.path("root-sibling"), tree.path("root/link")).unwrap();
    symlink(tree.path("root"), tree.path("root/sub/loop")).unwrap();
    symlink(tree.path("root/size"), tree.path("root/same")).unwrap();
    let first = tree.capture();
    assert_eq!(first["snapshots"][0]["count"], 4);
    assert_eq!(first["snapshots"][0]["name"], "合成");
    assert!(first["snapshots"][0]["created"].as_i64().unwrap() > 0);
    let compare = json!({"kind":"compare","id":first["selected"]});
    assert_eq!(tree.run(compare.clone()).unwrap()["changes"], json!([]));
    tree.file("root/size", b"aaaa", 123_000_001);
    tree.file("root/time", b"aaa", 123_000_002);
    tree.file("root/stable", b"bbb", 123_000_001);
    fs::remove_dir_all(tree.path("root/sub/gone")).unwrap();
    fs::create_dir(tree.path("root/new")).unwrap();
    tree.file("root/new/新增 <&>.txt", b"", 0);
    let reply = tree.run(compare.clone()).unwrap();
    let rows = reply["changes"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["path"], tree.path("root/new/新增 <&>.txt"));
    assert_eq!(rows[0]["kind"], "added");
    assert!(rows[0]["before"].is_null());
    assert_eq!(rows[0]["after"]["size"], 0);
    assert_eq!(rows[1]["path"], tree.path("root/size"));
    assert_eq!(rows[1]["kind"], "modified");
    assert_eq!(rows[1]["before"]["size"], 3);
    assert_eq!(rows[1]["after"]["size"], 4);
    assert_eq!(rows[2]["path"], tree.path("root/sub/gone/删除.txt"));
    assert_eq!(rows[2]["kind"], "deleted");
    assert!(rows[2]["after"].is_null());
    assert_eq!(rows[2]["parent"], tree.path("root/sub"));
    assert_eq!(rows[3]["path"], tree.path("root/time"));
    assert_eq!(rows[3]["kind"], "modified");
    assert_eq!(rows[3]["before"]["nanos"], 123_000_001);
    assert_eq!(rows[3]["after"]["nanos"], 123_000_002);
    assert_eq!(tree.run(compare).unwrap(), reply);
}

#[test]
fn multiple_points_rename_delete_cascade_and_stale_id() {
    let tree = Tree::new();
    let a = tree.capture();
    let id = &a["selected"];
    assert_eq!(a["snapshots"][0]["count"], 0);
    tree.file("root/a", b"bin", 0);
    let b = tree.capture();
    assert_ne!(b["selected"], *id);
    assert_eq!(b["snapshots"].as_array().unwrap().len(), 2);
    for invalid in ["  ".to_string(), "x".repeat(101), "a\nb".to_string()] {
        assert_eq!(
            tree.run(json!({"kind":"rename","id":id,"name":invalid})),
            Err(Error::InvalidName)
        );
    }
    let named = tree
        .run(json!({"kind":"rename","id":id,"name":"Before 'update'"}))
        .unwrap();
    assert_eq!(named["snapshots"][1]["name"], "Before 'update'");
    assert_eq!(
        named["snapshots"][1]["created"],
        a["snapshots"][0]["created"]
    );
    let changes =
        |id: &Value| tree.run(json!({"kind":"compare","id":id})).unwrap()["changes"].clone();
    assert_eq!(changes(id)[0]["kind"], "added");
    assert_eq!(changes(&b["selected"]), json!([]));
    fs::rename(tree.path("root/a"), tree.path("root/b")).unwrap();
    let moved = changes(&b["selected"]);
    assert_eq!(moved[0]["kind"], "deleted");
    assert_eq!(moved[0]["parent"], tree.path("root"));
    assert_eq!(moved[1]["kind"], "added");
    tree.run(json!({"kind":"delete","id":b["selected"]}))
        .unwrap();
    assert_eq!(fs::read(tree.path("root/b")).unwrap(), b"bin");
    let db = database(&tree.0.join("data")).unwrap();
    let remaining: i64 = db
        .query_row("SELECT COUNT(*) FROM entries", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining, 0);
    let c = tree.capture();
    assert_ne!(c["selected"], b["selected"]);
    for kind in ["delete", "compare"] {
        assert_eq!(
            tree.run(json!({"kind":kind,"id":b["selected"]})),
            Err(Error::Stale)
        );
    }
    assert_eq!(
        tree.run(json!({"kind":"list"})).unwrap()["snapshots"],
        c["snapshots"]
    );
}

#[test]
fn incomplete_capture_rolls_back_and_unavailable_root_is_not_mass_deletion() {
    let tree = Tree::new();
    tree.file("root/a", b"a", 0);
    let data = tree.0.join("data");
    let seen = Cell::new(false);
    let capture = Request::Capture {
        root: tree.path("root"),
        name: "offline".into(),
    };
    assert_eq!(
        run(&data, capture, |_| seen.replace(true)).unwrap_err(),
        Error::Unavailable
    );
    assert_eq!(
        tree.run(json!({"kind":"list"})).unwrap()["snapshots"],
        json!([])
    );
    let first = tree.capture();
    let compare = json!({"kind":"compare","id":first["selected"]});
    fs::rename(tree.path("root"), tree.path("old")).unwrap();
    assert_eq!(tree.run(compare.clone()), Err(Error::Unavailable));
    symlink(tree.path("root-sibling"), tree.path("root")).unwrap();
    assert_eq!(tree.run(compare), Err(Error::Unavailable));
    for path in ["root/child", "old/../root-sibling", "data"] {
        assert_eq!(
            tree.run(json!({"kind":"capture","root":tree.path(path),"name":"bad"})),
            Err(Error::Unavailable)
        );
    }
}

#[test]
fn nested_app_data_never_appears_in_its_own_snapshot() {
    let tree = Tree::new();
    let data = tree.0.join("root/sub");
    tree.file("root/sub/ignore", b"ignore", 0);
    tree.file("root/file", b"a", 0);
    let saved = run(
        &data,
        Request::Capture {
            root: tree.path("root"),
            name: "Test".into(),
        },
        |_| false,
    )
    .unwrap();
    assert_eq!(saved.snapshots[0].count, 1);
    assert_eq!(
        fs::metadata(data.join("directory-snapshots.sqlite3"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let compare = run(
        &data,
        Request::Compare {
            id: saved.selected.unwrap(),
        },
        |_| false,
    )
    .unwrap();
    assert!(compare.changes.unwrap().is_empty());
}
