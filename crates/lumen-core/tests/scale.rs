//! Load test: a big synthetic index must stay fast (v0.8).
//!
//! Ignored by default (it builds a few hundred thousand rows). Run with:
//!   cargo test -p lumen-core --release --test scale -- --ignored --exact large_index_stays_fast --nocapture
//! LUMEN_SCALE_FILES sets the size (default 300 000).
//!
//! The data is deliberately unkind: names are built from 25 words, so a
//! common word like 合同 matches ~8% of all files. Use scripts/bench-search.sh
//! for the bounded 10k/50k/300k benchmark. Timings depend on the machine and
//! cache.

use lumen_core::index::NewFile;
use lumen_core::*;
use std::time::{Duration, Instant};

const WORDS: &[&str] = &[
    "合同", "发票", "年终总结", "简历", "报价单", "会议纪要", "旅行", "预算", "截屏", "论文", "invoice", "report", "draft",
    "final", "meeting", "photo", "IMG", "Screenshot", "budget", "trip", "北海道", "家庭", "项目", "设计稿", "素材",
];
const EXTS: &[(&str, Kind)] = &[
    ("pdf", Kind::Pdf), ("docx", Kind::Document), ("xlsx", Kind::Spreadsheet), ("key", Kind::Presentation),
    ("jpg", Kind::Image), ("heic", Kind::Image), ("mp4", Kind::Video), ("mov", Kind::Video), ("mp3", Kind::Audio),
    ("zip", Kind::Archive), ("md", Kind::Document), ("png", Kind::Image),
];

fn synth(n: usize) -> Vec<NewFile> {
    let mut seed: u64 = 42;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let now = 1_790_000_000i64;
    (0..n)
        .map(|i| {
            let a = WORDS[(rnd() % WORDS.len() as u64) as usize];
            let b = WORDS[(rnd() % WORDS.len() as u64) as usize];
            let (ext, kind) = EXTS[(rnd() % EXTS.len() as u64) as usize];
            let name = format!("{a}-{b} {i}.{ext}");
            let parent = format!("/Users/lin/{}/{}/{}", ["Documents", "Desktop", "Downloads", "Movies", "Pictures"][i % 5], a, i % 997);
            let mtime = now - (rnd() % (8 * 365 * 86_400)) as i64;
            NewFile {
                path: format!("{parent}/{name}"),
                name_py: pinyin_key(&name),
                name,
                parent,
                ext: ext.into(),
                kind,
                size: (rnd() % 400_000_000) as i64,
                mtime,
                ctime: mtime,
                cloud: false,
            }
        })
        .collect()
}

