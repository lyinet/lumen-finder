use super::*;
use serde_json::{json, Value};

fn setup(fts: bool) -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, name TEXT, parent TEXT, cloud INTEGER);
         CREATE INDEX files_parent ON files(parent);",
    ).unwrap();
    if fts {
        db.execute_batch(
            "CREATE VIRTUAL TABLE files_fts USING fts5(name,name_py,parent,tokenize='trigram');
             CREATE TRIGGER ai AFTER INSERT ON files BEGIN
             INSERT INTO files_fts(rowid,name,parent) VALUES(new.id,new.name,new.parent); END;",
        )
        .unwrap();
    }
    db
}

fn add(db: &Connection, paths: &[&str]) {
    for path in paths {
        let (parent, name) = path.rsplit_once('/').unwrap();
        db.execute(
            "INSERT INTO files(path, name, parent, cloud) VALUES(?1, ?2, ?3, ?4)",
            (path, name, parent, parent == "/cloud"),
        )
        .unwrap();
    }
}

fn graph(db: &Connection, path: &str, filter: &str, page: u32) -> Value {
    let request = serde_json::from_value(json!({"path":path,"filter":filter,"page":page})).unwrap();
    serde_json::to_value(read(db, request).unwrap()).unwrap()
}

#[test]
fn file_relations_overlap_direction_and_filters() {
    for fts in [false, true] {
        let db = setup(fts);
        let root = "/draft/Report.docx";
        add(
            &db,
            &[
                root,
                "/draft/report.PDF",
                "/draft/notes.md",
                "/cloud/Report-v2_final-export.png",
                "/other/REPORT.txt",
                "/other/report.DOCX",
                "/other/reporter.pdf",
                "/other/Report-old.pdf",
                "/draft/nested/child.docx",
            ],
        );
        let all = graph(&db, root, "all", 0);
        assert_eq!(
            all["counts"],
            json!({"all":4,"format":2,"derived":2,"folder":2})
        );
        assert_eq!(
            all["rows"][0],
            json!({"path":"/draft/report.PDF", "format":true,
            "folder":true,"derived":"output","cloud":false,"offline":false})
        );
        let derived = graph(&db, root, "derived", 0);
        assert_eq!(derived["rows"].as_array().unwrap().len(), 2);
        assert_eq!(derived["rows"][1]["cloud"], true);
        assert_eq!(
            graph(&db, root, "format", 0)["rows"][1]["path"],
            "/other/REPORT.txt"
        );
        assert_eq!(
            graph(&db, root, "folder", 0)["rows"][1]["path"],
            "/draft/notes.md"
        );
        let back = graph(&db, "/draft/report.PDF", "derived", 0);
        assert_eq!(back["rows"][0]["derived"], "source");
        assert_eq!(back["rows"][0]["path"], root);
    }
}

#[test]
fn file_relations_unicode_versions_and_name_boundaries() {
    let db = setup(true);
    add(
        &db,
        &[
            "/a/图.psd",
            "/b/图_導出.png",
            "/c/图-v1.jpg",
            "/d/图@2x.png",
            "/e/图（2）.png",
            "/f/图片.jpg",
            "/g/图_导出.jpg",
            "/h/图.PNG",
            "/i/图",
            "/j/图.img.jpg",
            "/k/Cafe\u{301}.svg",
            "/l/CAFÉ.png",
            "/m/.draft",
            "/n/.draft.txt",
        ],
    );
    let one = graph(&db, "/a/图.psd", "all", 0);
    assert_eq!(
        one["counts"],
        json!({"all":6,"format":1,"derived":6,"folder":0})
    );
    let versions = graph(&db, "/b/图_導出.png", "derived", 0);
    assert_eq!(versions["rows"][0]["derived"], "source");
    assert_eq!(versions["rows"][1]["derived"], "version");
    assert_eq!(
        graph(&db, "/l/CAFÉ.png", "format", 0)["counts"]["format"],
        1
    );
    assert_eq!(graph(&db, "/m/.draft", "all", 0)["counts"]["all"], 0);
    assert_eq!(graph(&db, "/lost", "all", 0), Value::Null);
    assert!(serde_json::from_value::<Request>(json!({"path":"/x", "filter":"bad"})).is_err());
}

#[test]
fn file_relations_clamp_page_after_filter_and_removal() {
    let db = setup(true);
    let root = "/folder/design.ai";
    add(&db, &[root, "/export/design.png"]);
    for index in 0..81 {
        add(&db, &[&format!("/folder/{index:02}")]);
    }
    let last = graph(&db, root, "folder", u32::MAX);
    assert_eq!(last["page"], 2);
    assert_eq!(last["pageSize"], 40);
    assert_eq!(last["rows"][0]["path"], "/folder/80");
    db.execute("DELETE FROM files WHERE path='/folder/80'", [])
        .unwrap();
    assert_eq!(graph(&db, root, "folder", 2)["page"], 1);
    let format = graph(&db, root, "format", 2);
    assert_eq!(format["counts"]["all"], 81);
    assert_eq!(format["page"], 0);
    assert_eq!(format["rows"].as_array().unwrap().len(), 1);
}

#[test]
fn file_relations_versioned_exports_keep_intermediate_sources() {
    let paths = [
        "/src/Plan-v2.docx",
        "/out/Plan-v2-export.pdf",
        "/out/Plan-v2-export (1).pdf",
        "/v/Plan-v20.pdf",
        "/v/Plan-v2.1.pdf",
        "/v/Plan-v3-export.pdf",
        "/v/Plan-v2_導出（2）.png",
    ];
    for fts in [true, false] {
        let db = setup(fts);
        add(&db, &paths);
        let direction = |from: usize, to: usize| {
            let data = graph(&db, paths[from], "derived", 0);
            let row = data["rows"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["path"] == paths[to])
                .unwrap();
            row["derived"].clone()
        };
        assert_eq!(
            [
                direction(0, 1),
                direction(0, 2),
                direction(1, 0),
                direction(2, 0),
                direction(0, 3)
            ],
            ["output", "output", "source", "source", "version"]
        );
        assert_eq!(
            [
                direction(0, 4),
                direction(0, 5),
                direction(0, 6),
                direction(6, 0)
            ],
            ["version", "version", "output", "source"]
        );
    }
}
