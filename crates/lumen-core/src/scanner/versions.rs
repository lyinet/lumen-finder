//! Force races at the boundaries between walking, extraction, embedding and
//! committing. No sleeps or assumptions about filesystem clock resolution.
use super::*;
use crate::content::{index_content, index_pending};
use crate::semantic::{index_semantic, Model};
use crate::{set_embedder, Embedder};
use std::fs::{self, File};
use std::io::Write;

fn stop() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

fn setup(root: &Path) -> (Index, Config, PathBuf) {
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();
    let cfg = Config {
        roots: vec![home.clone()],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Config::default()
    };
    let path = home.join("note.txt");
    replace(&path, "alpha");
    (Index::open(root.join("index.db")).unwrap(), cfg, path)
}

// Rename in a different inode, even on filesystems with coarse timestamps.
fn replace(path: &Path, body: &str) {
    let temp = path.with_extension("tmp");
    let mut file = File::create(&temp).unwrap();
    file.write_all(body.as_bytes()).unwrap();
    file.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        .unwrap();
    file.sync_all().unwrap();
    drop(file);
    fs::rename(temp, path).unwrap();
}

fn watch(index: &Index, cfg: &Config, paths: &[PathBuf]) {
    let mut conn = index.writer().unwrap();
    apply_paths(&mut conn, paths, &cfg.filter(), &cfg.effective_roots()).unwrap();
    index_pending(&mut conn, &stop(), &index.content_search, &index.ocr_enabled, false, None, |_| {}).unwrap();
}

fn count(index: &Index, sql: &str) -> i64 {
    index.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn queued_metadata_cannot_undo_a_newer_watcher_write() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    let mut conn = index.writer().unwrap();
    let tx = conn.transaction().unwrap();
    let gen = reserve_generation(&tx).unwrap();
    tx.commit().unwrap();
    let mut batch = [NewFile::from_path(&path, crate::Kind::Document, &path.metadata().unwrap()).unwrap()];
    replace(&path, "longer text");
    watch(&index, &cfg, &[path]);
    write_rows(&mut conn, &mut batch, &cfg.filter(), WriteSource::Scan(gen)).unwrap();
    assert_eq!(count(&index, "SELECT size FROM files"), 11);
    assert_eq!(index.content(1).unwrap().as_deref(), Some("longer text"));
}

#[test]
fn sweep_keeps_a_new_watcher_row_and_does_not_reuse_cancelled_generations() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    let late = path.with_file_name("late.txt");
    let r = scan(&index, &cfg, stop(), |progress| {
        if progress.phase == ScanPhase::Finishing {
            replace(&late, "late arrival");
            watch(&index, &cfg, std::slice::from_ref(&late));
        }
    })
    .unwrap();
    assert_eq!((r.removed, r.files), (0, 2));
    let cancel = stop();
    let r = scan(&index, &cfg, cancel.clone(), |progress| {
        if progress.phase == ScanPhase::Finishing {
            cancel.store(true, Ordering::Relaxed);
        }
    })
    .unwrap();
    assert!(r.cancelled);
    fs::remove_file(late).unwrap();
    let next = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert!(next.generation > r.generation);
    assert_eq!((next.removed, next.files), (1, 1));
}

#[test]
fn identical_size_and_mtime_replacement_invalidates_every_derivative() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |_| {}).unwrap();
    index
        .conn()
        .execute_batch(
            "UPDATE files SET hash = 'sample:full';
         INSERT INTO vectors SELECT id, mtime, size, 1, x'01' FROM files;
         INSERT INTO opens SELECT id, 4, 1 FROM files;",
        )
        .unwrap();
    let report = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(report.changed, 0);
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'alpha'"
        ),
        1
    );
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE hash IS NOT NULL"), 1);
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 1);
    replace(&path, "bravo");
    let report = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!((report.changed, report.added, report.removed), (1, 0, 0));
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE hash IS NOT NULL"), 0);
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 0);
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'alpha'"
        ),
        0
    );
    assert!(index.content(1).unwrap().is_none());
    assert_eq!(count(&index, "SELECT count FROM opens WHERE id = 1"), 4);
    index_content(&index, stop(), |_| {}).unwrap();
    assert_eq!(index.content(1).unwrap().as_deref(), Some("bravo"));
}

