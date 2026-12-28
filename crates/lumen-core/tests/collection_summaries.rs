//! cargo test --locked --release -j 1 -p lumen-core --test collection_summaries -- --include-ignored --nocapture --test-threads=1
//! Set LUMEN_COLLECTION_CASE=variants for 12 filters on the same keyword.
use lumen_core::{index::NewFile, Index, Kind, SearchRequest, Sort};
use std::path::Path;
use std::time::Instant;

fn fixture(path: &Path, n: i64) -> Index {
    let index = Index::open(path).unwrap();
    let rows: Vec<_> = (0..n)
        .map(|i| {
            let (prefix, kind, ext) = match i % 4 {
                0 => ("invoice-发票", Kind::Pdf, "pdf"),
                1 => ("report-合同", Kind::Document, "txt"),
                2 => ("report-發票", Kind::Pdf, "pdf"),
                _ => ("Screenshot", Kind::Image, "png"),
            };
            let name = format!("{prefix}-{i:05}.{ext}");
            NewFile {
                path: format!("/synthetic/{name}"),
                parent: "/synthetic".into(),
                name,
                name_py: String::new(),
                kind,
                ext: ext.into(),
                size: i + 1,
                mtime: i - 10,
                ctime: 1,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&rows).unwrap();
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body) SELECT id,mtime,size,'invoice number' FROM files WHERE id%7=0;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;"
    ).unwrap();
    index
}

fn cards() -> Vec<SearchRequest> {
    let mut cards: Vec<_> = [
        "report",
        "发票",
        "檔名：發票",
        "invoice",
        "ext:pdf",
        "kind:image",
        "name:report 合同",
        "in:synthetic >1kb",
        "not-present",
        "name:in",
        "kind:pdf report",
        "invoice number",
    ]
    .into_iter()
    .map(|q| SearchRequest {
        query: q.into(),
        sort: Sort::Recent,
        limit: 1,
        ..Default::default()
    })
    .collect();
    cards[10].kinds = vec![Kind::Document, Kind::Pdf, Kind::Pdf];
    cards
}

fn pages(index: &Index, cards: &[SearchRequest]) -> Vec<(i64, i64)> {
    cards
        .iter()
        .map(|c| {
            let result = index.search(c).unwrap();
            (result.total, result.hits.first().map_or(0, |f| f.mtime))
        })
        .collect()
}

fn summaries(index: &Index, cards: &[SearchRequest]) -> Vec<(i64, i64)> {
    index
        .collection_summaries(cards)
        .unwrap()
        .into_iter()
        .map(|slot| {
            let s = slot.expect("valid card");
            (s.total, s.latest)
        })
        .collect()
}

#[test]
fn cards_match_recent_search_across_filters_and_content_modes() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(&dir.path().join("cards.db"), 80);
    assert!(summaries(&index, &[]).is_empty());
    let mut requests = cards();
    requests.push(SearchRequest {
        names_only: true,
        ..requests[3].clone()
    });
    requests.push(requests[3].clone());
    requests.push(SearchRequest {
        query: "name:00000".into(),
        ..requests[0].clone()
    });
    for enabled in [true, false, true] {
        index.set_content_search(enabled);
        let expected = pages(&index, &requests);
        assert_eq!(expected[8], (0, 0));
        assert_eq!(expected[14], (1, -10));
        assert_eq!(expected[3].0 > expected[12].0, enabled);
        let mut changed = requests.clone();
        changed[0].sort = Sort::Name;
        changed[0].offset = 50;
        changed[0].limit = 300;
        assert_eq!(summaries(&index, &changed), expected);
        assert_eq!(summaries(&index, &requests), expected);
    }
}

fn variants() -> Vec<SearchRequest> {
    [
        "invoice",
        "invoice kind:pdf",
        "invoice ext:txt",
        "invoice >10b <2000b",
        "invoice kind:image",
        "invoice ext:pdf >100b",
        "invoice after:2020-01-01",
        "invoice cloud:none before:2022-01-01",
        "invoice <2b",
        "invoice ext:png kind:pdf",
        "invoice ext:txt ext:pdf",
        "invoice >4kb",
    ]
    .into_iter()
    .map(|query| SearchRequest {
        query: query.into(),
        sort: Sort::Recent,
        limit: 1,
        ..Default::default()
    })
    .collect()
}

