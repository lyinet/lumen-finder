use lumen_core::{index::NewFile, Index, Kind, SearchRequest, SearchResponse, Sort};
use std::path::Path;

fn fixture(dir: &Path, count: usize) -> Index {
    let index = Index::open(dir.join("index.db")).unwrap();
    let files: Vec<_> = (0..count)
        .map(|i| {
            let (ext, kind) = if i % 2 == 0 {
                ("pdf", Kind::Pdf)
            } else {
                ("txt", Kind::Document)
            };
            let name = format!("report-{i:03}.{ext}");
            NewFile {
                path: format!("/synthetic/{name}"),
                parent: "/synthetic".into(),
                name,
                name_py: String::new(),
                kind,
                ext: ext.into(),
                size: (count - i) as i64,
                mtime: i as i64,
                ctime: 1,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&files).unwrap();
    index
}

fn request(query: &str) -> SearchRequest {
    SearchRequest {
        query: query.into(),
        ..Default::default()
    }
}

// Exercise the real lookup before the reference run, so even a late
// invalidation cannot mask a stale result.
fn check(index: &Index, req: &SearchRequest, hit: bool) -> SearchResponse {
    let (result, actual) = index.search_measured(req, true).unwrap();
    assert_eq!(actual, hit, "{req:?}");
    let (reference, bypassed_hit) = index.search_measured(req, false).unwrap();
    assert!(!bypassed_hit);
    assert_eq!(result.hits, reference.hits);
    assert_eq!(result.kind_counts, reference.kind_counts);
    assert_eq!(result.total, reference.total);
    result
}

#[test]
fn pages_reuse_only_covered_ranges_and_equivalent_filters() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 90);
    for query in ["report", ""] {
        let mut req = request(query);
        req.limit = 8;
        let mut first = check(&index, &req, false);
        first.hits[0].name.clear();
        first.kind_counts.clear();
        check(&index, &req, true);
        req.limit = 80;
        assert_eq!(check(&index, &req, false).hits.len(), 80);
        req.limit = 0;
        assert_eq!(check(&index, &req, true).hits.len(), 60);
        req.limit = 8;
        req.offset = 72;
        check(&index, &req, true);
        req.offset = 73;
        check(&index, &req, false);
        // The newest page starts too late, but the first page still covers 72..80.
        req.offset = 72;
        check(&index, &req, true);
        req.offset = 85;
        assert_eq!(check(&index, &req, false).hits.len(), 5);
        req.limit = usize::MAX;
        check(&index, &req, true);
        req.offset = usize::MAX;
        assert!(check(&index, &req, true).hits.is_empty());
        req.offset = 0;
        req.kinds = vec![Kind::Pdf, Kind::Pdf];
        let pdfs = check(&index, &req, false);
        assert_eq!((pdfs.total, pdfs.kind_counts["document"]), (45, 45));
        req.kinds.clear();
        for filter in ["kind:pdf", "类型:pdf", "類型：pdf"] {
            req.query = format!("{query} {filter}");
            check(&index, &req, true);
        }
        for sort in [Sort::Largest, Sort::Oldest, Sort::Recent, Sort::Name] {
            req.sort = sort;
            check(&index, &req, false);
            check(&index, &req, true);
        }
    }
}

#[test]
fn refinements_preserve_bounds_facets_ranking_and_page_order() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 96);
    index
        .conn()
        .execute("UPDATE files SET mtime = mtime * 86400", [])
        .unwrap();
    index.record_open("/synthetic/report-012.pdf").unwrap();
    let mut panel = request("report >=5 <=92 after:1970-01-03 before:1970-04");
    panel.limit = 8;
    let first = check(&index, &panel, false);
    assert_eq!(first.hits[0].name, "report-012.pdf");
    assert_eq!(first.total, 88);
    for query in [
        "report >12 <90 after:1970-01-09 before:1970-01-31 kind:pdf",
        "report absent",
        "report >=16 <=80 之后:1970-01-10 之前:1970-02 类型:pdf",
        "report >=16 <=80 之後:1970-01-10 之前:1970-02 類型:pdf",
        "report >90 <50",
        "report >=5 <=92",
        "report >=1 <=94 after:1970-01-03 before:1970-04",
        "name:report",
        "report ext:txt",
    ] {
        let mut req = request(query);
        req.limit = 7;
        req.offset = 3;
        check(&index, &req, query.contains("類型"));
    }
    panel.limit = 80;
    assert_eq!(check(&index, &panel, false).hits.len(), 80);
    check(&index, &panel, true);
    let writer = Index::open(index.path()).unwrap();
    writer
        .conn()
        .execute("UPDATE files SET size=1 WHERE id=13", [])
        .unwrap();
    assert_eq!(check(&index, &panel, false).total, 87);
}