/// A short write benchmark using the scanner's first and steady batch sizes.
/// LUMEN_INDEX_FILES=10000 cargo test --locked --release -j 1 -p lumen-core --test scale \
///   -- --ignored --exact index_write_and_merge --nocapture --test-threads=1
#[test]
#[ignore]
fn index_write_and_merge() {
    let n = std::env::var("LUMEN_INDEX_FILES")
        .unwrap_or_else(|_| "16256".into())
        .parse::<usize>()
        .unwrap();
    assert!(matches!(n, 10_000 | 16_256 | 50_000));
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("writes.db")).unwrap();
    let files = synth(n);
    // Include all WAL work in its phase. Report the final checkpoint
    // separately too, since commits may already have checkpointed pages.
    let checkpoint = || {
        let start = Instant::now();
        let busy: i64 = index
            .conn()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(busy, 0);
        start.elapsed()
    };
    checkpoint();
    let pass = || {
        let started = Instant::now();
        index.insert_files(&files[..256]).unwrap();
        let first = started.elapsed();
        for chunk in files[256..].chunks(4_000) {
            index.insert_files(chunk).unwrap();
        }
        let flush = checkpoint();
        (first, started.elapsed(), flush)
    };
    let segments = || {
        let conn = index.conn();
        let count = |table| {
            conn.query_row(
                &format!("SELECT count(DISTINCT segid) FROM {table}_idx"),
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };
        (count("files_fts"), count("files_cjk"))
    };
    let verify = || {
        assert_eq!(index.file_count().unwrap(), n as i64);
        let conn = index.conn();
        for (table, column, term) in [
            ("files_fts", "name", "invoice"),
            ("files_fts", "name_py", "hetong"),
            ("files_fts", "parent", "Documents"),
            ("files_cjk", "name", "合"),
            ("files_cjk", "name", "合同"),
            ("files_cjk", "parent", "合同"),
        ] {
            let ids = |sql: &str| {
                conn.prepare(sql)
                    .unwrap()
                    .query_map([term], |r| r.get::<_, i64>(0))
                    .unwrap()
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .unwrap()
            };
            let expected = ids(&format!(
                "SELECT id FROM files WHERE instr({column}, ?1) ORDER BY id"
            ));
            assert!(!expected.is_empty());
            let actual = ids(&format!(
                "SELECT rowid FROM {table} WHERE {table} MATCH ('{column} : ' || ?1) ORDER BY rowid"
            ));
            assert_eq!(actual, expected, "{table}.{column} {term}");
        }
    };

    let (first, write, write_flush) = pass();
    let before = segments();
    verify();
    let (_, rescan, rescan_flush) = pass();
    assert_eq!(segments(), before);
    verify();
    // Charge outstanding merge work separately. Never force a full optimize
    // on a user's index or include verification queries in these timings.
    let start = Instant::now();
    index
        .conn()
        .execute_batch(
            "BEGIN IMMEDIATE;
             INSERT INTO files_fts(files_fts) VALUES('optimize');
             INSERT INTO files_cjk(files_cjk) VALUES('optimize');
             COMMIT;",
        )
        .unwrap();
    let merge_flush = checkpoint();
    let merge = start.elapsed();
    let after = segments();
    assert_eq!(after, (1, 1));
    verify();
    index
        .conn()
        .execute_batch(
            "INSERT INTO files_fts(files_fts, rank) VALUES('integrity-check', 1);
             INSERT INTO files_cjk(files_cjk) VALUES('integrity-check');",
        )
        .unwrap();
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    println!(
        "rows={n} first256_ms={:.2} write_ms={:.2} rows_s={:.0} rescan_ms={:.2} \
         merge_ms={:.2} write_plus_merge_ms={:.2} write_checkpoint_ms={:.2} \
         rescan_checkpoint_ms={:.2} merge_checkpoint_ms={:.2} segments_fts_cjk={before:?}->{after:?}",
        ms(first),
        ms(write),
        n as f64 / write.as_secs_f64(),
        ms(rescan),
        ms(merge),
        ms(write + merge),
        ms(write_flush),
        ms(rescan_flush),
        ms(merge_flush),
    );
}

/// Measure updates independently so one scenario's page layout and WAL
/// checkpoints cannot change the next one's starting point.
/// cargo test --locked --release -j 1 -p lumen-core --test scale \
///   -- --ignored --exact index_metadata_refresh --nocapture --test-threads=1
#[test]
#[ignore]
fn index_metadata_refresh() {
    let dir = tempfile::tempdir().unwrap();
    let seed = dir.path().join("seed.db");
    let files = synth(10_000);
    let write = |index: &Index, rows: &[NewFile]| {
        index.insert_files(&rows[..256]).unwrap();
        for chunk in rows[256..].chunks(4_000) {
            index.insert_files(chunk).unwrap();
        }
        let busy: i64 = index
            .conn()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(busy, 0);
    };
    write(&Index::open(&seed).unwrap(), &files);
    for (label, stride) in [("ctime", 1), ("resize", 1), ("sparse_resize", 100)] {
        let db = dir.path().join(format!("{label}.db"));
        std::fs::copy(&seed, &db).unwrap();
        let index = Index::open(&db).unwrap();
        let scalar = |sql: &str| {
            index
                .conn()
                .query_row(sql, [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let mut rows = files.clone();
        for file in rows.iter_mut().step_by(stride) {
            if label == "ctime" {
                file.ctime += 1;
            } else {
                file.size += 1;
                file.mtime += 1;
            }
        }
        let schema = scalar("PRAGMA schema_version");
        let start = Instant::now();
        write(&index, &rows);
        let elapsed = start.elapsed().as_secs_f64() * 1e3;
        let delta = scalar("PRAGMA schema_version") - schema;
        let n = rows.len() as i64;
        let changed = if label == "ctime" {
            0
        } else {
            n / stride as i64
        };
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE seen_gen > first_gen"),
            n
        );
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE changed_gen = seen_gen"),
            changed
        );
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE ctime > mtime"),
            if label == "ctime" { n } else { 0 }
        );
        println!("{label} rows={n} refresh_ms={elapsed:.2} schema_delta={delta}");
    }
}

