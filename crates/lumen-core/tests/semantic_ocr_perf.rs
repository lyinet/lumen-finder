//! Short, opt-in performance probes for the semantic and OCR pipelines.
//!
//! These tests create only temporary fixture files. The probes are ignored by the
//! normal test run because the semantic probe writes tens of thousands of
//! vectors and the OCR probe runs a local helper over an image queue.
//! Set `LUMEN_OCR_SINGLE=1` to compare one process per image on the same build.
//! Set `LUMEN_OCR_CACHED=10000` to queue new images in an existing library.
//! Set `LUMEN_OCR_ARCHIVES=10000` to include files outside the text queue.
//! Set `LUMEN_OCR_ARCHIVE_SIZES=small` for ZIPs under 20 KiB or `mixed` to
//! distribute them across the lower OCR boundary. Defaults to `regular`.
//! Set `LUMEN_OCR_THUMBNAILS=10000` to include PNGs below the OCR size limit.
//! Equal vectors deliberately stress tie-breaking. This measures retrieval
//! and queue overhead, not NaturalLanguage or Vision inference.
//! Set LUMEN_SEMANTIC_MIXED=1 for different signed vectors per file.
//! Set LUMEN_SEMANTIC_NO_TITLE=1 for a query unrelated to the fixture names.
//! Set LUMEN_SEMANTIC_INTERLEAVED=1 to alternate plain and zero-padded IDs.
//! Set LUMEN_SEMANTIC_SIBLINGS=1 to cycle through 26 equal-length folders.
//! Set LUMEN_SEMANTIC_RELOAD=1 to time five additional cache rebuilds.
//! Set LUMEN_SEMANTIC_HOLES=1 to empty every 71st vector except the last.
//! Set LUMEN_SEMANTIC_REPEAT=2 or higher to repeat each mixed vector in runs.

mod common;
use lumen_core::{
    index::NewFile, index_content, index_semantic, semantic_search, set_embedder, set_ocr_helper,
    Embedder, Index, Kind, SemanticRequest,
};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

fn interleaved_names() -> bool {
    std::env::var("LUMEN_SEMANTIC_INTERLEAVED").as_deref() == Ok("1")
}

fn sibling_folders() -> bool {
    std::env::var("LUMEN_SEMANTIC_SIBLINGS").as_deref() == Ok("1")
}

fn fixture_name(id: usize, ext: &str, interleaved: bool) -> String {
    // Preserve the numeric ID used by both the mock embedder and the SQL oracle.
    let width = if interleaved && id % 2 == 1 { 8 } else { 0 };
    format!("semantic-{id:0width$}.{ext}")
}

fn fixture_files(root: &Path, count: usize, ext: &str, bytes: usize) -> Vec<NewFile> {
    let folders: Vec<_> = if ext == "txt" && sibling_folders() {
        ('a'..='z')
            .map(|suffix| root.join(format!("album-{suffix}")))
            .collect()
    } else {
        vec![root.to_owned()]
    };
    for folder in &folders {
        std::fs::create_dir_all(folder).unwrap();
    }
    let payload = vec![b'x'; bytes];
    let kind = if ext.eq_ignore_ascii_case("jpg") {
        Kind::Image
    } else {
        Kind::Document
    };
    let mut out = Vec::with_capacity(count);
    let interleaved = ext == "txt" && interleaved_names();
    let path = |id: usize| folders[id % folders.len()].join(fixture_name(id, ext, interleaved));
    // The probes need distinct paths, not distinct payloads. Finish all
    // links and sync each inode before recording metadata. Deferred writes
    // can otherwise change ctime during Version::validate. Keep link counts
    // small and fall back to individual files on unsupported volumes.
    const GROUP: usize = 512;
    for first in (0..count).step_by(GROUP) {
        let end = (first + GROUP).min(count);
        let source = path(first);
        std::fs::write(&source, &payload).unwrap();
        for id in first + 1..end {
            let dest = path(id);
            if std::fs::hard_link(&source, &dest).is_err() {
                std::fs::write(&dest, &payload).unwrap();
                std::fs::File::open(&dest).unwrap().sync_all().unwrap();
            }
        }
        std::fs::File::open(&source).unwrap().sync_all().unwrap();
        for id in first..end {
            let path = path(id);
            out.push(NewFile::from_path(&path, kind, &path.metadata().unwrap()).unwrap());
        }
    }
    out
}

