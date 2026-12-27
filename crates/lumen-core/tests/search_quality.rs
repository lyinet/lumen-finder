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
