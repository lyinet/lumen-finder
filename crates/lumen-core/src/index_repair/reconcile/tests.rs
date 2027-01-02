use super::*;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

fn fixture() -> (Config, Index, PathBuf) {
    static SEQ: AtomicUsize = AtomicUsize::new(0);
    let dir = loop {
        let path = std::env::temp_dir().join(format!(
            "health-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        match fs::create_dir(&path) {
            Ok(()) => break path,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => panic!("test directory: {e}"),
        }
    };
    let root = dir.join("synthetic");
    fs::create_dir(&root).unwrap();
    let mut config = Config::default();
    config.roots = vec![root.clone()];
    config.include_external = false;
    config.include_icloud = false;
    config.include_cloud_storage = false;
    config.excluded_paths = vec![root.join("excluded")];
    config.min_size = 1;
    (config, Index::open(dir.join("index.sqlite")).unwrap(), root)
}

fn add(index: &Index, p: &Path) {
    index.conn().execute("INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
        VALUES(?1,?2,?3,'txt',0,50,12,1,1,1,1)",
        params![p.to_str(),p.file_name().unwrap().to_str(),p.parent().unwrap().to_str()]).unwrap();
}

fn exists(index: &Index, p: &Path) -> bool {
    current(&index.conn(), p.to_str().unwrap())
        .unwrap()
        .is_some()
}

#[test]
#[cfg(unix)]
fn exact_counts_summary_and_cleanup_without_disk_changes() {
    use std::os::unix::fs::PermissionsExt;
    let (cfg, index, dir) = fixture();
    let live = dir.join("live.txt");
    fs::write(&live, "body").unwrap();
    let locked = dir.join("denied.txt");
    fs::write(&locked, "keep").unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0)).unwrap();
    for p in [
        &live,
        &dir.join("missing.txt"),
        &locked,
        &dir.join("./live.txt"),
        &dir.join("offline.txt"),
    ] {
        add(&index, p);
    }
    index
        .conn()
        .execute("UPDATE files SET cloud=1 WHERE name='offline.txt'", [])
        .unwrap();
    let mut review = RepairReview::default();
    let report = review.scan(&index, &cfg.roots).unwrap();
    let summary = serde_json::to_value(review.summary(report.revision).unwrap()).unwrap();
    assert_eq!(
        summary,
        serde_json::json!({"files":5,"missing":1,"outdated":1,"unreadable":1,"duplicates":1,"orphans":0,"skipped":1})
    );
    assert_eq!(report.unreadable, [locked.to_str().unwrap()]);
    let plan = review.preview(&index, &cfg, report.revision, None).unwrap();
    assert_eq!(
        plan.rows.iter().map(|r| r.action).collect::<Vec<_>>(),
        ["remove", "refresh"]
    );
    assert!(exists(&index, &dir.join("missing.txt")));
    let ticket = plan.ticket;
    assert_eq!(review.apply(&index, &cfg, ticket), Ok((1, 1)));
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    let after = review.scan(&index, &cfg.roots).unwrap();
    assert!(after.missing.is_empty() && after.outdated.is_empty());
    assert_eq!(
        (
            after.unreadable.len(),
            after.duplicates.len(),
            after.skipped
        ),
        (1, 1, 1)
    );
    assert_eq!(fs::read(&live).unwrap(), b"body");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(fs::read(&locked).unwrap(), b"keep");
    let plan = review
        .preview(&index, &cfg, after.revision, Some(dir.clone()))
        .unwrap();
    let ticket = plan.ticket;
    assert_eq!(review.apply(&index, &cfg, ticket), Ok((2, 1)));
    let checked = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(checked.files, 3);
    assert!(
        checked.unreadable.is_empty()
            && checked.duplicates.is_empty()
            && checked.outdated.is_empty()
    );
}