#[test]
fn extracted_text_loses_to_a_replacement_with_or_without_a_watcher() {
    for live in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (index, cfg, path) = setup(dir.path());
        scan(&index, &cfg, stop(), |_| {}).unwrap();
        // With one job, progress is reported after extraction, before flush.
        index_content(&index, stop(), |progress| {
            if progress.done == 1 && !progress.finished {
                replace(&path, "bravo");
                if live {
                    watch(&index, &cfg, std::slice::from_ref(&path));
                }
            }
        })
        .unwrap();
        assert_eq!(
            count(
                &index,
                "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'alpha'"
            ),
            0
        );
        if !live {
            assert_eq!(count(&index, "SELECT count(*) FROM files WHERE stamp IS NULL"), 1);
            assert!(index.content(1).unwrap().is_none());
            scan(&index, &cfg, stop(), |_| {}).unwrap();
            index_content(&index, stop(), |_| {}).unwrap();
        }
        assert_eq!(index.content(1).unwrap().as_deref(), Some("bravo"));
    }
}

#[test]
fn reordered_events_and_a_directory_only_deletion_converge_with_a_scan() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    let gone = path.with_file_name("gone.txt");
    replace(&gone, "gone");
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |_| {}).unwrap();
    let moved = path.with_file_name("moved.txt");
    fs::rename(&path, &moved).unwrap();
    fs::remove_file(&gone).unwrap();
    replace(&path, "bravo");
    let home = cfg.roots[0].clone();
    watch(&index, &cfg, &[moved.clone(), path.clone(), home.clone(), path.clone()]);
    watch(&index, &cfg, &[home, path, moved]);
    let rows = || {
        let conn = index.conn();
        let mut stmt = conn
            .prepare("SELECT f.name, f.stamp, c.body FROM files f LEFT JOIN content c ON c.id = f.id ORDER BY f.name")
            .unwrap();
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?, r.get::<_, String>(2)?))
            })
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    let live = rows();
    assert_eq!(live.len(), 2);
    assert_eq!((&*live[0].2, &*live[1].2), ("alpha", "bravo"));
    let r = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!((r.added, r.removed, r.changed), (0, 0, 0));
    assert_eq!(rows(), live);
}

#[cfg(unix)]
#[test]
fn offline_link_preserves_text_hash_and_vector_until_reconnect() {
    let dir = tempfile::tempdir().unwrap();
    let (index, mut cfg, path) = setup(dir.path());
    let link = dir.path().join("drive");
    std::os::unix::fs::symlink(&cfg.roots[0], &link).unwrap();
    cfg.roots = vec![link.clone()];
    let file = link.join("note.txt");
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |_| {}).unwrap();
    index
        .conn()
        .execute_batch(
            "UPDATE files SET hash = 'sample:full';
         INSERT INTO vectors SELECT id, mtime, size, 1, x'01' FROM files;",
        )
        .unwrap();
    let target = path.parent().unwrap();
    let away = dir.path().join("away");
    fs::rename(target, &away).unwrap();
    let mut conn = index.writer().unwrap();
    assert_eq!(
        apply_paths(&mut conn, &[link, file.clone()], &cfg.filter(), &cfg.roots).unwrap(),
        (0, 0)
    );
    assert_eq!(index.remove_path(file.to_str().unwrap()).unwrap(), 0);
    assert_eq!(scan(&index, &cfg, stop(), |_| {}).unwrap().removed, 0);
    assert_eq!(index.content(1).unwrap().as_deref(), Some("alpha"));
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE hash IS NOT NULL"), 1);
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 1);
    fs::rename(&away, target).unwrap();
    replace(&path, "bravo");
    watch(&index, &cfg, &[file]);
    assert_eq!(index.content(1).unwrap().as_deref(), Some("bravo"));
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 0);
}