struct BenchEmbedder {
    mixed: bool,
    repeat: usize,
}

impl Embedder for BenchEmbedder {
    fn embed(
        &self,
        items: &[(lumen_core::semantic::Model, String)],
    ) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        const DIMENSIONS: usize = 1024;
        Ok(items
            .iter()
            .map(|(_, text)| {
                let mut vector = vec![1.0; DIMENSIONS];
                if self.mixed {
                    // Descriptions start with "semantic <id>". Leave the query
                    // positive. Each flipped sign lowers the dot by 2 / 1024.
                    if let Some(id) = text
                        .split_whitespace()
                        .nth(1)
                        .and_then(|v| v.parse::<usize>().ok())
                    {
                        let id = id / self.repeat;
                        vector[..id % 256].fill(-1.0);
                        vector.rotate_right((id / 256) % DIMENSIONS);
                    }
                }
                Some(vector)
            })
            .collect())
    }
}

#[test]
#[ignore]
fn semantic_latency() {
    const CHILD: &str = "LUMEN_SEMANTIC_SAMPLE";
    let repeat = std::env::var("LUMEN_SEMANTIC_REPEAT")
        .map(|s| s.parse::<usize>().expect("invalid LUMEN_SEMANTIC_REPEAT"))
        .unwrap_or(1);
    assert!(repeat > 0);
    let mixed = repeat > 1 || std::env::var("LUMEN_SEMANTIC_MIXED").as_deref() == Ok("1");
    let embedder = Arc::new(BenchEmbedder { mixed, repeat });
    let count = std::env::var("LUMEN_SEMANTIC_FILES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(40_000);
    assert!(count > 0);
    let holes = if std::env::var("LUMEN_SEMANTIC_HOLES").as_deref() == Ok("1") {
        (count - 1) / 71
    } else {
        0
    };
    if std::env::var_os(CHILD).is_some() {
        let path = Path::new("index.db");
        assert!(path.is_file());
        let index = Index::open(path).unwrap();
        index.set_content_search(false);
        set_embedder(Some(embedder));
        return measure_semantic(&index, count, mixed, holes, repeat);
    }
    let dir = tempfile::tempdir().unwrap();
    let files = fixture_files(&dir.path().join("files"), count, "txt", 32);
    let index = Index::open(dir.path().join("index.db")).unwrap();
    index.set_content_search(false);
    index.insert_files(&files).unwrap();
    set_embedder(Some(embedder));
    let indexed = index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert!(!indexed.cancelled && indexed.failed == 0);
    assert_eq!(indexed.embedded, count as u64);
    if holes > 0 {
        // Keep the last file searchable for the selective filter below.
        let changed = index
            .conn()
            .execute(
                "UPDATE name_vectors SET vec = x'' WHERE id % 71 = 0 AND id < ?1",
                [count],
            )
            .unwrap();
        assert_eq!(changed, holes);
    }

    // Build and close the fixture before starting the measurement process.
    // Its RSS high-water mark must exclude file creation and embedding.
    drop(index);
    drop(files);
    set_embedder(None);
    let sample = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--ignored",
            "--exact",
            "semantic_latency",
            "--nocapture",
            "--test-threads=1",
        ])
        .current_dir(dir.path())
        .env(CHILD, "1")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&sample.stdout);
    assert!(
        sample.status.success(),
        "{stdout}{}",
        String::from_utf8_lossy(&sample.stderr)
    );
    let (_, line) = stdout
        .lines()
        .find_map(|l| l.split_once("semantic files="))
        .unwrap();
    println!("semantic files={line}");
}

