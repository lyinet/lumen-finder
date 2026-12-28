//! Run smart_collection_latency with --ignored --nocapture --test-threads=1.
//! LUMEN_COLLECTION_CASE accepts mixed (default), dense, sparse or pending.
use lumen_core::{index::NewFile, Index, Kind};
use std::time::Instant;

fn seed(index: &Index, count: usize, case: &str) {
    let rows: Vec<_> = (0..count)
        .map(|i| {
            let (prefix, kind) = match (case, i % 100) {
                ("dense", n) if n % 2 == 0 => ("invoice", Kind::Pdf),
                ("dense", _) => ("Screenshot", Kind::Image),
                ("sparse", 4..) => ("track", Kind::Audio),
                (_, 0) => ("invoice-发票", Kind::Pdf),
                (_, 1) => ("Screenshot", Kind::Image),
                (_, 2) => ("合約", Kind::Document),
                (_, 3) => ("CV", Kind::Pdf),
                (_, 4) => ("passport", Kind::Image),
                (_, n) if n % 3 == 0 => ("meeting", Kind::Document),
                (_, n) if n % 3 == 1 => ("report", Kind::Pdf),
                _ => ("photo", Kind::Image),
            };
            let ext = match kind {
                Kind::Pdf => "pdf",
                Kind::Image => "png",
                Kind::Audio => "mp3",
                _ => "txt",
            };
            let name = format!("{prefix}-{i:05}.{ext}");
            NewFile {
                path: format!("/synthetic/{name}"),
                parent: "/synthetic".into(),
                name,
                name_py: String::new(),
                kind,
                ext: ext.into(),
                size: i as i64 + 1,
                mtime: i as i64 - count as i64,
                ctime: 1,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&rows).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body) SELECT id,mtime,size,'invoice number' FROM files WHERE id%25=1;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;"
    ).unwrap();
    if case == "pending" {
        index
            .conn()
            .execute("UPDATE files SET name='合同.txt' WHERE id=7", [])
            .unwrap();
    }
}

type Stats = Vec<(&'static str, i64, i64, i64)>;

fn pages(index: &Index) -> Stats {
    ["invoices", "contracts", "ids", "screenshots", "resumes"]
        .into_iter()
        .map(|id| {
            let files = index.collection(id, usize::MAX, 0).unwrap();
            (
                id,
                files.len() as i64,
                files.iter().map(|f| f.size).sum(),
                files.first().map_or(0, |f| f.mtime),
            )
        })
        .collect()
}

fn stats(index: &Index) -> Stats {
    index
        .collections()
        .unwrap()
        .into_iter()
        .map(|s| (s.id, s.files, s.bytes, s.latest))
        .collect()
}

#[test]
fn indexed_candidates_keep_like_semantics_and_count_each_file_once() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("smart.db")).unwrap();
    use Kind::*;
    let cases = [
        ("INVOICE-发票-領収書", Pdf),
        ("invoice", Audio),
        ("inv-ice", Document), // A name candidate that only matches via its body.
        ("协议-合約", Document),
        ("draft-Nda", Pdf),
        ("notNDA", Pdf),
        ("idXcard", Image), // '_' in a LIKE pattern matches one character.
        ("id檔card", Pdf),
        ("postcard", Image),
        ("護照-驾驶证", Image),
        ("截图", Image),
        ("old-Screenshot", Image),
        ("old-截图", Image),
        ("screen SHOT", Image),
        ("スクリーンショット", Image),
        ("cv", Pdf),
        ("notCV", Document),
        ("RÉSUMÉ", Pdf), // SQLite LIKE folds ASCII only.
        ("résumé-簡歷", Document),
        ("work-CV", Pdf),
        // Both end trigrams match, but the full LIKE patterns do not.
        ("inv-ice", Pdf),
        ("act-con", Document),
        ("rés-umé", Pdf),
        ("Scr日hot", Image),
        ("スクリーンショット別紙", Document),
    ];
    // All five rules have common kinds. Folder and pinyin hits must not leak in.
    let rows: Vec<_> = (0..2048)
        .map(|i| {
            let (name, kind) = cases
                .get(i)
                .copied()
                .unwrap_or(("other", if i % 2 == 0 { Pdf } else { Image }));
            let name = format!("{name}-{i}");
            NewFile {
                path: format!("/合同/{name}"),
                parent: "/合同".into(),
                name,
                name_py: "invoice".into(),
                kind,
                ext: String::new(),
                size: i as i64 + 1,
                mtime: i as i64 - 2048,
                ctime: 1,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&rows).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body) SELECT id,mtime,size,'invoice number' FROM files WHERE size<=3;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;"
    ).unwrap();
    let check = |contracts| {
        for enabled in [true, false, true] {
            index.set_content_search(enabled);
            let expected = pages(&index);
            assert_eq!(
                expected.iter().map(|s| s.1).collect::<Vec<_>>(),
                [if enabled { 2 } else { 1 }, contracts, 3, 3, 3]
            );
            assert_eq!(stats(&index), expected);
            assert_eq!(stats(&index), expected, "cached summaries");
        }
    };
    check(2);
    // A legacy writer leaves a matching name out of files_cjk until backfill.
    index
        .conn()
        .execute("UPDATE files SET name='合同' WHERE size=2048", [])
        .unwrap();
    check(3);
    index.insert_files(&[]).unwrap();
    check(3);
    // A pre-backfill database can have an empty queue and no short tokens.
    index
        .conn()
        .execute_batch("DELETE FROM meta WHERE key='cjk_v1'; DELETE FROM files_cjk;")
        .unwrap();
    check(3);
}

#[test]
#[ignore = "short smart collection benchmark on a synthetic index"]
fn smart_collection_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("smart.db")).unwrap();
    let case = std::env::var("LUMEN_COLLECTION_CASE").unwrap_or_else(|_| "mixed".into());
    assert!(matches!(
        case.as_str(),
        "mixed" | "dense" | "sparse" | "pending"
    ));
    seed(&index, 10_000, &case);
    for enabled in [true, false] {
        index.set_content_search(enabled);
        let expected = pages(&index);
        assert_eq!(stats(&index), expected);
        let mut refresh = [0; 9];
        let mut cached = [0; 9];
        for i in 0..refresh.len() {
            // Invalidate without changing a version stamp or its indexed body.
            index
                .conn()
                .execute("UPDATE files SET mtime=mtime WHERE id=1", [])
                .unwrap();
            for t in [&mut refresh[i], &mut cached[i]] {
                let start = Instant::now();
                let actual = stats(&index);
                *t = start.elapsed().as_nanos();
                assert_eq!(actual, expected);
            }
        }
        refresh.sort_unstable();
        cached.sort_unstable();
        eprintln!(
            "case={case} rows=10000 content={enabled} refresh_ns={} cached_ns={}",
            refresh[4], cached[4]
        );
    }
}
