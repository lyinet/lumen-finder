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

#[test]
fn queued_watcher_resumes_without_another_disk_event() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("docs");
    fs::create_dir(&root).unwrap();
    let cfg = config(root.clone());
    let index = Index::open(dir.path().join("queue.db")).unwrap();
    let queue = ChangeQueue::default();
    queue.set_paused(true);
    let (tx, rx) = crossbeam_channel::unbounded();
    let watcher = Watcher::start_queued(&index, &cfg, queue.clone(), move |s| {
        if s.pending > 0 {
            let _ = tx.send(s);
        }
    }, |_| {}).unwrap();
    fs::write(root.join("queued-note.txt"), b"synthetic").unwrap();
    let status = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(status.paused && !status.processing);
    assert_eq!(index.file_count().unwrap(), 0);
    drop(watcher);

    let (tx, rx) = crossbeam_channel::unbounded();
    let _replacement = Watcher::start_queued(&index, &cfg, queue.clone(), |_| {}, move |batch| {
        let _ = tx.send(batch);
    }).unwrap();
    queue.set_paused(false);
    let batch = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(batch.upserted > 0);
    assert_eq!(index.file_count().unwrap(), 1);
    assert_eq!(queue.status().pending, 0);
    assert_eq!(queue.status().last.unwrap().outcome, queue::Outcome::Applied);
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
/// handle. Replay measures a second notification for unchanged files. Missing
/// repeats a delete. Atomic alternates a vanished temporary path and the file
/// replaced by a rename, with disk writes outside the measured interval.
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
    let mut measure = |paths: &[PathBuf], start: Instant, size: i64, expected: (usize, usize)| {
        let counts = apply_paths(&mut conn, paths, &filter, &cfg.roots).unwrap();
        let page = index.search(&request).unwrap();
        let elapsed = start.elapsed();
        let n = expected.0;
        assert_eq!(counts, expected);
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
            (1, 0),
        ));
    }
    report("queued_save", &mut saves);
    fs::remove_file(&paths[0]).unwrap();
    measure(&paths[..1], Instant::now(), 0, (0, 1));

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
            let expected = if size == 0 {
                (0, paths.len())
            } else {
                (paths.len(), 0)
            };
            let elapsed = measure(&paths, Instant::now(), size as i64, expected);
            if round != 0 {
                samples[phase].push(elapsed);
            }
        }
    }
    for (label, mut times) in ["create64", "edit64", "delete64"].into_iter().zip(samples) {
        report(label, &mut times);
    }

    let mut missing = Vec::new();
    for _ in 0..21 {
        missing.push(measure(&paths, Instant::now(), 0, (0, 0)));
    }
    report("missing64", &mut missing);

    for path in &paths {
        fs::write(path, b"same").unwrap();
    }
    measure(&paths, Instant::now(), 4, (paths.len(), 0));
    let mut replay = Vec::new();
    for _ in 0..21 {
        replay.push(measure(&paths, Instant::now(), 4, (paths.len(), 0)));
    }
    report("replay64", &mut replay);

    let events: Vec<_> = paths
        .iter()
        .flat_map(|p| [p.with_extension("tmp"), p.clone()])
        .collect();
    let mut atomic = Vec::new();
    for round in 0..=21 {
        let size = 5 + round % 2;
        for pair in events.chunks_exact(2) {
            fs::write(&pair[0], vec![b'x'; size]).unwrap();
            fs::rename(&pair[0], &pair[1]).unwrap();
        }
        let elapsed = measure(&events, Instant::now(), size as i64, (paths.len(), 0));
        if round != 0 {
            atomic.push(elapsed);
        }
    }
    report("atomic64", &mut atomic);
}

/// Isolate root resolution on unchanged files, without the queue's quiet
/// period or a search. Keep the active root last in both configurations.
/// cargo test --release -p lumen-core --lib incremental_root_latency -- --ignored --nocapture --test-threads=1
#[test]
#[ignore]
fn incremental_root_latency() {
    let dir = tempfile::tempdir().unwrap();
    let roots: Vec<_> = (0..16)
        .map(|i| dir.path().join(format!("docs-{i:02}")))
        .collect();
    for root in &roots {
        fs::create_dir(root).unwrap();
    }
    let root = roots.last().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let mut conn = index.writer().unwrap();
    for (label, name) in [("ascii", "note"), ("cjk", "笔记")] {
        let paths: Vec<_> = (0..64)
            .map(|i| root.join(format!("{name}-{i:03}.txt")))
            .collect();
        for path in &paths {
            fs::write(path, b"same").unwrap();
        }
        for scope in [std::slice::from_ref(root), roots.as_slice()] {
            let filter = config(root.clone()).filter_for(scope);
            for n in [1, paths.len()] {
                let mut times = Vec::new();
                for round in 0..=21 {
                    let start = Instant::now();
                    let counts = apply_paths(&mut conn, &paths[..n], &filter, scope).unwrap();
                    let elapsed = start.elapsed();
                    assert_eq!(counts, (n, 0));
                    assert_eq!(
                        conn.execute("DELETE FROM temp.lumen_touched", []).unwrap(),
                        n
                    );
                    if round != 0 {
                        times.push(elapsed);
                    }
                }
                report(
                    &format!("{label}_roots{}_replay{n}", scope.len()),
                    &mut times,
                );
            }
        }
    }
    assert_eq!(index.file_count().unwrap(), 128);
}

