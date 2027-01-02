use super::super::tree::private_dir;
use super::*;
use rusqlite::{params, Connection};
use serde_json::Value;
use std::os::unix::fs::symlink;
use std::time::Duration;

struct Fixture {
    p: Planner,
    log: Transfers,
    db: Connection,
    src: PathBuf,
    dst: PathBuf,
    data: PathBuf,
    changed: Vec<PathBuf>,
}

fn put(path: &Path, text: &str, days: u64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    let f = File::open(path).unwrap();
    f.sync_all().unwrap();
    f.set_modified(std::time::SystemTime::now() - Duration::from_secs(days * 86400))
        .unwrap();
}

impl Fixture {
    fn new() -> Self {
        let root = private_dir(&std::env::temp_dir(), "cold-test-")
            .unwrap()
            .root;
        let src = root.join("source");
        let dst = root.join("archive");
        let data = root.join("app");
        for dir in [&src, &dst, &data] {
            fs::create_dir(dir).unwrap();
        }
        let db = Connection::open(data.join("index.db")).unwrap();
        db.execute_batch("CREATE TABLE files(id INTEGER PRIMARY KEY,path TEXT UNIQUE,kind INTEGER,size INTEGER,mtime INTEGER,cloud INTEGER,stamp BLOB)").unwrap();
        for (name, text, days) in [
            ("nested/文.TXT", "aaaa", 100),
            ("文.TXT", "bbbbb", 90),
            ("cloud.txt", "aaaa", 120),
            ("no-stamp.txt", "aaaa", 120),
            ("stale.txt", "aaaa", 120),
            ("small.txt", "cc", 100),
            ("big.txt", "large!", 100),
            ("image.png", "dddd", 100),
            ("recent.txt", "eeee", 1),
        ] {
            let path = src.join(name);
            put(&path, text, days);
            let id = identity(&path).unwrap();
            let kind = Kind::from_ext(path.extension().unwrap().to_str().unwrap()).unwrap();
            db.execute(
                "INSERT INTO files(path,kind,size,mtime,cloud,stamp) VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    path.to_str().unwrap(),
                    kind.as_i64(),
                    id.2,
                    id.3,
                    name == "cloud.txt",
                    (name != "no-stamp.txt").then_some(vec![1u8])
                ],
            )
            .unwrap();
        }
        put(&src.join("unindexed.txt"), "aaaa", 120);
        symlink(src.join("文.TXT"), src.join("link.txt")).unwrap();
        Self {
            p: Planner::default(),
            db,
            log: Transfers::default(),
            src,
            dst,
            data,
            changed: vec![],
        }
    }
    fn run(&mut self, req: Request) -> Result<Value, Issue> {
        self.changed.clear();
        let current = |id, path: &str| {
            !path.ends_with("/stale.txt") &&
            self.db.query_row("SELECT EXISTS(SELECT 1 FROM files WHERE id=?1 AND path=?2 AND cloud=0 AND stamp IS NOT NULL)",
                params![id,path],|r|r.get::<_,bool>(0)).unwrap()
        };
        self.p.run(
            req,
            &self.data,
            IndexReview {
                path: &self.data.join("index.db"),
                current: &current,
            },
            Some(&mut self.log),
            &mut self.changed,
            |_, _| false,
        )
    }
    fn preview(&mut self) -> Value {
        self.run(Request::Preview {
            source: self.src.clone(),
            target: self.dst.clone(),
            filters: Filters {
                days: 90,
                min_bytes: 4,
                max_bytes: Some(5),
                kind: Some(Kind::Document),
            },
        })
        .unwrap()
    }
    fn commit(&mut self, plan: &Value) -> Value {
        self.run(Request::Commit {
            revision: plan["revision"].as_u64().unwrap(),
        })
        .unwrap()
    }
    fn load(&mut self, plan: &Value) -> Result<Value, Issue> {
        self.run(Request::Open {
            manifest: path(&plan["manifest"]),
        })
    }
    fn restore(&mut self, plan: &Value) -> Result<Value, Issue> {
        self.run(Request::Restore {
            revision: plan["revision"].as_u64().unwrap(),
        })
    }
}

fn path(v: &Value) -> PathBuf {
    PathBuf::from(v.as_str().unwrap())
}

