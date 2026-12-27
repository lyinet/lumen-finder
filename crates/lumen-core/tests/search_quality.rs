//! Cross-mode search contracts, independent of the macOS language models.
use lumen_core::index::NewFile;
use lumen_core::*;
use std::path::Path;
use std::sync::{atomic::AtomicBool, Arc};

fn file(path: &str, size: i64, mtime: i64) -> NewFile {
    let p = Path::new(path);
    let name = nfc(p.file_name().unwrap().to_str().unwrap()).into_owned();
    let ext = p.extension().unwrap().to_str().unwrap().to_lowercase();
    NewFile {
        path: path.into(),
        name_py: name_key(&name),
        name,
        parent: p.parent().unwrap().to_str().unwrap().into(),
        kind: Kind::from_ext(&ext).unwrap(),
        ext,
        size,
        mtime,
        ctime: mtime,
        cloud: false,
    }
}

fn names(index: &Index, query: &str) -> Vec<String> {
    let req = SearchRequest {
        query: query.into(),
        ..Default::default()
    };
    index.search(&req).unwrap().hits.into_iter().map(|h| h.name).collect()
}

#[test]
fn multiword_fts_intersection_keeps_only_rows_matching_every_word() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("intersection.db")).unwrap();
    index
        .insert_files(&[
            file("/Docs/合同 invoice.pdf", 10, 1),
            file("/Docs/合同 draft.pdf", 20, 2),
            file("/Docs/invoice copy.txt", 30, 3),
            file("/Docs/notes.pdf", 40, 4),
            file("/Docs/合同 resume.pdf", 50, 5),
            file("/Docs/invoice only.pdf", 60, 6),
            file("/Docs/resume.pdf", 70, 7),
        ])
        .unwrap();
    // Row 1 overlaps both sources, 2 and 3 match across sources in opposite
    // directions, and 4 matches only the second word via the body.
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body) VALUES
                (1,1,10,'合同 invoice'), (2,2,20,'invoice'), (3,3,30,'合同'), (4,4,40,'invoice');
             INSERT INTO content_fts(rowid,toks) VALUES
                (1,'合同 invoice'), (2,'invoice'), (3,'合同'), (4,'invoice');",
        )
        .unwrap();
    let req = SearchRequest {
        query: "合同 invoice".into(),
        sort: Sort::Recent,
        ..Default::default()
    };
    let found = index.search(&req).unwrap();
    assert_eq!(found.total, 3);
    assert_eq!(found.kind_counts["pdf"], 2);
    assert_eq!(found.kind_counts["document"], 1);
    assert_eq!(
        found.hits.iter().map(|h| h.id).collect::<Vec<_>>(),
        [3, 2, 1]
    );
    let filtered = index
        .search(&SearchRequest {
            query: "invoice 合同 kind:pdf".into(),
            ..req.clone()
        })
        .unwrap();
    assert_eq!(filtered.total, 2);
    assert_eq!(filtered.kind_counts, found.kind_counts);
    let names_only = index
        .search(&SearchRequest {
            names_only: true,
            ..req.clone()
        })
        .unwrap();
    assert_eq!(names_only.total, 1);
    assert_eq!(names_only.hits[0].name, "合同 invoice.pdf");
    assert_eq!(
        names(&index, "合同 invoice in:docs ext:pdf >15b"),
        ["合同 draft.pdf"]
    );
    assert_eq!(names(&index, "合同 name:résumé"), ["合同 resume.pdf"]);
    assert_eq!(names(&index, "合同 invoice dr"), ["合同 draft.pdf"]);

    // A pending CJK update forces instr() for 合同 while keeping body hits.
    index
        .conn()
        .execute("INSERT INTO cjk_pending VALUES (1)", [])
        .unwrap();
    let pending = index.search(&req).unwrap();
    assert_eq!(pending.total, found.total);
    assert_eq!(pending.kind_counts, found.kind_counts);
    assert_eq!(
        pending.hits.iter().map(|h| h.id).collect::<Vec<_>>(),
        [3, 2, 1]
    );
}

