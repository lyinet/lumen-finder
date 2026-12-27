//! Targeted relevance checks and an uncached 10k-row latency sample.
use lumen_core::{index::NewFile, name_key, Index, Kind, SearchRequest, Sort};
use std::time::Instant;

fn file(name: &str, mtime: i64) -> NewFile {
    NewFile {
        path: format!("/Docs/{name}"),
        parent: "/Docs".into(),
        name: name.into(),
        name_py: name_key(name),
        ext: "pdf".into(),
        kind: Kind::Pdf,
        size: 100,
        mtime,
        ctime: mtime,
        cloud: false,
    }
}

// For each query, prefer the older file on the left to the newer one on the right.
// The last three cases guard the existing exact, prefix and full-coverage rules.
const CASES: &[(&str, &str, &str)] = &[
    ("plan", "Plan-Q3.pdf", "Planet-Q3.pdf"),
    ("name:resume", "2026_Résumé.pdf", "2026_presumed.pdf"),
    ("文件名：合同", "合同（草稿）.pdf", "合同书.pdf"),
    ("檔名：預算", "年度【預算】.pdf", "年度預算表.pdf"),
    ("alpha beta", "alpha-beta.pdf", "alpha-betamax.pdf"),
    ("beta alpha", "alpha-beta.pdf", "alpha-betamax.pdf"),
    ("art", "cart-art.pdf", "cartography.pdf"),
    ("road", "road.pdf", "road-map.pdf"),
    ("draft", "draft-01.pdf", "01-draft.pdf"),
    ("tax form", "old tax form.pdf", "tax.pdf"),
];

fn seed(index: &Index) {
    let mut files = Vec::new();
    for &(_, preferred, other) in CASES {
        for (name, time) in [(preferred, 1), (other, 2)] {
            if !files.iter().any(|f: &NewFile| f.name == name) {
                files.push(file(name, time));
            }
        }
    }
    index.insert_files(&files).unwrap();
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,'form' FROM files WHERE name='tax.pdf';
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
        )
        .unwrap();
}

fn request(query: &str) -> SearchRequest {
    SearchRequest {
        query: query.into(),
        limit: 8,
        ..Default::default()
    }
}

#[test]
fn whole_components_break_ties_without_losing_partial_matches() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("components.db")).unwrap();
    seed(&index);
    for &(query, preferred, other) in CASES {
        let req = request(query);
        let found = index.search(&req).unwrap();
        assert_eq!(found.hits[0].name, preferred, "{query}");
        assert!(found.hits.iter().any(|f| f.name == other), "{query}");
        let recent = index
            .search(&SearchRequest {
                sort: Sort::Recent,
                ..req
            })
            .unwrap();
        assert_eq!(recent.total, found.total);
        assert_eq!(recent.kind_counts, found.kind_counts);
        assert_eq!(recent.hits[0].name, other, "{query}");
    }
}

#[test]
fn complete_components_precede_open_history_but_keep_ties_and_paging() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("pages.db")).unwrap();
    index
        .insert_files(&[
            file("planet.pdf", 9),
            file("plan-1.pdf", 3),
            file("plan-2.pdf", 1),
            file("plan.pdf", 0),
        ])
        .unwrap();
    let req = request("plan");
    let ids = |req: &SearchRequest| {
        index
            .search(req)
            .unwrap()
            .hits
            .into_iter()
            .map(|h| h.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&req), [4, 2, 3, 1]);
    for path in ["/Docs/planet.pdf", "/Docs/planet.pdf", "/Docs/plan-2.pdf"] {
        index.record_open(path).unwrap();
    }
    assert_eq!(ids(&req), [4, 3, 2, 1]);
    for (offset, id) in [4, 3, 2, 1].into_iter().enumerate() {
        let page = SearchRequest {
            offset,
            limit: 1,
            ..req.clone()
        };
        assert_eq!(ids(&page), [id]);
        assert_eq!(
            index.search_measured(&page, false).unwrap().0.hits[0].id,
            id
        );
    }
}