#[test]
fn shared_words_keep_filters_bindings_and_slots_independent() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(&dir.path().join("variants.db"), 160);
    let mut requests = variants();
    requests.extend(variants().into_iter().map(|req| SearchRequest {
        names_only: true,
        ..req
    }));
    for query in [
        "檔名：發票",
        "name:發票 <5b",
        "发票",
        "发票 ext:pdf",
        "in:synthetic",
        "in:synthetic kind:pdf",
        "name:in",
        "name:in >20b",
        "invoice number",
        "invoice number ext:txt",
        "invoice number ext:pdf",
        "kind:image",
        "kind:image",
        "invoice number",
    ] {
        requests.push(SearchRequest {
            query: query.into(),
            ..requests[0].clone()
        });
    }
    requests.push(SearchRequest {
        kinds: vec![Kind::Pdf, Kind::Image, Kind::Pdf],
        query: "invoice number".into(),
        ..requests[0].clone()
    });
    requests.push(SearchRequest {
        query: format!("invoice{}ext:txt", " ".repeat(1025)),
        ..requests[0].clone()
    });
    for enabled in [true, false, true] {
        index.set_content_search(enabled);
        let expected = pages(&index, &requests);
        assert_eq!(expected[8], (1, -10));
        assert_eq!(expected[9], (0, 0));
        assert_eq!(expected[0].0 > expected[12].0, enabled);
        assert_eq!(summaries(&index, &requests), expected);
        assert_eq!(summaries(&index, &requests), expected);
        index
            .conn()
            .execute("UPDATE files SET mtime=mtime WHERE id=1", [])
            .unwrap();
        // Start with a partial cache, then change the group boundaries.
        assert_eq!(
            summaries(&index, &requests[..2]),
            pages(&index, &requests[..2])
        );
        requests[24..].rotate_right(3);
        assert_eq!(summaries(&index, &requests), pages(&index, &requests));
        index
            .conn()
            .execute("UPDATE files SET mtime=mtime WHERE id=1", [])
            .unwrap();
    }
}

#[test]
fn cards_follow_both_writers_without_evicting_search_pages() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cards.db");
    let index = fixture(&path, 80);
    let other = Index::open(&path).unwrap();
    let requests = cards();
    let mut saved = requests[0].clone();
    saved.sort = Sort::Relevance;
    index.search(&saved).unwrap();
    let many: Vec<_> = (0..75)
        .map(|i| SearchRequest {
            query: format!("name:{i:05}"),
            ..saved.clone()
        })
        .collect();
    assert_eq!(summaries(&index, &many).len(), 75);
    assert!(index.search_measured(&saved, true).unwrap().1);
    let before = summaries(&index, &requests);
    index
        .conn()
        .execute("UPDATE files SET mtime=999 WHERE name LIKE 'report%'", [])
        .unwrap();
    assert_eq!(summaries(&index, &requests)[0], (before[0].0, 999));
    assert!(!index.search_measured(&saved, true).unwrap().1);
    other
        .conn()
        .execute("DELETE FROM files WHERE name LIKE 'report%'", [])
        .unwrap();
    let after = summaries(&index, &requests);
    assert_eq!(after[0], (0, 0));
    assert_eq!(after, pages(&index, &requests));
}

#[test]
fn a_failed_rule_does_not_hide_neighbors_or_cache_a_false_zero() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(&dir.path().join("cards.db"), 40);
    index.set_content_search(true);
    let cards = cards();
    let batch = [
        cards[4].clone(),
        cards[3].clone(),
        cards[5].clone(),
        variants()[1].clone(),
        SearchRequest {
            names_only: true,
            ..cards[3].clone()
        },
    ];
    index
        .conn()
        .execute_batch("ALTER TABLE content_fts RENAME TO suspended_fts")
        .unwrap();
    let partial = index.collection_summaries(&batch).unwrap();
    assert_eq!(partial[0].unwrap().total, 20);
    assert!(partial[1].is_none());
    assert_eq!(partial[2].unwrap().total, 10);
    assert!(partial[3].is_none());
    assert_eq!(partial[4].unwrap().total, 10);
    index
        .conn()
        .execute_batch("ALTER TABLE suspended_fts RENAME TO content_fts")
        .unwrap();
    assert_eq!(summaries(&index, &batch), pages(&index, &batch));
}

#[test]
#[ignore = "short paired benchmark on a synthetic index"]
fn collection_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index = fixture(&dir.path().join("cards.db"), 10_000);
    let (case, requests) = if std::env::var("LUMEN_COLLECTION_CASE").as_deref() == Ok("variants") {
        ("variants", variants())
    } else {
        ("mixed", cards())
    };
    let expected = pages(&index, &requests);
    assert_eq!(summaries(&index, &requests), expected);
    let mut timings = [vec![], vec![], vec![], vec![]];
    for round in 0..11 {
        for version in [round % 2, 1 - round % 2] {
            // Invalidate both caches outside the timed section, without changing the answers.
            index
                .conn()
                .execute("UPDATE files SET mtime=mtime WHERE id=1", [])
                .unwrap();
            for warm in 0..2 {
                let t = Instant::now();
                let actual = if version == 0 {
                    pages(&index, &requests)
                } else {
                    summaries(&index, &requests)
                };
                let us = t.elapsed().as_micros();
                assert_eq!(actual, expected);
                timings[2 * warm + version].push(us);
            }
        }
    }
    for (label, times) in [
        "pages_refresh",
        "batch_refresh",
        "pages_cached",
        "batch_cached",
    ]
    .into_iter()
    .zip(&mut timings)
    {
        times.sort_unstable();
        eprintln!(
            "{label} case={case} rows=10000 cards={} p50_us={} max_us={}",
            requests.len(),
            times[5],
            times[10]
        );
    }
}
