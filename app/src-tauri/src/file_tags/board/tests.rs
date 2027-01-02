use super::*;
use crate::file_tags::metadata;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let data = std::env::temp_dir().join(format!("board-{name}-{}", std::process::id()));
        fs::create_dir(&data).unwrap();
        let fixture = Self(data);
        fixture
            .index()
            .execute_batch("CREATE TABLE files (path TEXT NOT NULL UNIQUE, size INTEGER NOT NULL);")
            .unwrap();
        fixture
    }

    fn index(&self) -> Connection {
        Connection::open(self.0.join("index.db")).unwrap()
    }

    fn page(&self, request: Value) -> Value {
        let req = serde_json::from_value(request).unwrap();
        serde_json::to_value(query(&self.0, &self.0.join("index.db"), req).unwrap()).unwrap()
    }

    fn edit(&self, request: Value) -> Vec<metadata::Change> {
        let plan = metadata::preview(&self.0, serde_json::from_value(request).unwrap()).unwrap();
        metadata::apply(&self.0, &plan, false).unwrap();
        plan
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn board_groups_intersect_without_leaking_notes_or_detached_paths() {
    let data = Fixture::new("groups");
    assert_eq!(data.page(json!({"groupBy":"tag"}))["indexed"], 0);
    data.index()
        .execute_batch("INSERT INTO files VALUES ('/a',10),('/b',20),('/c',30),('/d',40);")
        .unwrap();
    data.edit(json!({"paths":["/detached"],"add":["offline"],"remove":[],"note":"secret fixture"}));
    data.edit(json!({"paths":["/a","/b"],"add":["A"],"remove":[],"color":"blue"}));
    data.edit(json!({"paths":["/a","/c"],"add":["100%_'中文"],"remove":[],"note":"fixture body"}));
    let result = data.page(json!({"groupBy":"tag"}));
    assert_eq!(result["tags"], json!(["100%_'中文", "A"]));
    assert_eq!(result["matched"], 4);
    assert_eq!(result["bytes"], 100);
    assert_eq!(
        result["groups"],
        json!([
            {"key":"100%_'中文","count":2,"bytes":40},
            {"key":"A","count":2,"bytes":30},
            {"key":"","count":1,"bytes":40}
        ])
    );
    assert!(!result.to_string().contains("fixture"));
    assert!(!result.to_string().contains("detached"));
    let one = data.page(
        json!({"groupBy":"tag","group":"100%_'中文","tag":"A","color":"blue","hasNote":true}),
    );
    assert_eq!(
        one["rows"],
        json!([{"path":"/a","size":10,"tags":["100%_'中文","A"],"color":"blue","hasNote":true}])
    );
    let cross = data.page(json!({"groupBy":"tag","group":"A","tag":"100%_'中文"}));
    assert_eq!(cross["matched"], 2);
    assert_eq!(cross["rows"], one["rows"]);
    let plain = data.page(json!({"groupBy":"note","tag":"","color":"","hasNote":false}));
    assert_eq!(
        plain["groups"],
        json!([{"key":"without","count":1,"bytes":40}])
    );
    assert_eq!(plain["rows"][0]["path"], "/d");
    let blue = data.page(json!({"groupBy":"color","group":"blue"}));
    assert_eq!(
        blue["groups"],
        json!([{"key":"","count":2,"bytes":70},{"key":"blue","count":2,"bytes":30}])
    );
    assert_eq!(blue["rows"].as_array().unwrap().len(), 2);
    let note = data.page(json!({"groupBy":"note","group":"with","color":""}));
    assert_eq!(note["rows"][0]["path"], "/c");
    let none = data.page(json!({"groupBy":"tag","tag":"a"}));
    assert_eq!(none["matched"], 0);
    assert_eq!(none["groups"], json!([]));
    let clear = data
        .edit(json!({"paths":["/a","/c"],"add":[],"remove":["100%_'中文"],"note":"","color":""}));
    assert_eq!(
        data.page(json!({"groupBy":"note","group":"with"}))["rows"],
        json!([])
    );
    metadata::apply(&data.0, &clear, true).unwrap();
    assert_eq!(data.page(json!({"groupBy":"tag"})), result);
    data.index()
        .execute("DELETE FROM files WHERE path='/a'", [])
        .unwrap();
    assert_eq!(data.page(json!({"groupBy":"tag","tag":"A"}))["matched"], 1);
}

#[test]
fn board_retains_only_indexed_matches_across_groups_and_pages() {
    let data = Fixture::new("selection");
    data.index()
        .execute_batch("INSERT INTO files VALUES ('/a',10),('/b',20),('/c',30),('/d',40);")
        .unwrap();
    data.edit(json!({"paths":["/a","/b","/c","/d"],"add":["A"],"remove":[],"color":"blue"}));
    data.edit(json!({"paths":["/a"],"add":[],"remove":[],"note":"fixture"}));
    data.edit(json!({"paths":["/d"],"add":[],"remove":[],"color":"red"}));
    data.index()
        .execute("DELETE FROM files WHERE path='/c'", [])
        .unwrap();
    let report = data.page(json!({
        "groupBy":"note","group":"with","tag":"A","color":"blue",
        "selected":["/a","/b","/b","/c","/d","/missing"]
    }));
    assert_eq!(report["rows"].as_array().unwrap().len(), 1);
    let mut paths = report["retained"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap())
        .collect::<Vec<_>>();
    paths.sort_unstable();
    assert_eq!(paths, ["/a", "/b"]);
}

#[test]
fn board_pages_and_validates_inputs() {
    let data = Fixture::new("paging");
    data.index()
        .execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<123)
         INSERT INTO files SELECT printf('/%03d',i),i FROM n;",
        )
        .unwrap();
    let first = data.page(json!({"groupBy":"color","group":""}));
    assert_eq!(first["pageSize"], 50);
    assert_eq!(first["rows"].as_array().unwrap().len(), 50);
    assert_eq!(first["groups"][0]["count"], 123);
    let last = data.page(json!({"groupBy":"color","group":"","page":999}));
    assert_eq!(last["page"], 2);
    assert_eq!(last["rows"][0]["path"], "/101");
    assert_eq!(last["rows"].as_array().unwrap().len(), 23);
    for invalid in [
        json!({"groupBy":"color","group":"magenta"}),
        json!({"groupBy":"note","group":"maybe"}),
        json!({"groupBy":"tag","tag":"bad,tag"}),
    ] {
        let req = serde_json::from_value(invalid).unwrap();
        assert_eq!(
            query(&data.0, &data.0.join("index.db"), req).err(),
            Some(Error::Invalid)
        );
    }
    for invalid in [
        json!({"groupBy":"other"}),
        json!({"groupBy":"note","page":-1}),
        json!({"groupBy":"note","path":"/other"}),
    ] {
        assert!(serde_json::from_value::<Request>(invalid).is_err());
    }
}