#[test]
fn overlapping_components_and_mixed_fts_sources_remain_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("sources.db")).unwrap();
    index
        .insert_files(&[
            file("za-a-a.pdf", 1),
            file("za-ax.pdf", 2),
            file("Résumé-合同-invoice.pdf", 3),
            file("Résumé-invoice.pdf", 4),
            file("Résumé-合同.pdf", 5),
            file("Résumé-合同-invoice-copy.pdf", 6),
        ])
        .unwrap();
    let overlap = index.search(&request(r#""a-a""#)).unwrap();
    assert_eq!(overlap.hits[0].name, "za-a-a.pdf");
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,'resume 合同 invoice' FROM files WHERE id BETWEEN 3 AND 5;
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content;",
        )
        .unwrap();
    for query in [
        "résumé 合同 invoice",
        "invoice 合同 résumé",
        "檔名：résumé 合同 invoice",
    ] {
        for names_only in [false, true] {
            let req = SearchRequest {
                names_only,
                ..request(query)
            };
            let res = index.search(&req).unwrap();
            let mut ids = res.hits.iter().map(|h| h.id).collect::<Vec<_>>();
            ids.sort_unstable();
            let expected = if names_only {
                vec![3, 6]
            } else {
                vec![3, 4, 5, 6]
            };
            assert_eq!(ids, expected, "{query}");
            assert_eq!(res.total, ids.len() as i64);
            assert_eq!(res.kind_counts["pdf"], res.total);
        }
    }
    let filtered = index
        .search(&request("合同 invoice name:résumé ext:pdf >10b after:2025"))
        .unwrap();
    assert_eq!(filtered.total, 0);
}

/// cargo test --locked --release -j 1 -p lumen-core --test ranking -- --ignored --exact ranking_latency --nocapture --test-threads=1
#[test]
#[ignore]
fn ranking_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("ranking.db")).unwrap();
    seed(&index);
    let mut top = 0;
    let mut rr = 0.0;
    for &(query, preferred, other) in CASES {
        let res = index.search_measured(&request(query), false).unwrap().0;
        assert!(res.hits.iter().any(|f| f.name == other));
        let pos = res.hits.iter().take(5).position(|h| h.name == preferred);
        top += usize::from(pos == Some(0));
        if let Some(pos) = pos {
            rr += 1.0 / (pos + 1) as f64;
        }
    }
    println!(
        "quality top1={top}/{} mrr5={:.3}",
        CASES.len(),
        rr / CASES.len() as f64
    );
    let start = index.file_count().unwrap();
    let files: Vec<_> = (start..10_000)
        .map(|i| {
            let label = [
                "report",
                "reporting",
                "備忘-報告",
                "年度報告書",
                "发票",
                "发票夹",
                "invoice",
                "draft",
            ][i as usize % 8];
            file(&format!("{label}-{:03}-{i}.pdf", i % 127), i)
        })
        .collect();
    index.insert_files(&files).unwrap();
    assert_eq!(index.file_count().unwrap(), 10_000);
    index
        .conn()
        .execute_batch("INSERT INTO opens SELECT id, 1, unixepoch() FROM files WHERE id%37=0;")
        .unwrap();
    for query in [
        "report",
        "name:report",
        "发票",
        "檔名：報告",
        "report 042",
        "missing-term",
    ] {
        let req = request(query);
        let search = || index.search_measured(&req, false).unwrap().0;
        let reference = search();
        assert_eq!(reference.total == 0, query == "missing-term");
        assert_eq!(reference.hits.len(), 8.min(reference.total as usize));
        let mut samples = [0; 21];
        for elapsed in &mut samples {
            let start = Instant::now();
            let found = search();
            *elapsed = start.elapsed().as_nanos();
            assert_eq!(found.total, reference.total);
            assert_eq!(found.kind_counts, reference.kind_counts);
            assert_eq!(found.hits, reference.hits);
        }
        samples.sort_unstable();
        println!(
            "query={query:?} total={} p50_us={:.1} p95_us={:.1}",
            reference.total,
            samples[10] as f64 / 1000.0,
            samples[19] as f64 / 1000.0
        );
    }
}
