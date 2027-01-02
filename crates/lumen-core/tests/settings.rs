use lumen_core::{config::UiLanguage, Config, RecentFile, SavedSearch, UserCollection};
use std::{fs, hint::black_box, time::Instant};

fn settings(count: usize) -> Config {
    let mut cfg = Config {
        roots: vec!["/Documents".into()],
        ..Config::default()
    };
    for i in 0..count {
        cfg.excluded_names.push(format!("Cache-{i}"));
        cfg.saved_searches.push(SavedSearch {
            id: format!("search-{i}"),
            name: format!("账单 {i}"),
            query: format!("invoice \"{i}\" after:2025"),
            kinds: vec!["pdf".into()],
            sort: "recent".into(),
            semantic: i % 2 == 0,
            pinned: false,
            pin_order: None,
            ..SavedSearch::default()
        });
        cfg.user_collections.push(UserCollection {
            id: format!("collection-{i}"),
            name: format!("檔案 {i}"),
            query: format!("project-{i}"),
            kinds: vec!["document".into(), "pdf".into()],
            sort: "name".into(),
            group: None,
            semantic: false,
            pinned: false,
        });
    }
    cfg
}

#[test]
fn favorites_preserve_exact_paths_and_skip_malformed_entries() {
    use serde_json::json;
    let legacy: Config = serde_json::from_value(json!({"theme": "dark"})).unwrap();
    assert!(legacy.favorites.is_empty());
    let invalid: Config = serde_json::from_value(json!({
        "theme": "light", "favorites": {"path": "/virtual/one"}
    }))
    .unwrap();
    assert_eq!(invalid.theme, "light");
    assert!(invalid.favorites.is_empty());

    let mut raw = json!({
        "roots": ["/virtual"], "theme": "dark", "language": "zh-TW",
        "recent_files": [{"path": "/virtual/r", "openCount": 2, "lastOpened": 3}],
        "favorites": [
            "/virtual/A", null, 0, {}, false, ["/bad"], "/", "relative", "/virtual/A",
            "/virtual/.", "/virtual/../x", "/x//y", "/x/", "/x\0y", "/virtual/a",
            "/Volumes/Offline/報告 ", "/virtual/other/A"
        ]
    });
    let cfg: Config = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(cfg.theme, "dark");
    assert_eq!(cfg.language, UiLanguage::Traditional);
    assert_eq!(cfg.recent_files[0].open_count, 2);
    assert_eq!(
        cfg.favorites,
        [
            "/virtual/A",
            "/virtual/a",
            "/Volumes/Offline/報告 ",
            "/virtual/other/A"
        ]
    );
    raw["favorites"]
        .as_array_mut()
        .unwrap()
        .extend((0..110).map(|i| json!(format!("/virtual/{i}"))));
    let full: Config = serde_json::from_value(raw).unwrap();
    assert_eq!(full.favorites.len(), 100);
    assert_eq!(full.favorites.last().unwrap(), "/virtual/95");
}

#[test]
fn favorites_groups_survive_load_without_reordering_or_reviving_paths() {
    use lumen_core::config::FavoriteGroup;
    use serde_json::json;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut data = json!({"roots":["/virtual"], "favorites":["/virtual/b", "/virtual/a"]});
    fs::write(&path, data.to_string()).unwrap();
    let legacy = Config::load(&path);
    assert!(legacy.favorite_groups.is_empty());
    assert_eq!(legacy.favorites, ["/virtual/b", "/virtual/a"]);

    data["favorite_groups"] = json!([
        {"name":"  One ", "paths":["/virtual/a", "/virtual/a", "/virtual/gone"]},
        null,
        {"name":"One", "paths":["/virtual/b"]},
        {"name":" ", "paths":["/virtual/b"]},
        {"name":"Two", "paths":["/virtual/a"]},
    ]);
    fs::write(&path, data.to_string()).unwrap();
    let config = Config::load(&path);
    assert_eq!(config.favorites, legacy.favorites);
    assert_eq!(
        config.favorite_groups,
        [
            FavoriteGroup {
                name: "One".into(),
                paths: vec!["/virtual/a".into()]
            },
            FavoriteGroup {
                name: "Two".into(),
                paths: vec![]
            },
        ]
    );
    config.save(&path).unwrap();
    assert_eq!(Config::load(&path).favorite_groups, config.favorite_groups);
}

