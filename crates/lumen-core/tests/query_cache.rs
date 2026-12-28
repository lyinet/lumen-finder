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
    let index = fixture(dir.path(), 20);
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
    let expanded = check(&index, &req, false);
    assert_eq!(expanded.hits.len(), 20);
    assert_eq!(expanded.hits[19].snippet.as_deref(), Some("needle 1"));
    assert!(expanded.hits[19].ocr);
    check(&index, &req, true);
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