/// Replace real files without changing their sizes or public mtimes. Exclude
/// fixture I/O, but include the writer's metadata checks and final checkpoint.
#[test]
#[ignore]
#[cfg(unix)]
fn index_stamp_refresh() {
    benchmark_replacements("stamp", 0, 0);
}

/// Change one indexed field at a time on independent real-file fixtures.
#[test]
#[ignore]
#[cfg(unix)]
fn index_partial_refresh() {
    benchmark_replacements("size_only", 1, 0);
    benchmark_replacements("mtime_only", 0, 1);
}

#[cfg(unix)]
fn benchmark_replacements(label: &str, extra_bytes: u64, extra_seconds: u64) {
    use std::fs::{self, File};
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("versions.db")).unwrap();
    let checkpoint = |sql| {
        let (busy, frames, flushed): (i64, i64, i64) = index
            .conn()
            .query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!(busy, 0);
        assert_eq!(flushed, frames);
        frames
    };
    let replace = |bytes: u64, seconds: u64| {
        let tmp = dir.path().join("next");
        (0..1024)
            .map(|i| {
                let path = dir.path().join(format!("report-{i}.pdf"));
                let file = File::create(&tmp).unwrap();
                file.set_len(100 + bytes).unwrap();
                let mtime = Duration::from_secs(1_700_000_000 + seconds);
                file.set_modified(std::time::UNIX_EPOCH + mtime).unwrap();
                fs::rename(&tmp, &path).unwrap();
                NewFile::from_path(&path, Kind::Pdf, &file.metadata().unwrap()).unwrap()
            })
            .collect::<Vec<_>>()
    };
    index.insert_files(&replace(0, 0)).unwrap();
    index
        .conn()
        .execute_batch(
            "CREATE TEMP TABLE original AS SELECT id, size, mtime, stamp FROM files;
             UPDATE files SET hash = 'cached';",
        )
        .unwrap();
    checkpoint("PRAGMA wal_checkpoint(TRUNCATE)");
    let rows = replace(extra_bytes, extra_seconds);
    let start = Instant::now();
    index.insert_files(&rows).unwrap();
    let write = start.elapsed().as_secs_f64() * 1e3;
    let frames = checkpoint("PRAGMA wal_checkpoint(FULL)");
    let elapsed = start.elapsed().as_secs_f64() * 1e3;
    assert!(frames > 0);
    let count: i64 = index
        .conn()
        .query_row(
            "SELECT count(*) FROM files f JOIN original o USING(id)
             WHERE o.stamp IS NOT NULL AND f.stamp IS NOT NULL AND o.stamp <> f.stamp
               AND o.size+?1=f.size AND o.mtime+?2=f.mtime
               AND f.first_gen=1 AND f.seen_gen=2 AND f.changed_gen=2 AND f.hash IS NULL",
            [extra_bytes, extra_seconds],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, rows.len() as i64);
    println!(
        "{label} rows={count} refresh_ms={elapsed:.2} commit_ms={write:.2} wal_frames={frames}"
    );
}

/// A burst of new paths exhausts the initial probes before a large unchanged
/// folder. Include the checkpoint and verify that existing versions survive.
#[test]
#[ignore]
fn index_append_then_rescan() {
    benchmark_mixed_rescan(4_000, 16, 0);
}

/// Measure the cost paid once per batch on a nonempty index. Compare
/// all-new paths, short tails around the trigger threshold and a size
/// change without any additions.
#[test]
#[ignore]
fn index_short_batches() {
    const BATCH: usize = 16;
    const BATCHES: usize = 32;
    for additions in [BATCH, 8, 7, 6, 5, 4, 3, 2, 1, 0] {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("short.db")).unwrap();
        let mut files = synth(BATCH * BATCHES + 1);
        let mut seed = vec![files.pop().unwrap()];
        for rows in files.chunks_exact_mut(BATCH) {
            seed.extend_from_slice(&rows[..BATCH - additions]);
            if additions == 0 {
                rows[BATCH - 1].size += 1;
            }
        }
        index.insert_files(&seed).unwrap();
        let scalar = |sql: &str| {
            index
                .conn()
                .query_row(sql, [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(scalar("PRAGMA wal_checkpoint(TRUNCATE)"), 0);
        let start = Instant::now();
        for rows in files.chunks_exact(BATCH) {
            index.insert_files(rows).unwrap();
        }
        let write = start.elapsed();
        assert_eq!(scalar("PRAGMA wal_checkpoint(TRUNCATE)"), 0);
        let total = start.elapsed();
        assert_eq!(index.file_count().unwrap(), (files.len() + 1) as i64);
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE first_gen > 1"),
            (BATCHES * additions) as i64
        );
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE changed_gen > 1"),
            (BATCHES * additions.max(1)) as i64
        );
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE seen_gen > 1"),
            files.len() as i64
        );
        println!(
            "batches={BATCHES} rows_per_batch={BATCH} new_per_batch={additions} write_ms={:.3} checkpoint_ms={:.3}",
            write.as_secs_f64() * 1e3,
            (total - write).as_secs_f64() * 1e3
        );
    }
}

