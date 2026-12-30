//! Post-scan warm-up in a fresh process, excluding fixture construction.
//! cargo test --locked --release -j 1 -p lumen-core --test summary_memory -- --ignored --nocapture --test-threads=1
//! Set LUMEN_SUMMARY_BODY=1 for text matches on every file, including name overlaps.
//! Use LUMEN_SUMMARY_BODY=mixed to vary the final words of matching phrases.
//! Set LUMEN_SUMMARY_INTERLEAVED=20 or 40 to scatter that many files per folder.
//! The overview peak and after_* samples share the pre-warm-up baseline. The collections_*
//! deltas start after the overview, so they also include reloading freed pages.

mod common;
use common::peak_kib;
use lumen_core::{index::NewFile, Index, Kind};
use std::path::Path;
use std::time::Instant;

const DB: &str = "summaries.db";

fn folder_layout() -> (i64, bool) {
    match std::env::var("LUMEN_SUMMARY_INTERLEAVED").as_deref() {
        Ok("20") => (20, true),
        Ok("40") => (40, true),
        _ => (20, false),
    }
}

#[test]
fn overview_matches_sql_for_repeated_kinds_and_folder_ties() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join(DB)).unwrap();
    // Interleave parents in insertion order. Later paths displace earlier
    // ones, including a tie at the eighth slot and the final folder.
    index.conn().execute_batch(
        "WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ids WHERE i < 119)
         INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         SELECT '/'||i,i||'.txt',printf('/檔案/%02d',i%12),'txt',i%5,i%7,1,1,1,1,1
         FROM ids WHERE i/12 < 6 + (i%12)%4"
    ).unwrap();
    let summary = index.overview().unwrap();
    let conn = index.conn();
    let mut stmt = conn
        .prepare(
            "SELECT kind, count(*), sum(size), count(DISTINCT parent)
         FROM files GROUP BY kind ORDER BY sum(size) DESC, kind",
        )
        .unwrap();
    let expected: Vec<(i64, i64, i64, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let actual: Vec<_> = summary
        .kinds
        .iter()
        .map(|k| (k.kind.as_i64(), k.files, k.bytes, k.folders))
        .collect();
    assert_eq!(actual, expected);
    let mut stmt = conn
        .prepare(
            "SELECT parent, count(*), sum(size) FROM files GROUP BY parent
         ORDER BY count(*) DESC, parent LIMIT 8",
        )
        .unwrap();
    let expected: Vec<(String, i64, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let actual: Vec<_> = summary
        .top_folders
        .into_iter()
        .map(|f| (f.path, f.files, f.bytes))
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn collection_counts_match_pages_for_common_and_sparse_kinds() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join(DB)).unwrap();
    index.conn().execute_batch(&format!(
        "INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         VALUES (1,'/invoice.pdf','invoice.pdf','/','pdf',{pdf},10,20,1,1,1,1),
                (2,'/other.pdf','other.pdf','/','pdf',{pdf},30,40,1,1,1,1),
                (3,'/Screenshot.png','Screenshot.png','/','png',{image},50,60,1,1,1,1);
         INSERT INTO content(id,mtime,size,body) VALUES (2,40,30,'invoice number');
         INSERT INTO content_fts(rowid,toks) VALUES (2,'invoice number');",
        pdf = Kind::Pdf.as_i64(), image = Kind::Image.as_i64()
    )).unwrap();
    let check = || {
        for content in [true, false, true] {
            index.set_content_search(content);
            for stat in index.collections().unwrap() {
                let page = index.collection(stat.id, 100, 0).unwrap();
                assert_eq!(stat.files, page.len() as i64);
                assert_eq!(stat.bytes, page.iter().map(|f| f.size).sum::<i64>());
                assert_eq!(stat.latest, page.iter().map(|f| f.mtime).max().unwrap_or(0));
                if stat.id == "invoices" {
                    assert_eq!(stat.files, if content { 2 } else { 1 });
                }
            }
        }
    };
    check();
    // Make each rule's eligible kinds sparse, without changing any matches.
    index.conn().execute_batch(&format!(
        "WITH RECURSIVE ids(i) AS (VALUES(4) UNION ALL SELECT i+1 FROM ids WHERE i<40)
         INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         SELECT i,'/'||i,i||'.mp3','/','mp3',{},99,100,1,1,1,1 FROM ids",
        Kind::Audio.as_i64()
    )).unwrap();
    check();
}