/// Replay accented names with a fresh directory listing per batch. Compare
/// exact disk spellings with mixed events and one to five aliases after
/// 64 exact hits. File creation and checks are untimed.
/// cargo test --release -p lumen-core --lib incremental_spelling_latency -- --ignored --nocapture --test-threads=1
#[test]
#[ignore]
fn incremental_spelling_latency() {
    use unicode_normalization::UnicodeNormalization;

    enum Spelling {
        Mixed,
        Exact,
        Late(usize),
    }
    use Spelling::*;

    let short = &[1, 64][..];
    let burst = &[64, 65, 256][..];
    let late = &[65, 256][..];
    let pair = &[66, 256][..];
    let triple = &[67, 256][..];
    let four = &[68, 256][..];
    let five = &[69, 256][..];
    for (label, prefix, extra, spelling, sizes) in [
        ("small", "", 0, Mixed, short),
        ("ascii", "note", 2048, Mixed, short),
        ("cjk", "笔记", 2048, Mixed, short),
        ("accent", "Résumé", 2048, Mixed, short),
        ("exact", "", 0, Exact, short),
        ("exact_extra", "Re\u{301}sume\u{301}", 1, Exact, short),
        ("exact_large", "Re\u{301}sume\u{301}", 2048, Exact, short),
        ("burst", "", 0, Exact, burst),
        ("burst_large", "Note\u{301}", 2048, Exact, burst),
        ("burst_composed", "Noté", 2048, Exact, burst),
        ("late", "Note\u{301}", 2048, Late(1), late),
        ("late_shared", "Cafe\u{301}-extra", 2048, Late(1), late),
        ("late_pair", "Note\u{301}", 2048, Late(2), pair),
        ("pair_shared", "Cafe\u{301}-extra", 2048, Late(2), pair),
        ("late_triple", "Note\u{301}", 2048, Late(3), triple),
        ("triple_shared", "Cafe\u{301}-extra", 2048, Late(3), triple),
        ("late_four", "Note\u{301}", 2048, Late(4), four),
        ("four_shared", "Cafe\u{301}-extra", 2048, Late(4), four),
        ("late_five", "Note\u{301}", 2048, Late(5), five),
        ("five_shared", "Cafe\u{301}-extra", 2048, Late(5), five),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("docs");
        fs::create_dir(&root).unwrap();
        let cfg = config(root.clone());
        let filter = cfg.filter_for(&cfg.roots);
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let mut conn = index.writer().unwrap();
        let mut events = Vec::new();
        let count = *sizes.last().unwrap();
        for i in 0..count {
            fs::write(root.join(format!("Cafe\u{301}-{i}.txt")), b"same").unwrap();
            let name = if i % 2 == 0 { "Café" } else { "Cafe\u{301}" };
            events.push(root.join(format!("{name}-{i}.txt")));
        }
        if !matches!(spelling, Mixed) {
            events = fs::read_dir(&root)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .collect();
            events.sort();
            assert_eq!(events.len(), count);
            if let Late(aliases) = spelling {
                for event in &mut events[64..64 + aliases] {
                    let name = event.file_name().unwrap().to_str().unwrap();
                    let nfc: String = name.nfc().collect();
                    let alias = if nfc == name {
                        name.nfd().collect()
                    } else {
                        nfc
                    };
                    assert_ne!(alias, name);
                    *event = root.join(alias);
                }
            }
        }
        for i in 0..extra {
            fs::write(root.join(format!("{prefix}-{i}.txt")), b"x").unwrap();
        }
        for &n in sizes {
            let mut times = Vec::new();
            for round in 0..=21 {
                let start = Instant::now();
                let counts = apply_paths(&mut conn, &events[..n], &filter, &cfg.roots).unwrap();
                let elapsed = start.elapsed();
                assert_eq!(counts, (n, 0));
                assert_eq!(
                    conn.execute("DELETE FROM temp.lumen_touched", []).unwrap(),
                    n
                );
                if round != 0 {
                    times.push(elapsed);
                }
            }
            report(&format!("spelling_{label}_replay{n}"), &mut times);
        }
        assert_eq!(index.file_count().unwrap(), events.len() as i64);
    }
}