#[test]
fn recent_files_clean_individual_entries_and_keep_the_latest_fifty() {
    use serde_json::json;
    let legacy: Config = serde_json::from_value(json!({"roots": []})).unwrap();
    assert!(legacy.recent_files.is_empty());
    let mut cfg: Config = serde_json::from_value(json!({
        "roots": ["/virtual"],
        "theme": "dark",
        "recent_files": [
            null, 123, {}, ["/bad", 2, 3],
            {"path": "/virtual/a", "openCount": 1, "lastOpened": 1},
            {"path": "relative", "openCount": 1, "lastOpened": 2},
            {"path": "/virtual/../x", "openCount": 1, "lastOpened": 2},
            {"path": "/bad", "openCount": "2", "lastOpened": 2},
            {"path": "/bad", "openCount": 0, "lastOpened": 2},
            {"path": "/bad", "openCount": 1, "lastOpened": 0},
            {"path": "/bad", "openCount": 1, "lastOpened": 8640000000000001_u64},
            {"path": "/virtual/b", "openCount": 3, "lastOpened": 2},
            {"path": "/virtual/a", "openCount": 7, "lastOpened": 3}
        ]
    }))
    .unwrap();
    assert_eq!(cfg.theme, "dark");
    assert_eq!(cfg.recent_files.len(), 2);
    let files = &mut cfg.recent_files;
    assert_eq!(files[0].path, "/virtual/a");
    assert_eq!(files[0].open_count, 7);
    RecentFile::record(files, "/virtual/b".into(), 3);
    assert_eq!(files[0].path, "/virtual/b");
    assert_eq!(files[0].open_count, 4);
    for i in 4..=60 {
        RecentFile::record(files, format!("/virtual/{i}"), i);
    }
    assert_eq!(files.len(), 50);
    assert_eq!(files[0].last_opened, 60);
    assert_eq!(files[49].last_opened, 11);
    let mut raw = serde_json::to_value(&cfg).unwrap();
    let list = raw["recent_files"].as_array_mut().unwrap();
    list.reverse();
    list.push(json!({"path": "/virtual/61", "openCount": 1, "lastOpened": 61}));
    let restored: Config = serde_json::from_value(raw).unwrap();
    assert_eq!(restored.recent_files.len(), 50);
    assert_eq!(restored.recent_files[0].path, "/virtual/61");
    assert_eq!(restored.recent_files[49].last_opened, 12);
}

#[test]
fn recent_pin_order_migrates_and_survives_reopening() {
    let mut cfg: Config = serde_json::from_value(serde_json::json!({
        "roots": [],
        "recent_files": [
            {"path": "/a", "openCount": 2, "lastOpened": 6, "pinned": true},
            {"path": "/b", "openCount": 1, "lastOpened": 5, "pinned": true, "pinOrder": "bad"},
            {"path": "/c", "openCount": 1, "lastOpened": 4, "pinned": true, "pinOrder": 0},
            {"path": "/d", "openCount": 1, "lastOpened": 3, "pinned": true, "pinOrder": 0},
            {"path": "/e", "openCount": 1, "lastOpened": 2, "pinOrder": 2}
        ]
    }))
    .unwrap();
    let ranks = |cfg: &Config| {
        cfg.recent_files
            .iter()
            .map(|f| f.pin_order)
            .collect::<Vec<_>>()
    };
    assert_eq!(ranks(&cfg), [Some(2), Some(3), Some(0), Some(1), None]);
    RecentFile::record(&mut cfg.recent_files, "/b".into(), 7);
    let json = serde_json::to_value(cfg).unwrap();
    assert_eq!(json["recent_files"][0]["pinOrder"], 3);
    assert!(json["recent_files"][4].get("pinOrder").is_none());
    let loaded: Config = serde_json::from_value(json).unwrap();
    assert_eq!(loaded.recent_files[0].path, "/b");
    assert_eq!(ranks(&loaded), [Some(3), Some(2), Some(0), Some(1), None]);
}