#[test]
fn refinements_omit_unknown_and_empty_facets_but_count_matching_rows() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 8);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET kind = -1 WHERE size = 8;
             UPDATE files SET kind = 999 WHERE size = 7;",
        )
        .unwrap();
    check(&index, &request("report >=1"), false);
    let page = check(&index, &request("report >=6"), false);
    assert_eq!(page.total, 3);
    assert_eq!(page.kind_counts.len(), 1);
    assert_eq!(page.kind_counts["pdf"], 1);
    let filtered = check(&index, &request("report >=6 kind:document"), false);
    assert_eq!(filtered.total, 0);
    assert_eq!(filtered.kind_counts, page.kind_counts);
}

#[test]
fn broad_panel_queries_fall_back_without_losing_late_candidates() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 1050);
    let mut req = request("report >=1");
    req.limit = 8;
    let first = check(&index, &req, false);
    assert_eq!(first.total, 1050);
    assert_eq!(first.hits[0].name, "report-1049.txt");
    assert_eq!(check(&index, &request("report >=1 <=26"), false).total, 26);
    req.limit = 80;
    req.offset = 1020;
    assert_eq!(check(&index, &req, false).hits.len(), 30);
}

#[test]
fn expanding_a_panel_fetches_off_page_snippets_and_honors_names_only() {
    let dir = tempfile::tempdir().unwrap();
    // Include a partial last page beyond the panel's retained window.
    const ROWS: usize = 2583;
    let index = fixture(dir.path(), ROWS);
    index.set_ocr_enabled(true).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body,ocr) SELECT id,mtime,size,'needle ' || id,id%2 FROM files;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
    ).unwrap();
    let mut req = request("needle");
    req.limit = 8;
    check(&index, &req, false);
    req.limit = 80;
    req.names_only = true;
    assert_eq!(check(&index, &req, false).total, 0);
    req.names_only = false;
    for offset in (0..ROWS).step_by(80) {
        req.offset = offset;
        let page = check(&index, &req, false);
        assert_eq!(page.hits.len(), (ROWS - offset).min(80));
        for (i, hit) in page.hits.iter().enumerate() {
            let id = ROWS - offset - i;
            assert_eq!(hit.snippet, Some(format!("needle {id}")));
            assert_eq!(hit.ocr, id % 2 == 1);
        }
        check(&index, &req, true);
    }
}

#[test]
fn wide_panel_jumps_preserve_boosts_and_invalidate_on_external_writes() {
    // Exercise ties before and after the retry, a mixed wide suffix,
    // and a window where even the open count and timestamp are constant.
    for opened in [0, 81, 640, 641, 2583] {
        check_panel_jumps(opened);
    }
}

fn check_panel_jumps(opened: i64) {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 2583);
    index
        .conn()
        .execute("UPDATE files SET mtime = id % 7", [])
        .unwrap();
    index
        .conn()
        .execute(
            "INSERT INTO opens(id, count, last)
             SELECT id, 3, strftime('%s','now') FROM files WHERE id <= ?1",
            [opened],
        )
        .unwrap();
    let mut req = request("report");
    req.limit = 8;
    assert_eq!(check(&index, &req, false).total, 2583);
    req.limit = 80;
    for offset in [0, 560, 561, 1201, 640, 1280, 2079, 2480, 80] {
        req.offset = offset;
        check(&index, &req, false);
        check(&index, &req, true);
    }
    Index::open(index.path())
        .unwrap()
        .conn()
        .execute("DELETE FROM opens", [])
        .unwrap();
    for offset in [2480, 2481, 2560] {
        req.offset = offset;
        check(&index, &req, false);
    }
}

