use super::*;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Sandbox(PathBuf);
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn catalog() -> (Sandbox, Index, Vec<PathBuf>) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let temp = Sandbox(std::env::temp_dir().join(format!(
        "lumen-repair-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )));
    fs::create_dir(&temp.0).unwrap();
    let root = temp.0.join("synthetic");
    fs::create_dir(&root).unwrap();
    let index = Index::open(temp.0.join("fixture.db")).unwrap();
    (temp, index, vec![root])
}

fn add(index: &Index, id: i64, path: &Path) {
    index.conn().execute("INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen,stamp)
        VALUES(?1,?2,?3,?4,'txt',1,42,1,1,1,1,1,x'1234')",
        params![id,path.to_str(),path.file_name().unwrap().to_str(),path.parent().unwrap().to_str()]).unwrap();
}

fn count(index: &Index, table: &str) -> usize {
    index
        .conn()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn report_separates_aliases_orphans_and_unverifiable_paths() {
    let (temp, index, mut roots) = catalog();
    let root = &roots[0];
    fs::write(root.join("live"), b"fixture").unwrap();
    fs::hard_link(root.join("live"), root.join("hard")).unwrap();
    add(&index, 1, &root.join("live"));
    add(&index, 2, &root.join("./live"));
    add(&index, 3, &root.join("hard"));
    add(&index, 4, &root.join("gone/f.txt"));
    add(&index, 5, &temp.0.join("outside"));
    add(&index, 6, &root.join("cloud"));
    add(&index, 7, Path::new("relative/bad"));
    add(&index, 8, &root.join("../unsafe"));
    let unplugged = temp.0.join("unavailable");
    add(&index, 9, &unplugged.join("kept"));
    roots.push(unplugged);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET cloud=1 WHERE id=6;
        INSERT INTO opens VALUES(80,1,2);
        INSERT INTO content VALUES(81,1,42,'',0);
        INSERT INTO cjk_pending VALUES(82);
        INSERT INTO content_fts(rowid,toks) VALUES(83,'gone');",
        )
        .unwrap();
    let report = RepairReview::default().scan(&index, &roots).unwrap();
    assert_eq!((report.files, report.skipped), (9, 4));
    assert_eq!(
        report.missing,
        [roots[0].join("gone/f.txt").to_str().unwrap()]
    );
    assert_eq!(
        report.duplicates,
        [(
            roots[0].join("./live").display().to_string(),
            roots[0].join("live").display().to_string()
        )]
    );
    assert_eq!(
        report
            .orphans
            .iter()
            .map(|o| (o.table, o.id.as_str()))
            .collect::<Vec<_>>(),
        [
            ("files", "5"),
            ("content", "81"),
            ("opens", "80"),
            ("cjk_pending", "82"),
            ("content_fts", "83")
        ]
    );
    assert_eq!(count(&index, "files"), 9);
}

#[cfg(unix)]
#[test]
fn broken_links_and_directories_are_never_selected() {
    let (_temp, index, roots) = catalog();
    let root = &roots[0];
    std::os::unix::fs::symlink(root.join("absent"), root.join("link")).unwrap();
    fs::create_dir(root.join("dir")).unwrap();
    for (id, path) in ["link", "link/x", "dir"].iter().enumerate() {
        add(&index, id as i64 + 1, &root.join(path));
    }
    let report = RepairReview::default().scan(&index, &roots).unwrap();
    assert_eq!(report.skipped, 3);
    assert!(report.missing.is_empty());
}

#[test]
fn selection_is_single_use_and_atomic_when_a_path_or_snapshot_changes() {
    let (_temp, index, roots) = catalog();
    add(&index, 1, &roots[0].join("one"));
    let second = roots[0].join("two");
    add(&index, 2, &second);
    let mut review = RepairReview::default();
    let old = review.scan(&index, &roots).unwrap().revision;
    let rev = review.scan(&index, &roots).unwrap().revision;
    assert_eq!(review.clean(&index, &roots, old, &[0]).err(), Some(STALE));
    for keys in [vec![], vec![0, 0], vec![0, 2], vec![usize::MAX]] {
        assert_eq!(
            review.clean(&index, &roots, rev, &keys).err(),
            Some("invalidSelection")
        );
    }
    fs::write(&second, b"back").unwrap();
    assert_eq!(
        review.clean(&index, &roots, rev, &[0, 1]).err(),
        Some(STALE)
    );
    assert_eq!(count(&index, "files"), 2);
    assert_eq!(fs::read(&second).unwrap(), b"back");
    fs::remove_file(&second).unwrap();
    assert_eq!(review.clean(&index, &roots, rev, &[0]).err(), Some(STALE));
    let rev = review.scan(&index, &roots).unwrap().revision;
    index
        .conn()
        .execute("UPDATE files SET seen_gen=9 WHERE id=2", [])
        .unwrap();
    assert_eq!(
        review.clean(&index, &roots, rev, &[0, 1]).err(),
        Some(STALE)
    );
    assert_eq!(count(&index, "files"), 2);
    let rev = review.scan(&index, &roots).unwrap().revision;
    assert_eq!(review.clean(&index, &[], rev, &[0]).err(), Some(STALE));
}

#[test]
fn repair_restores_index_and_search_dependencies_without_touching_disk() {
    let (_temp, index, roots) = catalog();
    let path = roots[0].join("蓝色-lost.txt");
    add(&index, 1, &path);
    add(&index, 2, &roots[0].join("unselected"));
    index
        .conn()
        .execute_batch(
            "INSERT INTO content VALUES(1,1,42,'sunshine',0);
        INSERT INTO content_fts(rowid,toks) VALUES(1,'sunshine');
        INSERT INTO vectors VALUES(1,1,42,3,x'00');
        INSERT INTO name_vectors VALUES(1,1,42,4,x'01');
        INSERT INTO file_activity VALUES(1,1,1,22);
        INSERT INTO opens VALUES(1,5,22);",
        )
        .unwrap();
    let before = record(&index.conn(), 1).unwrap();
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &roots).unwrap().revision;
    let mut undo = review.clean(&index, &roots, rev, &[0]).unwrap();
    assert_eq!(undo.paths().collect::<Vec<_>>(), [path.to_str().unwrap()]);
    assert_eq!(count(&index, "files"), 1);
    for &(table, _) in DEPENDENTS {
        assert_eq!(count(&index, table), 0);
    }
    assert_eq!(count(&index, "content_fts"), 0);
    assert_eq!(undo.restore(&index, &roots).unwrap(), [Restore::Restored]);
    assert_eq!(record(&index.conn(), 1).unwrap(), before);
    for &(table, _) in DEPENDENTS {
        assert_eq!(count(&index, table), 1);
    }
    for query in [
        "files_fts WHERE files_fts MATCH 'lost'",
        "files_cjk WHERE files_cjk MATCH '蓝色'",
        "content_fts WHERE content_fts MATCH 'sunshine'",
    ] {
        assert_eq!(count(&index, query), 1);
    }
    assert_eq!(count(&index, "cjk_pending WHERE id=2"), 1);
    assert!(!path.exists());
}

#[test]
fn undo_retries_conflicts_without_overwriting_or_replaying() {
    let (_temp, index, roots) = catalog();
    let path = roots[0].join("a");
    add(&index, 1, &path);
    add(&index, 2, &roots[0].join("b"));
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &roots).unwrap().revision;
    let mut undo = review.clean(&index, &roots, rev, &[0, 1]).unwrap();
    add(&index, 1, &roots[0].join("new"));
    assert_eq!(
        undo.restore(&index, &roots).unwrap(),
        [Restore::Conflict, Restore::Restored]
    );
    assert_eq!(count(&index, "files WHERE name='new'"), 1);
    index
        .conn()
        .execute("DELETE FROM files WHERE id=1", [])
        .unwrap();
    fs::write(&path, b"returned").unwrap();
    assert_eq!(undo.restore(&index, &roots).unwrap()[0], Restore::Conflict);
    fs::remove_file(&path).unwrap();
    assert_eq!(
        undo.restore(&index, &roots).unwrap(),
        [Restore::Restored, Restore::Restored]
    );
    assert_eq!(count(&index, "files"), 2);
}

