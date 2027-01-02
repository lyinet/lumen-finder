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

#[test]
fn metadata_review_commit_and_undo_are_atomic() {
    let root = std::env::temp_dir().join(format!("annotation-review-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let edit = |paths, add, remove, note, color| {
        let request =
            json!({"paths": paths, "add": add, "remove": remove, "note": note, "color": color});
        metadata::preview(&root, serde_json::from_value(request).unwrap()).unwrap()
    };
    let read = |path| exercise(&root, json!({"kind":"read","paths":[path]})).unwrap();
    let colors = || {
        exercise(&root, json!({"kind":"colors","paths":[A,B]}))
            .unwrap()
            .colors
    };
    let seed = edit(json!([B]), json!(["old"]), json!([]), "original", "red");
    metadata::apply(&root, &seed, false).unwrap();
    let preview = || {
        edit(
            json!([A, B, A]),
            json!(["new"]),
            json!(["old"]),
            "revised",
            "blue",
        )
    };
    let plan = preview();
    assert_eq!(plan.len(), 2);
    assert_eq!(read(B).tags, ["old"]);
    assert_eq!(colors(), [(B.into(), "red".into())]);
    exercise(
        &root,
        json!({"kind":"edit","paths":[A],"add":[],"remove":[],"note":"later"}),
    )
    .unwrap();
    assert_eq!(metadata::apply(&root, &plan, false), Err(Error::Stale));
    assert_eq!(read(B).note.as_deref(), Some("original"));
    assert_eq!(colors(), [(B.into(), "red".into())]);
    let plan = preview();
    metadata::apply(&root, &plan, false).unwrap();
    assert_eq!(read(B).tags, ["new"]);
    assert_eq!(colors().len(), 2);
    assert_eq!(metadata::apply(&root, &plan, false), Err(Error::Stale));
    let clear = edit(json!([A, B]), json!([]), json!(["new"]), "", "");
    metadata::apply(&root, &clear, false).unwrap();
    assert!(colors().is_empty() && read(B).tags.is_empty() && read(A).note.is_none());
    assert_eq!(metadata::apply(&root, &plan, true), Err(Error::Stale));
    metadata::apply(&root, &clear, true).unwrap();
    metadata::apply(&root, &plan, true).unwrap();
    assert_eq!(read(A).note.as_deref(), Some("later"));
    assert_eq!(read(B).tags, ["old"]);
    assert_eq!(read(B).note.as_deref(), Some("original"));
    assert_eq!(colors(), [(B.into(), "red".into())]);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn metadata_undo_ignores_paths_unchanged_by_the_batch() {
    let root = std::env::temp_dir().join(format!("annotation-skip-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let manual = |note| {
        exercise(
            &root,
            json!({"kind":"edit","paths":[A],"add":["existing"],"remove":[],"note":note}),
        )
        .unwrap()
    };
    manual("before");
    let request = json!({"paths":[A,B],"add":["existing"],"remove":[]});
    let plan = metadata::preview(&root, serde_json::from_value(request).unwrap()).unwrap();
    assert_eq!(plan.iter().filter(|row| row.changed).count(), 1);
    metadata::apply(&root, &plan, false).unwrap();
    manual("independent");
    metadata::apply(&root, &plan, true).unwrap();
    assert_eq!(matching_paths(&root, "existing").unwrap(), [A]);
    assert_eq!(
        exercise(&root, json!({"kind":"read","paths":[A]}))
            .unwrap()
            .note
            .as_deref(),
        Some("independent")
    );
    fs::remove_dir_all(root).unwrap();
}