fn measure_semantic(index: &Index, count: usize, mixed: bool, holes: usize, repeat: usize) {
    // Both queries produce the same mock vector. The second exercises
    // semantic matches without a literal filename hit.
    let query = if std::env::var("LUMEN_SEMANTIC_NO_TITLE").as_deref() == Ok("1") {
        "winter landscape"
    } else {
        "semantic files"
    };
    let request = SemanticRequest {
        query: query.into(),
        limit: 40,
        ..Default::default()
    };
    let started = Instant::now();
    let result = semantic_search(index, &request).unwrap();
    let first = started.elapsed();
    assert_eq!(result.indexed, (count - holes) as i64);
    assert_eq!(result.hits.len(), 40.min(count - holes));
    let expected: Vec<_> = result.hits.iter().map(|hit| hit.file.id).collect();
    let check = |other: &lumen_core::semantic::SemanticResponse| {
        assert_eq!(other.indexed, result.indexed);
        assert_eq!(other.hits.len(), result.hits.len());
        for (a, b) in other.hits.iter().zip(&result.hits) {
            assert_eq!(a.file.id, b.file.id);
            assert_eq!(a.score.to_bits(), b.score.to_bits());
            assert_eq!(a.evidence.semantic.to_bits(), b.evidence.semantic.to_bits());
            assert_eq!(a.evidence.keyword.to_bits(), b.evidence.keyword.to_bits());
        }
    };
    let mut samples = Vec::with_capacity(21);
    for _ in 0..21 {
        let started = Instant::now();
        let warm = semantic_search(index, &request).unwrap();
        samples.push(started.elapsed());
        check(&warm);
    }
    let mut reload = String::new();
    if std::env::var("LUMEN_SEMANTIC_RELOAD").as_deref() == Ok("1") {
        let mut times = Vec::with_capacity(5);
        for _ in 0..5 {
            // Switching back to name-only search drops the reader and
            // cached vectors. The database and OS page cache stay warm.
            index.set_content_search(true);
            index.set_content_search(false);
            let started = Instant::now();
            let rebuilt = semantic_search(index, &request).unwrap();
            times.push(started.elapsed());
            check(&rebuilt);
        }
        times.sort_unstable();
        reload = format!(" reload_p50_ms={:.2}", times[2].as_secs_f64() * 1000.0);
    }
    let peak = common::peak_kib();
    let siblings = sibling_folders();
    if siblings {
        let distinct: usize = index
            .conn()
            .query_row("SELECT count(DISTINCT parent) FROM files", [], |r| r.get(0))
            .unwrap();
        assert_eq!(distinct, count.min(26));
    }
    // File names are semantic-<id>.txt. Fewer negative coordinates win,
    // then newer timestamps and smaller database IDs break ties.
    let ordered = {
        let conn = index.conn();
        let order = if mixed {
            format!("CAST(substr(name, 10) AS INTEGER) / {repeat} % 256, files.mtime DESC, id")
        } else {
            "files.mtime DESC, id".to_owned()
        };
        let mut ids = conn
            .prepare(&format!(
                "SELECT id FROM files JOIN name_vectors USING(id)
                 WHERE length(vec) > 0 ORDER BY {order} LIMIT 40"
            ))
            .unwrap();
        let ordered: Vec<i64> = ids
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        ordered
    };
    assert_eq!(expected, ordered);
    // Exercise filtering before the top-k cut in both cache and streaming runs.
    let interleaved = interleaved_names();
    let name = fixture_name(count - 1, "txt", interleaved);
    let filtered = SemanticRequest {
        query: format!("{query} name:{name}"),
        limit: 1,
        ..Default::default()
    };
    let hits = semantic_search(index, &filtered).unwrap().hits;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].file.name, name);
    samples.sort_unstable();
    let p50 = samples[samples.len() / 2];
    let p95 = samples[(samples.len() * 95).div_ceil(100) - 1];
    println!(
        "semantic files={count} first_ms={:.2} p50_ms={:.2} p95_ms={:.2} peak_kib={peak} mixed={mixed} query={query:?} interleaved={interleaved} siblings={siblings} holes={holes} repeat={repeat}{reload}",
        first.as_secs_f64() * 1000.0,
        p50.as_secs_f64() * 1000.0,
        p95.as_secs_f64() * 1000.0
    );
    set_embedder(None);
}

