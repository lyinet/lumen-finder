use super::*;
use serde_json::json;

const A: &str = "/virtual/one.pdf";
const B: &str = "/Volumes/Synthetic Offline/二.txt";

fn exercise(root: &Path, data: serde_json::Value) -> Result<Reply> {
    run(root, serde_json::from_value(data).unwrap())
}

#[test]
fn edits_persist_offline_and_bulk_notes_are_opt_in() {
    let tmp = std::env::temp_dir().join(format!("lumen-tags-{}", std::process::id()));
    fs::create_dir(&tmp).unwrap();
    let call = |data| exercise(&tmp, data).unwrap();
    let read = |path| call(json!({"kind":"read","paths":[path]}));
    call(json!({"kind":"edit","paths":[B],"add":[" 保留 ","保留"],"remove":[],"note":"旧\n值"}));
    call(json!({"kind":"edit","paths":[A,B,A],"add":["Review","100%_"],"remove":[]}));
    assert_eq!(read(B).note.as_deref(), Some("旧\n值"));
    assert_eq!(read(A).note, None);
    assert_eq!(matching_paths(&tmp, "Review").unwrap(), [B, A]);
    assert!(matching_paths(&tmp, "100%").unwrap().is_empty());
    call(json!({"kind":"edit","paths":[A,B],"add":[],"remove":["Review"],"note":"both"}));
    assert_eq!(read(A).note.as_deref(), Some("both"));
    assert_eq!(read(B).note.as_deref(), Some("both"));
    assert_eq!(call(json!({"kind":"list"})).tags, ["100%_", "保留"]);
    call(json!({"kind":"edit","paths":[A],"add":[],"remove":["100%_"],"note":""}));
    assert!(read(A).tags.is_empty());
    assert_eq!(read(A).note, None);
    assert_eq!(matching_paths(&tmp, "100%_").unwrap(), [B]);
    assert_eq!(read(B).tags, ["100%_", "保留"]);
    fs::remove_dir_all(tmp).unwrap();
}

#[test]
fn invalid_batch_and_write_failure_leave_every_path_unchanged() {
    let tmp = std::env::temp_dir().join(format!("lumen-rollback-{}", std::process::id()));
    fs::create_dir(&tmp).unwrap();
    for req in [
        json!({"kind":"edit","paths":[A,"relative"],"add":["x"],"remove":[]}),
        json!({"kind":"edit","paths":[A,B],"add":["x"],"remove":[" x "]}),
        json!({"kind":"edit","paths":[A],"add":["x"," "],"remove":[]}),
        json!({"kind":"edit","paths":[A],"add":["x"],"remove":[],"note":"x".repeat(4001)}),
    ] {
        assert_eq!(exercise(&tmp, req).unwrap_err(), Error::Invalid);
    }
    database(&tmp)
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_second BEFORE INSERT ON tags WHEN NEW.path='/virtual/one.pdf'
         BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;",
        )
        .unwrap();
    let edit = json!({"kind":"edit","paths":[B,A],"add":["x"],"remove":[],"note":"new"});
    assert_eq!(exercise(&tmp, edit).unwrap_err(), Error::Storage);
    assert!(matching_paths(&tmp, "x").unwrap().is_empty());
    assert_eq!(
        exercise(&tmp, json!({"kind":"read","paths":[B]}))
            .unwrap()
            .note,
        None
    );
    fs::remove_dir_all(tmp).unwrap();
}