#[test]
fn filtered_snippets_keep_their_ids_and_retry_a_failed_suffix() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 20);
    index.set_ocr_enabled(true).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body,ocr) SELECT id,mtime,size,'needle ' || id,id%2 FROM files;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;
         UPDATE content SET body=x'80' WHERE id=11;",
    ).unwrap();
    let panel = SearchRequest {
        limit: 8,
        ..request("needle >=1")
    };
    assert_eq!(check(&index, &panel, false).hits[7].id, 13);
    let narrowed = SearchRequest {
        offset: 1,
        limit: 5,
        ..request("needle >=3 kind:pdf")
    };
    // The panel supplies 15 and 13. Only 11, 9 and 7 need a lookup.
    let page = check(&index, &narrowed, false);
    assert_eq!(page.hits[0].snippet.as_deref(), Some("needle 15"));
    assert!(page.hits[1].ocr);
    assert!(page.hits[2].snippet.is_none());
    assert!(!page.hits[2].ocr);
    assert_eq!(page.hits[3].snippet.as_deref(), Some("needle 9"));
    assert_eq!(page.kind_counts["document"], 9);
    check(&index, &narrowed, false);
    check(&index, &panel, true);

    let writer = Index::open(index.path()).unwrap();
    writer
        .conn()
        .execute(
            "UPDATE content SET body='needle new',ocr=0 WHERE id IN (11,15)",
            [],
        )
        .unwrap();
    let refreshed = check(&index, &narrowed, false);
    for i in [0, 2] {
        assert_eq!(refreshed.hits[i].snippet.as_deref(), Some("needle new"));
        assert!(!refreshed.hits[i].ocr);
    }
    check(&index, &narrowed, true);
}

#[test]
fn cached_pages_follow_local_writes_remote_commits_and_reset() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 2);
    let req = request("report");
    let first = index.search(&req).unwrap();
    assert_eq!(check(&index, &req, true).hits[0].id, first.hits[0].id);
    index.record_open(&first.hits[1].path).unwrap();
    assert_eq!(check(&index, &req, false).hits[0].id, first.hits[1].id);
    index
        .conn()
        .execute("UPDATE files SET size=1234", [])
        .unwrap();
    assert_eq!(check(&index, &req, false).hits[0].size, 1234);

    let other = Index::open(index.path()).unwrap();
    let missing = request("replacement");
    assert_eq!(check(&index, &missing, false).total, 0);
    check(&index, &missing, true);
    check(&index, &req, true);
    let mut handle = other.conn();
    let tx = handle.transaction().unwrap();
    tx.execute(
        "UPDATE files SET name='replacement.txt', path='/synthetic/replacement.txt' WHERE id=1",
        [],
    )
    .unwrap();
    check(&index, &missing, true);
    check(&index, &req, true);
    tx.commit().unwrap();
    assert_eq!(check(&index, &missing, false).total, 1);
    assert_eq!(check(&index, &req, false).total, 1);
    assert_eq!(index.file_count().unwrap(), 2);
    index.reset().unwrap();
    assert_eq!(check(&index, &req, false).total, 0);
}

#[test]
fn content_and_ocr_never_leak_into_name_only_pages() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 1);
    index.set_ocr_enabled(true).unwrap();
    let other = Index::open(index.path()).unwrap();
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body,ocr) VALUES(1,0,1,'example needle',1);
         INSERT INTO content_fts(rowid,toks) VALUES(1,'example needle');",
        )
        .unwrap();
    let mut req = request("needle");
    check(&index, &req, false);
    let result = check(&index, &req, true);
    assert!(result.hits[0].ocr);
    assert_eq!(result.hits[0].snippet.as_deref(), Some("example needle"));
    // A background writer can replace the snippet without changing the
    // matching tokens, file metadata or total number of results.
    let mut writer = other.conn();
    let update = "UPDATE content SET body='example needle!' WHERE id=1";
    let tx = writer.transaction().unwrap();
    tx.execute(update, []).unwrap();
    check(&index, &req, true);
    tx.rollback().unwrap();
    check(&index, &req, true);
    writer.execute(update, []).unwrap();
    let refreshed = check(&index, &req, false);
    assert_eq!(
        refreshed.hits[0].snippet.as_deref(),
        Some("example needle!")
    );
    check(&index, &req, true);
    drop(writer);
    req.names_only = true;
    assert_eq!(check(&index, &req, false).total, 0);
    req.names_only = false;
    index.set_content_search(false);
    assert_eq!(check(&index, &req, false).total, 0);
    check(&index, &req, true);
    index.set_content_search(true);
    assert_eq!(check(&index, &req, false).total, 1);
    index.set_ocr_enabled(false).unwrap();
    assert_eq!(check(&index, &req, false).total, 0);
}

