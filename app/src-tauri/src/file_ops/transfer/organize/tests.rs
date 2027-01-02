use super::super::tree::private_dir;
use super::*;
use std::time::{Duration, UNIX_EPOCH};

fn root() -> PathBuf {
    private_dir(&std::env::temp_dir(), "lumen-organize-")
        .unwrap()
        .root
}
fn put(dir: &Path, name: &str, body: &str) {
    let mut f = fs::File::create_new(dir.join(name)).unwrap();
    std::io::Write::write_all(&mut f, body.as_bytes()).unwrap();
    f.sync_all().unwrap();
    f.set_modified(UNIX_EPOCH + Duration::from_secs(123))
        .unwrap();
}
fn rules() -> Vec<Rule> {
    let first = Rule {
        name: "Photos".into(),
        enabled: true,
        target: "Images".into(),
        extensions: ".jpg, PNG".into(),
        kind: Some(Kind::Image),
        min: Some(3),
        max: Some(3),
        since: Some(123),
        until: Some(123),
        pattern: "IMG.".into(),
        regex: false,
    };
    vec![
        Rule {
            enabled: false,
            name: "Disabled".into(),
            ..first.clone()
        },
        first.clone(),
        Rule {
            name: "Fallback".into(),
            target: "Other".into(),
            extensions: String::new(),
            kind: None,
            min: None,
            max: None,
            pattern: r"^img[.0-9]".into(),
            regex: true,
            ..first
        },
    ]
}
fn ok(_: &Path, _: &Path) -> bool {
    false
}

#[test]
fn ordered_plan_exclusive_move_and_log_undo() {
    let dir = root();
    for (name, text) in [
        ("IMG.1.JPG", "abc"),
        ("img.2.png", "def"),
        ("img.3.jpg", "long"),
        ("img4.JPG", "ghi"),
        ("x.txt", "xyz"),
    ] {
        put(&dir, name, text);
    }
    fs::create_dir(dir.join("Images")).unwrap();
    put(&dir.join("Images"), "img.2.png", "keep");
    let mut p = Planner::default();
    let plan = p.preview(dir.clone(), &rules(), ok).unwrap();
    assert_eq!(
        plan.rows
            .iter()
            .map(|r| (
                r.from.file_name().unwrap().to_str().unwrap(),
                r.rule.as_deref(),
                r.status
            ))
            .collect::<Vec<_>>(),
        [
            ("IMG.1.JPG", Some("Photos"), "ready"),
            ("img.2.png", Some("Photos"), "conflict"),
            ("img.3.jpg", Some("Fallback"), "ready"),
            ("img4.JPG", Some("Fallback"), "ready"),
            ("x.txt", None, "unmatched")
        ]
    );
    assert!(!dir.join("Other").exists());
    let paths: Vec<_> = plan
        .rows
        .iter()
        .map(|r| {
            (
                r.from.clone(),
                r.to.clone(),
                fs::read(&r.from).unwrap(),
                r.status,
            )
        })
        .collect();
    let rev = plan.revision;
    let mut log: Transfers = Transfers::default();
    let (batch, changed) = p.commit(rev, &mut log, ok).unwrap();
    assert_eq!(changed.len(), 6);
    let ticket = batch.revision;
    for (row, (from, to, body, status)) in batch.rows.iter().zip(&paths) {
        assert_eq!((&row.from, &row.to), (from, to));
        if *status == "ready" {
            assert!(!from.exists());
            assert_eq!(&fs::read(to).unwrap(), body);
            assert!(row.undoable);
        } else {
            assert_eq!(row.status, *status);
            assert_eq!(&fs::read(from).unwrap(), body);
        }
    }
    assert_eq!(fs::read(dir.join("Images/img.2.png")).unwrap(), b"keep");
    assert_eq!(p.commit(rev, &mut log, ok).err(), Some("staleTransfer"));
    assert!(log.is_move(ticket, true));
    let (_, changed) = log
        .commit(ticket, true, |_, _| false, ok, |_| panic!())
        .unwrap();
    assert_eq!(changed.len(), 6);
    for (from, to, body, status) in paths {
        assert_eq!(fs::read(from).unwrap(), body);
        if status == "ready" {
            assert!(!to.exists());
        }
    }
}

#[test]
fn validates_and_persists_order_limits_and_enabled_state() {
    let data = root();
    let mut p = Planner::default();
    let mut r = rules();
    r.swap(1, 2);
    p.save(&data, &r).unwrap();
    let saved = load(&data).unwrap();
    assert_eq!(saved, r);
    put(&data, "img.1.jpg", "abc");
    let id = identity(&data.join("img.1.jpg")).unwrap();
    let first = compile(&saved).unwrap();
    assert_eq!(
        first
            .iter()
            .find(|m| m.matches("img.1.jpg", "jpg", id))
            .unwrap()
            .rule
            .name,
        "Fallback"
    );
    let mut old = id;
    old.3 -= 1;
    assert!(!first[2].matches("img.1.jpg", "jpg", old));
    assert!(!first[2].matches("img.1.jpg", "txt", id));
    r[1].pattern = "[".into();
    assert_eq!(p.save(&data, &r), Err("patternInvalid"));
    for invalid in ["..", "/abs", "a/b", "", "."] {
        r[0].target = invalid.into();
        assert_eq!(p.save(&data, &r), Err("ruleInvalid"));
    }
    assert_eq!(load(&data).unwrap(), saved);
}

#[test]
fn late_collisions_changes_links_and_retry() {
    let dir = root();
    for k in ["img.1.jpg", "img1", "img2", "img3"] {
        put(&dir, k, "abc");
    }
    std::os::unix::fs::symlink(root(), dir.join("Images")).unwrap();
    fs::create_dir(dir.join("Other")).unwrap();
    let mut p = Planner::default();
    let mut log: Transfers = Transfers::default();
    let stale = p.preview(dir.clone(), &rules(), ok).unwrap().revision;
    let rev = p.preview(dir.clone(), &rules(), ok).unwrap().revision;
    put(&dir.join("Other"), "img1", "keep");
    fs::File::open(dir.join("img2"))
        .unwrap()
        .set_modified(UNIX_EPOCH)
        .unwrap();
    assert_eq!(p.commit(stale, &mut log, ok).err(), Some("staleTransfer"));
    let (batch, _) = p.commit(rev, &mut log, ok).unwrap();
    assert_eq!(
        batch.rows.iter().map(|r| r.status).collect::<Vec<_>>(),
        ["conflict", "conflict", "changed", "done"]
    );
    let ticket = batch.revision;
    put(&dir, "img3", "new");
    let (batch, _) = log
        .commit(ticket, true, |_, _| false, ok, |_| panic!())
        .unwrap();
    assert!(batch.rows[3].undoable);
    assert_eq!(fs::read(dir.join("img3")).unwrap(), b"new");
    assert_eq!(fs::read(dir.join("Other/img1")).unwrap(), b"keep");
    fs::rename(dir.join("img3"), dir.join("saved")).unwrap();
    log.commit(ticket, true, |_, _| false, ok, |_| panic!())
        .unwrap();
    assert_eq!(fs::read(dir.join("img3")).unwrap(), b"abc");
}