/// Short runs of new files among unchanged siblings, then alternating
/// new and existing paths. Each timed batch includes the final checkpoint.
#[test]
#[ignore]
fn index_interleaved_rescan() {
    benchmark_mixed_rescan(64, 8, 0);
    benchmark_mixed_rescan(2, 1, 0);
}

/// Mix additions with size changes, with and without unchanged siblings.
#[test]
#[ignore]
fn index_interleaved_refresh() {
    benchmark_mixed_rescan(4, 1, 1);
    benchmark_mixed_rescan(2, 1, 1);
}

/// The same 800 size changes spaced out, in short runs, and in long runs.
/// Only the clustered cases should push the lightweight update into backoff.
#[test]
#[ignore]
fn index_clustered_refresh() {
    benchmark_mixed_rescan(5, 0, 1);
    benchmark_mixed_rescan(80, 0, 16);
    benchmark_mixed_rescan(1_000, 0, 200);
}

fn benchmark_mixed_rescan(group: usize, prefix: usize, resize_last: usize) {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("mixed.db")).unwrap();
    let mut files = synth(4_000);
    let existing: Vec<_> = files
        .chunks(group)
        .flat_map(|chunk| chunk.iter().skip(prefix))
        .cloned()
        .collect();
    index.insert_files(&existing).unwrap();
    assert!(prefix + resize_last <= group);
    let mut resized = 0;
    for chunk in files.chunks_exact_mut(group) {
        for file in &mut chunk[group - resize_last..] {
            file.size += 1;
            resized += 1;
        }
    }
    let scalar = |sql: &str| {
        index
            .conn()
            .query_row(sql, [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    index
        .conn()
        .execute("UPDATE files SET hash='cached'", [])
        .unwrap();
    assert_eq!(scalar("PRAGMA wal_checkpoint(TRUNCATE)"), 0);
    let start = Instant::now();
    index.insert_files(&files).unwrap();
    assert_eq!(scalar("PRAGMA wal_checkpoint(TRUNCATE)"), 0);
    let elapsed = start.elapsed().as_secs_f64() * 1e3;
    let n = files.len() as i64;
    let added = n - existing.len() as i64;
    assert_eq!(index.file_count().unwrap(), n);
    assert_eq!(
        scalar(
            "SELECT count(*) FROM files WHERE first_gen=1 AND seen_gen=2
                AND changed_gen=1 AND hash='cached'"
        ),
        n - added - resized
    );
    assert_eq!(
        scalar(
            "SELECT count(*) FROM files WHERE first_gen=1 AND seen_gen=2
                AND changed_gen=2 AND hash IS NULL"
        ),
        resized
    );
    assert_eq!(
        scalar(
            "SELECT count(*) FROM files WHERE first_gen=2 AND seen_gen=2
                AND changed_gen=2 AND hash IS NULL"
        ),
        added
    );
    println!(
        "mixed rows={n} prefix={prefix} refresh_ms={elapsed:.2} group={group} added={added} resized={resized}"
    );
}

fn time<T>(label: &str, budget_ms: u64, f: impl Fn() -> T) -> Duration {
    let t = Instant::now();
    f(); // the first call also warms the page cache
    let first = t.elapsed();
    let runs = 5;
    let t = Instant::now();
    for _ in 0..runs {
        std::hint::black_box(f());
    }
    let avg = t.elapsed() / runs;
    println!(
        "{label:<34} {:>8.1} ms  first {:>8.1} ms   (budget {budget_ms} ms)",
        avg.as_secs_f64() * 1000.0,
        first.as_secs_f64() * 1000.0
    );
    // Summaries are memoised until the index changes; their cost is the first call.
    if label.starts_with('~') { first } else { avg }
}

#[test]
#[ignore]
fn large_index_stays_fast() {
    let n: usize = std::env::var("LUMEN_SCALE_FILES").ok().and_then(|v| v.parse().ok()).unwrap_or(300_000);
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let t = Instant::now();
    for chunk in synth(n).chunks(20_000) {
        index.insert_files(chunk).unwrap();
    }
    println!("\n{n} files inserted in {:.1} s", t.elapsed().as_secs_f64());
    let s = |q: &str| {
        let q = q.to_string();
        let index = &index;
        move || {
            let req = SearchRequest {
                query: q.clone(),
                ..Default::default()
            };
            let (response, _) = index.search_measured(&req, false).unwrap();
            response.total
        }
    };
    let mut slow = Vec::new();
    let mut check = |label: &str, budget: u64, d: Duration| {
        if d > Duration::from_millis(budget) {
            slow.push(format!("{label}: {:.0} ms > {budget} ms", d.as_secs_f64() * 1000.0));
        }
    };
    check("search 合同 (2 chars)", 120, time("search 合同 (2 chars)", 120, s("合同")));
    check("search 年终总结", 120, time("search 年终总结", 120, s("年终总结")));
    check("search nzzj (pinyin)", 120, time("search nzzj (pinyin)", 120, s("nzzj")));
    check("search invoice kind:pdf", 120, time("search invoice kind:pdf", 120, s("invoice kind:pdf")));
    check("search 合同 >10mb after:2024", 120, time("search 合同 >10mb after:2024", 120, s("合同 >10mb after:2024")));
    check("search (empty, newest)", 120, time("search (empty, newest)", 120, s("")));
    check("search zzz (no hits)", 120, time("search zzz (no hits)", 120, s("zzzq")));
    check("~overview", 2500, time("~overview", 2500, || index.overview().unwrap()));
    check("~timeline", 1200, time("~timeline", 1200, || index.timeline(240).unwrap()));
    check("~collections", 2000, time("~collections", 2000, || index.collections().unwrap()));
    check("forgotten", 200, time("forgotten", 200, || index.forgotten(40).unwrap()));
    check("largest", 50, time("largest", 50, || index.largest(40).unwrap()));
    check("recent", 50, time("recent", 50, || index.recent(40).unwrap()));
    assert!(slow.is_empty(), "over budget at {n} files:\n{}", slow.join("\n"));
}

/// Bounded search-only run. Use --exact search_latency to avoid the large
/// load test above. Bypass the result cache so the warm SQLite timings
/// continue to include facets, ranking and snippets.
#[test]
#[ignore]
fn search_latency() {
    const RUNS: usize = 21;
    const BUDGET: Duration = Duration::from_millis(120);
    let n: usize = std::env::var("LUMEN_SEARCH_FILES")
        .unwrap_or_else(|_| "10000".into())
        .parse()
        .unwrap();
    assert!(matches!(n, 10_000 | 50_000 | 300_000));
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let files = synth(n);
    let t = Instant::now();
    for chunk in files.chunks(20_000) {
        index.insert_files(chunk).unwrap();
    }
    let insert = t.elapsed();
    assert_eq!(index.file_count().unwrap(), n as i64);
    let db = |sql: &str| index.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    if let Ok(value) = std::env::var("LUMEN_SEARCH_CACHE_KIB") {
        let kib: u32 = value.parse().unwrap();
        assert!((1..=98_304).contains(&kib));
        index
            .conn()
            .execute_batch(&format!("PRAGMA cache_size = -{kib}"))
            .unwrap();
    }
    let cache = db("PRAGMA cache_size");
    let bytes = db("PRAGMA page_count") * db("PRAGMA page_size");
    let sqlite: String = index
        .conn()
        .query_row("SELECT sqlite_version()", [], |r| r.get(0))
        .unwrap();
    println!(
        "rows={n} sqlite={sqlite} cache_size={cache} insert={:.3}s db_bytes={bytes} warm_runs={RUNS}",
        insert.as_secs_f64()
    );
    let mut slow = Vec::new();
    for query in [
        "合同",
        "年终总结",
        "nzzj",
        "invoice kind:pdf",
        "合同 >10mb after:2024",
        "",
        "zzzq",
        "合",
        "name:合同",
        "in:合同",
        "合同 invoice",
    ] {
        let req = SearchRequest {
            query: query.to_owned(),
            ..Default::default()
        };
        let search = || {
            let t = Instant::now();
            let (result, _) = index.search_measured(&req, false).unwrap();
            (t.elapsed(), result)
        };
        let (first, expected) = search();
        let ids = |res: &SearchResponse| res.hits.iter().map(|r| r.id).collect::<Vec<_>>();
        let page = ids(&expected);
        let mut samples = Vec::with_capacity(RUNS);
        for _ in 0..RUNS {
            let (elapsed, result) = search();
            samples.push(elapsed);
            assert_eq!(result.total, expected.total, "{query}");
            assert_eq!(result.kind_counts, expected.kind_counts, "{query}");
            assert_eq!(ids(&result), page, "{query}");
        }
        samples.sort_unstable();
        let ms = |t: Duration| t.as_secs_f64() * 1000.0;
        let p95 = samples[(RUNS * 95).div_ceil(100) - 1];
        let avg = samples.iter().sum::<Duration>() / RUNS as u32;
        println!(
            "{query:?} total={} first={:.2} avg={:.2} p50={:.2} p95={:.2} max={:.2} ms",
            expected.total,
            ms(first),
            ms(avg),
            ms(samples[RUNS / 2]),
            ms(p95),
            ms(samples[RUNS - 1])
        );
        if std::env::var_os("LUMEN_BENCH_IDS").is_some() {
            println!(
                "result {query:?} {} {:?} {page:?}",
                expected.total, expected.kind_counts
            );
        }
        if p95 > BUDGET {
            slow.push(query);
        }
    }
    // Isolate candidate generation on the very same database. These
    // count-only probes exclude facets, ranking and page materialization.
    let probe = |label: &str, sql: &str| {
        let count = db(sql);
        let mut samples = Vec::new();
        for _ in 0..11 {
            let t = Instant::now();
            let actual = db(sql);
            samples.push(t.elapsed());
            assert_eq!(actual, count);
        }
        samples.sort_unstable();
        println!(
            "probe {label} rows={count} p50={:.3} ms",
            samples[5].as_secs_f64() * 1000.0
        );
        count
    };
    let legacy = probe(
        "like",
        r"SELECT count(*) FROM files WHERE name LIKE '%合同%' ESCAPE '\'
        OR parent LIKE '%合同%' ESCAPE '\' OR id IN (SELECT rowid FROM content_fts WHERE content_fts MATCH '合同')",
    );
    let literal = probe(
        "instr",
        "SELECT count(*) FROM files WHERE instr(name,'合同') OR instr(parent,'合同')",
    );
    let with_body = probe(
        "instr+body",
        "SELECT count(*) FROM files WHERE instr(name,'合同') OR instr(parent,'合同')
        OR id IN (SELECT rowid FROM content_fts WHERE content_fts MATCH '合同')",
    );
    assert_eq!(legacy, literal);
    assert_eq!(with_body, literal);
    assert_eq!(
        probe(
            "body",
            "SELECT count(*) FROM content_fts WHERE content_fts MATCH '合同'"
        ),
        0
    );
    assert_eq!(
        probe("trigram", "SELECT count(*) FROM files_fts WHERE files_fts MATCH '合同'"),
        0
    );
    if db("SELECT count(*) FROM sqlite_master WHERE name='files_cjk'") != 0 {
        let indexed = probe(
            "short+body",
            "SELECT count(*) FROM files WHERE id IN (
            SELECT rowid FROM files_cjk WHERE files_cjk MATCH '合同'
            UNION ALL SELECT rowid FROM content_fts WHERE content_fts MATCH '合同')",
        );
        assert_eq!(literal, indexed);
    }
    assert!(slow.is_empty(), "p95 exceeded 120 ms at {n} files for {slow:?}");
}

/// Short repeat benchmark on a warm 10k index, starting each trace with an empty result cache.
/// cargo test --locked --release -j 1 -p lumen-core --test scale -- --ignored --exact search_cache_latency --nocapture --test-threads=1
#[test]
#[ignore]
fn search_cache_latency() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("repeat.db");
    Index::open(&path)
        .unwrap()
        .insert_files(&synth(10_000))
        .unwrap();

    let request = |query: &str, limit| SearchRequest {
        query: query.into(),
        limit,
        ..Default::default()
    };
    // Keep moving past both the original 80 rows and the 16-page LRU.
    // Include the first lookup so each trace starts with an empty cache.
    let rolling = |query: &str| {
        (0..24)
            .map(|i| SearchRequest {
                offset: i * 8,
                ..request(query, 80)
            })
            .collect()
    };
    // Open "See all" and load full pages before timing the requested page.
    let words = &WORDS[..24];
    // Every filename includes its sequence number. Single digits have
    // enough matches to cross both the old and new panel windows.
    let digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    let after_panel = |page: usize, terms: &[&str]| {
        terms
            .iter()
            .map(|q| SearchRequest {
                offset: page * 80,
                ..request(q, 80)
            })
            .collect()
    };
    let mixed = [
        ("inv", 80),
        ("invo", 80),
        ("invoice", 80),
        ("invoice", 8),
        ("invo", 80),
        ("invoice", 80),
        ("合同", 8),
        ("合同", 80),
        ("合同", 8),
        ("invoice kind:pdf", 80),
        ("", 80),
        ("zzzq", 80),
    ];
    let traces = [
        ("repeat", vec![request("report", 80); 24], 23, None),
        (
            "mixed",
            mixed
                .iter()
                .cycle()
                .take(48)
                .map(|&(q, n)| request(q, n))
                .collect(),
            40,
            None,
        ),
        (
            "tighten",
            (1..=24)
                .map(|n| request(&format!("report >{n}mb"), 80))
                .collect(),
            0,
            None,
        ),
        (
            "panel",
            WORDS[..24].iter().map(|q| request(q, 8)).collect(),
            0,
            None,
        ),
        ("panel_to_main", after_panel(0, words), 0, Some(8)),
        ("panel_second", after_panel(1, words), 0, Some(8)),
        ("panel_third", after_panel(2, words), 0, Some(8)),
        ("panel_fourth", after_panel(3, words), 0, Some(8)),
        ("panel_seventh", after_panel(6, words), 0, Some(8)),
        ("panel_eighth", after_panel(7, words), 0, Some(8)),
        ("panel_ninth", after_panel(8, &digits), 0, Some(8)),
        ("panel_thirteenth", after_panel(12, &digits), 0, Some(8)),
        ("panel_fourteenth", after_panel(13, &digits), 0, Some(8)),
        ("panel_sixteenth", after_panel(15, &digits), 0, Some(8)),
        ("panel_seventeenth", after_panel(16, &digits), 0, Some(8)),
        ("panel_thirty_second", after_panel(31, &digits), 0, Some(8)),
        ("panel_thirty_third", after_panel(32, &digits), 0, Some(8)),
        (
            "overlap",
            WORDS[..24]
                .iter()
                .map(|q| SearchRequest {
                    offset: 8,
                    ..request(q, 80)
                })
                .collect(),
            0,
            Some(80),
        ),
        ("rolling", rolling("report"), 0, None),
        ("rolling_range", rolling("report >=1"), 0, None),
        (
            "distinct",
            WORDS[..24].iter().map(|q| request(q, 80)).collect(),
            0,
            None,
        ),
    ];
    // Give each digit more than one page of recently opened matches so
    // the panel needs wide keys even after sorting the first 80 IDs.
    let wide = dir.path().join("wide.db");
    {
        let index = Index::open(&wide).unwrap();
        index.insert_files(&synth(10_000)).unwrap();
        index
            .conn()
            .execute_batch(
                "INSERT INTO opens(id, count, last)
                 SELECT id, 3, strftime('%s','now') FROM files WHERE id <= 1024;",
            )
            .unwrap();
    }
    let wide_traces = [
        (
            "wide_panel",
            digits.iter().map(|q| request(q, 8)).collect(),
            0,
            None,
        ),
        ("wide_ninth", after_panel(8, &digits), 0, Some(8)),
        ("wide_seventeenth", after_panel(16, &digits), 0, Some(8)),
        ("wide_thirty_second", after_panel(31, &digits), 0, Some(8)),
        ("wide_thirty_third", after_panel(32, &digits), 0, Some(8)),
    ];
    // All ten queries match every name at the same rank. After the 320
    // recent opens, only mtime and ID distinguish the remaining results.
    let tied = dir.path().join("tied.db");
    {
        let index = Index::open(&tied).unwrap();
        let mut files = synth(2720);
        for (i, file) in files.iter_mut().enumerate() {
            file.parent = format!("/docs/{i}");
            file.name = format!("sample-0-1-2-3-4-5-6-7-8-9.{}", file.ext);
            file.name_py = pinyin_key(&file.name);
            file.path = format!("{}/{}", file.parent, file.name);
        }
        index.insert_files(&files).unwrap();
        index
            .conn()
            .execute_batch(
                "INSERT INTO opens(id, count, last)
                 SELECT id, 3, strftime('%s','now') FROM files WHERE id <= 320;",
            )
            .unwrap();
    }
    let tied_traces = [
        (
            "tied_panel",
            digits.iter().map(|q| request(q, 8)).collect(),
            0,
            None,
        ),
        ("tied_ninth", after_panel(8, &digits), 0, Some(8)),
        ("tied_seventeenth", after_panel(16, &digits), 0, Some(8)),
    ];
    // Four interleaved mount points. Keep the original 10k traces local.
    let drives = dir.path().join("drives.db");
    let mut files = synth(512);
    for (i, file) in files.iter_mut().enumerate() {
        file.parent = format!("/Volumes/lumen-bench-{}/docs", i % 4);
        file.name = format!("report-{i:03}.{}", file.ext);
        file.name_py = pinyin_key(&file.name);
        file.path = format!("{}/{}", file.parent, file.name);
        file.mtime = 1_790_000_000 + i as i64;
    }
    Index::open(&drives).unwrap().insert_files(&files).unwrap();
    let drive_traces = [
        ("drives_repeat", vec![request("report", 80); 24], 23, None),
        ("drives_rolling", rolling("report"), 0, None),
    ];
    for (db, (label, requests, expected_hits, warm_limit)) in traces
        .into_iter()
        .map(|trace| (&path, trace))
        .chain(wide_traces.into_iter().map(|trace| (&wide, trace)))
        .chain(tied_traces.into_iter().map(|trace| (&tied, trace)))
        .chain(drive_traces.into_iter().map(|trace| (&drives, trace)))
    {
        let index = Index::open(db).unwrap();
        let measure = |req, enabled| {
            let start = Instant::now();
            let (response, hit) = index.search_measured(req, enabled).unwrap();
            (start.elapsed(), response, hit)
        };
        let mut baseline = Vec::new();
        let mut cached = Vec::new();
        let mut hits = 0;
        for (i, req) in requests.iter().enumerate() {
            // Exclude the initial lookup and all preceding pages from the timer.
            if let Some(limit) = warm_limit {
                let (warm, hit) = index
                    .search_measured(&request(&req.query, limit), true)
                    .unwrap();
                assert!(!hit && warm.total > limit as i64);
                for page in 0..req.offset / req.limit {
                    let prior = SearchRequest {
                        offset: page * req.limit,
                        ..request(&req.query, req.limit)
                    };
                    let (response, hit) = index.search_measured(&prior, true).unwrap();
                    assert!(!hit && response.hits.len() == req.limit);
                }
            }
            // Alternate order on the same connection. Compare full pages
            // outside the timer, including snippets, facets and row order.
            let ((base_time, reference, bypass_hit), (cache_time, response, hit)) = if i % 2 == 0 {
                (measure(req, false), measure(req, true))
            } else {
                let cached_run = measure(req, true);
                (measure(req, false), cached_run)
            };
            assert!(!bypass_hit);
            assert_eq!(reference.hits, response.hits);
            assert_eq!(reference.kind_counts, response.kind_counts);
            assert_eq!(reference.total, response.total);
            hits += usize::from(hit);
            baseline.push(base_time);
            cached.push(cache_time);
        }
        assert_eq!(hits, expected_hits, "{label}");
        let n = requests.len();
        let percentiles = |mut times: Vec<Duration>| {
            times.sort_unstable();
            let us = |p: usize| times[(n * p).div_ceil(100) - 1].as_secs_f64() * 1e6;
            (us(50), us(95))
        };
        let (base50, base95) = percentiles(baseline);
        let (p50, p95) = percentiles(cached);
        println!(
            "{label} hits={hits}/{n} ({:.1}%) bypass_us={base50:.1}/{base95:.1} cache_us={p50:.1}/{p95:.1} (p50/p95)",
            100.0 * hits as f64 / n as f64
        );
    }
}