#[test]
fn exact_selection_manifest_and_restore_after_restart() {
    let mut f = Fixture::new();
    let plan = f.preview();
    assert_eq!(
        plan["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["relative"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["nested/文.TXT", "文.TXT"]
    );
    assert_eq!(fs::read_dir(&f.dst).unwrap().count(), 0);
    let done = f.commit(&plan);
    let file = path(&plan["manifest"]);
    assert_eq!(f.log.history[0].operation, "coldArchive");
    assert_eq!(f.log.history[0].target, file);
    assert!(f.log.history[0]
        .rows
        .iter()
        .all(|r| r.status == "done" && !r.undoable));
    let manifest: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(manifest["rows"], done["rows"]);
    assert_eq!(manifest["filters"], plan["filters"]);
    assert_eq!(manifest["rows"].as_array().unwrap().len(), 2);
    assert!(path(&plan["target"]).join("plan.json").is_file());
    for (i, text) in ["aaaa", "bbbbb"].iter().enumerate() {
        let r = &manifest["rows"][i];
        assert_eq!(r["status"], "archived");
        assert_eq!(r["to"], plan["rows"][i]["to"]);
        assert_eq!(r["from"], plan["rows"][i]["from"]);
        assert_eq!(
            &f.changed[i * 2..i * 2 + 2],
            &[path(&r["from"]), path(&r["to"])]
        );
        assert!(!path(&r["from"]).exists());
        assert_eq!(fs::read_to_string(path(&r["to"])).unwrap(), *text);
    }
    for n in ["big.txt", "small.txt", "recent.txt", "image.png"] {
        assert!(f.src.join(n).exists());
    }
    assert!(f.src.join("link.txt").is_symlink());
    f.p = Planner::default();
    let opened = f.load(&done).unwrap();
    let restored = f.restore(&opened).unwrap();
    assert_eq!(f.changed.len(), 4);
    assert_eq!(f.log.history[0].operation, "coldRestore");
    assert_eq!(f.log.history[0].rows[0].to, f.src.join("nested/文.TXT"));
    for (i, text) in ["aaaa", "bbbbb"].iter().enumerate() {
        let r = &restored["rows"][i];
        assert_eq!(r["status"], "restored");
        assert_eq!(fs::read_to_string(path(&r["from"])).unwrap(), *text);
        assert!(!path(&r["to"]).exists());
    }
    assert_eq!(f.load(&done).unwrap()["rows"][0]["status"], "restored");
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap(),
        manifest
    );
}

#[test]
fn conflicts_edits_and_tampering_never_overwrite() {
    let mut f = Fixture::new();
    let plan = f.preview();
    let done = f.commit(&plan);
    let first = &done["rows"][0];
    let second = &done["rows"][1];
    put(&path(&first["from"]), "keep", 2);
    put(&path(&second["to"]), "modified", 1);
    let restored = f.restore(&done).unwrap();
    assert!(f.changed.is_empty());
    assert_eq!(restored["rows"][0]["status"], "conflict");
    assert_eq!(f.log.history[0].rows[0].status, "conflict");
    assert_eq!(restored["rows"][1]["status"], "changed");
    assert_eq!(fs::read_to_string(path(&first["from"])).unwrap(), "keep");
    assert_eq!(fs::read_to_string(path(&second["to"])).unwrap(), "modified");
    let opened = f.load(&done).unwrap();
    let manifest = path(&done["manifest"]);
    let mut forged: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    forged["rows"][0]["relative"] = "../other".into();
    fs::write(&manifest, serde_json::to_vec(&forged).unwrap()).unwrap();
    assert_eq!(f.restore(&opened).unwrap_err(), "invalidManifest");
    assert_eq!(f.load(&done).unwrap_err(), "invalidManifest");
}

#[test]
fn changed_after_preview_and_repeat_tickets() {
    let mut f = Fixture::new();
    let plan = f.preview();
    put(&f.src.join("文.TXT"), "other", 90);
    let done = f.commit(&plan);
    assert_eq!(done["rows"][1]["status"], "changed");
    assert_eq!(f.changed.len(), 2);
    assert_eq!(
        f.run(Request::Commit {
            revision: plan["revision"].as_u64().unwrap()
        })
        .unwrap_err(),
        "stale"
    );
    let restored = f.restore(&done).unwrap();
    assert_eq!(restored["rows"][1]["status"], "changed");
    assert_eq!(f.restore(&done).unwrap_err(), "stale");
    assert_eq!(fs::read_to_string(f.src.join("文.TXT")).unwrap(), "other");
}

