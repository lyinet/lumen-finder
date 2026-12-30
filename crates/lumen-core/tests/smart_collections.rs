//! Run smart_collection_latency or collection_page_latency with --ignored --nocapture --test-threads=1.
//! LUMEN_COLLECTION_CASE accepts mixed (default), dense, sparse, audio (no eligible kinds),
//! backfill and backfill_cjk (name indexes not yet ready),
//! cv_none (no CV prefixes), cv_tail (4%), cv_dense (20%), pending
//! (one queued rename), pending_batch and pending_batch_cjk (10% queued),
//! pending_quarter and pending_cjk (25%), or pending_half and pending_half_cjk (50%).
//! The _cjk cases have non-ASCII characters in every file name.
use lumen_core::{index::NewFile, Index, Kind};
use std::time::Instant;

const COLLECTIONS: [&str; 5] = ["invoices", "contracts", "ids", "screenshots", "resumes"];
const PAGE_SIZE: usize = 300;

fn seed(index: &Index, count: usize, case: &str, tied: bool) {
    let rows: Vec<_> = (0..count)
        .map(|i| {
            let (prefix, kind) = match (case, i % 100) {
                ("audio", _) => ("track", Kind::Audio),
                ("dense", n) if n % 2 == 0 => ("invoice", Kind::Pdf),
                ("dense", _) => ("Screenshot", Kind::Image),
                ("cv_none", 3) => ("report", Kind::Pdf),
                ("cv_tail", n) if n % 25 == 3 => ("CV", Kind::Pdf),
                ("cv_dense", n) if n % 5 == 3 => ("CV", Kind::Pdf),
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
            let suffix = if case.ends_with("_cjk") || case == "ends9" {
                "-資料"
            } else {
                ""
            };
            let name = format!("{prefix}-{i:05}{suffix}.{ext}");
            NewFile {
                path: format!("/synthetic/{name}"),
                parent: "/synthetic".into(),
                name,
                name_py: String::new(),
                kind,
                ext: ext.into(),
                size: i as i64 + 1,
                mtime: if tied { 1 } else { i as i64 - count as i64 },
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
    // Mirror the end-biased batches with both name distributions.
    if matches!(case, "ends9" | "inverse") {
        let sql = if case == "ends9" {
            "UPDATE files SET name='ascii-'||id WHERE id<=8 OR id=?"
        } else {
            "UPDATE files SET name='資料-'||id WHERE id<=8 OR id=?"
        };
        index.conn().execute(sql, [count]).unwrap();
    }
    if matches!(case, "backfill" | "backfill_cjk" | "ends9" | "inverse") {
        index
            .conn()
            .execute("DELETE FROM meta WHERE key='cjk_v1'", [])
            .unwrap();
    }
    let queued = match case {
        "pending_quarter" | "pending_cjk" => Some("size%4=3"),
        "pending_half" | "pending_half_cjk" => Some("size%8>=4"),
        _ => None,
    };
    if let Some(predicate) = queued {
        index
            .conn()
            .execute_batch(&format!(
                "UPDATE files SET name=CASE WHEN size=7 THEN '合同.txt' ELSE name END
                 WHERE {predicate};"
            ))
            .unwrap();
    } else if matches!(case, "pending" | "pending_batch" | "pending_batch_cjk") {
        index
            .conn()
            .execute("UPDATE files SET name='合同.txt' WHERE id=7", [])
            .unwrap();
        if case != "pending" {
            index
                .conn()
                .execute("UPDATE files SET parent=parent WHERE size<=?", [count / 10])
                .unwrap();
        }
    }
}

type Stats = Vec<(&'static str, i64, i64, i64)>;

fn pages(index: &Index) -> Stats {
    COLLECTIONS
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

fn detail_pages(index: &Index, limit: usize) -> Vec<Vec<i64>> {
    COLLECTIONS
        .into_iter()
        .map(|id| {
            index
                .collection(id, limit, 0)
                .unwrap()
                .into_iter()
                .take(PAGE_SIZE)
                .map(|file| file.id)
                .collect()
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
fn summaries_follow_kind_changes_at_the_density_and_queue_cutoffs() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("kinds.db")).unwrap();
    seed(&index, 2000, "mixed", false);
    for pending in [0, 500] {
        index
            .conn()
            .execute("UPDATE files SET parent=parent WHERE size<=?", [pending])
            .unwrap();
        let queued: i64 = index
            .conn()
            .query_row("SELECT count(*) FROM cjk_pending", [], |row| row.get(0))
            .unwrap();
        assert_eq!(queued, pending);
        for n in [0, 1, 199, 200, 201, 499, 500, 501, 2000, 0] {
            // The résumé rule combines PDFs and documents. Images remain
            // absent even when other rules stop probing after their first kind.
            index
                .conn()
                .execute(
                    "UPDATE files SET kind=CASE WHEN size>?1 THEN ?2
                        WHEN size%2=0 THEN ?3 ELSE ?4 END",
                    [
                        n,
                        Kind::Audio.as_i64(),
                        Kind::Pdf.as_i64(),
                        Kind::Document.as_i64(),
                    ],
                )
                .unwrap();
            for enabled in [true, false] {
                index.set_content_search(enabled);
                let expected = pages(&index);
                assert_eq!(stats(&index), expected, "{pending} queued, {n} eligible");
                assert_eq!(stats(&index), expected, "cached summaries");
            }
        }
    }
}

#[test]
fn summary_prefixes_follow_the_current_text_index() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("prefixes.db")).unwrap();
    index.conn().execute_batch(&format!(
        "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1024)
         INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         SELECT i,'/'||i,'other.pdf','/','pdf',{},i,i,1,1,1,1 FROM ids",
        Kind::Pdf.as_i64()
    )).unwrap();
    let check = |invoices, contracts| {
        index.set_content_search(true);
        let expected = pages(&index);
        assert_eq!((expected[0].1, expected[1].1), (invoices, contracts));
        assert_eq!(stats(&index), expected);
        assert_eq!(stats(&index), expected, "cached summaries");
        index.set_content_search(false);
        assert_eq!(stats(&index), pages(&index));
        assert!(stats(&index).iter().all(|stat| stat.1 == 0));
    };
    check(0, 0);
    // The unbounded details query always uses the original prefix expression.
    // Exercise missing, single, overlapping and broad prefixes across writes.
    for (i, (body, invoices, contracts)) in [
        ("invoice missing number", 0, 0),
        ("invoice number this agreements", 1, 1),
        ("invoice numbers this agreement", 2, 2),
        ("INVOICE NUMBER2 invoice numbers", 3, 2),
        ("invoice numbered", 4, 2),
        ("invoice numbering", 5, 2),
        ("invoice notice this agreement東京", 6, 3),
        ("invoice nomatch3 this separated agreement", 7, 3),
    ]
    .into_iter()
    .enumerate()
    {
        let id = i as i64 + 1;
        let conn = index.conn();
        conn.execute(
            "INSERT INTO content(id,mtime,size,body) VALUES (?1,?1,?1,?2)",
            (id, body),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO content_fts(rowid,toks) VALUES (?1,?2)",
            (id, body),
        )
        .unwrap();
        drop(conn);
        check(invoices, contracts);
    }
    index
        .conn()
        .execute("DELETE FROM content WHERE id > 2", [])
        .unwrap();
    check(1, 1);
    index.conn().execute("DELETE FROM content", []).unwrap();
    check(0, 0);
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
        // A non-ASCII name still needs both groups of LIKE patterns.
        ("資料-INVOICE", Document),
        ("收据", Spreadsheet),
        ("résumé", Pdf),
        ("id💡card", Image),
    ];
    // All five rules have common kinds. Folder and pinyin hits must not leak in.
    let rows: Vec<_> = (0..4096)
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
                mtime: i as i64 - 4096,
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
                [if enabled { 4 } else { 3 }, contracts, 4, 3, 4]
            );
            assert_eq!(stats(&index), expected);
            assert_eq!(stats(&index), expected, "cached summaries");
            for id in COLLECTIONS {
                let all = index.collection(id, usize::MAX, 0).unwrap();
                for offset in [0, 1] {
                    let page = index.collection(id, 3, offset).unwrap();
                    assert_eq!(
                        page,
                        &all[offset..all.len().min(offset + 3)],
                        "detail pagination for {id} at {offset}"
                    );
                }
            }
        }
    };
    check(2);
    // A rename leaves a short-only match out of files_cjk. Requeue the
    // name, prefix, wrong-kind and text hits too, including their overlaps.
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name='合同' WHERE size=4096;
             UPDATE files SET parent=parent WHERE size<=29;",
        )
        .unwrap();
    check(3);
    // The trigram index must pick up new ASCII hits even if a large queue
    // skips their IDs. The short-only rename above still needs its queued ID.
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name='NDA-new' WHERE size=6;
             UPDATE files SET name='cv-new' WHERE size=16;",
        )
        .unwrap();
    // The last row is already queued. Cross 255/256 queued names, then
    // both sides of 10%, 25% and 50% of this library.
    for end in [254, 255, 408, 409, 1023, 1024, 2047, 2048] {
        index
            .conn()
            .execute("UPDATE files SET parent=parent WHERE size<=?", [end])
            .unwrap();
        let queued: i64 = index
            .conn()
            .query_row("SELECT count(*) FROM cjk_pending", [], |r| r.get(0))
            .unwrap();
        assert_eq!(queued, end + 1);
        check(4);
    }
    index.insert_files(&[]).unwrap();
    check(4);
    // A pre-backfill database can have an empty queue and no short tokens.
    index
        .conn()
        .execute_batch("DELETE FROM meta WHERE key='cjk_v1'; DELETE FROM files_cjk;")
        .unwrap();
    check(4);
    // Change the mix at the tail without changing any matches.
    for end in [4094, 4095] {
        index
            .conn()
            .execute(
                "UPDATE files SET name='其他' WHERE size BETWEEN 4092 AND ?",
                [end],
            )
            .unwrap();
        check(4);
    }
}