#[test]
fn oversized_results_and_incomplete_snippets_do_not_enter_the_cache() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 500);
    let req = SearchRequest {
        limit: 500,
        ..request("report")
    };
    assert_eq!(check(&index, &req, false).hits.len(), 500);
    check(&index, &req, false);

    // A malformed document row must not make a missing snippet sticky.
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body) VALUES(1,0,500,x'80');
         INSERT INTO content_fts(rowid,toks) VALUES(1,'needle');",
        )
        .unwrap();
    let req = request("needle");
    assert!(check(&index, &req, false).hits[0].snippet.is_none());
    check(&index, &req, false);
}

#[test]
fn ranked_pages_match_full_order_across_jumps_and_ties() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 1051);
    index
        .conn()
        .execute_batch("UPDATE files SET mtime=id%9, size=id%5")
        .unwrap();
    index.record_open("/synthetic/report-042.pdf").unwrap();
    for sort in [
        Sort::Relevance,
        Sort::Name,
        Sort::Recent,
        Sort::Oldest,
        Sort::Largest,
    ] {
        let mut req = SearchRequest {
            sort,
            limit: 80,
            ..request("report >=1")
        };
        for (offset, len) in [
            (0, 80),
            (80, 80),
            (400, 60),
            (460, 80),
            (320, 80),
            (619, 80),
        ] {
            req.offset = offset;
            req.limit = len;
            check(&index, &req, false);
            check(&index, &req, true);
        }
        req.kinds = vec![Kind::Pdf];
        req.offset = 0;
        req.limit = 500;
        let all = index.search_measured(&req, false).unwrap().0;
        assert!(all.total > 320 && all.total < 500);
        req.limit = 80;
        for (i, chunk) in all.hits.chunks(80).enumerate() {
            req.offset = i * 80;
            let page = check(&index, &req, false);
            assert_eq!(page.hits, chunk);
            assert_eq!(page.kind_counts, all.kind_counts);
            assert_eq!(page.total, all.total);
        }
    }
}

#[test]
fn ranked_pages_keep_open_boosts_for_sparse_and_dense_histories() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 1539);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET mtime=1;
             PRAGMA reverse_unordered_selects = ON;",
        )
        .unwrap();
    // Strides 8 and 7 straddle the density threshold.
    for (stride, count) in [(8, 192), (7, 219), (3, 1)] {
        index.conn().execute("DELETE FROM opens", []).unwrap();
        index
            .conn()
            .execute(
                "INSERT INTO opens SELECT id, id,
                    CASE WHEN id%15=0 THEN 1 ELSE unixepoch() END
                 FROM files WHERE id%?1=0 AND id<=?2",
                [stride, stride * count],
            )
            .unwrap();
        let mut req = SearchRequest {
            limit: 80,
            ..request("report")
        };
        let page = check(&index, &req, false);
        assert_eq!(page.hits[0].id, stride * count);
        for offset in [80, 400, 1520] {
            req.offset = offset;
            check(&index, &req, false);
            check(&index, &req, true);
        }

        // A short literal can scan in reverse. Exercise the size column
        // both with and without joined history and then refine the range.
        req.offset = 0;
        req.query = "re >=600".into();
        assert_eq!(check(&index, &req, false).total, 940);
        req.query = "re >=900".into();
        req.kinds = vec![Kind::Pdf];
        assert_eq!(check(&index, &req, false).total, 320);
    }
}

