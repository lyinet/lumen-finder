use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

struct Fixture(PathBuf);

impl Fixture {
    fn create(case: &str) -> Self {
        let base = std::env::current_dir().unwrap().join("target");
        fs::create_dir_all(&base).unwrap();
        let dir = base.join(format!("audit-{case}-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn folder_keeps_zero_and_special_bits_without_descending_links() {
    let fixture = Fixture::create("folder");
    let root = fixture.0.join("docs");
    let data = root.join("app-data");
    let nested = root.join("nested");
    fs::create_dir_all(&data).unwrap();
    fs::create_dir(&nested).unwrap();
    fs::write(data.join("skip"), []).unwrap();
    fs::write(fixture.0.join("outside"), []).unwrap();
    symlink(&fixture.0, root.join("loop")).unwrap();
    symlink("missing", root.join("broken")).unwrap();
    for (name, mode) in [
        ("empty", 0),
        ("readonly", 0o444),
        ("public", 0o666),
        ("special", 0o1777),
    ] {
        let path = nested.join(name);
        fs::write(&path, []).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let report = folder(root.to_str().unwrap(), &data, |_| false).unwrap();
    assert!(!report.incomplete && !report.truncated);
    assert_eq!(report.entries.len(), 8);
    let find = |name: &str| {
        report
            .entries
            .iter()
            .find(|e| Path::new(&e.path).ends_with(name))
            .unwrap()
    };
    assert_eq!(find("nested").kind, "directory");
    assert_eq!(find("loop").kind, "symlink");
    assert_eq!(find("broken").kind, "symlink");
    assert_eq!(find("empty").mode, Some(0));
    assert_eq!(find("readonly").mode, Some(0o444));
    assert_eq!(find("public").mode, Some(0o666));
    assert_eq!(find("special").mode, Some(0o1777));
    let actual = fs::symlink_metadata(nested.join("special")).unwrap();
    assert_eq!(find("special").uid, Some(actual.uid()));
    assert_eq!(find("special").gid, Some(actual.gid()));
    assert_eq!(find("special").links, Some(1));
    assert_eq!(actual.mode() & 0o7777, 0o1777);
    let partial = folder(root.to_str().unwrap(), &data, |p| p == nested).unwrap();
    assert!(partial.incomplete);
    assert!(!partial.entries.iter().any(|e| e.path.ends_with("/empty")));
    for path in [
        data,
        root.join("loop"),
        root.join("loop/docs"),
        root.join("../docs"),
    ] {
        assert!(folder(path.to_str().unwrap(), &root.join("app-data"), |_| false).is_err());
    }
}

#[test]
fn indexed_scope_marks_stale_missing_linked_and_offline_items() {
    let fixture = Fixture::create("hits");
    let base = &fixture.0;
    let path = |name: &str| base.join(name).to_str().unwrap().to_owned();
    fs::write(base.join("file"), []).unwrap();
    fs::hard_link(base.join("file"), base.join("hard")).unwrap();
    symlink("file", base.join("link")).unwrap();
    symlink(base, base.join("back")).unwrap();
    let items = vec![
        (1, path("file")),
        (1, path("file")),
        (2, path("hard")),
        (3, path("link")),
        (4, path("back/file")),
        (5, path("missing")),
        (6, path("back/../file")),
    ];
    let report = results(items, &base.join("data"), |id, _| id != 2, |_| false);
    assert_eq!(report.entries.len(), 6);
    assert_eq!(report.entries[0].links, Some(2));
    assert_eq!(report.entries[2].kind, "symlink");
    for i in [1, 3, 4, 5] {
        assert_eq!(report.entries[i].kind, "unavailable");
        assert_eq!(report.entries[i].mode, None);
    }
    let report = results(
        vec![(1, path("file"))],
        &base.join("data"),
        |_, _| true,
        |_| true,
    );
    assert_eq!(report.entries[0].kind, "unavailable");
    let report = results(vec![(1, path("file"))], base, |_, _| true, |_| false);
    assert_eq!(report.entries[0].kind, "unavailable");
}

#[test]
fn bounded_scan_distinguishes_exact_limit_from_overflow() {
    for extra in [0, 1] {
        let items = (0..LIMIT + extra)
            .map(|i| (i as i64, format!("/synthetic/{i}")))
            .collect();
        let report = results(items, Path::new("/data"), |_, _| false, |_| false);
        assert_eq!(report.entries.len(), LIMIT);
        assert_eq!(report.truncated, extra == 1);
    }
}