#[test]
fn timeline_matches_local_sql_including_tied_kinds() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join(DB)).unwrap();
    assert!(index.timeline(10).unwrap().is_empty());
    // Interleave months, with dates around UTC midnight on the first of
    // each month. Every pair of kinds ties, regardless of the local zone.
    index.conn().execute_batch(&format!(
        "WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ids WHERE i < 499),
         kinds(k) AS (VALUES(0) UNION ALL SELECT k+1 FROM kinds WHERE k+1 < {})
         INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         SELECT '/'||i||'-'||k,'file','/','',k,i*1000000+k,
                unixepoch('2020-01-01',printf('+%d months',i%25)) + (i/25-10)*3600,
                1,1,1,1 FROM ids CROSS JOIN kinds WHERE i/25 >= k/2 ORDER BY i,k DESC",
        Kind::ALL.len()
    )).unwrap();
    let months = index.timeline(usize::MAX).unwrap();
    assert!(months.len() >= 25);
    let first = index.timeline(1).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].month, months[0].month);
    let actual: Vec<_> = months
        .iter()
        .flat_map(|m| {
            m.kinds
                .iter()
                .map(move |k| (m.month.clone(), m.files, m.bytes, k.kind.as_i64(), k.files))
        })
        .collect();
    let conn = index.conn();
    let mut stmt = conn
        .prepare(
            "WITH grouped AS (
                SELECT strftime('%Y-%m',mtime,'unixepoch','localtime') AS m,
                       kind, count(*) AS n, sum(size) AS bytes
                FROM files GROUP BY m,kind
             )
             SELECT m,sum(n) OVER (PARTITION BY m),sum(bytes) OVER (PARTITION BY m),kind,n
             FROM grouped ORDER BY m DESC,n DESC,kind",
        )
        .unwrap();
    let expected: Vec<(String, i64, i64, i64, i64)> = stmt
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn timeline_rejects_invalid_totals_and_kinds_without_caching_partial_results() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join(DB)).unwrap();
    index.conn().execute_batch(
        "INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         VALUES (1,'/a','a','/','',0,9223372036854775807,1610712000,1,1,1,1),
                (2,'/b','b','/','',0,1,1610712000,1,1,1,1);"
    ).unwrap();
    assert!(index.timeline(1).is_err());
    index
        .conn()
        .execute_batch("UPDATE files SET size=2, kind=-1 WHERE id=1")
        .unwrap();
    assert!(index.timeline(1).is_err());
    index
        .conn()
        .execute_batch("UPDATE files SET kind=1 WHERE id=1")
        .unwrap();
    let months = index.timeline(1).unwrap();
    assert_eq!((months[0].files, months[0].bytes), (2, 3));
}

fn dense_text() -> bool {
    matches!(
        std::env::var("LUMEN_SUMMARY_BODY").as_deref(),
        Ok("1" | "mixed")
    )
}

