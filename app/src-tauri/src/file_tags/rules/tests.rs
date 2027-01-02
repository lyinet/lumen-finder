use super::super::{matching_paths, run as annotations};
use super::*;
use serde_json::{json, Value};
use std::fs;

const A: &str = "/Volumes/Virtual/100%_预算/Résumé 1.PDF";
const B: &str = "/Volumes/Virtual/100%_预算/RÉSUMÉ 2.txt";

struct Fixture {
    root: std::path::PathBuf,
    index: Connection,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("tag-rules-{name}-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let index = Connection::open_in_memory().unwrap();
        index
            .execute_batch(
                "CREATE TABLE files(path TEXT PRIMARY KEY, name TEXT, size INTEGER, ext TEXT);",
            )
            .unwrap();
        let data = Self { root, index };
        for (path, size) in [
            (A, 0),
            (B, 1024),
            ("/Volumes/Virtual/100%_预算/Résumé 3.txt", 1025),
            ("/Volumes/Virtual/100%_预算/Résumé 4.png", 512),
            ("/Volumes/Virtual/100X_预算/Résumé 5.txt", 12),
            ("/Volumes/Virtual/100%_预算/Other.pdf", 512),
        ] {
            data.add(path, size);
        }
        data
    }

    fn add(&self, path: &str, size: i64) {
        let name = path.rsplit('/').next().unwrap();
        self.index
            .execute(
                "INSERT INTO files VALUES(?,?,?,?)",
                params![path, name, size, name.rsplit('.').next().unwrap()],
            )
            .unwrap();
    }

    fn run(&self, request: Value) -> Result<Reply> {
        run(
            &self.root,
            serde_json::from_value(request).unwrap(),
            |rule| rule.matches(&self.index),
        )
    }

    fn call(&self, request: Value) -> Reply {
        self.run(request).unwrap()
    }

    fn manual(&self, request: Value) -> super::super::Reply {
        annotations(&self.root, serde_json::from_value(request).unwrap()).unwrap()
    }

    fn paths(&self, tag: &str) -> Vec<String> {
        matching_paths(&self.root, tag).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap()
    }
}

fn create() -> Value {
    json!({"kind":"create","rule":{
        "title":"Reports","tags":["Review"," Review ","预算"],"extensions":[".PDF","txt","pdf"],
        "name":"résumé","path":"100%_预算","min":0,"max":1024
    }})
}

#[test]
fn exact_preview_and_undo_survive_offline_reopen_and_rule_deletion() {
    let f = Fixture::new("undo");
    f.manual(
        json!({"kind":"edit","paths":[A],"add":["Review","old"],"remove":[],"note":"keep me"}),
    );
    f.manual(json!({"kind":"edit","paths":[B],"add":["old"],"remove":[],"note":"保留"}));
    f.call(create());
    let list = f.call(json!({"kind":"list"}));
    assert_eq!(list.rules[0].rule.extensions, ["pdf", "txt"]);
    let preview = f.call(json!({"kind":"preview","id":1}));
    assert_eq!(preview.paths, [B, A]);
    assert!(f.paths("预算").is_empty());
    let result = f.call(json!({"kind":"apply","id":1,"paths":preview.paths}));
    assert_eq!(result.history[0].matched, 2);
    assert_eq!(result.history[0].added, 3);
    assert_eq!(f.paths("预算"), preview.paths);
    assert_eq!(f.paths("Review"), preview.paths);
    assert_eq!(
        f.manual(json!({"kind":"read","paths":[A]})).note.as_deref(),
        Some("keep me")
    );
    f.call(json!({"kind":"delete","id":1}));
    f.index.execute("DELETE FROM files", []).unwrap();
    let offline = f.call(json!({"kind":"list"}));
    assert!(offline.rules.is_empty());
    assert_eq!(offline.history[0].title, "Reports");
    let undone = f.call(json!({"kind":"undo","id":1}));
    assert!(undone.history[0].undone);
    assert_eq!(f.paths("Review"), [A]);
    assert_eq!(f.paths("old"), [B, A]);
    assert!(f.paths("预算").is_empty());
    assert_eq!(
        f.manual(json!({"kind":"read","paths":[B]})).note.as_deref(),
        Some("保留")
    );
    assert_eq!(
        f.run(json!({"kind":"undo","id":1})).unwrap_err(),
        Error::Stale
    );
}