#[test]
fn cv_prefix_matches_survive_reopening_an_older_index_and_renames() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    {
        let index = Index::open(&path).unwrap();
        seed(&index, 2048, "dense", false);
        // Simulate an existing library without the prefix index. Odd sizes
        // are PDFs and even sizes are images, which cannot be résumés.
        index
            .conn()
            .execute_batch(
                "DROP INDEX IF EXISTS files_cv;
                 UPDATE files SET name=CASE size
                     WHEN 1 THEN 'CV' WHEN 2 THEN 'CV.png' WHEN 3 THEN 'cv.pdf'
                     WHEN 5 THEN 'Cv資料' WHEN 7 THEN 'cV2' WHEN 9 THEN 'ＣＶ'
                     WHEN 11 THEN 'xCV' WHEN 13 THEN 'C' ELSE 'C V' END
                 WHERE size<=15;",
            )
            .unwrap();
        index.insert_files(&[]).unwrap();
    }
    let index = Index::open(&path).unwrap();
    let check = |sizes: &[i64]| {
        for enabled in [false, true] {
            index.set_content_search(enabled);
            let page = index.collection("resumes", 32, 0).unwrap();
            assert_eq!(page.iter().map(|f| f.size).collect::<Vec<_>>(), sizes);
            assert_eq!(page, index.collection("resumes", usize::MAX, 0).unwrap());
            assert_eq!(stats(&index), pages(&index));
        }
    };
    check(&[7, 5, 3, 1]);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name='report' WHERE size=1;
             UPDATE files SET name='cv-new' WHERE size=11;
             DELETE FROM files WHERE size=5;",
        )
        .unwrap();
    check(&[11, 7, 3]);
    index.insert_files(&[]).unwrap();
    check(&[11, 7, 3]);
}