static MODEL_LOCK: Mutex<()> = Mutex::new(());
struct ModelStub;

impl Embedder for ModelStub {
    fn embed(&self, items: &[(Model, String)]) -> Result<Vec<Option<Vec<f32>>>> {
        Ok(items.iter().map(|_| Some(vec![1.0, 0.0])).collect())
    }
}

#[test]
fn embedding_checks_disk_and_the_exact_text_sent_to_the_model() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    let _guard = MODEL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_embedder(Some(Arc::new(ModelStub)));
    // Job selection precedes the initial progress callback.
    let first = index_semantic(&index, stop(), |p| {
        if p.done == 0 && p.total == 1 {
            index_content(&index, stop(), |_| {}).unwrap();
        }
    })
    .unwrap();
    assert_eq!(first.embedded, 0, "name-only job outlived the text");
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    replace(&path, "bravo");
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    index_content(&index, stop(), |_| {}).unwrap();
    assert_eq!(
        count(&index, "SELECT count(*) FROM vectors"),
        0,
        "text supersedes name-only vector"
    );
    let late = index_semantic(&index, stop(), |p| {
        if p.done == 0 && p.total == 1 {
            replace(&path, "delta");
        }
    })
    .unwrap();
    set_embedder(None);
    assert_eq!(late.embedded, 0);
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 0);
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE stamp IS NULL"), 1);
}

#[test]
fn superseded_scan_cannot_sweep_or_publish_its_generation() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    let mut newer = None;
    let old = scan(&index, &cfg, stop(), |p| {
        if p.phase == ScanPhase::Finishing {
            replace(&path, "second version");
            // Simulate an older process that does not take the scan lock.
            newer = Some(scan_inner(&index, &cfg, false, stop(), |_| {}).unwrap().generation);
        }
    })
    .unwrap();
    assert!(old.cancelled);
    assert_eq!(get_meta_i64(&index.conn(), "generation").unwrap(), newer);
    assert_eq!(count(&index, "SELECT size FROM files"), 14);
}

#[test]
fn legacy_rows_keep_history_and_offline_data_until_verified() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, _) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    let offline = "/Volumes/__lumen_offline_fixture__/note.txt";
    let row = NewFile::from_path(
        Path::new(offline),
        crate::Kind::Document,
        &cfg.roots[0].join("note.txt").metadata().unwrap(),
    )
    .unwrap();
    index.insert_files(&[row]).unwrap();
    index
        .conn()
        .execute_batch(
            "DROP TRIGGER files_version; DROP TRIGGER files_version_names;
         ALTER TABLE files DROP COLUMN stamp;
         UPDATE files SET hash = 'legacy';
         INSERT INTO content SELECT id, mtime, size, 'legacy', 0 FROM files;
         INSERT INTO content_fts(rowid, toks) SELECT id, 'legacy' FROM files;
         INSERT INTO vectors SELECT id, mtime, size, 1, x'01' FROM files;
         INSERT INTO opens SELECT id, 4, 1 FROM files;",
        )
        .unwrap();
    drop(index);
    let index = Index::open(dir.path().join("index.db")).unwrap();
    assert_eq!(index.remove_path(offline).unwrap(), 0);
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 0);
    assert_eq!(scan(&index, &cfg, stop(), |_| {}).unwrap().removed, 0);
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM files WHERE stamp IS NULL AND hash = 'legacy'"
        ),
        1
    );
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 1);
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'legacy'"
        ),
        1
    );
    assert_eq!(count(&index, "SELECT sum(count) FROM opens"), 8);
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 1);
    assert_eq!(index.content(1).unwrap().as_deref(), Some("alpha"));
    assert_eq!(index.content(2).unwrap().as_deref(), Some("legacy"));
}