fn seed(path: &Path, n: i64) {
    let index = Index::open(path).unwrap();
    let (per_folder, interleaved) = folder_layout();
    let files: Vec<_> = (0..n)
        .map(|i| {
            let (prefix, ext, kind) = if i % 2 == 0 {
                ("invoice", "pdf", Kind::Pdf)
            } else {
                ("Screenshot", "png", Kind::Image)
            };
            let folder = if interleaved {
                // Rotate each pass so every folder still has both file kinds.
                let folders = n / per_folder;
                (i % folders + i / folders) % folders
            } else {
                i / per_folder
            };
            let parent = format!("/synthetic/Projects/资料/檔案/Archive-{folder:05}");
            let name = format!("{prefix}-{i:06}.{ext}");
            // Twelve distinct local months, away from calendar boundaries.
            let mtime = 1_610_712_000 + (i % 12) * 30 * 86_400;
            NewFile {
                path: format!("{parent}/{name}"),
                parent,
                name,
                name_py: String::new(),
                ext: ext.into(),
                kind,
                size: i + 1,
                mtime,
                ctime: mtime,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&files).unwrap();
    if dense_text() {
        let mixed = std::env::var("LUMEN_SUMMARY_BODY").as_deref() == Ok("mixed");
        let conn = index.conn();
        conn.execute(
            "INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,CASE
                 WHEN ?1 AND id%3=1 THEN 'invoice numbers this agreements'
                 WHEN ?1 AND id%3=2 THEN 'invoice note this agreement'
                 ELSE 'invoice number this agreement' END FROM files",
            [mixed],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content",
            [],
        )
        .unwrap();
    }
}

fn measure(n: i64) {
    assert!(Path::new(DB).is_file());
    let index = Index::open(DB).unwrap();
    // SAFETY: This sample runs in its own process. Exclude opening the
    // index, but include the first allocation of the summary reader.
    let warmup_start = unsafe {
        rusqlite::ffi::sqlite3_memory_highwater(1);
        rusqlite::ffi::sqlite3_memory_used()
    };
    let start = Instant::now();
    let overview = index.overview().unwrap();
    let overview_us = start.elapsed().as_micros();
    // SAFETY: Save the absolute peak before resetting it for collections.
    let (overview_peak, sqlite_start) = unsafe {
        (
            rusqlite::ffi::sqlite3_memory_highwater(1),
            rusqlite::ffi::sqlite3_memory_used(),
        )
    };
    let overview_sqlite_bytes = overview_peak - warmup_start;
    let after_overview_sqlite_bytes = sqlite_start - warmup_start;
    let collections_start = Instant::now();
    let collections = index.collections().unwrap();
    let collections_us = collections_start.elapsed().as_micros();
    // SAFETY: Read the same process-wide counter without resetting it.
    let collections_sqlite_bytes =
        unsafe { rusqlite::ffi::sqlite3_memory_highwater(0) } - sqlite_start;
    // SAFETY: Same isolated process. Include any retained schema and page caches.
    let after_collections = unsafe { rusqlite::ffi::sqlite3_memory_used() };
    let collections_sqlite_retained = after_collections - sqlite_start;
    let after_collections_sqlite_bytes = after_collections - warmup_start;
    // Sample the process high-water mark on either side of the timeline.
    // Exclude the sampling itself from the warm-up time.
    let before_kib = peak_kib();
    let timeline_start = Instant::now();
    let latest = index.timeline(1).unwrap();
    let timeline_us = timeline_start.elapsed().as_micros();
    let elapsed_us = overview_us + collections_us + timeline_us;
    let peak = peak_kib();
    // SAFETY: No resets since the overview. Compare absolute high-water
    // marks before subtracting the common pre-warm-up baseline.
    let warmup_sqlite_bytes =
        unsafe { rusqlite::ffi::sqlite3_memory_highwater(0) }.max(overview_peak) - warmup_start;
    let warmup_sqlite_retained = unsafe { rusqlite::ffi::sqlite3_memory_used() } - warmup_start;

    let bytes = n * (n + 1) / 2;
    assert_eq!(overview.kinds.len(), 2);
    assert_eq!(overview.kinds.iter().map(|k| k.bytes).sum::<i64>(), bytes);
    let (per_folder, interleaved) = folder_layout();
    for kind in &overview.kinds {
        assert_eq!((kind.files, kind.folders), (n / 2, n / per_folder));
    }
    assert_eq!(overview.top_folders.len(), 8);
    assert!(overview.top_folders.iter().all(|f| f.files == per_folder));
    let body = dense_text();
    let stat = |id| collections.iter().find(|s| s.id == id).unwrap();
    let contracts = stat("contracts");
    assert_eq!(
        (contracts.files, contracts.bytes),
        if body { (n, bytes) } else { (0, 0) }
    );
    for (id, kind) in [("invoices", Kind::Pdf), ("screenshots", Kind::Image)] {
        let expected = if body && id == "invoices" {
            (n, bytes)
        } else {
            let kind = overview.kinds.iter().find(|k| k.kind == kind).unwrap();
            (kind.files, kind.bytes)
        };
        assert_eq!((stat(id).files, stat(id).bytes), expected);
    }
    // Revisit all three cached summaries outside the warm-up measurement.
    let cached_overview = index.overview().unwrap();
    let cached_collections = index.collections().unwrap();
    let months = index.timeline(usize::MAX).unwrap();
    // SAFETY: Still in the isolated sample, using the original baseline.
    let after_hits_sqlite_bytes = unsafe { rusqlite::ffi::sqlite3_memory_used() } - warmup_start;
    assert_eq!(cached_overview.kinds.len(), overview.kinds.len());
    assert_eq!(cached_collections.len(), collections.len());
    assert_eq!(months.len(), 12);
    assert_eq!(months.iter().map(|m| m.files).sum::<i64>(), n);
    assert_eq!(months.iter().map(|m| m.bytes).sum::<i64>(), bytes);
    assert_eq!(latest.len(), 1);
    assert_eq!(latest[0].month, months[0].month);
    println!(
        "rows={n} body={body} per_folder={per_folder} interleaved={interleaved} \
         overview_us={overview_us} collections_us={collections_us} timeline_us={timeline_us} \
         warmup_us={elapsed_us} collections_sqlite_bytes={collections_sqlite_bytes} \
         collections_sqlite_retained={collections_sqlite_retained} before_kib={before_kib} peak_kib={peak} \
         warmup_sqlite_bytes={warmup_sqlite_bytes} warmup_sqlite_retained={warmup_sqlite_retained} \
         overview_sqlite_bytes={overview_sqlite_bytes} \
         after_overview_sqlite_bytes={after_overview_sqlite_bytes} \
         after_collections_sqlite_bytes={after_collections_sqlite_bytes} \
         after_hits_sqlite_bytes={after_hits_sqlite_bytes}"
    );
}

#[test]
#[ignore]
fn summary_warmup() {
    let n = std::env::var("LUMEN_SUMMARY_FILES")
        .unwrap_or_else(|_| "50000".into())
        .parse::<i64>()
        .unwrap();
    assert!(matches!(n, 10_000 | 50_000));
    if std::env::var_os("LUMEN_SUMMARY_SAMPLE").is_some() {
        return measure(n);
    }
    let dir = tempfile::tempdir().unwrap();
    seed(&dir.path().join(DB), n);
    for _ in 0..3 {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .current_dir(dir.path())
            .env("LUMEN_SUMMARY_SAMPLE", "1")
            .args([
                "--ignored",
                "--exact",
                "summary_warmup",
                "--nocapture",
                "--test-threads=1",
            ])
            .status()
            .unwrap();
        assert!(status.success());
    }
}
