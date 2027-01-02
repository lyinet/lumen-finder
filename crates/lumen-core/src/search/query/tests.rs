use super::*;
use crate::search::{add_filters, Where};

const DAY: i64 = 86_400;
const MIB: i64 = 1 << 20;

#[test]
fn named_bounds_intersect_legacy_filters_and_keep_keywords() {
    let query = r#"résumé "Q1 review" type:pdf EXT:.PdF size:>100MB <=1GB date:2024-02..2024-03 after:2024-02-29"#;
    let (p, issue) = parse_at(query, 0);
    assert_eq!(issue, None);
    assert_eq!(p.terms, ["résumé", "Q1 review"]);
    assert_eq!(p.kinds, [Kind::Pdf]);
    assert_eq!(p.exts, ["pdf"]);
    assert_eq!(p.min_size, Some(100 * MIB + 1));
    assert_eq!(p.max_size, Some(1024 * MIB));
    assert_eq!(p.after, Some(days_from_civil(2024, 2, 29) * DAY));
    assert_eq!(p.before, Some(days_from_civil(2024, 4, 1) * DAY));
    assert_eq!(
        p,
        parse(
            r#"résumé "Q1 review" kind:pdf ext:pdf >100mb <=1gb after:2024-02-29 before:2024-03"#
        )
    );
}

#[test]
fn utc_windows_roll_over_on_execution_and_include_both_dates() {
    let today = days_from_civil(2024, 3, 1) * DAY;
    let (a, _) = parse_at("date:7d", today + DAY - 1);
    let (b, _) = parse_at("日期：-7天", today + DAY);
    assert_eq!(
        (a.after, a.before),
        (Some(today - 6 * DAY), Some(today + DAY))
    );
    assert_eq!(
        (b.after, b.before),
        (Some(today - 5 * DAY), Some(today + 2 * DAY))
    );
    assert_ne!(a, b); // The parsed query is part of the page and summary cache keys.
    assert_eq!(parse_at("date:1D", today).0, parse("date:2024-03-01"));
    assert_eq!(
        parse("date:2024-02-29..2024-03-01"),
        parse("after:2024/2/29 before:2024.3.1")
    );
    assert_eq!(parse("date:2025"), parse("after:2025 before:2025"));
    assert_eq!(parse("date:2024-02"), parse("after:2024-02 before:2024-02"));
}

#[test]
fn invalid_filters_point_to_raw_utf16_spans_without_silently_removing_terms() {
    let prefix = "📝 e\u{301} \"date:bad\"";
    for (bad, code) in [
        ("size:", "missing_value"),
        ("size:>10XB", "size_value"),
        ("size:>9999999999TB", "size_value"),
        ("size:==2", "size_value"),
        ("date:0d", "date_value"),
        ("date:4294967296d", "date_value"),
        ("date:2023-02-29", "date_value"),
        ("date:2024-03..2024-02", "date_value"),
        ("date:2024..", "date_value"),
        ("date:..", "date_value"),
        ("type:bad", "kind_value"),
        ("ext:pdf,doc", "ext_value"),
        ("ext:..txt", "ext_value"),
        ("大小：\"12 xx\"", "size_value"),
        ("date:“2024", "quotes"),
    ] {
        let query = format!("{prefix}{bad}");
        let issue = query_issue(&query).unwrap();
        assert_eq!(issue.code, code, "{bad}");
        assert_eq!(issue.start, prefix.encode_utf16().count(), "{bad}");
        assert_eq!(issue.end, query.encode_utf16().count(), "{bad}");
        assert_eq!(parse(&query).terms.len(), 4);
    }
    assert_eq!(query_issue("ok date:bad size:oops").unwrap().end, 11);
    assert!(query_issue(r#""date:bad" “size:bad” ext:"PDF" type:"video""#).is_none());
    assert_eq!(parse(r#""size:>1MB" in:"My Folder""#).terms, ["size:>1MB"]);
}

#[test]
fn quoted_size_unit_with_trailing_whitespace_keeps_the_bound() {
    for query in [
        r#"film size:">=100 MB " type:video"#,
        "film 大小：“＞＝100 MB　” type:video",
    ] {
        assert_eq!(query_issue(query), None);
        assert_eq!(parse(query), parse("film size:>=100MB type:video"));
    }
    assert_eq!(
        query_issue(r#"size:">=100 XB ""#).unwrap().code,
        "size_value"
    );
}

#[test]
fn sizes_and_aliases_keep_integer_byte_boundaries() {
    assert_eq!(parse("size:>=.5KB").min_size, Some(512));
    assert_eq!(parse("大小：＜1.5b").max_size, Some(1));
    assert_eq!(parse("size:>0.5b").min_size, Some(1));
    assert_eq!(parse("size:<=0").max_size, Some(0));
    assert_eq!(
        parse("檔案大小:1MB 類型:影片 副檔名:.mov"),
        parse(">1048575b <=1mb type:video ext:MOV")
    );
    assert_eq!(parse("size:=1.5kb"), parse("size:1536"));
    assert_eq!(
        parse("type:doc type:pdf").kinds,
        [Kind::Document, Kind::Pdf]
    );
}

#[test]
fn combined_metadata_predicates_bind_and_execute_in_sqlite() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE files(id INTEGER PRIMARY KEY, size INTEGER, mtime INTEGER, kind INTEGER, ext TEXT)").unwrap();
    let start = days_from_civil(2024, 2, 29) * DAY;
    for (size, time, kind, ext) in [
        (101, start, Kind::Video, "mp4"),
        (200, start + 2 * DAY - 1, Kind::Video, "mp4"),
        (100, start, Kind::Video, "mp4"),
        (201, start, Kind::Video, "mp4"),
        (120, start - 1, Kind::Video, "mp4"),
        (120, start + 2 * DAY, Kind::Video, "mp4"),
        (120, start, Kind::Video, "mov"),
        (120, start, Kind::Audio, "mp4"),
    ] {
        conn.execute(
            "INSERT INTO files(size,mtime,kind,ext) VALUES (?1,?2,?3,?4)",
            rusqlite::params![size, time, kind.as_i64(), ext],
        )
        .unwrap();
    }
    let p = parse("type:video ext:mp4 size:>100B size:<=200B date:2024-02-29..2024-03-01");
    let mut filters = Where::default();
    add_filters(&conn, &mut filters, &p, &[], true, false).unwrap();
    let sql = format!(
        "SELECT id FROM files f WHERE {} ORDER BY id",
        filters.sql.join(" AND ")
    );
    let ids = conn
        .prepare(&sql)
        .unwrap()
        .query_map(rusqlite::params_from_iter(filters.args), |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<i64>>>()
        .unwrap();
    assert_eq!(ids, [1, 2]);
}