#[test]
fn names_pinyin_folders_and_unicode_have_distinct_scopes() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    index
        .insert_files(&[
            file("/Docs/年终总结.key", 1, 1),
            file("/nzzj/annual.key", 1, 2),
            file("/合同/receipt.pdf", 1, 3),
            file("/Docs/劳动合同.pdf", 1, 1),
            file("/Docs/Re\u{301}sume\u{301}.pdf", 1, 1),
            file("/Docs/resume-latest.pdf", 1, 5),
            file("/Docs/my resume.pdf", 1, 6),
            file("/Résumé/letter.pdf", 1, 7),
            file("/Docs/がぎ.txt", 1, 2),
            file("/Docs/かき.txt", 1, 3),
            file("/Docs/План.txt", 1, 4),
        ])
        .unwrap();
    assert_eq!(names(&index, "NZZJ"), ["年终总结.key", "annual.key"]);
    for query in ["name:nzzj", "檔名：nianzhong", "名:年终总结"] {
        assert_eq!(names(&index, query), ["年终总结.key"], "{query}");
    }
    assert_eq!(names(&index, "合同"), ["劳动合同.pdf", "receipt.pdf"]);
    assert_eq!(names(&index, "name:ht"), ["劳动合同.pdf"]);
    assert_eq!(names(&index, "name:合同"), ["劳动合同.pdf"]);
    assert_eq!(names(&index, "in:合同"), ["receipt.pdf"]);
    assert_eq!(names(&index, "劳动"), ["劳动合同.pdf"]);
    for query in ["name:resume", "name:RÉSUMÉ", "文件名：Re\u{301}sume\u{301}"] {
        assert_eq!(
            names(&index, query),
            ["Résumé.pdf", "resume-latest.pdf", "my resume.pdf"]
        );
    }
    assert_eq!(names(&index, "か\u{3099}ぎ"), ["がぎ.txt"]);
    assert_eq!(names(&index, "пл"), ["План.txt"]);
    assert!(names(&index, "\u{301}").is_empty());
}

#[test]
fn exact_initials_beat_prefixes_and_substrings() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("keys.db")).unwrap();
    index
        .insert_files(&[
            file("/Docs/年终总结.key", 1, 1),
            file("/Docs/年终总结-草稿.key", 1, 2),
            file("/Docs/2024年终总结.key", 1, 3),
        ])
        .unwrap();
    for q in ["nzzj", "NZZJ", "nianzhongzongjie"] {
        assert_eq!(
            names(&index, q),
            ["年终总结.key", "年终总结-草稿.key", "2024年终总结.key"]
        );
    }
}

#[test]
fn size_dates_and_repeated_filters_obey_their_boundaries() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    let day = 1_709_164_800; // 2024-02-29 00:00 UTC
    index
        .insert_files(&[
            file("/A B/first.pdf", 1023, day - 1),
            file("/A B/start.pdf", 1024, day),
            file("/A B/end.pdf", 1025, day + 86399),
            file("/A B/next.txt", 1026, day + 86400),
        ])
        .unwrap();
    assert_eq!(names(&index, ">1kb kind:pdf"), ["end.pdf"]);
    assert_eq!(names(&index, "<1KB"), ["first.pdf"]);
    assert_eq!(names(&index, ">=1k <=1024b"), ["start.pdf"]);
    assert_eq!(names(&index, ">1023.5 <1024.5"), ["start.pdf"]);
    assert_eq!(names(&index, ">1kb >1 <1026 <1gb"), ["end.pdf"]);
    assert_eq!(
        names(&index, "after:2024-02-29 after:2023 before:2024-02 before:2025"),
        ["end.pdf", "start.pdf"]
    );
    assert_eq!(
        names(
            &index,
            "在：“A B” 之後:2024/02/29 之前:2024.02.29 類型：PDF 副檔名:.PDF"
        ),
        ["end.pdf", "start.pdf"]
    );
    for invalid in [
        "after:2023-02-29",
        "before:2024-02-30",
        "before:2024-04-31",
        "after:2024-02-01-01",
    ] {
        assert!(names(&index, invalid).is_empty(), "{invalid}");
    }
}