#[test]
fn unsafe_roots_filters_and_replaced_directories() {
    let mut f = Fixture::new();
    let req = |target: PathBuf, max| Request::Preview {
        source: f.src.clone(),
        target,
        filters: Filters {
            days: 0,
            min_bytes: 2,
            max_bytes: Some(max),
            kind: None,
        },
    };
    let bad = req(f.dst.clone(), 1);
    let nested = req(f.src.join("nested"), 4);
    assert_eq!(f.run(bad).unwrap_err(), "filtersInvalid");
    assert_eq!(f.run(nested).unwrap_err(), "overlap");
    let plan = f.preview();
    fs::create_dir(path(&plan["target"])).unwrap();
    assert_eq!(
        f.run(Request::Commit {
            revision: plan["revision"].as_u64().unwrap()
        })
        .unwrap_err(),
        "conflict"
    );
    let plan = f.preview();
    let done = f.commit(&plan);
    fs::rename(f.src.join("nested"), f.src.join("saved")).unwrap();
    symlink(f.src.join("saved"), f.src.join("nested")).unwrap();
    assert_eq!(
        f.restore(&done).unwrap()["rows"][0]["status"],
        "folderChanged"
    );
    assert!(!f.src.join("saved/文.TXT").exists());
}

#[test]
fn only_index_members_are_eligible_and_commit_rechecks_membership() {
    let mut f = Fixture::new();
    let plan = f.preview();
    assert_eq!(plan["rows"].as_array().unwrap().len(), 2);
    assert!(f.log.history.is_empty());
    f.db.execute(
        "UPDATE files SET cloud=1 WHERE path=?1",
        [f.src.join("文.TXT").to_str().unwrap()],
    )
    .unwrap();
    let done = f.commit(&plan);
    assert_eq!(done["rows"][1]["status"], "changed");
    assert_eq!(f.log.history[0].rows[1].status, "changed");
    for name in [
        "文.TXT",
        "cloud.txt",
        "no-stamp.txt",
        "unindexed.txt",
        "stale.txt",
    ] {
        assert!(f.src.join(name).is_file());
    }
}

#[test]
fn retry_counts_only_files_moved_in_this_attempt() {
    let mut f = Fixture::new();
    let plan = f.preview();
    let done = f.commit(&plan);
    let occupied = f.src.join("文.TXT");
    put(&occupied, "keep", 1);
    let partial = f.restore(&done).unwrap();
    assert_eq!(partial["rows"][1]["status"], "conflict");
    fs::rename(&occupied, f.src.join("keep.txt")).unwrap();
    let retry = f.load(&done).unwrap();
    let restored = f.restore(&retry).unwrap();
    assert_eq!(f.changed.len(), 2);
    assert_eq!(restored["rows"][1]["status"], "restored");
    assert_eq!(
        f.log.history[0]
            .rows
            .iter()
            .filter(|r| r.status == "done")
            .count(),
        1
    );
    assert_eq!(fs::read_to_string(f.src.join("keep.txt")).unwrap(), "keep");
}

#[test]
fn displaced_manifest_stops_publication_and_rolls_files_back() {
    let mut f = Fixture::new();
    let plan = f.preview();
    let manifest = path(&plan["manifest"]);
    let swapped = std::cell::Cell::new(false);
    let req = Request::Commit {
        revision: plan["revision"].as_u64().unwrap(),
    };
    let result = f.p.run(
        req,
        &f.data,
        IndexReview {
            path: &f.data.join("index.db"),
            current: &|_, _| true,
        },
        Some(&mut f.log),
        &mut f.changed,
        |_, _| {
            if !swapped.replace(true) {
                fs::rename(&manifest, manifest.with_file_name("reserved.json")).unwrap();
                put(&manifest, "unrelated", 1);
            }
            false
        },
    );
    assert_eq!(result.err(), Some("storage"));
    assert!(f.changed.is_empty());
    assert_eq!(fs::read_to_string(&manifest).unwrap(), "unrelated");
    assert_eq!(fs::read_to_string(f.src.join("文.TXT")).unwrap(), "bbbbb");
    assert_eq!(
        fs::read_to_string(f.src.join("nested/文.TXT")).unwrap(),
        "aaaa"
    );
}
