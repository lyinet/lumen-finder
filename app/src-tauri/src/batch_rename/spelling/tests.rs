use super::*;
use std::fs;

struct Sandbox(PathBuf);

impl Sandbox {
    fn new() -> Self {
        let nonce = std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let path =
            std::env::temp_dir().join(format!("lumen-spelling-{}-{nonce}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn spelling_moves_and_rolls_back_without_overwriting() {
    let root = Sandbox::new();
    let a = root.0.join("report.txt");
    let b = root.0.join("REPORT.txt");
    fs::write(&a, b"body").unwrap();
    fs::File::open(&a).unwrap().sync_all().unwrap();
    let old = identity(&a).unwrap();
    assert!(matches!(
        change_spelling(&a, &b, old, exclusive),
        Outcome::Moved
    ));
    assert_eq!(fs::read(&b).unwrap(), b"body");
    let current = after_move(&b, old).unwrap();
    let mut calls = 0;
    let rollback = change_spelling(&b, &a, current, |from, to| {
        calls += 1;
        if calls == 2 {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        exclusive(from, to)
    });
    assert!(matches!(rollback, Outcome::RolledBack("conflict", Some(_))));
    let current = after_move(&b, current).unwrap();
    let outcome = change_spelling(&b, &a, current, |from, to| {
        if from == b {
            exclusive(from, to)
        } else {
            Err(io::ErrorKind::AlreadyExists.into())
        }
    });
    let Outcome::Parked(path) = outcome else {
        panic!("must retain recovery path");
    };
    assert_eq!(fs::read(&path).unwrap(), b"body");
    assert!(after_move(&path, current).is_some());
    exclusive(&path, &a).unwrap();
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
}

#[test]
fn reviewed_rule_names_restore_exact_paths_and_bytes() {
    use super::super::{Proposal, Review};
    let dir = Sandbox::new();
    let names = [
        ("a.md", "A.md"),
        ("b.txt", "run-B-20270102-008-final.txt"),
        ("MiX.tar.gz", "run-MIX.TAR-20270102-009-final.gz"),
    ];
    let mut review = Review::default();
    let item = |index: usize, to: &str| Proposal {
        id: index as i64 + 1,
        path: dir.0.join(names[index].0).to_str().unwrap().to_owned(),
        name: to.into(),
    };
    for (old, _) in names {
        fs::write(dir.0.join(old), old.as_bytes()).unwrap();
        fs::File::open(dir.0.join(old)).unwrap().sync_all().unwrap();
    }
    let duplicate = review.preview(
        vec![item(0, "one.md"), item(0, "two.md")],
        |_, _| true,
        |_, _| false,
    );
    assert_eq!(duplicate.statuses, ["conflict", "conflict"]);
    let items = names
        .iter()
        .enumerate()
        .map(|(i, (_, new))| item(i, new))
        .collect();
    let plan = review.preview(items, |_, _| true, |_, _| false);
    assert_eq!(plan.statuses, ["ready"; 3]);
    let (result, paths) = review.commit(plan.revision, false, |_, _| false).unwrap();
    assert_eq!(result.statuses, ["done"; 3]);
    for (i, (old, new)) in names.iter().enumerate() {
        assert_eq!(paths[i * 2 + 1], dir.0.join(new));
        assert_eq!(fs::read(dir.0.join(new)).unwrap(), old.as_bytes());
    }
    // Starting another preview cannot invalidate the latest undo record.
    review.preview(vec![], |_, _| true, |_, _| false);
    let (result, paths) = review.commit(plan.revision, true, |_, _| false).unwrap();
    assert_eq!(result.statuses, ["restored"; 3]);
    assert!(!result.undoable);
    let actual: std::collections::HashSet<_> = fs::read_dir(&dir.0)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(
        actual,
        names.iter().map(|(old, _)| dir.0.join(old)).collect()
    );
    for (i, (old, _)) in names.iter().enumerate() {
        assert_eq!(paths[i * 2 + 1], dir.0.join(old));
        assert_eq!(fs::read(dir.0.join(old)).unwrap(), old.as_bytes());
    }
}

#[test]
fn selected_hard_links_remain_undoable_after_a_partial_restore() {
    use super::super::{Proposal, Review};
    let dir = Sandbox::new();
    let path = |name: &str| dir.0.join(name);
    fs::write(path("first.txt"), b"shared").unwrap();
    fs::hard_link(path("first.txt"), path("second.txt")).unwrap();
    fs::File::open(path("first.txt"))
        .unwrap()
        .sync_all()
        .unwrap();
    let originals = ["first.txt", "second.txt"];
    let items = originals
        .iter()
        .enumerate()
        .map(|(i, name)| Proposal {
            id: i as i64 + 1,
            path: path(name).to_str().unwrap().to_owned(),
            name: format!("notes-{:03}.txt", i + 1),
        })
        .collect();
    let mut review = Review::default();
    let plan = review.preview(items, |_, _| true, |_, _| false);
    assert_eq!(plan.statuses, ["ready", "ready"]);
    let (result, _) = review.commit(plan.revision, false, |_, _| false).unwrap();
    assert_eq!(result.statuses, ["done", "done"]);
    fs::write(path("first.txt"), b"keep").unwrap();
    let (partial, _) = review.commit(plan.revision, true, |_, _| false).unwrap();
    assert_eq!(partial.statuses, ["conflict", "restored"]);
    assert_eq!(fs::read(path("first.txt")).unwrap(), b"keep");
    fs::remove_file(path("first.txt")).unwrap();
    let (restored, _) = review.commit(plan.revision, true, |_, _| false).unwrap();
    assert_eq!(restored.statuses, ["restored", "restored"]);
    assert!(!restored.undoable);
    for name in originals {
        assert_eq!(fs::read(path(name)).unwrap(), b"shared");
    }
    assert_eq!(identity(&path("first.txt")), identity(&path("second.txt")));
}