#[test]
fn all_name_terms_outrank_a_partial_title_and_body_in_either_order() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    std::fs::create_dir(&root).unwrap();
    for (name, body) in [
        ("old budget plan.txt", "notes"),
        ("budget.txt", "plan"),
        ("other.txt", "budget plan"),
    ] {
        let path = root.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::File::open(&path).unwrap().sync_all().unwrap();
    }
    let cfg = Config {
        roots: vec![root],
        include_cloud_storage: false,
        include_icloud: false,
        include_external: false,
        ..Default::default()
    };
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    for query in ["budget plan", "plan budget"] {
        assert_eq!(names(&index, query), ["old budget plan.txt", "budget.txt", "other.txt"]);
    }
    assert_eq!(names(&index, "budget name:plan"), ["old budget plan.txt"]);
    index.set_content_search(false);
    assert_eq!(names(&index, "budget plan"), ["old budget plan.txt"]);
}

#[test]
fn filter_only_and_ranked_pages_use_stable_ties() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    let rows: Vec<_> = (0..40).map(|i| file(&format!("/Docs/plan-{i:02}.pdf"), 1, 1)).collect();
    index.insert_files(&rows).unwrap();
    for sort in [Sort::Relevance, Sort::Largest, Sort::Recent, Sort::Oldest, Sort::Name] {
        for q in ["kind:pdf", "plan kind:pdf"] {
            let page = |limit, offset| {
                let req = SearchRequest {
                    query: q.into(),
                    sort,
                    limit,
                    offset,
                    ..Default::default()
                };
                index
                    .search(&req)
                    .unwrap()
                    .hits
                    .into_iter()
                    .map(|h| h.id)
                    .collect::<Vec<_>>()
            };
            let all = page(80, 0);
            assert_eq!(all, (1..=40).collect::<Vec<_>>(), "{q}, {sort:?}");
            assert_eq!(page(8, 0), all[..8]);
            assert_eq!(page(30, 8), all[8..38]);
        }
    }
}

