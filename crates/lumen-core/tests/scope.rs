//! Shared-index boundaries between a configured desktop scan and a CLI refresh.
use lumen_core::semantic::{clear_vectors, semantic_count, Model};
use lumen_core::*;
use std::fs;
use std::path::Path;
use std::sync::{atomic::AtomicBool, Arc};

fn stop() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

fn config(root: &Path) -> Config {
    Config {
        roots: vec![root.to_owned()],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Config::default()
    }
}

fn search(index: &Index, text: &str) -> SearchResponse {
    index
        .search(&SearchRequest {
            query: text.into(),
            ..Default::default()
        })
        .unwrap()
}

fn count(index: &Index, sql: &str) -> i64 {
    index.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn partial_scan_sweeps_only_the_selected_subtree_and_keeps_the_desktop_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let selected = home.join("A_%");
    let sibling = home.join("A_%2");
    let other = tmp.path().join("external");
    let mut cfg = config(&home);
    cfg.roots.push(other.clone());
    for root in [&selected, &sibling, &other, &home.join("Abc")] {
        fs::create_dir_all(root).unwrap();
        fs::write(root.join("old.txt"), "cachedtoken").unwrap();
    }
    let desktop = Index::open(tmp.path().join("i.db")).unwrap();
    let first = scan(&desktop, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(first.files, 4);
    index_content(&desktop, stop(), |_| {}).unwrap();
    desktop
        .conn()
        .execute_batch(
            "UPDATE files SET hash = 'saved';
         INSERT INTO opens SELECT id, 4, 1 FROM files;
         INSERT INTO vectors SELECT id, mtime, size, 1, x'01' FROM files;",
        )
        .unwrap();
    // A deleted file in the sibling root is also out of scope.
    fs::remove_file(sibling.join("old.txt")).unwrap();
    fs::remove_file(selected.join("old.txt")).unwrap();
    fs::write(selected.join("new.txt"), "freshword").unwrap();
    let cli = Index::open(desktop.path()).unwrap();
    let roots = [selected.clone(), selected];
    let report = scan_roots(&cli, &cfg, &roots, stop(), |_| {}).unwrap();
    assert!(!report.full && !report.cancelled);
    assert_eq!((report.files, report.added, report.removed), (1, 1, 1));
    assert_eq!(desktop.status().unwrap().generation, first.generation);
    assert_eq!(desktop.file_count().unwrap(), 4);
    assert_eq!(search(&desktop, "cachedtoken").total, 3);
    assert_eq!(count(&desktop, "SELECT count(*) FROM files f JOIN vectors v USING(id) JOIN opens o USING(id) WHERE f.hash='saved' AND o.count=4"), 3);
    assert_eq!(
        index_content_roots(&cli, &cfg, &roots, report.generation, stop(), |_| {})
            .unwrap()
            .read,
        1
    );
    assert_eq!(search(&desktop, "freshword").total, 1);
    // A later authoritative scan still reconciles removed roots and missing files.
    cfg.roots.pop();
    let full = scan(&desktop, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(full.removed, 2);
    assert_eq!(desktop.file_count().unwrap(), 2);
}

#[test]
fn a_partial_first_scan_and_its_reader_have_no_global_side_effects() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    for dir in [&a, &b] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("file.txt"), "insideword").unwrap();
    }
    let index = Index::open(tmp.path().join("i.db")).unwrap();
    let mut cfg = config(&b);
    let roots = [a.clone()];
    let r = scan_roots(&index, &cfg, &roots, stop(), |_| {}).unwrap();
    assert_eq!(index.file_count().unwrap(), 1);
    assert_eq!(index.status().unwrap().generation, 0);
    assert_eq!(index.status().unwrap().last_scan_at, None);
    cfg.roots.push(a);
    assert!(scan(&index, &cfg, stop(), |_| {}).unwrap().full);
    assert_eq!(
        index_content_roots(&index, &cfg, &roots, r.generation, stop(), |_| {})
            .unwrap()
            .read,
        0
    );
    let r = scan_roots(&index, &cfg, &roots, stop(), |_| {}).unwrap();
    // Watchers use the reserved generation, including outside the CLI roots.
    index
        .conn()
        .execute("UPDATE files SET seen_gen = ?1", [r.generation])
        .unwrap();
    assert_eq!(
        index_content_roots(&index, &cfg, &roots, r.generation, stop(), |_| {})
            .unwrap()
            .read,
        1
    );
    assert_eq!(search(&index, "insideword").hits[0].parent, roots[0].to_str().unwrap());
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 1);
    assert_eq!(search(&index, "insideword").total, 2);
}