#[test]
fn cv_prefix_pages_keep_signed_ids_across_the_density_threshold() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("cv.db")).unwrap();
    // Include -1, zero and IDs beyond f64 precision, with large gaps.
    index.conn().execute_batch(&format!(
        "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4096)
         INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         SELECT CASE i WHEN 1 THEN -9007199254740993 WHEN 2 THEN 9007199254740993
                       WHEN 258 THEN 0 ELSE i*7-1800 END,
                '/'||i,'other','/','pdf',CASE WHEN i=4 THEN {} ELSE {} END,i,1,1,1,1,1 FROM seq;
         INSERT INTO content(id,mtime,size,body) SELECT id,mtime,size,'work experience'
             FROM files WHERE size IN (1,900);
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
        Kind::Image.as_i64(),
        Kind::Pdf.as_i64()
    )).unwrap();
    index.insert_files(&[]).unwrap();
    // A queue above 10% makes summaries probe the name hits too.
    index
        .conn()
        .execute_batch("UPDATE files SET parent=parent WHERE size BETWEEN 2001 AND 2500;")
        .unwrap();
    assert_eq!(
        index
            .conn()
            .query_row(
                "SELECT (SELECT count(*) FROM cjk_pending)
                 FROM meta WHERE key='cjk_v1' AND value='1'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        500
    );
    for n in [0, 1, 2, 255, 256, 257, 258, 408, 409, 410, 0] {
        index
            .conn()
            .execute(
                "UPDATE files SET name=CASE WHEN size>?1 THEN 'other'
                 WHEN size=3 THEN 'cv-resume' WHEN size=5 THEN 'Cv-简历' ELSE 'CV' END
                 WHERE size<=410",
                [n],
            )
            .unwrap();
        for enabled in [true, false] {
            index.set_content_search(enabled);
            let all = index.collection("resumes", usize::MAX, 0).unwrap();
            let names = n - usize::from(n >= 4);
            let extra = if enabled { 1 + usize::from(n == 0) } else { 0 };
            assert_eq!(all.len(), names + extra);
            let expected = pages(&index);
            assert_eq!(stats(&index), expected);
            assert_eq!(
                stats(&index),
                expected,
                "cached at {n} prefixes, text {enabled}"
            );
            for offset in [0, 250, 256, 400, all.len()] {
                let page = index.collection("resumes", 32, offset).unwrap();
                assert_eq!(
                    page,
                    &all[offset.min(all.len())..(offset + 32).min(all.len())],
                    "{n} prefixes, text {enabled}, offset {offset}"
                );
            }
        }
    }
}