#[test]
fn recent_file_pins_survive_reopening_but_not_history_eviction() {
    let mut cfg: Config = serde_json::from_value(serde_json::json!({
        "roots": [],
        "recent_files": [
            {"path": "/virtual/a", "openCount": 2, "lastOpened": 5, "pinned": true},
            {"path": "/virtual/b", "openCount": 1, "lastOpened": 6, "pinned": "true"},
            {"path": "relative", "openCount": 1, "lastOpened": 7, "pinned": true}
        ]
    }))
    .unwrap();
    assert_eq!(cfg.recent_files.len(), 2);
    assert!(!cfg.recent_files[0].pinned);
    assert!(cfg.recent_files[1].pinned);
    RecentFile::record(&mut cfg.recent_files, "/virtual/a".into(), 7);
    let json = serde_json::to_value(cfg).unwrap();
    assert!(json["recent_files"][1].get("pinned").is_none());
    let mut restored: Config = serde_json::from_value(json).unwrap();
    let files = &mut restored.recent_files;
    assert!(files[0].pinned);
    assert_eq!(files[0].open_count, 3);
    for i in 8..=57 {
        RecentFile::record(files, format!("/virtual/{i}"), i);
    }
    assert!(!files.iter().any(|file| file.pinned));
    RecentFile::record(files, "/virtual/a".into(), 58);
    assert!(!files[0].pinned);
}

#[test]
fn legacy_defaults_and_exclusions_survive_a_preference_edit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    fs::write(&path, "{}").unwrap();
    let mut cfg = Config::load(&path);
    assert_eq!(
        serde_json::to_value(&cfg).unwrap(),
        serde_json::to_value(Config::default()).unwrap()
    );
    assert_eq!(cfg.language, UiLanguage::English);
    cfg.roots.clear();
    cfg.excluded_names.clear();
    cfg.save(&path).unwrap();
    let mut cfg = Config::load(&path);
    assert!(cfg.roots.is_empty() && cfg.excluded_names.is_empty());
    cfg.excluded_names = [" .git ", ".git", "*.log", ".git", " 研究 "]
        .map(String::from)
        .to_vec();
    cfg.language = UiLanguage::Traditional;
    cfg.save(&path).unwrap();
    assert_eq!(cfg.excluded_names[0], " .git ");
    let restored = Config::load(&path);
    assert_eq!(restored.excluded_names, [".git", "*.log", ".git", "研究"]);
    assert_eq!(restored.language, UiLanguage::Traditional);
    let before = fs::read(&path).unwrap();
    assert_eq!(before, serde_json::to_vec(&restored).unwrap());
    cfg.excluded_names.push("bad/path".into());
    assert!(cfg.save(&path).is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn editing_a_preference_preserves_the_scan_guard_and_saved_rules() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut legacy = settings(2);
    legacy.saved_searches[1].last_used_at = 1_800_000_000_500;
    legacy.saved_searches[1].use_count = 9;
    legacy.roots = vec!["relative".into()];
    fs::write(&path, serde_json::to_vec_pretty(&legacy).unwrap()).unwrap();
    let mut cfg = Config::load(&path);
    assert!(cfg.scope_needs_review);
    cfg.language = UiLanguage::Simplified;
    cfg.save(&path).unwrap();
    cfg.save(&path).unwrap();
    let reopened = Config::load(&path);
    assert_eq!(reopened.language, UiLanguage::Simplified);
    assert!(reopened.scope_needs_review && reopened.roots.is_empty());
    assert!(!reopened.content_search && !reopened.ocr && !reopened.semantic);
    assert_eq!(reopened.saved_searches, legacy.saved_searches);
    assert_eq!(reopened.user_collections, legacy.user_collections);
}

#[test]
fn recovery_keeps_independent_lists_and_protects_the_scope() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut cfg = settings(32);
    cfg.language = UiLanguage::Traditional;
    let mut json = serde_json::to_value(&cfg).unwrap();
    json["auto_update"] = "bad".into();
    json["excluded_paths"] = false.into();
    for broken in ["neither", "saved_searches", "user_collections"] {
        let mut input = json.clone();
        if broken != "neither" {
            input[broken][31]["kinds"] = false.into();
        }
        fs::write(&path, serde_json::to_vec(&input).unwrap()).unwrap();
        let restored = Config::load(&path);
        assert_eq!(restored.language, cfg.language);
        assert!(restored.scope_needs_review && restored.roots.is_empty());
        assert!(!restored.auto_update && !restored.ocr && !restored.content_search);
        if broken == "saved_searches" {
            assert!(restored.saved_searches.is_empty());
        } else {
            assert_eq!(restored.saved_searches, cfg.saved_searches);
        }
        if broken == "user_collections" {
            assert!(restored.user_collections.is_empty());
        } else {
            assert_eq!(restored.user_collections, cfg.user_collections);
        }
    }
}