#[test]
fn cancelled_lock_waiter_does_not_supersede_the_running_scan_or_block_readers() {
    let tmp = tempfile::tempdir().unwrap();
    let cfg = config(tmp.path());
    let desktop = Index::open(tmp.path().join("i.db")).unwrap();
    let cli = Index::open(desktop.path()).unwrap();
    fs::write(tmp.path().join("note.txt"), "body").unwrap();
    let mut checked = false;
    let first = scan(&desktop, &cfg, stop(), |p| {
        if p.phase == ScanPhase::Finishing {
            assert_eq!(search(&cli, "note").total, 1);
            let cancel = Arc::new(AtomicBool::new(true));
            let other = scan_roots(&cli, &cfg, &cfg.roots, cancel, |_| {}).unwrap();
            assert!(other.cancelled);
            let waiting = stop();
            let queued = scanner::scan_configured(
                &cli,
                || panic!("configuration read before the lock was acquired"),
                waiting.clone(),
                |p| {
                    if p.phase == ScanPhase::Waiting {
                        waiting.store(true, std::sync::atomic::Ordering::Release);
                    }
                },
            )
            .unwrap();
            assert!(queued.cancelled);
            checked = true;
        }
    })
    .unwrap();
    assert!(checked && !first.cancelled);
    let next = scan_roots(&cli, &cfg, &cfg.roots, stop(), |_| {}).unwrap();
    assert_eq!(next.generation, first.generation + 1);
}

#[cfg(unix)]
#[test]
fn partial_scan_preserves_an_offline_root_and_a_skipped_nested_root() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let skipped = home.join("blocked");
    let drive = tmp.path().join("drive");
    let link = home.join("link");
    fs::create_dir_all(&skipped).unwrap();
    fs::create_dir(&drive).unwrap();
    std::os::unix::fs::symlink(&drive, &link).unwrap();
    fs::write(skipped.join("skip.txt"), "retained").unwrap();
    fs::write(drive.join("file.txt"), "retained").unwrap();
    let mut cfg = config(&home);
    cfg.excluded_paths.push(skipped.clone());
    cfg.roots.extend([skipped, link]);
    let index = Index::open(tmp.path().join("i.db")).unwrap();
    assert_eq!(scan(&index, &cfg, stop(), |_| {}).unwrap().files, 2);
    // A live event in either independent root may stamp the same generation.
    let parent = [home.clone()];
    let r = scan_roots(&index, &cfg, &parent, stop(), |_| {}).unwrap();
    index
        .conn()
        .execute("UPDATE files SET seen_gen = ?1", [r.generation])
        .unwrap();
    let local = index_content_roots(&index, &cfg, &parent, r.generation, stop(), |_| {}).unwrap();
    assert_eq!(local.read, 0, "parent walk skipped the nested roots");
    index_content(&index, stop(), |_| {}).unwrap();
    fs::rename(&drive, tmp.path().join("gone")).unwrap();
    let r = scan_roots(&index, &cfg, &[home], stop(), |_| {}).unwrap();
    assert_eq!(r.removed, 0);
    assert_eq!(search(&index, "retained").total, 2);
}

#[test]
fn off_hides_fts_snippets_ocr_and_collections_then_on_fills_only_missing_text() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    fs::create_dir(&root).unwrap();
    let cfg = config(&root);
    let index = Index::open(tmp.path().join("i.db")).unwrap();
    fs::write(root.join("one.txt"), "invoice number nebula 海边日落").unwrap();
    fs::write(root.join("two.txt"), "oldtoken").unwrap();
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |_| {}).unwrap();
    index.conn().execute_batch("UPDATE content SET ocr=1").unwrap();
    let invoices = || {
        index
            .collections()
            .unwrap()
            .into_iter()
            .find(|c| c.id == "invoices")
            .unwrap()
            .files
    };
    assert_eq!(invoices(), 1);
    let hit = &search(&index, "nebula").hits[0];
    assert!(hit.ocr && hit.snippet.is_some());
    assert_eq!(search(&index, "海边").total, 1);
    index.set_content_search(false);
    assert_eq!(index.status().unwrap().content_files, 0);
    assert_eq!(invoices(), 0);
    assert!(index.collection("invoices", 10, 0).unwrap().is_empty());
    for term in ["nebula", "海边", "one nebula"] {
        let result = search(&index, term);
        assert!(result.total == 0 && result.hits.is_empty() && result.kind_counts.is_empty());
    }
    let named = search(&index, "one");
    assert_eq!(named.total, 1);
    assert!(!named.hits[0].ocr && named.hits[0].snippet.is_none());
    assert_eq!(
        count(
            &index,
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH 'nebula'"
        ),
        1
    );
    fs::write(root.join("two.txt"), "replacementtoken").unwrap();
    fs::write(root.join("invoice.txt"), "addedtoken").unwrap();
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 0);
    assert_eq!(count(&index, "SELECT count(*) FROM content"), 1);
    assert_eq!(invoices(), 1);
    index.set_content_search(true);
    assert_eq!(search(&index, "nebula").total, 1);
    assert_eq!(search(&index, "oldtoken").total, 0);
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 2);
    assert_eq!(search(&index, "replacementtoken").total, 1);
    assert_eq!(search(&index, "addedtoken").total, 1);
    assert_eq!(invoices(), 2);
    assert_eq!(index.collection("invoices", 10, 0).unwrap().len(), 2);
    assert_eq!(
        index
            .search(&SearchRequest {
                query: "nebula".into(),
                names_only: true,
                ..Default::default()
            })
            .unwrap()
            .total,
        0
    );
}