#[test]
fn queued_short_names_overlap_trigrams_and_text_without_losing_prefixes() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("renames.db")).unwrap();
    seed(&index, 1024, "mixed", true);
    // More than a quarter of the names are pending, but fewer than the
    // number of eligible files for each rule, including screenshots.
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name=CASE size
            WHEN 6 THEN '截图-新' WHEN 7 THEN '協議' WHEN 8 THEN '收据'
            WHEN 9 THEN '護照' WHEN 10 THEN '簡歷'
            WHEN 11 THEN '截图-非图片' WHEN 12 THEN '旧-截图'
            WHEN 14 THEN 'id檔card' WHEN 15 THEN 'invoice-報銷'
            WHEN 16 THEN '合約-agreement' WHEN 26 THEN '发票-收据'
            ELSE '資料' END WHERE size BETWEEN 6 AND 305 AND size%100 NOT BETWEEN 1 AND 5;",
        )
        .unwrap();
    for enabled in [true, false] {
        index.set_content_search(enabled);
        let expected = pages(&index);
        // The eleven original invoice names already match via text. Size 26
        // also has an invoice body, while sizes 8 and 15 do not.
        assert_eq!(
            expected.iter().map(|s| s.1).collect::<Vec<_>>(),
            [if enabled { 43 } else { 14 }, 13, 13, 12, 12]
        );
        assert_eq!(stats(&index), expected);
        for id in COLLECTIONS {
            let all = index.collection(id, usize::MAX, 0).unwrap();
            for (i, chunk) in all.chunks(5).enumerate() {
                assert_eq!(index.collection(id, 5, i * 5).unwrap(), chunk, "{id}");
            }
        }
    }
}