#[test]
fn ranked_pages_recheck_body_matches_after_another_writer_commits() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 161);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET name='a合同.pdf',path='/synthetic/a合同.pdf' WHERE id=1;
             UPDATE files SET name='RePoRt-001.txt' WHERE id=2;
             INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,'unrelated' FROM files WHERE id=3;
             INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
        )
        .unwrap();
    let mut req = SearchRequest {
        limit: 80,
        ..request("report")
    };
    let first = check(&index, &req, false);
    assert_eq!(first.total, 160);
    req.offset = 80;
    check(&index, &req, false);
    req.offset = 160;
    assert!(check(&index, &req, true).hits.is_empty());

    // The prefix MATCH adds one body-only hit and one overlapping name hit.
    let writer = Index::open(index.path()).unwrap();
    writer
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,'reporting' FROM files WHERE id IN (1,2);
             INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content WHERE id IN (1,2);",
        )
        .unwrap();
    req.offset = 0;
    let refreshed = check(&index, &req, false);
    assert_eq!(refreshed.total, 161);
    assert_eq!(refreshed.hits, first.hits);
    req.offset = 80;
    let middle = check(&index, &req, false);
    let overlap = middle.hits.iter().find(|r| r.id == 2).unwrap();
    assert!(overlap.snippet.is_none());
    req.offset = 160;
    let last = check(&index, &req, false);
    assert_eq!(last.hits.len(), 1);
    assert_eq!(last.hits[0].id, 1);
    assert_eq!(last.hits[0].snippet.as_deref(), Some("reporting"));
    req.names_only = true;
    assert_eq!(check(&index, &req, false).total, 160);
    req.names_only = false;
    writer.conn().execute("DELETE FROM content", []).unwrap();
    assert_eq!(check(&index, &req, false).total, 160);
}

#[test]
fn ranked_expansion_keeps_the_prefix_and_skips_unreadable_rows_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 16);
    // Only record loading decodes cloud. The bad row still counts and
    // participates in ranking, but an incomplete page must not stick.
    index
        .conn()
        .execute_batch(
            "PRAGMA reverse_unordered_selects = ON;
             UPDATE files SET cloud=x'80' WHERE id=5;",
        )
        .unwrap();
    let mut req = SearchRequest {
        limit: 8,
        ..request("report")
    };
    let prefix = check(&index, &req, false).hits;
    req.limit = 16;
    let expected: Vec<_> = (1..=16).rev().filter(|&id| id != 5).collect();
    for _ in 0..2 {
        let page = check(&index, &req, false);
        assert_eq!(page.total, 16);
        assert_eq!(&page.hits[..8], prefix);
        assert_eq!(page.hits.iter().map(|r| r.id).collect::<Vec<_>>(), expected);
    }
}

#[test]
fn ranked_windows_match_uncached_heap_across_partitions_and_deep_offsets() {
    let dir = tempfile::tempdir().unwrap();
    // Force a partition even with 32 pages retained after the first 32.
    let count = 2 * (32 + 32) * 80 + 1;
    let index = fixture(dir.path(), count);
    index
        .conn()
        .execute_batch("UPDATE files SET mtime=(id*37)%13, size=(id*41)%17+1")
        .unwrap();
    for sort in [Sort::Relevance, Sort::Recent, Sort::Oldest, Sort::Largest] {
        let mut req = SearchRequest {
            sort,
            limit: 80,
            // More than 1,024 rows forces the range collector to fall back.
            ..request("report >=1")
        };
        // Visit both halves of the deep window before missing it by one ID.
        // Probe the heap side of the cutoff first.
        let span = 32 * req.limit;
        let last = span - req.limit;
        let cutoff = 8192 - 8 * req.limit;
        for offset in [
            0,
            last,
            span,
            span + 8 * req.limit,
            span + 15 * req.limit,
            span + 16 * req.limit,
            span + last,
            span + last + 1,
            last + 1,
            cutoff + 1,
            cutoff,
            count - 11,
        ] {
            req.offset = offset;
            let page = check(&index, &req, false);
            assert_eq!(page.total, count as i64);
            assert_eq!(page.hits.len(), (count - offset).min(req.limit));
        }
    }
}

