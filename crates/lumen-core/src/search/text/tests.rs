use super::*;
use crate::index::Index;
use crate::search::{ResultType, SearchRequest, Sort};
use crate::Kind;

fn add(index: &Index, name: &str, text: &str, size: i64, ocr: bool) {
    let conn = index.conn();
    conn.execute(
        "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
         VALUES(?1,?2,'/virtual',?3,?4,?5,1704067200,1,1,1,1)",
        rusqlite::params![format!("/virtual/{name}"),name,name.rsplit('.').next().unwrap(),Kind::Document.as_i64(),size],
    ).unwrap();
    conn.execute(
        "INSERT INTO content(id,mtime,size,body,ocr) VALUES(?1,1704067200,?2,?3,?4)",
        rusqlite::params![conn.last_insert_rowid(), size, text, ocr],
    )
    .unwrap();
}

fn request(query: &str, case_sensitive: bool, whole_word: bool) -> SearchRequest {
    SearchRequest {
        query: query.into(),
        text_match: Some(TextMatch {
            case_sensitive,
            whole_word,
        }),
        sort: Sort::Name,
        ..Default::default()
    }
}

#[test]
fn literal_text_filters_before_counts_and_pages() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("words.db")).unwrap();
    index.set_content_search(true);
    let rows = [
        ("a.md", "A cat, CAT and a catfish."),
        ("b.txt", "Cat_2 bobcat 🐈"),
        ("c.txt", "合同 <CAT> café x+y"),
        ("cat.txt", "title only"),
    ];
    for (name, text) in rows {
        add(&index, name, text, 128, false);
    }
    for (case, whole, ids) in [
        (false, false, vec![0, 1, 2]),
        (true, false, vec![0, 1]),
        (false, true, vec![0, 2]),
        (true, true, vec![0]),
    ] {
        let req = request("cat", case, whole);
        let result = index.search(&req).unwrap();
        let actual: Vec<_> = result
            .hits
            .iter()
            .map(|h| (h.name.as_str(), h.snippet.as_deref().unwrap()))
            .collect();
        assert_eq!(actual, ids.iter().map(|&i| rows[i]).collect::<Vec<_>>());
        assert_eq!(result.total, ids.len() as i64);
    }
    let mut req = request("cat", false, true);
    req.limit = 1;
    req.offset = 1;
    let page = index.search_results(&req, ResultType::Documents).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(page.hits[0].name, "c.txt");
    assert_eq!(page.result_counts.unwrap()[0], 2);
    assert_eq!(
        index.search_folders(&req, ResultType::All).unwrap()[0].count,
        2
    );
    assert_eq!(
        index
            .search_timeline(&req, ResultType::All, None, None)
            .unwrap()[0]
            .count,
        2
    );
    for q in [
        "合",
        "x+y",
        r#""<CAT> café" ext:txt"#,
        "合同 cat name:c.txt",
    ] {
        let found = index.search(&request(q, false, false)).unwrap();
        assert_eq!(found.total, 1, "{q}");
        assert_eq!(found.hits[0].snippet.as_deref(), Some(rows[2].1));
    }
    let names = SearchRequest {
        query: "cat".into(),
        names_only: true,
        ..Default::default()
    };
    assert_eq!(index.search(&names).unwrap().hits[0].name, "cat.txt");
    assert_eq!(
        index
            .search(&request("ext:md", false, false))
            .unwrap()
            .total,
        0
    );
    index.set_content_search(false);
    assert_eq!(index.search(&req).unwrap().total, 0);
}

#[test]
fn literal_text_version_size_type_and_binary_guards() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("limits.db")).unwrap();
    index.set_content_search(true);
    add(&index, "ok.txt", "fox", MAX_FILE_BYTES, false);
    add(&index, "big.txt", "fox", MAX_FILE_BYTES + 1, false);
    add(&index, "image.jpg", "fox", 10, false);
    add(&index, "scan.pdf", "fox", 10, true);
    add(&index, "null.md", "fox\0binary", 10, false);
    add(&index, "stale.md", "fox", 10, false);
    index
        .conn()
        .execute("UPDATE content SET mtime=0 WHERE id=6", [])
        .unwrap();
    add(
        &index,
        "long.txt",
        &format!("{}fox", "x".repeat(MAX_TEXT_CHARS)),
        500000,
        false,
    );
    let hits = index.search(&request("fox", false, false)).unwrap().hits;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].name, "ok.txt");
}

#[test]
fn literal_text_excerpt_centres_first_eligible_word() {
    let body = format!("CAT catfish {}🙂 cat {}", "İ".repeat(70), "後".repeat(70));
    let matcher = Matcher::new(
        &["cat".into()],
        TextMatch {
            case_sensitive: true,
            whole_word: true,
        },
    );
    assert_eq!(
        matcher.snippet(&body).unwrap().text,
        format!("…{}🙂 cat {}…", "İ".repeat(26), "後".repeat(55))
    );
    let folded = Matcher::new(&["cat".into()], TextMatch::default());
    assert_eq!(
        folded
            .snippet(&format!("{}CAT", "K".repeat(70)))
            .unwrap()
            .text,
        format!("…{}CAT", "K".repeat(28))
    );
}

#[test]
fn literal_text_distinguishes_identical_windows_with_different_neighbors() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("edges.db")).unwrap();
    index.set_content_search(true);
    let middle = format!("cat {} cat {} cat", "前".repeat(23), "🙂".repeat(51));
    add(&index, "a.md", &format!("bob{middle}fish"), 300, false);
    add(&index, "b.md", &format!("bob{middle}!"), 300, false);
    add(&index, "c.md", "…cat…", 9, false);
    let req = request("cat", true, true);
    for _ in 0..2 {
        let hits = index.search(&req).unwrap().hits;
        assert_eq!(hits.len(), 3);
        assert_eq!(
            hits[0].snippet.as_deref(),
            Some(format!("…{middle}…").as_str())
        );
        assert_eq!(hits[1].snippet, hits[0].snippet);
        assert_eq!(hits[0].snippet_edges, Some([Some(true), Some(true)]));
        assert_eq!(hits[1].snippet_edges, Some([Some(true), Some(false)]));
        assert_eq!(hits[2].snippet_edges, None);
        let json = serde_json::to_value(&hits).unwrap();
        assert_eq!(json[1]["snippet_edges"], serde_json::json!([true, false]));
        assert!(json[2].get("snippet_edges").is_none());
    }
}