#[test]
fn detail_pages_preserve_order_for_tied_name_and_text_matches() {
    let dir = tempfile::tempdir().unwrap();
    for case in ["mixed", "dense"] {
        let index = Index::open(dir.path().join(format!("{case}.db"))).unwrap();
        seed(&index, 2048, case, true);
        for enabled in [true, false] {
            index.set_content_search(enabled);
            let all = index.collection("invoices", usize::MAX, 0).unwrap();
            // In mixed, all invoice names are also text hits. In dense, half
            // of the 82 text hits are screenshots with no matching name.
            let count = match (case, enabled) {
                ("mixed", true) => 82,
                ("mixed", false) => 21,
                (_, true) => 1065,
                (_, false) => 1024,
            };
            assert_eq!(all.len(), count);
            assert!(all
                .windows(2)
                .all(|w| (w[0].kind.as_i64(), w[0].id) < (w[1].kind.as_i64(), w[1].id)));
            let step = if case == "mixed" { 7 } else { PAGE_SIZE };
            for offset in (0..count).step_by(step) {
                let page = index.collection("invoices", step, offset).unwrap();
                assert_eq!(
                    page,
                    &all[offset..(offset + step).min(count)],
                    "{case} {enabled} {offset}"
                );
            }
            for (limit, offset) in [(0, 0), (1, count), (1, usize::MAX)] {
                assert!(index
                    .collection("invoices", limit, offset)
                    .unwrap()
                    .is_empty());
            }
        }
    }
}

#[test]
fn large_queue_keeps_dense_names_and_body_only_hits_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("dense.db")).unwrap();
    seed(&index, 1024, "dense", true);
    // Dense invoice and screenshot probes must drop their bindings before
    // falling back. The other rules still need the queued short-only hit.
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name=CASE WHEN size=1 THEN '合約' ELSE name END
             WHERE size%4=1;",
        )
        .unwrap();
    for enabled in [true, false] {
        index.set_content_search(enabled);
        let expected = pages(&index);
        assert_eq!(expected[1].1, 1);
        assert_eq!(stats(&index), expected);
        for id in COLLECTIONS {
            let all = index.collection(id, usize::MAX, 0).unwrap();
            for offset in [0, PAGE_SIZE] {
                let page = index.collection(id, PAGE_SIZE, offset).unwrap();
                assert_eq!(
                    page,
                    &all[offset.min(all.len())..(offset + PAGE_SIZE).min(all.len())]
                );
            }
        }
    }
}

fn benchmark_case() -> String {
    let case = std::env::var("LUMEN_COLLECTION_CASE").unwrap_or_else(|_| "mixed".into());
    assert!(matches!(
        case.as_str(),
        "mixed"
            | "audio"
            | "backfill"
            | "backfill_cjk"
            | "ends9"
            | "inverse"
            | "dense"
            | "sparse"
            | "cv_none"
            | "cv_tail"
            | "cv_dense"
            | "pending"
            | "pending_batch"
            | "pending_batch_cjk"
            | "pending_quarter"
            | "pending_cjk"
            | "pending_half"
            | "pending_half_cjk"
    ));
    case
}

#[test]
#[ignore = "short smart collection benchmark on a synthetic index"]
fn smart_collection_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("smart.db")).unwrap();
    let case = benchmark_case();
    seed(&index, 10_000, &case, false);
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

#[test]
#[ignore = "short detail page benchmark on a synthetic index"]
fn collection_page_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("smart-pages.db")).unwrap();
    let case = benchmark_case();
    seed(&index, 10_000, &case, false);
    for enabled in [true, false] {
        index.set_content_search(enabled);
        let expected = detail_pages(&index, usize::MAX);
        assert_eq!(detail_pages(&index, PAGE_SIZE), expected);
        let mut timings = [0; 5];
        for t in &mut timings {
            let start = Instant::now();
            let actual = detail_pages(&index, PAGE_SIZE);
            *t = start.elapsed().as_micros();
            assert_eq!(actual, expected);
        }
        timings.sort_unstable();
        eprintln!(
            "page case={case} rows=10000 content={enabled} p50_us={} max_us={}",
            timings[2], timings[4]
        );
    }
}