#[test]
fn deep_ties_match_the_heap_after_time_and_open_changes() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 1024);
    let mut req = SearchRequest {
        limit: 16,
        ..request("report")
    };
    // The last 512 ranks include ties on both sides of the signed 32-bit
    // boundary. Exercise signed keys, then move the open-history boundary
    // into the window and back to its leading edge.
    for update in [
        "UPDATE files SET mtime = 2147483647 + id % 3",
        "UPDATE files SET mtime = 4294967295 WHERE id = 1024",
        "UPDATE files SET mtime = 4294967296 WHERE id = 1024",
        "UPDATE files SET mtime = 0 WHERE id = 1024",
        "UPDATE files SET mtime = -1 WHERE id = 1",
        "UPDATE files SET mtime = CASE id % 3 WHEN 0 THEN -9223372036854775808
         WHEN 1 THEN 9223372036854775807 ELSE -1 END",
        "UPDATE files SET mtime = 4294967296;
         INSERT INTO opens SELECT id, 2, unixepoch() FROM files WHERE id % 3 <> 0",
        "UPDATE files SET mtime = 0",
        "DELETE FROM opens;
         INSERT INTO opens SELECT id, 3, unixepoch() FROM files WHERE id <= 512",
        "UPDATE files SET mtime = -1 WHERE id = 1024",
    ] {
        index.conn().execute_batch(update).unwrap();
        for page in [0, 31, 1, 16] {
            req.offset = (32 + page) * req.limit;
            let result = check(&index, &req, false);
            assert_eq!(result.total, 1024);
            assert_eq!(result.hits.len(), req.limit);
        }
        check(&index, &req, true);
    }
}

#[test]
fn mixed_drive_pages_match_bypass_across_expansion_and_scroll() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 120);
    index
        .conn()
        .execute_batch(
            "UPDATE files SET parent = CASE id % 4
            WHEN 0 THEN '/Volumes/lumen-test-a'
            WHEN 1 THEN '/Volumes/lumen-test-b/sub'
            WHEN 2 THEN '/Volumes/lumen-test-a/sub'
            ELSE '/synthetic' END;
         UPDATE files SET path = parent || '/' || name;",
        )
        .unwrap();
    let mut req = request("report");
    for (offset, limit, hit) in [
        (0, 8, false),
        (0, 80, false),
        (0, 80, true),
        (8, 80, false),
        (8, 80, true),
    ] {
        req.offset = offset;
        req.limit = limit;
        let page = check(&index, &req, hit);
        assert_eq!(page.hits.len(), limit);
        assert_eq!(
            page.hits
                .iter()
                .filter(|h| h.path.starts_with("/Volumes/"))
                .count(),
            limit * 3 / 4
        );
    }
}

#[test]
fn later_pages_load_current_snippets_and_invalidate_rankings_on_write() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 405);
    index.set_ocr_enabled(true).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body,ocr) SELECT id,mtime,size,'needle ' || id,id%2 FROM files;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
    ).unwrap();
    let mut req = SearchRequest {
        offset: 80,
        limit: 80,
        ..request("needle")
    };
    check(&index, &req, false);
    req.offset = 160;
    let page = check(&index, &req, false);
    assert_eq!(page.hits[0].snippet.as_deref(), Some("needle 245"));
    assert!(page.hits[0].ocr);
    // The ranking starts at 80. Only the derived pages can supply these snippets.
    for offset in [168, 176] {
        req.offset = offset;
        let page = check(&index, &req, false);
        assert!(page.hits[0].ocr);
        assert!(!page.hits[1].ocr);
        check(&index, &req, true);
    }
    req.names_only = true;
    assert_eq!(check(&index, &req, false).total, 0);
    req.names_only = false;
    let other = Index::open(index.path()).unwrap();
    other
        .conn()
        .execute(
            "UPDATE content SET body='needle changed',ocr=0 WHERE id=221",
            [],
        )
        .unwrap();
    req.offset = 184;
    let refreshed = check(&index, &req, false);
    assert_eq!(refreshed.hits[0].snippet.as_deref(), Some("needle changed"));
    assert!(!refreshed.hits[0].ocr);
    index.record_open("/synthetic/report-000.pdf").unwrap();
    req.offset = 240;
    assert_eq!(check(&index, &req, false).hits[0].id, 166);
    other
        .conn()
        .execute("DELETE FROM files WHERE id=405", [])
        .unwrap();
    req.offset = 320;
    let updated = check(&index, &req, false);
    assert_eq!(updated.total, 404);
    assert_eq!(updated.hits[0].id, 85);
}

