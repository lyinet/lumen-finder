//! Post-scan warm-up in a fresh process, excluding fixture construction.
//! cargo test --locked --release -j 1 -p lumen-core --test summary_memory -- --ignored --nocapture --test-threads=1

mod common;
use common::peak_kib;
use lumen_core::{index::NewFile, Index, Kind};
use std::path::Path;
use std::time::Instant;

const DB: &str = "summaries.db";
const PER_FOLDER: i64 = 20;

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

fn seed(path: &Path, n: i64) {
    let index = Index::open(path).unwrap();
    let files: Vec<_> = (0..n)
        .map(|i| {
            let (prefix, ext, kind) = if i % 2 == 0 {
                ("invoice", "pdf", Kind::Pdf)
            } else {
                ("Screenshot", "png", Kind::Image)
            };
            let parent = format!(
                "/synthetic/Projects/资料/檔案/Archive-{:05}",
                i / PER_FOLDER
            );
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
}

fn measure(n: i64) {
    assert!(Path::new(DB).is_file());
    let index = Index::open(DB).unwrap();
    let start = Instant::now();
    let overview = index.overview().unwrap();
    let overview_us = start.elapsed().as_micros();
    let collections = index.collections().unwrap();
    let collections_us = start.elapsed().as_micros() - overview_us;
    let latest = index.timeline(1).unwrap();
    let elapsed_us = start.elapsed().as_micros();
    let peak = peak_kib();

    let bytes = n * (n + 1) / 2;
    assert_eq!(overview.kinds.len(), 2);
    assert_eq!(overview.kinds.iter().map(|k| k.bytes).sum::<i64>(), bytes);
    for kind in &overview.kinds {
        assert_eq!((kind.files, kind.folders), (n / 2, n / PER_FOLDER));
    }
    assert_eq!(overview.top_folders.len(), 8);
    assert!(overview.top_folders.iter().all(|f| f.files == PER_FOLDER));
    for id in ["invoices", "screenshots"] {
        let stat = collections.iter().find(|s| s.id == id).unwrap();
        assert_eq!(stat.files, n / 2);
        let kind = if id == "invoices" {
            Kind::Pdf
        } else {
            Kind::Image
        };
        assert_eq!(
            stat.bytes,
            overview
                .kinds
                .iter()
                .find(|k| k.kind == kind)
                .unwrap()
                .bytes
        );
    }
    let months = index.timeline(usize::MAX).unwrap();
    assert_eq!(months.len(), 12);
    assert_eq!(months.iter().map(|m| m.files).sum::<i64>(), n);
    assert_eq!(months.iter().map(|m| m.bytes).sum::<i64>(), bytes);
    assert_eq!(latest.len(), 1);
    assert_eq!(latest[0].month, months[0].month);
    println!(
        "rows={n} overview_us={overview_us} collections_us={collections_us} warmup_us={elapsed_us} peak_kib={peak}"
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