#[test]
fn rebuild_only_selected_tree_and_recheck() {
    let (cfg, index, dir) = fixture();
    let scope = dir.join("a");
    fs::create_dir_all(scope.join("sub")).unwrap();
    fs::create_dir(dir.join("excluded")).unwrap();
    fs::write(dir.join("excluded/x.txt"), "keep").unwrap();
    let sibling = dir.join("ab.txt");
    let live = scope.join("file.txt");
    let new = scope.join("sub/new.txt");
    fs::write(&live, "current").unwrap();
    fs::write(&new, "new").unwrap();
    add(&index, &live);
    add(&index, &sibling);
    add(&index, &scope.join("gone.txt"));
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    for invalid in [
        dir.join("excluded"),
        scope.join("../a"),
        dir.parent().unwrap().to_owned(),
    ] {
        assert_eq!(
            review.preview(&index, &cfg, rev, Some(invalid)).err(),
            Some(SCOPE)
        );
    }
    let plan = review
        .preview(&index, &cfg, rev, Some(scope.clone()))
        .unwrap();
    assert_eq!(plan.rows.len(), 3);
    assert!(!exists(&index, &new));
    let ticket = plan.ticket;
    assert_eq!(review.apply(&index, &cfg, ticket), Ok((2, 1)));
    assert!(exists(&index, &new) && exists(&index, &sibling));
    assert!(!exists(&index, &dir.join("excluded/x.txt")));
    let after = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(after.missing, [sibling.to_str().unwrap()]);
    assert!(after.outdated.is_empty());
    assert_eq!(
        index
            .conn()
            .query_row(
                "SELECT count(*) FROM files_fts WHERE files_fts MATCH 'new'",
                [],
                |r| r.get::<_, usize>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn changed_disk_or_index_rolls_back_entire_plan() {
    let (cfg, index, dir) = fixture();
    let missing = dir.join("missing.txt");
    let live = dir.join("live.txt");
    add(&index, &missing);
    add(&index, &live);
    fs::write(&live, "a").unwrap();
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    let ticket = review.preview(&index, &cfg, rev, None).unwrap().ticket;
    fs::File::open(&live)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH)
        .unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    assert!(exists(&index, &missing));
    let new = review.preview(&index, &cfg, rev, None).unwrap().ticket;
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    index
        .conn()
        .execute("UPDATE files SET size=99 WHERE name='live.txt'", [])
        .unwrap();
    assert_eq!(review.apply(&index, &cfg, new), Err(STALE));
    assert!(exists(&index, &missing));
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    let ticket = review.preview(&index, &cfg, rev, None).unwrap().ticket;
    fs::write(&missing, "returned").unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    assert_eq!(fs::read(&missing).unwrap(), b"returned");
}

#[test]
#[cfg(unix)]
fn nested_link_is_not_a_rebuild_or_deletion_boundary() {
    let (cfg, index, dir) = fixture();
    let link = dir.join("link");
    std::os::unix::fs::symlink(dir.parent().unwrap(), &link).unwrap();
    add(&index, &link.join("absent.txt"));
    let mut review = RepairReview::default();
    let r = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(r.skipped, 1);
    assert!(r.missing.is_empty());
    assert_eq!(
        review.preview(&index, &cfg, r.revision, Some(link)).err(),
        Some(SCOPE)
    );
}

#[test]
fn rebuild_protects_excluded_subtrees_and_cloud_owners() {
    let (cfg, index, root) = fixture();
    let excluded = root.join("excluded/missing.txt");
    let live = root.join("kept.txt");
    let alias = root.join("./kept.txt");
    fs::create_dir(root.join("excluded")).unwrap();
    fs::write(&live, "file").unwrap();
    add(&index, &excluded);
    add(&index, &live);
    add(&index, &alias);
    index
        .conn()
        .execute("UPDATE files SET cloud=1 WHERE path=?", [live.to_str()])
        .unwrap();
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    let plan = review.preview(&index, &cfg, rev, Some(root)).unwrap();
    assert_eq!(plan.rows.len(), 0);
}

#[test]
fn applying_after_scope_exclusion_keeps_the_whole_snapshot() {
    let (mut cfg, index, root) = fixture();
    let gone = root.join("sub/gone.txt");
    let another = root.join("another.txt");
    add(&index, &gone);
    add(&index, &another);
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    let ticket = review
        .preview(&index, &cfg, rev, Some(root.clone()))
        .unwrap()
        .ticket;
    cfg.excluded_paths.push(root.join("sub"));
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    assert!(exists(&index, &gone) && exists(&index, &another));
}

#[cfg(unix)]
#[test]
fn denied_directory_never_authorizes_missing_cleanup_or_ticket_replay() {
    use std::os::unix::fs::PermissionsExt;
    let (cfg, index, root) = fixture();
    let sub = root.join("sub");
    let absent = sub.join("absent.txt");
    fs::create_dir(&sub).unwrap();
    add(&index, &absent);
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &cfg.roots).unwrap().revision;
    let ticket = review.preview(&index, &cfg, rev, None).unwrap().ticket;
    fs::set_permissions(&sub, fs::Permissions::from_mode(0o400)).unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    fs::set_permissions(&sub, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    fs::set_permissions(&sub, fs::Permissions::from_mode(0o400)).unwrap();
    let after = review.scan(&index, &cfg.roots).unwrap();
    assert!(after.missing.is_empty());
    assert_eq!(after.unreadable, [absent.to_str().unwrap()]);
    fs::set_permissions(sub, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(exists(&index, &absent));
}

#[test]
fn missing_aliases_leave_no_second_cleanup_after_one_confirmed_batch() {
    let (cfg, index, root) = fixture();
    let paths = [
        root.join("gone.txt"),
        root.join("./gone.txt"),
        root.join("sub//lost.txt"),
        root.join("sub/lost.txt"),
    ];
    for path in &paths {
        add(&index, path);
    }
    let mut review = RepairReview::default();
    let report = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(
        (report.files, report.missing.len(), report.duplicates.len()),
        (4, 2, 2)
    );
    let plan = review.preview(&index, &cfg, report.revision, None).unwrap();
    let ticket = plan.ticket;
    let reviewed: Vec<_> = plan
        .rows
        .iter()
        .map(|r| (r.path.clone(), r.action))
        .collect();
    assert!(paths.iter().all(|p| exists(&index, p)));
    let result = review.apply(&index, &cfg, ticket).unwrap();
    let after = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(
        (after.files, after.missing.len(), after.duplicates.len()),
        (0, 0, 0)
    );
    assert_eq!(result, (0, 4));
    assert_eq!(reviewed.len(), 4);
    for path in paths {
        assert!(reviewed.contains(&(path.to_str().unwrap().to_owned(), "remove")));
    }
}

#[test]
fn missing_aliases_remain_outside_manual_selection_and_undo() {
    let (cfg, index, root) = fixture();
    let owner = root.join("gone.txt");
    let alias = root.join("./gone.txt");
    add(&index, &owner);
    add(&index, &alias);
    let mut review = RepairReview::default();
    let report = review.scan(&index, &cfg.roots).unwrap();
    assert_eq!(report.missing, [owner.to_str().unwrap()]);
    assert_eq!(
        review
            .clean(&index, &cfg.roots, report.revision, &[1])
            .err(),
        Some("invalidSelection")
    );
    let mut undo = review
        .clean(&index, &cfg.roots, report.revision, &[0])
        .unwrap();
    assert!(!exists(&index, &owner) && exists(&index, &alias));
    assert_eq!(
        undo.restore(&index, &cfg.roots).unwrap(),
        [Restore::Restored]
    );
    assert!(exists(&index, &owner) && exists(&index, &alias));
}

#[test]
fn missing_aliases_revalidate_cloud_state_and_returned_file_atomically() {
    let (cfg, index, root) = fixture();
    let owner = root.join("gone.txt");
    let alias = root.join("./gone.txt");
    add(&index, &owner);
    add(&index, &alias);
    let mut review = RepairReview::default();
    let report = review.scan(&index, &cfg.roots).unwrap();
    let ticket = review
        .preview(&index, &cfg, report.revision, None)
        .unwrap()
        .ticket;
    index
        .conn()
        .execute("UPDATE files SET cloud=1 WHERE path=?1", [alias.to_str()])
        .unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    assert!(exists(&index, &owner) && exists(&index, &alias));
    let report = review.scan(&index, &cfg.roots).unwrap();
    let plan = review.preview(&index, &cfg, report.revision, None).unwrap();
    assert_eq!(plan.rows.len(), 1);
    assert_eq!(plan.rows[0].path, owner.to_str().unwrap());
    let ticket = plan.ticket;
    fs::write(&owner, "returned").unwrap();
    assert_eq!(review.apply(&index, &cfg, ticket), Err(STALE));
    assert!(exists(&index, &owner) && exists(&index, &alias));
    assert_eq!(fs::read(&owner).unwrap(), b"returned");
}
