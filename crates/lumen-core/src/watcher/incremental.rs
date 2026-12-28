use super::*;
use crate::SearchRequest;
use std::fs;

#[test]
fn active_wait_is_capped_by_the_first_event() {
    assert_eq!(receive_wait(None, 0), Duration::from_millis(700));
    assert_eq!(
        receive_wait(Some(Duration::ZERO), 1),
        Duration::from_millis(25)
    );
    assert_eq!(
        receive_wait(Some(Duration::from_millis(20)), 2),
        Duration::from_millis(100)
    );
    let tail = Duration::from_millis(7);
    for paths in [1, 2, MAX_PENDING - 1] {
        assert_eq!(receive_wait(Some(MAX_HOLD - tail), paths), tail);
        assert_eq!(receive_wait(Some(MAX_HOLD), paths), Duration::ZERO);
        assert_eq!(receive_wait(Some(MAX_HOLD + tail), paths), Duration::ZERO);
    }
}

#[test]
fn pending_limit_leaves_the_next_event_in_the_queue() {
    let (tx, rx) = crossbeam_channel::bounded(2);
    let lost = AtomicBool::new(false);
    let stop = AtomicBool::new(false);
    let mut last = SystemTime::now();
    let mut pending: HashSet<_> = (1..MAX_PENDING)
        .map(|i| PathBuf::from(i.to_string()))
        .collect();
    enqueue(&tx, &lost, vec!["last".into(), "next".into()]);
    assert!(collect_batch(&rx, &stop, &lost, &mut last, &mut pending));
    assert_eq!(pending.len(), MAX_PENDING);
    assert!(pending.contains(&PathBuf::from("last")));
    assert_eq!(rx.try_recv().unwrap(), PathBuf::from("next"));
    assert!(!lost.load(Ordering::Acquire));
}

#[test]
fn duplicate_events_coalesce_and_preserve_wake_loss() {
    let (tx, rx) = crossbeam_channel::bounded(3);
    let lost = AtomicBool::new(false);
    let stop = AtomicBool::new(false);
    let mut last = SystemTime::now() - SLEEP_GAP;
    let mut pending = HashSet::new();
    enqueue(&tx, &lost, vec!["a".into(), "a".into(), "b".into()]);
    assert!(collect_batch(&rx, &stop, &lost, &mut last, &mut pending));
    assert_eq!(
        pending,
        HashSet::from([PathBuf::from("a"), PathBuf::from("b")])
    );
    assert!(lost.load(Ordering::Acquire));
    stop.store(true, Ordering::Relaxed);
    assert!(!collect_batch(&rx, &stop, &lost, &mut last, &mut pending));
}

fn config(root: PathBuf) -> Config {
    Config {
        roots: vec![root],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Default::default()
    }
}

fn report(label: &str, times: &mut [Duration]) {
    times.sort_unstable();
    let us = |d: Duration| d.as_secs_f64() * 1e6;
    println!(
        "{label} n={} p50_us={:.1} p95_us={:.1}",
        times.len(),
        us(times[times.len() / 2]),
        us(times[(times.len() * 95).div_ceil(100) - 1])
    );
}

/// Short, single-thread replay. The first measurement starts at the native
/// callback's queue, after the disk write. The other measurements start at
/// apply_paths, excluding the quiet period. All include a search on another
/// handle. Replay measures a second notification for unchanged files.
/// cargo test --release -p lumen-core --lib incremental_latency -- --ignored --nocapture --test-threads=1
#[test]
#[ignore]
fn incremental_latency() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("docs");
    fs::create_dir(&root).unwrap();
    let cfg = config(root.clone());
    let filter = cfg.filter_for(&cfg.roots);
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let mut conn = index.writer().unwrap();
    let request = SearchRequest {
        query: "incrementalnote".into(),
        names_only: true,
        limit: 64,
        ..Default::default()
    };
    let paths: Vec<_> = (0..64)
        .map(|i| root.join(format!("incrementalnote-{i:03}.txt")))
        .collect();
    let mut measure = |paths: &[PathBuf], start: Instant, size: i64| {
        let counts = apply_paths(&mut conn, paths, &filter, &cfg.roots).unwrap();
        let page = index.search(&request).unwrap();
        let elapsed = start.elapsed();
        let n = if size == 0 { 0 } else { paths.len() };
        assert_eq!(counts, (n, paths.len() - n));
        assert_eq!(page.total, n as i64);
        assert_eq!(page.hits.len(), n);
        assert!(page.hits.iter().all(|f| f.size == size));
        // Match the deferred watcher between batches, outside the timing.
        if n != 0 {
            assert_eq!(
                conn.execute("DELETE FROM temp.lumen_touched", []).unwrap(),
                n
            );
        }
        elapsed
    };
    let (tx, rx) = crossbeam_channel::bounded(4);
    let lost = AtomicBool::new(false);
    let stop = AtomicBool::new(false);
    let mut last = SystemTime::now();
    let mut pending = HashSet::new();
    let mut saves = Vec::new();
    assert_eq!(index.search(&request).unwrap().total, 0);
    for size in 1..=5 {
        fs::write(&paths[0], vec![b'x'; size]).unwrap();
        let events = vec![paths[0].clone(); 3];
        let start = Instant::now();
        enqueue(&tx, &lost, events);
        assert!(collect_batch(&rx, &stop, &lost, &mut last, &mut pending));
        assert!(!lost.load(Ordering::Acquire));
        assert_eq!(pending.len(), 1);
        saves.push(measure(
            &pending.drain().collect::<Vec<_>>(),
            start,
            size as i64,
        ));
    }
    report("queued_save", &mut saves);
    fs::remove_file(&paths[0]).unwrap();
    measure(&paths[..1], Instant::now(), 0);

    let mut samples = [Vec::new(), Vec::new(), Vec::new()];
    for round in 0..=21 {
        for (phase, size) in [1, 8, 0].into_iter().enumerate() {
            for path in &paths {
                if size == 0 {
                    fs::remove_file(path).unwrap();
                } else {
                    fs::write(path, vec![b'x'; size]).unwrap();
                }
            }
            let elapsed = measure(&paths, Instant::now(), size as i64);
            if round != 0 {
                samples[phase].push(elapsed);
            }
        }
    }
    for (label, mut times) in ["create64", "edit64", "delete64"].into_iter().zip(samples) {
        report(label, &mut times);
    }

    for path in &paths {
        fs::write(path, b"same").unwrap();
    }
    measure(&paths, Instant::now(), 4);
    let mut replay = Vec::new();
    for _ in 0..21 {
        replay.push(measure(&paths, Instant::now(), 4));
    }
    report("replay64", &mut replay);
}