#[test]
fn ranked_pages_keep_late_matches_and_count_all_kinds() {
    let tmp = tempfile::tempdir().unwrap();
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    index
        .insert_files(&[
            file("/Docs/plan-C.pdf", 40, 30),
            file("/Docs/plan-A.pdf", 20, 40),
            file("/More/Plan-A.pdf", 20, 40),
            file("/Docs/plan-B.pdf", 50, 10),
            file("/Docs/plan.pdf", 10, 15),
            file("/Docs/x-plan.pdf", 60, 100),
            file("/Docs/plan.txt", 70, 200),
            file("/Docs/other.pdf", 80, 300),
            file("/Docs/plan-D.pdf", 20, 40),
        ])
        .unwrap();
    // Recent opens break relevance ties. A stale open must have no effect.
    index
        .conn()
        .execute_batch(
            "INSERT INTO opens(id, count, last) VALUES
                (1, 3, unixepoch() - 60), (4, 3, unixepoch() - 120),
                (2, 1, unixepoch()), (9, 99, 1);",
        )
        .unwrap();

    for (sort, expected) in [
        (Sort::Relevance, [5, 1, 4, 2, 3, 9, 6]),
        (Sort::Recent, [6, 2, 3, 9, 1, 5, 4]),
        (Sort::Oldest, [4, 5, 1, 2, 3, 9, 6]),
        (Sort::Largest, [6, 4, 1, 2, 3, 9, 5]),
        (Sort::Name, [2, 3, 4, 1, 9, 5, 6]),
    ] {
        for offset in [0, 1, 3, 6, 7, 8, usize::MAX - 3, usize::MAX] {
            let result = index
                .search(&SearchRequest {
                    query: "plan".into(),
                    kinds: vec![Kind::Pdf],
                    sort,
                    offset,
                    limit: 3,
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(result.total, 7);
            assert_eq!(result.kind_counts["pdf"], 7);
            assert_eq!(result.kind_counts["document"], 1);
            let ids: Vec<_> = result.hits.iter().map(|hit| hit.id).collect();
            let page: Vec<_> = expected.iter().copied().skip(offset).take(3).collect();
            assert_eq!(ids, page, "{sort:?}, offset={offset}");
        }
    }
}

struct Model;
impl Embedder for Model {
    fn embed(&self, items: &[(semantic::Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        // Query text must reach the model without filters. A tied similarity
        // makes a name match compete with a description from a document.
        Ok(items
            .iter()
            .map(|(_, text)| {
                (!text.contains(':') && !text.contains('：') && !text.contains('>')).then(|| vec![1.0, 0.0])
            })
            .collect())
    }
}

#[test]
fn semantic_filters_apply_before_limit_and_tied_titles_beat_body_hits() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    std::fs::create_dir_all(root.join("Snow day")).unwrap();
    for name in [
        "wrong.txt",
        "Snow day/notes.txt",
        "Snow day/snow.txt",
        "Snow day/snow.md",
    ] {
        let p = root.join(name);
        std::fs::write(&p, "snow trip").unwrap();
        std::fs::File::open(&p).unwrap().sync_all().unwrap();
    }
    let cfg = Config {
        roots: vec![root],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Default::default()
    };
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_embedder(Some(Arc::new(Model)));
    assert_eq!(
        index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap()
            .embedded,
        4
    );
    let ask = |query: &str, limit| {
        let req = SemanticRequest {
            query: query.into(),
            kinds: vec![],
            limit,
        };
        semantic_search(&index, &req)
            .unwrap()
            .hits
            .into_iter()
            .map(|h| h.file.name)
            .collect::<Vec<_>>()
    };
    let q = r#"snow in:"Snow day" 類型：文件 ext:txt >8b after:1970"#;
    assert_eq!(ask(q, 1), ["snow.txt"]);
    assert_eq!(ask(q, 20), ["snow.txt", "notes.txt"]);
    assert_eq!(ask("snow name:notes", 1), ["notes.txt"]);
    assert!(ask("snow kind:pdf", 20).is_empty());
    assert!(ask("snow before:1970", 20).is_empty());
    assert!(ask("snow >9b", 20).is_empty());
    assert!(ask("snow cloud:any", 20).is_empty());
    set_embedder(None);
}

struct HybridChineseModel;

impl Embedder for HybridChineseModel {
    fn embed(&self, items: &[(semantic::Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        Ok(items
            .iter()
            .map(|(_, text)| {
                let v = if text.contains("租房合同") {
                    vec![0.90, 0.435, 0.0, 0.0]
                } else if text.contains("合同归档") {
                    vec![0.98, 0.199, 0.0, 0.0]
                } else {
                    vec![0.05, 0.99, 0.0, 0.0]
                };
                Some(v)
            })
            .collect())
    }
}

#[test]
fn hybrid_keyword_weight_rescues_an_exact_chinese_title() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    std::fs::create_dir(&root).unwrap();
    for name in ["租房合同.pdf", "合同归档.pdf", "旅行照片.jpg"] {
        let path = root.join(name);
        std::fs::write(&path, b"fixture").unwrap();
    }
    let cfg = Config { roots: vec![root], content_search: false, ..Default::default() };
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_embedder(Some(Arc::new(HybridChineseModel)));
    index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    let result = semantic_search(&index, &SemanticRequest { query: "租房合同".into(), limit: 3, ..Default::default() }).unwrap();
    set_embedder(None);
    assert_eq!(result.hits.first().map(|h| h.file.name.as_str()), Some("租房合同.pdf"));
    assert!(result.hits[0].score > result.hits[1].score);
}

struct CacheRefreshModel;

impl Embedder for CacheRefreshModel {
    fn embed(&self, items: &[(semantic::Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        Ok(items
            .iter()
            .map(|(_, text)| {
                let v = if text == "target" {
                    vec![1.0, 0.0, 0.0, 0.0]
                } else if text.contains("old") {
                    vec![0.90, 0.435, 0.0, 0.0]
                } else {
                    vec![0.98, 0.199, 0.0, 0.0]
                };
                Some(v)
            })
            .collect())
    }
}

#[test]
fn semantic_cache_reloads_metadata_after_same_count_row_replacement() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("docs");
    std::fs::create_dir(&root).unwrap();
    for name in ["old.txt", "other.txt"] {
        let path = root.join(name);
        std::fs::write(&path, b"fixture").unwrap();
    }
    let cfg = Config { roots: vec![root], ..Default::default() };
    let db = tmp.path().join("index.db");
    let index = Index::open(&db).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_embedder(Some(Arc::new(CacheRefreshModel)));
    index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    let before = semantic_search(&index, &SemanticRequest { query: "target".into(), limit: 2, ..Default::default() }).unwrap();
    assert_eq!(before.hits.first().map(|h| h.file.name.as_str()), Some("other.txt"));

    let old_id: i64 = index
        .conn()
        .query_row("SELECT id FROM files WHERE name = 'old.txt'", [], |r| r.get(0))
        .unwrap();
    let writer = rusqlite::Connection::open(&db).unwrap();
    writer
        .execute(
            "UPDATE files SET name = 'target.txt', name_py = ?1 WHERE id = ?2",
            rusqlite::params![name_key("target.txt"), old_id],
        )
        .unwrap();
    drop(writer);

    let after = semantic_search(&index, &SemanticRequest { query: "target".into(), limit: 2, ..Default::default() }).unwrap();
    set_embedder(None);
    assert_eq!(after.hits.first().map(|h| h.file.name.as_str()), Some("target.txt"));
}

#[test]
fn saved_settings_round_trip_and_invalid_fields_are_isolated() {
    use config::UiLanguage;
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("data/config.json");
    let mut cfg = Config::load(&path);
    assert_eq!(cfg.language, UiLanguage::English);
    assert!(!cfg.scope_needs_review);
    cfg.roots = vec!["/mnt/书籍".into(), "/Volumes/Offline".into()];
    cfg.excluded_paths = vec!["/mnt/书籍/private".into()];
    cfg.excluded_names.push("*.tmp".into());
    cfg.include_hidden = true;
    cfg.hotkey = "Ctrl+Shift+Space".into();
    cfg.quick_panel = false;
    cfg.launch_at_login = true;
    cfg.pause_on_battery = false;
    cfg.background_paused = true;
    for (language, theme, content, semantic) in [
        (UiLanguage::Traditional, "dark", false, true),
        (UiLanguage::Simplified, "light", true, false),
        (UiLanguage::Auto, "auto", false, false),
        (UiLanguage::English, "dark", true, true),
    ] {
        cfg.language = language;
        cfg.theme = theme.into();
        cfg.content_search = content;
        cfg.semantic = semantic;
        cfg.ocr = !content;
        cfg.include_external = semantic;
        cfg.include_icloud = content;
        cfg.include_cloud_storage = false;
        cfg.save(&path).unwrap();
        let loaded = Config::load(&path);
        assert_eq!(
            serde_json::to_value(&loaded).unwrap(),
            serde_json::to_value(&cfg).unwrap()
        );
        assert_eq!(loaded.language, language);
        assert_eq!(loaded.theme, theme);
        assert_eq!((loaded.content_search, loaded.semantic), (content, semantic));
    }
    std::fs::write(
        &path,
        r#"{"language":"zh-TW","theme":"neon","roots":["/mnt/book"],"content_search":null,
        "semantic":"true","include_external":77,"include_icloud":false,"include_cloud_storage":false,"future":42}"#,
    )
    .unwrap();
    let salvaged = Config::load(&path);
    assert_eq!(salvaged.roots, [std::path::PathBuf::from("/mnt/book")]);
    assert_eq!(salvaged.language, UiLanguage::Traditional);
    assert_eq!(salvaged.theme, "auto");
    assert!(!salvaged.content_search && !salvaged.semantic && !salvaged.include_external);
    assert!(!salvaged.scope_needs_review);
    let before = std::fs::read(&path).unwrap();
    for path_value in ["relative", "/chosen/../other", "/bad\0name"] {
        let mut invalid = cfg.clone();
        invalid.excluded_paths.push(path_value.into());
        assert!(invalid.save(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
    assert!(cfg.save(tmp.path()).is_err());
    assert!(tmp.path().is_dir());
}

#[test]
fn damaged_scope_cannot_reenable_text_walk_home_or_sweep_the_index() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("config.json");
    let index = Index::open(tmp.path().join("index.db")).unwrap();
    index.insert_files(&[file("/Docs/retained.pdf", 42, 1)]).unwrap();
    for broken in [
        "",
        "{",
        "null",
        "[]",
        "true",
        r#"{"roots":"bad"}"#,
        r#"{"roots":["relative"]}"#,
        r#"{"roots":["/chosen/../other"]}"#,
        r#"{"roots":["/chosen"],"excluded_paths":["relative"]}"#,
        r#"{"roots":["/chosen"],"excluded_paths":[null]}"#,
        r#"{"roots":["/chosen"],"excluded_names":42}"#,
    ] {
        std::fs::write(&path, broken).unwrap();
        let mut cfg = Config::load(&path);
        assert!(cfg.scope_needs_review, "{broken}");
        assert!(cfg.roots.is_empty() && cfg.effective_roots().is_empty());
        assert!(!cfg.include_external && !cfg.include_cloud_storage && !cfg.include_icloud);
        assert!(!cfg.content_search && !cfg.semantic && !cfg.ocr);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);
        cfg.theme = "dark".into();
        cfg.save(&path).unwrap();
        let reopened = Config::load(&path);
        assert!(reopened.scope_needs_review);
        assert_eq!(reopened.theme, "dark");
        let report = scan(&index, &reopened, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert!(report.cancelled);
        assert_eq!(names(&index, "retained"), ["retained.pdf"]);
    }
    std::fs::write(&path, [0xff, 0xfe]).unwrap();
    assert!(Config::load(&path).scope_needs_review);
    assert!(Config::load(tmp.path()).scope_needs_review);
}

#[test]
fn short_cjk_keeps_fields_snippets_and_counts_with_overlapping_sources() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("short.db")).unwrap();
    index
        .insert_files(&[
            file("/合同/合同.pdf", 50, 1),
            file("/Docs/劳动合同.pdf", 40, 2),
            file("/合同/receipt.txt", 30, 3),
            file("/Docs/notes.txt", 20, 4),
            file("/合/同/合-同.pdf", 10, 5),
            file("/Docs/同合同同.txt", 5, 6),
            file("/Docs/が・ぎ.txt", 10, 7),
            file("/旅行/한글𠀀.txt", 10, 8),
        ])
        .unwrap();
    // The first hit has name, parent and body evidence. The fourth has only body.
    index
        .conn()
        .execute_batch(
            "INSERT INTO content(id,mtime,size,body,ocr) VALUES (1,1,50,'合同',0), (4,4,20,'签订合同',1);
         INSERT INTO content_fts(rowid,toks) VALUES (1,'合同'), (4,'签订 订合 合同');",
        )
        .unwrap();
    assert_eq!(
        names(&index, "合同"),
        ["合同.pdf", "同合同同.txt", "劳动合同.pdf", "receipt.txt", "notes.txt"]
    );
    assert_eq!(names(&index, "名:合同"), ["合同.pdf", "同合同同.txt", "劳动合同.pdf"]);
    assert_eq!(names(&index, "在:合同"), ["receipt.txt", "合同.pdf"]);
    assert_eq!(names(&index, "in:合同 檔名:合同"), ["合同.pdf"]);
    assert_eq!(names(&index, "劳动 同"), ["劳动合同.pdf"]);
    assert_eq!(names(&index, "同同"), ["同合同同.txt"]);
    assert_eq!(names(&index, "が・"), ["が・ぎ.txt"]);
    assert_eq!(names(&index, "・ぎ"), ["が・ぎ.txt"]);
    assert_eq!(names(&index, "글𠀀"), ["한글𠀀.txt"]);
    assert_eq!(names(&index, "𠀀"), ["한글𠀀.txt"]);
    assert!(names(&index, "か・").is_empty());
    let request = SearchRequest {
        query: "合同 kind:document".into(),
        ..Default::default()
    };
    let found = index.search(&request).unwrap();
    assert_eq!(found.total, 3);
    assert_eq!(found.kind_counts.values().sum::<i64>(), 5);
    assert_eq!(found.kind_counts["pdf"], 2);
    let last = found.hits.last().unwrap();
    assert!(last.ocr && last.snippet.as_deref().unwrap().contains("合同"));
    let names_only = SearchRequest {
        names_only: true,
        ..request.clone()
    };
    let expected = index.search(&names_only).unwrap();
    assert_eq!(expected.total, 2);
    index.set_content_search(false);
    assert_eq!(names(&index, "合同 kind:document"), ["同合同同.txt", "receipt.txt"]);
}

#[test]
fn short_cjk_migrates_legacy_rows_and_never_reuses_deleted_tokens() {
    check_cjk_recovery(false);
}

#[test]
fn missing_cjk_table_invalidates_stale_progress_before_recreation() {
    check_cjk_recovery(true);
}

fn check_cjk_recovery(stale: bool) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("legacy.db");
    {
        let index = Index::open(&db).unwrap();
        index.insert_files(&[file("/旅行/合同.pdf", 30, 1)]).unwrap();
        index
            .conn()
            .execute_batch(
                "DROP TRIGGER files_cjk_ai; DROP TRIGGER files_cjk_au; DROP TRIGGER files_cjk_ad;
             DROP TABLE files_cjk; DROP TABLE cjk_pending;",
            )
            .unwrap();
        if stale {
            index
                .conn()
                .execute_batch("INSERT INTO meta(key, value) VALUES ('cjk_at', '1')")
                .unwrap();
        } else {
            index
                .conn()
                .execute_batch("DELETE FROM meta WHERE key IN ('cjk_at','cjk_v1')")
                .unwrap();
        }
    }
    let index = Index::open(&db).unwrap();
    // A missing auxiliary table also invalidates a stale ready flag and cursor.
    assert_eq!(names(&index, "合同 in:旅行"), ["合同.pdf"]);
    let postings = |term: &str| -> i64 {
        index
            .conn()
            .query_row("SELECT count(*) FROM files_cjk WHERE files_cjk MATCH ?1", [term], |r| {
                r.get(0)
            })
            .unwrap()
    };
    assert_eq!(postings("合同"), 0, "opening must not scan legacy files");
    index.insert_files(&[file("/Docs/档案.txt", 20, 2)]).unwrap();
    assert_eq!(postings("合同"), 1);
    assert_eq!(postings("旅行"), 1);
    // A legacy writer updates the row without running the Rust batch. The
    // trigger invalidates stale tokens, and searches include the pending row.
    index
        .conn()
        .execute_batch("UPDATE files SET name='合約.pdf', parent='/假期' WHERE id=1")
        .unwrap();
    assert!(names(&index, "合同").is_empty());
    assert_eq!(names(&index, "合約 in:假期"), ["合約.pdf"]);
    index.insert_files(&[]).unwrap();
    assert_eq!(postings("合約"), 1);
    assert_eq!(postings("旅行"), 0);
    index.conn().execute_batch("DELETE FROM files").unwrap();
    index.insert_files(&[file("/Docs/会议.txt", 20, 4)]).unwrap();
    assert!(names(&index, "合約").is_empty());
    assert_eq!(postings("会议"), 1);
    index.reset().unwrap();
    index.insert_files(&[file("/Docs/other.txt", 20, 5)]).unwrap();
    assert!(names(&index, "会议").is_empty());
}