/// cargo test --locked --release -j 1 -p lumen-core --test query_cache -- --ignored --exact ranked_paging_latency --nocapture --test-threads=1
#[test]
#[ignore]
fn ranked_paging_latency() {
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let index = fixture(dir.path(), 10_000);
    index
        .conn()
        .execute_batch(
            "INSERT INTO opens SELECT id,1,unixepoch() FROM files WHERE id%37=0;
             UPDATE files SET mtime=(id*7919)%1000;",
        )
        .unwrap();

    for (label, sort, start, pages) in [
        ("scroll", Sort::Relevance, 0, 24),
        ("deep", Sort::Relevance, 4000, 5),
        ("deep_scroll", Sort::Relevance, 4000, 16),
        ("deep_long", Sort::Relevance, 4000, 32),
        ("size", Sort::Largest, 0, 5),
        ("deep_wide", Sort::Relevance, 4000, 5),
        ("deep_mixed", Sort::Relevance, 4000, 5),
        ("long_path", Sort::Relevance, 0, 5),
    ] {
        if label == "deep_wide" {
            index
                .conn()
                .execute_batch("UPDATE files SET mtime=mtime+4294967296")
                .unwrap();
        } else if label == "deep_mixed" {
            index
                .conn()
                .execute_batch(
                    "UPDATE files SET mtime=mtime-4294967296;
                     DELETE FROM opens;
                     INSERT INTO opens SELECT id,1,unixepoch() FROM files WHERE id%2=0;",
                )
                .unwrap();
        } else if label == "long_path" {
            // The paths and parents alone exceed 64 KiB per page.
            index
                .conn()
                .execute_batch(
                    "DELETE FROM opens;
                     INSERT INTO opens SELECT id,1,unixepoch() FROM files WHERE id%37=0;",
                )
                .unwrap();
            let parent = format!("/synthetic{}", "/documents".repeat(45));
            index
                .conn()
                .execute("UPDATE files SET parent=?1, path=?1||'/'||name", [parent])
                .unwrap();
        }
        let requests: Vec<_> = (0..pages)
            .map(|i| SearchRequest {
                limit: 80,
                offset: start + i * 80,
                sort,
                ..request("report")
            })
            .collect();
        let reference: Vec<_> = requests
            .iter()
            .map(|req| index.search_measured(req, false).unwrap().0)
            .collect();
        assert_eq!(reference[0].total, 10_000);
        let mut first = Vec::new();
        let mut next = Vec::new();
        let mut fifth = Vec::new();
        let mut ninth = Vec::new();
        let mut seventeenth = Vec::new();
        let mut first5 = Vec::new();
        let mut first16 = Vec::new();
        let mut rest = Vec::new();
        let mut trace = Vec::new();
        for round in 0..=11 {
            // Invalidate once per traversal without changing any match.
            index
                .conn()
                .execute(
                    "INSERT OR REPLACE INTO meta(key,value) VALUES ('paging_bench',?1)",
                    [round],
                )
                .unwrap();
            let mut elapsed = Vec::new();
            for (req, expected) in requests.iter().zip(&reference) {
                let timer = Instant::now();
                let (page, hit) = index.search_measured(req, true).unwrap();
                elapsed.push(timer.elapsed().as_nanos());
                assert!(!hit);
                assert_eq!(page.total, expected.total);
                assert_eq!(page.kind_counts, expected.kind_counts);
                assert_eq!(page.hits, expected.hits);
                assert_eq!(page.hits.len(), 80);
            }
            if round != 0 {
                first.push(elapsed[0]);
                next.push(elapsed[1]);
                fifth.push(elapsed[4]);
                if let Some(&time) = elapsed.get(8) {
                    ninth.push(time);
                }
                if let Some(&time) = elapsed.get(16) {
                    seventeenth.push(time);
                    first5.push(elapsed[..5].iter().sum::<u128>());
                    first16.push(elapsed[..16].iter().sum::<u128>());
                }
                rest.extend_from_slice(&elapsed[1..]);
                trace.push(elapsed.iter().sum::<u128>());
            }
        }
        for (stage, mut samples) in [
            ("first", first),
            ("next", next),
            ("fifth", fifth),
            ("ninth", ninth),
            ("seventeenth", seventeenth),
            ("first5", first5),
            ("first16", first16),
            ("follow", rest),
            ("trace", trace),
        ] {
            if samples.is_empty() {
                continue;
            }
            samples.sort_unstable();
            let n = samples.len();
            println!(
                "case={label} pages={pages} stage={stage} n={n} p50_us={:.1} p95_us={:.1}",
                samples[n / 2] as f64 / 1000.0,
                samples[(n * 95).div_ceil(100) - 1] as f64 / 1000.0,
            );
        }
    }
}