#[test]
fn privacy_reset_expires_undo() {
    let (_temp, index, roots) = catalog();
    add(&index, 1, &roots[0].join("a"));
    index
        .conn()
        .execute("INSERT INTO opens VALUES(1,5,22)", [])
        .unwrap();
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &roots).unwrap().revision;
    let mut undo = review.clean(&index, &roots, rev, &[0]).unwrap();
    index.clear_file_activity().unwrap();
    assert_eq!(undo.restore(&index, &roots).unwrap(), [Restore::Expired]);
    assert_eq!(count(&index, "opens"), 0);
    assert_eq!(count(&index, "files"), 0);
}

#[test]
fn i_cloud_eviction_between_review_and_commit_is_not_a_deletion() {
    let (_temp, index, roots) = catalog();
    let path = roots[0].join("report.pdf");
    add(&index, 1, &path);
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &roots).unwrap().revision;
    fs::write(
        roots[0].join(".report.pdf.icloud"),
        b"synthetic placeholder",
    )
    .unwrap();
    assert_eq!(review.clean(&index, &roots, rev, &[0]).err(), Some(STALE));
    let report = review.scan(&index, &roots).unwrap();
    assert!(report.missing.is_empty());
    assert_eq!(report.skipped, 1);
    assert_eq!(count(&index, "files"), 1);
}

#[test]
fn missing_nested_root_itself_is_not_an_entry_to_clean() {
    let (_temp, index, mut roots) = catalog();
    let unmounted = roots[0].join("unmounted");
    add(&index, 1, &unmounted);
    roots.push(unmounted);
    let report = RepairReview::default().scan(&index, &roots).unwrap();
    assert!(report.missing.is_empty());
    assert_eq!(report.skipped, 1);
}

#[test]
fn placeholder_appearing_after_cleanup_blocks_undo_until_retry() {
    let (_temp, index, roots) = catalog();
    let path = roots[0].join("报告 1.pdf");
    let placeholder = roots[0].join(".报告 1.pdf.icloud");
    add(&index, 1, &path);
    add(&index, 2, &roots[0].join("other.pdf"));
    let mut review = RepairReview::default();
    let rev = review.scan(&index, &roots).unwrap().revision;
    let mut undo = review.clean(&index, &roots, rev, &[0, 1]).unwrap();

    fs::write(&placeholder, b"synthetic placeholder").unwrap();
    assert_eq!(
        undo.restore(&index, &roots).unwrap(),
        [Restore::Conflict, Restore::Restored]
    );
    assert_eq!(count(&index, "files WHERE id=1"), 0);
    assert_eq!(count(&index, "files WHERE id=2"), 1);
    assert_eq!(fs::read(&placeholder).unwrap(), b"synthetic placeholder");
    assert!(!path.exists());

    fs::remove_file(&placeholder).unwrap();
    assert_eq!(
        undo.restore(&index, &roots).unwrap(),
        [Restore::Restored, Restore::Restored]
    );
    assert_eq!(count(&index, "files"), 2);
}