#[test]
fn invalid_disabled_or_changed_preview_cannot_write() {
    let f = Fixture::new("stale");
    for invalid in [
        json!({"min":1025}),
        json!({"max":-1}),
        json!({"tags":["bad,tag"]}),
        json!({"extensions":["."]}),
        json!({"path":"","name":"","min":null,"max":null,"extensions":[]}),
    ] {
        let mut request = create();
        for (key, val) in invalid.as_object().unwrap() {
            request["rule"][key] = val.clone()
        }
        assert_eq!(f.run(request).unwrap_err(), Error::Invalid);
    }
    f.call(create());
    let preview = json!({"kind":"preview","id":1});
    let paths = f.call(preview.clone()).paths;
    let apply = json!({"kind":"apply","id":1,"paths":paths});
    assert!(
        !f.call(json!({"kind":"enable","id":1,"enabled":false}))
            .rules[0]
            .enabled
    );
    assert_eq!(f.run(preview.clone()).unwrap_err(), Error::Stale);
    assert_eq!(f.run(apply.clone()).unwrap_err(), Error::Stale);
    f.call(json!({"kind":"enable","id":1,"enabled":true}));
    f.index
        .execute("DELETE FROM files WHERE path=?", [B])
        .unwrap();
    f.add("/Volumes/Virtual/100%_预算/Résumé 7.pdf", 512);
    assert_eq!(f.call(preview).paths.len(), paths.len());
    assert_eq!(f.run(apply).unwrap_err(), Error::Stale);
    assert!(f.paths("Review").is_empty());
    assert!(f.call(json!({"kind":"list"})).history.is_empty());
}

#[test]
fn failed_batches_roll_back_and_readded_tags_are_independent() {
    let f = Fixture::new("atomic");
    f.call(create());
    let apply = json!({"kind":"apply","id":1,"paths":[B,A]});
    let db = database(&f.root).unwrap();
    db.execute_batch(
        "CREATE TRIGGER stop_add BEFORE INSERT ON tag_additions
        WHEN (SELECT count(*) FROM tag_additions)=2 BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert_eq!(f.run(apply.clone()).unwrap_err(), Error::Storage);
    assert!(f.paths("Review").is_empty());
    assert!(f.call(json!({"kind":"list"})).history.is_empty());
    db.execute_batch("DROP TRIGGER stop_add").unwrap();
    f.call(apply.clone());
    assert_eq!(f.call(apply).history[0].added, 0);
    f.manual(json!({"kind":"edit","paths":[A],"add":[],"remove":["Review"]}));
    f.manual(json!({"kind":"edit","paths":[A],"add":["Review","new"],"remove":[]}));
    db.execute_batch(
        "CREATE TRIGGER stop_undo BEFORE DELETE ON tags
        WHEN OLD.tag='预算' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    let undo = json!({"kind":"undo","id":1});
    assert_eq!(f.run(undo.clone()).unwrap_err(), Error::Storage);
    assert_eq!(f.paths("Review"), [B, A]);
    assert!(!f.call(json!({"kind":"list"})).history[1].undone);
    db.execute_batch("DROP TRIGGER stop_undo").unwrap();
    f.call(undo);
    assert!(f.paths("预算").is_empty());
    assert_eq!(f.paths("Review"), [A]);
    assert_eq!(f.paths("new"), [A]);
}

#[test]
fn equivalent_unicode_matches_without_rewriting_annotation_paths() {
    let f = Fixture::new("unicode");
    // Index names and extensions are NFC, but the absolute path uses the
    // original spelling of a volume that supplies decomposed characters.
    let disk = "/Volumes/Cafe\u{301}/Re\u{301}sume\u{301}.te\u{301}x";
    let display = "/Volumes/Café/Résumé.téx";
    f.index
        .execute(
            "INSERT INTO files VALUES(?, 'Résumé.téx', 512, 'téx')",
            [disk],
        )
        .unwrap();
    let mut request = create();
    request["rule"]["extensions"] = json!([".TE\u{301}X"]);
    request["rule"]["path"] = json!("CAFÉ/");
    request["rule"]["name"] = json!("RE\u{301}SUME\u{301}");
    f.call(request);
    let preview = f.call(json!({"kind":"preview","id":1}));
    assert_eq!(preview.paths, [disk]);
    f.call(json!({"kind":"apply","id":1,"paths":preview.paths}));
    assert_eq!(f.paths("Review"), [disk]);
    assert!(f
        .manual(json!({"kind":"read","paths":[display]}))
        .tags
        .is_empty());
    f.call(json!({"kind":"undo","id":1}));
    assert!(f.paths("Review").is_empty());
}