#[test]
fn cached_duplicates_do_not_survive_a_same_size_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    let copy = path.with_file_name("copy.txt");
    replace(&copy, "alpha");
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(index.duplicates(1, 10).unwrap().len(), 1);
    replace(&copy, "bravo");
    assert!(index.duplicates(1, 10).unwrap().is_empty());
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM files WHERE hash IS NULL AND stamp IS NULL"
        ),
        1
    );
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert!(index.duplicates(1, 10).unwrap().is_empty());
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE hash IS NOT NULL"), 2);
}

#[test]
fn a_document_changed_before_extraction_is_not_opened_or_marked_read() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    replace(&path, "bravo");
    let r = index_content(&index, stop(), |_| {}).unwrap();
    assert_eq!((r.read, r.failed, r.with_text), (0, 0, 0));
    assert_eq!(count(&index, "SELECT count(*) FROM files WHERE stamp IS NULL"), 1);
    assert!(index.content(1).unwrap().is_none());
    watch(&index, &cfg, &[path]);
    assert_eq!(index.content(1).unwrap().as_deref(), Some("bravo"));
}

#[test]
fn folder_replaced_by_file_reports_only_the_removed_descendants() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    replace(&path.join("inside.txt"), "inside");
    replace(&path.with_file_name("note.txt.bak.txt"), "neighbor");
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    fs::remove_file(path.join("inside.txt")).unwrap();
    fs::remove_dir(&path).unwrap();
    replace(&path, "bravo");
    let mut conn = index.writer().unwrap();
    let result = apply_paths(&mut conn, &[path], &cfg.filter(), &cfg.effective_roots()).unwrap();
    assert_eq!(result, (1, 1));
    let r = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!((r.files, r.added, r.changed, r.removed), (2, 0, 0, 0));
}

#[test]
fn events_before_first_scan_cannot_claim_its_generation() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    watch(&index, &cfg, std::slice::from_ref(&path));
    fs::remove_file(path).unwrap();
    let r = scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert!(r.full);
    assert_eq!((r.files, r.removed), (0, 1));
}

#[test]
fn clearing_vectors_during_inference_fences_the_old_batch() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, _) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    let _guard = MODEL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_embedder(Some(Arc::new(ModelStub)));
    let r = index_semantic(&index, stop(), |p| {
        if p.done == 0 && p.total == 1 {
            crate::semantic::clear_vectors(&index).unwrap();
        }
    })
    .unwrap();
    set_embedder(None);
    assert_eq!(r.embedded, 0);
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 0);
}

#[test]
fn a_late_reader_cannot_erase_text_already_written_for_this_version() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, _) = setup(dir.path());
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |p| {
        if p.done == 1 && !p.finished {
            index
                .conn()
                .execute_batch(
                    "INSERT INTO content SELECT id, mtime, size, 'newer extraction', 1 FROM files;
                 INSERT INTO content_fts(rowid,toks) SELECT id, 'newer extraction' FROM files;",
                )
                .unwrap();
        }
    })
    .unwrap();
    assert_eq!(index.content(1).unwrap().as_deref(), Some("newer extraction"));
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'newer'"
        ),
        1
    );
}

#[test]
fn first_ocr_pass_preserves_offline_pdf_text_and_vectors() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg, path) = setup(dir.path());
    let pdf = path.with_extension("pdf");
    fs::rename(path, &pdf).unwrap();
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index
        .conn()
        .execute_batch(
            "INSERT INTO content SELECT id, mtime, size, 'cached', 0 FROM files;
         INSERT INTO content_fts(rowid, toks) SELECT id, 'cached' FROM files;
         INSERT INTO vectors SELECT id, mtime, size, 1, x'01' FROM files;",
        )
        .unwrap();
    fs::rename(&cfg.roots[0], dir.path().join("away")).unwrap();
    crate::content::prepare_ocr_once(&mut index.writer().unwrap()).unwrap();
    assert_eq!(index.content(1).unwrap().as_deref(), Some("cached"));
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'cached'"
        ),
        1
    );
    assert_eq!(count(&index, "SELECT count(*) FROM vectors"), 1);
}