#[cfg(unix)]
static OCR_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(unix)]
#[test]
fn ocr_rechecks_skipped_writes_and_changes_during_progress() {
    let _guard = OCR_TEST.lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let files = fixture_files(&dir.path().join("images"), 3, "jpg", 24 * 1024);
    let index = Index::open(dir.path().join("index.db")).unwrap();
    set_ocr_helper(Some("/bin/echo".into()));
    let run = || index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    index.insert_files(&files[..1]).unwrap();

    // Skip exactly one publication without another connection intervening.
    // The first extraction is reported as read, but must stay eligible.
    index
        .conn()
        .execute_batch(
            "CREATE TABLE skipped(id INTEGER PRIMARY KEY);
             CREATE TRIGGER skip_once BEFORE INSERT ON content
             WHEN NOT EXISTS (SELECT 1 FROM skipped) BEGIN
                 INSERT INTO skipped VALUES (new.id);
                 SELECT RAISE(IGNORE);
             END;",
        )
        .unwrap();
    assert_eq!(run().read, 1);
    let stored = || {
        index
            .conn()
            .query_row("SELECT count(*) FROM content", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    assert_eq!(stored(), 0);

    // Insert through another connection between selection and publication.
    let mut inserted = false;
    let retry = index_content(&index, Arc::new(AtomicBool::new(false)), |p| {
        if !inserted {
            assert_eq!((p.total, p.finished), (1, false));
            index.insert_files(&files[1..2]).unwrap();
            inserted = true;
        }
    })
    .unwrap();
    assert_eq!((retry.read, stored()), (1, 1));
    assert_eq!((run().read, stored()), (1, 2));

    // A write from the empty progress callback must also be visible next time.
    let mut calls = 0;
    let empty = index_content(&index, Arc::new(AtomicBool::new(false)), |p| {
        assert_eq!((p.total, p.images_total, p.finished), (0, 0, true));
        calls += 1;
        index.insert_files(&files[2..]).unwrap();
    })
    .unwrap();
    assert_eq!((empty.read, calls), (0, 1));
    assert_eq!((run().read, stored()), (1, 3));
    assert_eq!(run().read, 0);
    index
        .conn()
        .execute("UPDATE content SET size = -1", [])
        .unwrap();
    assert_eq!((run().read, stored()), (3, 3));
    set_ocr_helper(None);
}

#[cfg(unix)]
#[test]
#[ignore]
fn ocr_queue_throughput() {
    use std::os::unix::fs::PermissionsExt;

    let _guard = OCR_TEST.lock().unwrap();

    let count = std::env::var("LUMEN_OCR_FILES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(128);
    assert!(count > 0);
    let dir = tempfile::tempdir().unwrap();
    let helper = dir.path().join("ocr-helper");
    // The same fixture also supports the original single-file invocation.
    // File names are ASCII, so the shell length equals the UTF-8 byte count.
    std::fs::write(
        &helper,
        r#"#!/bin/sh
if [ "$1" != "ocr-queue" ]; then
    printf 'ocr throughput %s\n' "${1##*/}"
    exit
fi
while IFS="	" read -r id file; do
    text="ocr throughput ${file##*/}"
    printf '%s\t%s\n%s' "$id" "${#text}" "$text"
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let single = std::env::var("LUMEN_OCR_SINGLE").is_ok_and(|v| v == "1");
    if single {
        set_ocr_helper(Some(helper));
    } else {
        lumen_core::content::set_ocr_queue_helper(Some(helper));
    }

    let files = fixture_files(&dir.path().join("images"), count, "jpg", 24 * 1024);
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cached = std::env::var("LUMEN_OCR_CACHED")
        .ok()
        .map(|v| v.parse::<usize>().unwrap())
        .unwrap_or(0);
    let archives = std::env::var("LUMEN_OCR_ARCHIVES")
        .ok()
        .map(|v| v.parse::<usize>().unwrap())
        .unwrap_or(0);
    let archive_sizes =
        std::env::var("LUMEN_OCR_ARCHIVE_SIZES").unwrap_or_else(|_| "regular".into());
    let (archive_min, archive_spread) = match archive_sizes.as_str() {
        "regular" => (24576, 10000000),
        "small" => (512, 19 * 1024),
        "mixed" => (512, 39 * 1024),
        _ => panic!("LUMEN_OCR_ARCHIVE_SIZES = regular | small | mixed"),
    };
    let thumbnails = std::env::var("LUMEN_OCR_THUMBNAILS")
        .ok()
        .map(|v| v.parse::<usize>().unwrap())
        .unwrap_or(0);
    if cached > 0 || archives > 0 || thumbnails > 0 {
        // Finish migrations and seed varied file sizes outside the timed
        // pass. Only the full-size JPEGs have cached empty reads.
        index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        let conn = index.conn();
        for (rows, ext, kind, min_bytes, spread) in [
            (cached, "jpg", Kind::Image, 24576, 10000000),
            (archives, "zip", Kind::Archive, archive_min, archive_spread),
            (thumbnails, "png", Kind::Image, 512, 19 * 1024),
        ] {
            if rows == 0 {
                continue;
            }
            let inserted = conn
                .execute(
                    "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?1)
                     INSERT INTO files(path, name, parent, ext, kind, size, mtime, ctime,
                                       first_gen, seen_gen, changed_gen, stamp)
                     SELECT ?2 || '/cached-' || i || '.' || ?3, 'cached-' || i || '.' || ?3, ?2, ?3,
                            ?4, ?5 + (i * 104729) % ?6, i, i, 1, 1, 1, zeroblob(56) FROM ids",
                    rusqlite::params![rows, files[0].parent, ext, kind as i64, min_bytes, spread],
                )
                .unwrap();
            assert_eq!(inserted, rows);
        }
        let seeded = conn
            .execute(
                "INSERT INTO content(id, mtime, size, ocr)
                 SELECT id, mtime, size, 1 FROM files WHERE ext = 'jpg'",
                [],
            )
            .unwrap();
        assert_eq!(seeded, cached);
    }
    index.insert_files(&files).unwrap();
    let mut progress = None;
    let started = Instant::now();
    let report = index_content(&index, Arc::new(AtomicBool::new(false)), |p| {
        progress = Some((p.images_done, p.images_total, p.finished));
    })
    .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(progress, Some((count as u64, count as u64, true)));
    assert!(!report.cancelled && !report.left && report.ocr_failed == 0);
    assert_eq!(
        (report.read, report.with_text, report.failed),
        (count as u64, count as u64, 0)
    );
    // The report counts extractions, including jobs that might fail validation
    // at commit time. Check both full batches and the final partial batch.
    let stored: i64 = index
        .conn()
        .query_row(
            "SELECT count(*) FROM content c JOIN files f ON f.id = c.id
             WHERE c.ocr = 1 AND c.body = 'ocr throughput ' || f.name",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, count as i64);
    let recheck_empty = || {
        let mut calls = 0;
        let started = Instant::now();
        let retry = index_content(&index, Arc::new(AtomicBool::new(false)), |p| {
            calls += 1;
            assert_eq!((p.total, p.images_total, p.finished), (0, 0, true));
        })
        .unwrap();
        let elapsed = started.elapsed();
        assert_eq!((retry.read, calls), (0, 1));
        assert!(!retry.cancelled && !retry.left && retry.failed == 0);
        elapsed
    };
    let recheck = recheck_empty();
    // Change only scan metadata on the main connection. The queue must
    // be checked again even though no file needs another extraction.
    let refresh_empty = || {
        assert_eq!(
            index
                .conn()
                .execute(
                    "UPDATE files SET seen_gen = seen_gen + 1 WHERE id = (SELECT max(id) FROM files)",
                    [],
                )
                .unwrap(),
            1
        );
        recheck_empty()
    };
    let refresh = refresh_empty();
    // Measure another invalidation with the bulk of the index in the
    // database file. The checkpoint and both writes are outside the timer.
    let busy: i64 = index
        .conn()
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .unwrap();
    assert_eq!(busy, 0);
    let post_checkpoint = refresh_empty();
    println!(
        "ocr files={count} elapsed_ms={:.2} jobs_per_s={:.1} report_elapsed_ms={} single={single} cached={cached} recheck_ms={:.3} archives={archives} refresh_ms={:.3} post_checkpoint_ms={:.3} thumbnails={thumbnails} archive_sizes={archive_sizes}",
        elapsed.as_secs_f64() * 1000.0,
        count as f64 / elapsed.as_secs_f64(),
        report.elapsed_ms,
        recheck.as_secs_f64() * 1000.0,
        refresh.as_secs_f64() * 1000.0,
        post_checkpoint.as_secs_f64() * 1000.0
    );
    set_ocr_helper(None);
}

#[cfg(not(unix))]
#[test]
#[ignore]
fn ocr_queue_throughput() {
    eprintln!("OCR benchmark requires Unix / OCR 基准需要 Unix / OCR 基準需要 Unix");
}
