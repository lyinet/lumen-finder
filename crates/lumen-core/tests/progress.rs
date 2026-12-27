//! Progress is a promise to readers on other connections, including during a scan.
use lumen_core::{index_content, scan, Config, Index, ScanPhase, SearchRequest};
use std::fs;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

fn fixture(root: &std::path::Path, files: usize) -> (Config, Index, Index) {
    let folder = root.join("sample");
    fs::create_dir(&folder).unwrap();
    for i in 0..files {
        fs::write(folder.join(format!("earlymatch{i}.txt")), "ready").unwrap();
    }
    let cfg = Config {
        roots: vec![folder],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Config::default()
    };
    let index = Index::open(root.join("scan.db")).unwrap();
    let reader = Index::open(index.path()).unwrap();
    (cfg, index, reader)
}

#[test]
fn early_search_sees_committed_rows_before_the_walk_finishes_and_stop_keeps_them() {
    let tmp = tempfile::tempdir().unwrap();
    let (cfg, writer, reader) = fixture(tmp.path(), 2100);
    let stop = Arc::new(AtomicBool::new(false));
    let mut first = 0;
    let report = scan(&writer, &cfg, stop.clone(), |p| {
        assert!(p.files_indexed <= p.files_found);
        if p.phase == ScanPhase::Walking && p.files_indexed > 0 && first == 0 {
            first = p.files_indexed;
            let result = reader
                .search(&SearchRequest {
                    query: "earlymatch".into(),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(result.total as u64, first);
            stop.store(true, Ordering::Relaxed);
        }
    })
    .unwrap();
    assert!((1..=256).contains(&first), "first committed batch: {first}");
    assert!(report.cancelled);
    assert_eq!(reader.file_count().unwrap() as u64, first);
    assert_eq!(reader.status().unwrap().generation, 0);

    let mut last = 0;
    let finished = scan(&writer, &cfg, Arc::default(), |p| {
        assert!(p.files_indexed >= last);
        last = p.files_indexed;
    })
    .unwrap();
    assert!(finished.full && !finished.cancelled);
    assert_eq!((last, finished.files, reader.file_count().unwrap()), (2100, 2100, 2100));
}

#[test]
fn small_scan_publishes_final_batch_and_reader_announces_queue_before_work() {
    let tmp = tempfile::tempdir().unwrap();
    let (cfg, writer, reader) = fixture(tmp.path(), 3);
    let mut finishing = false;
    scan(&writer, &cfg, Arc::default(), |p| {
        if p.phase == ScanPhase::Finishing {
            assert_eq!((p.files_indexed, reader.file_count().unwrap()), (3, 3));
            finishing = true;
        }
    })
    .unwrap();
    assert!(finishing);
    let mut events = Vec::new();
    let report = index_content(&writer, Arc::default(), |p| {
        events.push((p.done, p.total, p.images_done, p.images_total, p.finished));
    })
    .unwrap();
    assert_eq!(events.first(), Some(&(0, 3, 0, 0, false)));
    assert_eq!(events.last(), Some(&(3, 3, 0, 0, true)));
    assert_eq!(report.read, 3);
}

#[test]
fn cancellation_wins_when_the_scan_lock_becomes_available() {
    let tmp = tempfile::tempdir().unwrap();
    let (_, index, _) = fixture(tmp.path(), 1);
    let mut path = index.path().canonicalize().unwrap().into_os_string();
    path.push(".scan.lock");
    let file = fs::File::create(path).unwrap();
    file.lock().unwrap();
    let mut guard = Some(file);
    let cancel = Arc::new(AtomicBool::new(false));
    let mut phases = Vec::new();
    let report = lumen_core::scanner::scan_configured(
        &index,
        || panic!("cancelled waiter loaded configuration after unlock"),
        cancel.clone(),
        |p| {
            phases.push(p.phase);
            if p.phase == ScanPhase::Waiting {
                cancel.store(true, Ordering::Release);
                drop(guard.take());
            }
        },
    )
    .unwrap();
    assert!(report.cancelled);
    assert_eq!(phases, [ScanPhase::Waiting, ScanPhase::Cancelled]);
    assert_eq!(index.status().unwrap().generation, 0);
}