#[test]
fn settings_accept_a_bom_but_reject_invalid_utf8_even_in_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let prefix = "\u{feff}{\"language\":\"zh\",\"extra\":\"";
    let mut input = format!("{prefix}檔\"}}").into_bytes();
    fs::write(&path, &input).unwrap();
    assert_eq!(Config::load(&path).language, UiLanguage::Simplified);
    input[prefix.len()] = 0xff;
    fs::write(&path, input).unwrap();
    assert!(Config::load(&path).scope_needs_review);
}

#[test]
fn pause_save_rolls_back_on_failure_and_repairs_a_missing_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut cfg = settings(32);
    cfg.save_background_paused(&path, true).unwrap();
    assert!(Config::load(&path).background_paused);
    // Replacing an existing directory fails even when running as root.
    let invalid = dir.path().join("directory");
    fs::create_dir(&invalid).unwrap();
    assert!(cfg.save_background_paused(&invalid, false).is_err());
    assert!(cfg.background_paused);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    fs::remove_file(&path).unwrap();
    cfg.save_background_paused(&path, true).unwrap();
    assert_eq!(
        serde_json::to_value(Config::load(&path)).unwrap(),
        serde_json::to_value(&cfg).unwrap()
    );
    cfg.save_background_paused(&path, false).unwrap();
    assert!(!Config::load(&path).background_paused);
}

#[cfg(unix)]
#[test]
fn repeated_save_checks_current_bytes_and_preserves_atomic_replacement() {
    use std::os::unix::fs::{symlink, MetadataExt};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut cfg = settings(3);
    cfg.save(&path).unwrap();
    let original = fs::File::open(&path).unwrap();
    let inode = original.metadata().unwrap().ino();
    cfg.save(&path).unwrap();
    assert_eq!(fs::metadata(&path).unwrap().ino(), inode);

    // A different writer can replace a preference with one of the same length.
    let mut other = cfg.clone();
    other.language = UiLanguage::Simplified;
    other.save(&path).unwrap();
    assert_ne!(fs::metadata(&path).unwrap().ino(), inode);
    assert_eq!(
        fs::metadata(&path).unwrap().len(),
        original.metadata().unwrap().len()
    );
    assert_eq!(Config::load(&path).language, UiLanguage::Simplified);
    cfg.save(&path).unwrap();
    assert_eq!(Config::load(&path).language, UiLanguage::English);

    let link = dir.path().join("alias.json");
    symlink(&path, &link).unwrap();
    cfg.save(&link).unwrap();
    assert!(!link.is_symlink());
    fs::remove_file(&path).unwrap();
    cfg.language = UiLanguage::Traditional;
    cfg.save(&path).unwrap();
    assert_eq!(Config::load(&path).language, UiLanguage::Traditional);
}

#[test]
#[ignore = "short on-disk settings benchmark"]
fn settings_latency() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let damaged = dir.path().join("damaged.json");
    for count in [0, 100] {
        let mut cfg = settings(count);
        cfg.save(&path).unwrap();
        let mut input = serde_json::to_value(&cfg).unwrap();
        input["auto_update"] = "bad".into();
        fs::write(&damaged, serde_json::to_vec(&input).unwrap()).unwrap();
        let recovered = Config::load(&damaged);
        assert!(!recovered.auto_update);
        assert_eq!(recovered.saved_searches, cfg.saved_searches);
        assert_eq!(recovered.user_collections, cfg.user_collections);
        let reads = if count == 0 { 128 } else { 8 };
        let mut samples = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
        for round in 0..=7 {
            let [read, recover] = [&path, &damaged].map(|file| {
                let start = Instant::now();
                for _ in 0..reads {
                    black_box(Config::load(file));
                }
                start.elapsed() / reads
            });
            let paused = !cfg.background_paused;
            let start = Instant::now();
            cfg.save_background_paused(&path, paused).unwrap();
            let changed = start.elapsed();
            assert_eq!(Config::load(&path).background_paused, paused);
            let start = Instant::now();
            cfg.save_background_paused(&path, paused).unwrap();
            let repeated = start.elapsed();
            assert_eq!(
                serde_json::to_value(Config::load(&path)).unwrap(),
                serde_json::to_value(&cfg).unwrap()
            );
            if round > 0 {
                for (group, time) in samples.iter_mut().zip([read, recover, changed, repeated]) {
                    group.push(time);
                }
            }
        }
        let medians = samples.map(|mut group| {
            group.sort_unstable();
            group[group.len() / 2]
        });
        eprintln!(
            "count={count} bytes={} read/recover/changed/repeated p50={medians:?}",
            fs::metadata(&path).unwrap().len()
        );
    }
}
