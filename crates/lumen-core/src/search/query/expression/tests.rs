use crate::index::Index;
use crate::search::{query_issue, ResultType, SearchRequest, Sort};
use crate::Kind;

#[test]
fn visual_query_rejects_invalid_groups_and_bounds() {
    for query in [
        "OR()",
        "AND(ext:txt, NOT())",
        "AND(date:2025-02-29)",
        "OR(size:1.2B, name:a)",
        "NOT(size:-10)",
        "AND(tag:\"a,b\")",
        "NOT(name:\"broken)",
        "AND(ext:pdf,)",
        "AND(tag:a) tail:",
        r#"AND(name:"a\q")"#,
    ] {
        assert!(query_issue(query).is_some(), "{query}");
    }
    assert!(query_issue(&format!("{}ext:pdf{}", "NOT(".repeat(18), ")".repeat(18))).is_some());
    assert!(query_issue(r#"name:"a\"b""#).is_none());
    assert!(query_issue(r#"name:"A AND B" ext:txt"#).is_none());
}

#[test]
fn visual_query_index_pages_tags_and_content() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("visual.db")).unwrap();
    index.set_content_search(true);
    let tags = rusqlite::Connection::open(dir.path().join("file-tags.sqlite3")).unwrap();
    tags.execute_batch(
        "CREATE TABLE tags(path, tag); INSERT INTO tags VALUES('/virtual/b.txt','Review');",
    )
    .unwrap();
    for (name, size, body) in [
        ("a.txt", 1024, "internal"),
        ("b.txt", 2048, "review"),
        ("c.txt", 1023, "internal"),
        ("d.txt", 4096, "unrelated"),
        ("e.txt", 2048, "internal"),
    ] {
        let db = index.conn();
        db.execute("INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
            VALUES(?1,?2,'/virtual','txt',?3,?4,1709164800,1,1,1,1)",
            rusqlite::params![format!("/virtual/{name}"),name,Kind::Document.as_i64(),size]).unwrap();
        db.execute(
            "INSERT INTO content(id,mtime,size,body,ocr) VALUES(?1,1709164800,?2,?3,0)",
            rusqlite::params![db.last_insert_rowid(), size, body],
        )
        .unwrap();
    }
    let mut req = SearchRequest {
        query:r#"AND(date:"2024-02-29", size:">=1KB", OR(tag:"Review", content:"internal"), NOT(NOT(ext:"txt")), NOT(name:"e.txt"))"#.into(),
        limit:1, offset:1, sort:Sort::Name, ..Default::default()
    };
    let result = index.search_results(&req, ResultType::All).unwrap();
    assert_eq!(result.total, 2);
    assert_eq!(result.hits[0].name, "b.txt");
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
    tags.execute("DELETE FROM tags", []).unwrap();
    assert_eq!(
        index.search_results(&req, ResultType::All).unwrap().total,
        1
    );
    req.offset = 0;
    req.sort = Sort::Recent;
    for (query, count) in [
        ("name:a.txt OR ext:txt AND NOT content:internal", 3),
        ("NOT(NOT(content:internal))", 3),
        (r#"OR(name:"a.txt",name:"a\"\\b")"#, 1),
        ("NOT(size:bad)", 0),
        ("OR(ext:txt,AND())", 0),
        ("AND(after:2024-03,ext:txt)", 0),
        ("AND(before:2024-02-29)", 5),
    ] {
        req.query = query.into();
        assert_eq!(index.search(&req).unwrap().total, count, "{query}");
    }
    index.set_content_search(false);
    req.query = "content:internal".into();
    assert_eq!(index.search(&req).unwrap().total, 0);
}