#[test]
fn switching_off_during_extraction_discards_the_pending_batch_and_resumes_on_enable() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    fs::create_dir(&root).unwrap();
    let cfg = config(&root);
    let index = Index::open(tmp.path().join("i.db")).unwrap();
    fs::write(root.join("first.txt"), "quietword").unwrap();
    let report = scan(&index, &cfg, stop(), |_| {}).unwrap();
    let interrupted = index_content(&index, stop(), |progress| {
        if !progress.finished {
            index.set_content_search(false);
        }
    })
    .unwrap();
    assert!(interrupted.cancelled);
    assert_eq!(count(&index, "SELECT count(*) FROM content"), 0);
    let disabled = index_content_roots(&index, &cfg, &cfg.roots, report.generation, stop(), |_| {}).unwrap();
    assert_eq!(disabled.read, 0);
    index.set_content_search(true);
    assert_eq!(index_content(&index, stop(), |_| {}).unwrap().read, 1);
    assert_eq!(search(&index, "quietword").total, 1);
}

struct TextModel;
impl Embedder for TextModel {
    fn embed(&self, items: &[(Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        Ok(items
            .iter()
            .map(|(_, s)| {
                Some(if s.contains("nebula") {
                    vec![1., 0.]
                } else {
                    vec![0., 1.]
                })
            })
            .collect())
    }
}

#[test]
fn meaning_search_never_reuses_body_vectors_or_their_memory_cache_when_off() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    fs::create_dir(&root).unwrap();
    let cfg = config(&root);
    let index = Index::open(tmp.path().join("i.db")).unwrap();
    fs::write(root.join("one.txt"), "nebula").unwrap();
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    index_content(&index, stop(), |_| {}).unwrap();
    set_embedder(Some(Arc::new(TextModel)));
    let hits = |q: &str| {
        semantic_search(
            &index,
            &SemanticRequest {
                query: q.into(),
                ..Default::default()
            },
        )
        .unwrap()
        .hits
        .len()
    };
    let interrupted = index_semantic(&index, stop(), |p| {
        if !p.finished {
            index.set_content_search(false);
        }
    })
    .unwrap();
    assert!(interrupted.cancelled);
    index.set_content_search(true);
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    assert_eq!(hits("nebula"), 1);
    index.set_content_search(false);
    assert_eq!(semantic_count(&index).unwrap(), 0);
    assert_eq!(hits("nebula"), 0);
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    assert_eq!(hits("nebula"), 0);
    assert_eq!(hits("one"), 1);
    index.set_content_search(true);
    assert_eq!(hits("nebula"), 1);
    index.set_content_search(false);
    assert_eq!(hits("nebula"), 0);
    fs::write(root.join("one.txt"), "replaced").unwrap();
    scan(&index, &cfg, stop(), |_| {}).unwrap();
    assert_eq!(semantic_count(&index).unwrap(), 0);
    index.set_content_search(true);
    assert_eq!(semantic_count(&index).unwrap(), 0);
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    index.set_content_search(false);
    assert_eq!(index_semantic(&index, stop(), |_| {}).unwrap().embedded, 1);
    clear_vectors(&index).unwrap();
    assert_eq!(semantic_count(&index).unwrap(), 0);
    index.set_content_search(true);
    assert_eq!(semantic_count(&index).unwrap(), 0);
    set_embedder(None);
}
