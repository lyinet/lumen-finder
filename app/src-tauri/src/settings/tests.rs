use super::*;
use serde_json::{json, to_value, to_vec};
use std::{hint::black_box, time::Instant};

fn uncached_settings(config: &Config) -> Settings {
    Settings::new(config, Arc::new(Scope::from(config)))
}

fn sample(count: usize) -> Config {
    let mut c = Config {
        roots: vec!["/Documents/example".into()],
        excluded_paths: vec![],
        excluded_names: vec!["Cache".into()],
        language: UiLanguage::Traditional,
        theme: "dark".into(),
        content_search: false,
        semantic: false,
        ..Config::default()
    };
    for i in 0..count {
        c.excluded_names.push(format!("temp-{i}"));
        c.excluded_paths
            .push(format!("/Documents/test-{i}/ignore").into());
        c.saved_searches.push(SavedSearch {
            id: format!("s{i}"),
            name: format!("Project {i}"),
            query: format!("季度报告 {i}"),
            kinds: vec!["pdf".into()],
            sort: "recent".into(),
            semantic: false,
            pinned: false,
            pin_order: None,
            ..SavedSearch::default()
        });
        c.user_collections.push(UserCollection {
            id: format!("c{i}"),
            name: format!("Invoices {i}"),
            query: format!("发票 {i}"),
            kinds: vec!["image".into()],
            sort: "name".into(),
            group: None,
            semantic: false,
            pinned: false,
        });
    }
    c
}

#[test]
fn snapshot_fields_match_the_full_config() {
    let mut guarded = sample(2);
    guarded.favorites.push("/virtual/file".into());
    guarded.favorite_groups.push(FavoriteGroup {
        name: "One".into(),
        paths: guarded.favorites.clone(),
    });
    guarded.file_collections.push(sample_file_collection());
    guarded.scope_needs_review = true;
    guarded.roots.clear();
    for c in [
        Config::default(),
        sample(0),
        sample(1),
        sample(2),
        sample(3),
        guarded,
    ] {
        let running = RunningConfig::new(c.clone());
        let snapshot = |view| to_value(running.snapshot(view, None).0).unwrap();
        let mut expected = to_value(&c).unwrap();
        assert_eq!(snapshot(None), expected);
        let settings = serde_json::from_value(json!("settings")).unwrap();
        expected.as_object_mut().unwrap().remove("saved_searches");
        expected.as_object_mut().unwrap().remove("user_collections");
        expected.as_object_mut().unwrap().remove("search_history");
        expected.as_object_mut().unwrap().remove("recent_files");
        expected.as_object_mut().unwrap().remove("favorites");
        expected.as_object_mut().unwrap().remove("favorite_groups");
        expected.as_object_mut().unwrap().remove("file_collections");
        assert_eq!(snapshot(Some(settings)), expected);
        assert_eq!(to_value(uncached_settings(&c)).unwrap(), expected);

        let quick = serde_json::from_value(json!("quick")).unwrap();
        expected.as_object_mut().unwrap().retain(|key, _| {
            matches!(
                key.as_str(),
                "language" | "theme" | "scope_needs_review" | "content_search" | "semantic"
            )
        });
        assert_eq!(snapshot(Some(quick)), expected);
    }
}

#[test]
fn file_list_metadata_preserves_paths_and_skips_missing_files_and_directories() {
    let dir = test_dir();
    let path = dir.join("合成 example.MP3");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(1234).unwrap();
    file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000))
        .unwrap();
    drop(file);
    let paths = [dir.join("missing"), path.clone(), dir.clone()]
        .into_iter()
        .map(|item| item.to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        to_value(file_list_metadata(paths)).unwrap(),
        json!([{"path": path, "size": 1234, "mtime": 1_700_000_000}])
    );
    assert!(file_list_metadata(Vec::new()).is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_persist_independently_and_roll_back_on_failure() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let first = "/virtual/first";
    let second = "/virtual/second";
    let mut config = sample(1);
    RecentFile::record(&mut config.recent_files, first.into(), 100);
    let mut running = RunningConfig::new(config);
    let before = to_value(running.settings()).unwrap();
    assert!(running.set_favorite(&path, first.into(), true).unwrap());
    assert!(running.set_favorite(&path, second.into(), true).unwrap());
    assert!(!running.set_favorite(&path, first.into(), true).unwrap());
    let mut running = RunningConfig::new(Config::load(&path));
    assert_eq!(running.favorites, [second, first]);
    assert!(running.set_favorite(&path, "bad".into(), true).is_err());
    let bad = path.join("invalid");
    assert!(running.set_favorite(&bad, first.into(), false).is_err());
    assert!(running.clear_favorites(&bad).is_err());
    assert_eq!(running.favorites, [second, first]);
    assert_eq!(Config::load(&path).favorites, running.favorites);
    assert!(running.set_favorite(&path, first.into(), false).unwrap());
    assert_eq!(Config::load(&path).favorites, [second]);
    assert_eq!(running.clear_favorites(&path).unwrap(), [second]);
    let restored = Config::load(&path);
    assert!(restored.favorites.is_empty());
    assert_eq!(restored.recent_files[0].path, first);
    assert_eq!(restored.saved_searches, running.saved_searches);
    assert_eq!(running.revision, 0);
    assert_eq!(to_value(running.settings()).unwrap(), before);
    std::fs::remove_dir_all(dir).unwrap();
}

fn sample_file_collection() -> FileCollection {
    FileCollection {
        id: "test-a".into(),
        name: "Résumé".into(),
        kind: "document".into(),
        modified: "week".into(),
        size: "large".into(),
        query: "  café ".into(),
        group: Some(String::new()),
        favorites: true,
    }
}

#[test]
fn search_history_pin_name_recency_capacity_and_rollback() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut running = RunningConfig::new(sample(0));
    let row = |i| SearchHistory {
        query: format!("term-{i}"),
        kinds: vec!["pdf".into()],
        sort: "name".into(),
        ..SearchHistory::default()
    };
    let old: SearchHistory = serde_json::from_value(json!({
        "query": "term-0", "kinds": ["pdf"], "sort": "name", "semantic": false
    }))
    .unwrap();
    assert_eq!(old, row(0));
    assert!(to_value(&old).unwrap().get("name").is_none());
    for i in 0..20 {
        running.remember_search_history(&path, row(i)).unwrap();
    }
    let pinned = running
        .update_search_history(&path, &old, Some(true), None)
        .unwrap();
    assert!(pinned[19].pinned);
    assert_eq!(pinned[0], row(19));
    assert!(running
        .update_search_history(&path, &old, None, Some("stale".into()))
        .is_err());
    for invalid in [" \t ", "a\nb", &"x".repeat(121)] {
        assert!(running
            .update_search_history(&path, &pinned[19], None, Some(invalid.into()))
            .is_err());
    }
    let named = running
        .update_search_history(&path, &pinned[19], None, Some(" Cafe\u{301} ".into()))
        .unwrap();
    assert_eq!(named[19].name, "Café");
    assert_eq!(Config::load(&path).search_history, named);
    assert!(running
        .update_search_history(&path.join("bad"), &named[19], Some(false), None)
        .is_err());
    assert_eq!(running.search_history(), named);
    let evicted = running.remember_search_history(&path, row(20)).unwrap();
    assert_eq!(evicted.len(), 20);
    assert_eq!(evicted[19], named[19]);
    assert!(!evicted.contains(&row(1)));
    let restored = running
        .update_search_history(&path, &named[19], Some(false), None)
        .unwrap();
    assert_eq!(restored[19].name, "Café");
    assert!(!restored[19].pinned);
    let promoted = running.remember_search_history(&path, old).unwrap();
    assert_eq!(promoted[0], restored[19]);
    assert_eq!(promoted[1], row(20));
    assert_eq!(Config::load(&path).search_history, promoted);
    assert_eq!(
        promoted.iter().filter(|item| item.same_rule(&row(0))).count(),
        1
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn smart_collections_validate_names_and_restore_original_order_atomically() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut running = RunningConfig::new(sample(3));
    let initial = running.user_collections.clone();
    let mut copy = initial[1].clone();
    copy.group = Some(lumen_core::config::ConditionGroup {
        mode: "or".into(),
        conditions: vec![lumen_core::config::CollectionCondition::Extension { value: "pdf".into() }],
    });
    copy.id = "collection-copy".into();
    copy.name = " Café ".into();
    running
        .save_user_collection(&path, copy.clone(), Some(&initial), None)
        .unwrap();
    let before = running.user_collections.clone();
    assert_eq!(before[3].name, "Café");
    assert_eq!(before[3].kinds, initial[1].kinds);
    assert_eq!(before[..3], initial);
    for (name, reason) in [
        (" \u{feff} ", "invalid_collection_name"),
        (" Cafe\u{301} ", "duplicate_collection"),
    ] {
        let mut renamed = initial[0].clone();
        renamed.name = name.into();
        assert_eq!(
            running
                .save_user_collection(&path, renamed, Some(&before), None)
                .err()
                .unwrap(),
            reason
        );
    }
    assert!(running
        .delete_user_collection(&path, "c1", Some(&initial))
        .is_err());
    assert!(running
        .delete_user_collection(&path.join("bad"), "c1", Some(&before))
        .is_err());
    assert_eq!(running.user_collections, before);
    let held = running
        .delete_user_collection(&path, "c1", Some(&before))
        .unwrap();
    let mut kept = before.clone();
    let removed = kept.remove(1);
    assert_eq!(Config::load(&path).user_collections, kept);
    for (expected, index) in [(None, 1), (Some(&before[..]), 1), (Some(&kept[..]), 9)] {
        assert!(running
            .save_user_collection(&path, removed.clone(), expected, Some(index))
            .is_err());
    }
    assert!(running
        .save_user_collection(&path.join("bad"), removed.clone(), Some(&kept), Some(1))
        .is_err());
    assert_eq!(running.user_collections, kept);
    assert_eq!(Config::load(&path).user_collections, kept);
    running
        .save_user_collection(&path, removed.clone(), Some(&kept), Some(1))
        .unwrap();
    assert_eq!(Config::load(&path).user_collections, before);
    assert_eq!(to_vec(&held).unwrap(), to_vec(&kept).unwrap());
    assert!(running
        .save_user_collection(&path, removed, Some(&before), Some(1))
        .is_err());
    assert_eq!(running.user_collections, before);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn file_collections_restart_conflict_validation_and_rollback() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut running = RunningConfig::new(sample(0));
    let rule = sample_file_collection();
    let first = vec![rule.clone()];
    let mut renamed = first.clone();
    renamed[0].name = "Reports".into();
    assert!(running
        .replace_file_collections_if_unchanged(&path, &[], first.clone())
        .unwrap());
    let restored = Config::load(&path);
    assert_eq!(restored.file_collections, first);
    assert_eq!(restored.saved_searches, running.saved_searches);
    assert_eq!(restored.favorites, running.favorites);
    assert!(running
        .replace_file_collections_if_unchanged(&path, &first, renamed.clone())
        .unwrap());
    assert_eq!(
        running
            .replace_file_collections_if_unchanged(&path, &first, vec![])
            .unwrap_err(),
        "file_collections_changed"
    );
    let mut duplicate = renamed[0].clone();
    duplicate.id = "test-b".into();
    let mut invalid = rule.clone();
    invalid.modified = "yesterday".into();
    for next in [vec![renamed[0].clone(), duplicate], vec![invalid.clone()]] {
        assert_eq!(
            running
                .replace_file_collections_if_unchanged(&path, &renamed, next)
                .unwrap_err(),
            "invalid_file_collection"
        );
    }
    let mut incomplete = to_value(&rule).unwrap();
    incomplete.as_object_mut().unwrap().remove("group");
    let damaged: Config = serde_json::from_value(json!({
        "roots": [], "file_collections": [null, incomplete, invalid, rule, rule]
    }))
    .unwrap();
    assert_eq!(damaged.file_collections, first);
    let mut all = rule.clone();
    all.group = None;
    assert_eq!(
        serde_json::from_value::<FileCollection>(to_value(&all).unwrap()).unwrap(),
        all
    );
    let mut blank = rule.clone();
    blank.name = "   ".into();
    assert_eq!(
        running
            .replace_file_collections_if_unchanged(&path, &renamed, vec![blank])
            .unwrap_err(),
        "invalid_file_collection"
    );
    assert!(running
        .replace_file_collections_if_unchanged(&path.join("bad"), &renamed, vec![])
        .is_err());
    assert_eq!(running.file_collections, renamed);
    assert_eq!(Config::load(&path).file_collections, renamed);
    assert!(running
        .replace_file_collections_if_unchanged(&path, &renamed, vec![])
        .unwrap());
    assert!(Config::load(&path).file_collections.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_groups_validate_snapshots_and_roll_back_both_lists() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut running = RunningConfig::new(sample(0));
    let paths = vec!["/virtual/pin".to_string()];
    running.set_favorite(&path, paths[0].clone(), true).unwrap();
    let groups = vec![FavoriteGroup {
        name: "One".into(),
        paths: paths.clone(),
    }];
    let update = |running: &mut RunningConfig, expected, next| {
        running.replace_favorites_if_unchanged(
            &path,
            &paths,
            paths.clone(),
            Some(FavoriteGroupEdit { expected, next }),
        )
    };
    assert!(update(&mut running, vec![], groups.clone()).unwrap());
    assert_eq!(Config::load(&path).favorite_groups, groups);
    assert_eq!(
        update(&mut running, vec![], vec![]).unwrap_err(),
        "favorites_changed"
    );
    let mut invalid = groups.clone();
    invalid[0].paths.push("/virtual/not-pinned".into());
    assert_eq!(
        update(&mut running, groups.clone(), invalid).unwrap_err(),
        "invalid_favorite"
    );
    assert!(running.clear_favorites(&path.join("bad")).is_err());
    assert_eq!(running.favorites, paths);
    assert_eq!(running.favorite_groups, groups);
    assert!(update(&mut running, groups.clone(), vec![]).unwrap());
    assert_eq!(Config::load(&path).favorites, paths);
    assert!(Config::load(&path).favorite_groups.is_empty());
    assert!(update(&mut running, vec![], groups).unwrap());
    running
        .set_favorite(&path, paths[0].clone(), false)
        .unwrap();
    assert!(Config::load(&path).favorite_groups[0].paths.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_import_appends_once_and_preserves_history() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(1);
    config.favorites = (0..98).map(|i| format!("/virtual/{i}")).collect();
    RecentFile::record(&mut config.recent_files, "/virtual/old".into(), 123);
    let old = config.favorites.clone();
    let recent = config.recent_files.clone();
    let mut running = RunningConfig::new(config);
    let files = [
        "/virtual/1",
        "relative",
        "/virtual/../bad",
        "/virtual/資料\r\n ",
        "/virtual/資料\r\n ",
        "/virtual/資料\\r\\n ",
        "/virtual/overflow",
        "/virtual/overflow",
        "/virtual/0",
    ]
    .map(String::from)
    .to_vec();
    let bad = path.join("invalid");
    std::fs::write(&path, b"{}").unwrap();
    assert!(running
        .import_favorites(&bad, files.clone(), false)
        .is_err());
    assert_eq!(running.favorites, old);
    let counts = running
        .import_favorites(&path, files.clone(), false)
        .unwrap();
    assert_eq!(
        to_value(counts).unwrap(),
        json!({"added": 2, "skipped": 6, "overLimit": 1})
    );
    let restored = Config::load(&path);
    assert_eq!(restored.favorites, running.favorites);
    assert_eq!(&restored.favorites[..98], old);
    assert_eq!(
        &restored.favorites[98..],
        [files[3].as_str(), files[5].as_str()]
    );
    assert_eq!(restored.recent_files, recent);
    assert_eq!(running.revision, 0);
    // A full, unchanged list must succeed without attempting the bad write.
    let counts = running.import_favorites(&bad, files, false).unwrap();
    assert_eq!(
        to_value(counts).unwrap(),
        json!({"added": 0, "skipped": 8, "overLimit": 1})
    );
    assert_eq!(running.favorites, restored.favorites);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_undo_restores_the_cleared_order_only_while_empty() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(1);
    config.favorites = (0..FAVORITES_LIMIT)
        .rev()
        .map(|i| format!("/virtual/資料 {i}\r\n "))
        .collect();
    RecentFile::record(&mut config.recent_files, "/virtual/open".into(), 123);
    let (original, recent) = (config.favorites.clone(), config.recent_files.clone());
    let mut running = RunningConfig::new(config);
    let cleared = running.clear_favorites(&path).unwrap();
    assert_eq!(cleared, original);
    assert!(Config::load(&path).favorites.is_empty());
    let bad = path.join("invalid");
    assert!(running.clear_favorites(&bad).unwrap().is_empty());
    assert!(running
        .import_favorites(&bad, cleared.clone(), true)
        .is_err());
    let partial = vec![original[0].clone(), "relative".into()];
    assert!(running.import_favorites(&path, partial, true).is_err());
    assert!(running.favorites.is_empty());
    assert!(Config::load(&path).favorites.is_empty());
    let result = running.import_favorites(&path, cleared, true).unwrap();
    assert_eq!(result.added, FAVORITES_LIMIT);
    let restored = Config::load(&path);
    assert_eq!(restored.favorites, original);
    assert_eq!(restored.recent_files, recent);
    running.clear_favorites(&path).unwrap();
    running
        .set_favorite(&path, "/virtual/new".into(), true)
        .unwrap();
    assert_eq!(
        running
            .import_favorites(&path, original, true)
            .err()
            .as_deref(),
        Some("favorites_changed")
    );
    assert_eq!(Config::load(&path).favorites, ["/virtual/new"]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_check_distinguishes_missing_from_errors_without_opening_files() {
    let dir = test_dir();
    let file = dir.join("empty");
    std::fs::File::create(&file).unwrap();
    let paths = [dir.join("absent"), file, dir.clone()].map(|p| p.to_str().unwrap().to_owned());
    assert_eq!(
        to_value(check_favorite_paths(&paths).unwrap()).unwrap(),
        json!(["missing", "present", "present"])
    );
    assert!(check_favorite_paths(&[]).unwrap().is_empty());
    // An overlong component reliably fails even when the tests run as root.
    let bad = dir.join("x".repeat(5000));
    assert_eq!(
        check_favorite_paths(&[paths[0].clone(), bad.to_string_lossy().into_owned()]).unwrap_err(),
        "favorites_check_failed"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_cleanup_and_undo_are_atomic_and_reject_stale_snapshots() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(1);
    let original = ["/virtual/Z", "/virtual/missing", "/virtual/A"]
        .map(String::from)
        .to_vec();
    let kept = vec![original[0].clone(), original[2].clone()];
    config.favorites = original.clone();
    let mut running = RunningConfig::new(config);
    let replace = |running: &mut RunningConfig, expected: &[String], next| {
        running.replace_favorites_if_unchanged(&path, expected, next, None)
    };
    for invalid in [
        vec!["relative".into()],
        vec![kept[0].clone(), kept[0].clone()],
        (0..=FAVORITES_LIMIT)
            .map(|i| format!("/virtual/{i}"))
            .collect(),
    ] {
        assert_eq!(
            replace(&mut running, &original, invalid).unwrap_err(),
            "invalid_favorite"
        );
    }
    assert!(replace(&mut running, &original, kept.clone()).unwrap());
    assert_eq!(Config::load(&path).favorites, kept);
    assert_eq!(
        replace(&mut running, &original, vec![]).unwrap_err(),
        "favorites_changed"
    );
    assert!(running
        .replace_favorites_if_unchanged(&path.join("bad"), &kept, original.clone(), None)
        .is_err());
    assert_eq!(running.favorites, kept);
    assert_eq!(Config::load(&path).favorites, kept);
    assert!(replace(&mut running, &kept, original.clone()).unwrap());
    assert_eq!(Config::load(&path).favorites, original);
    assert!(replace(&mut running, &original, kept.clone()).unwrap());
    running
        .set_favorite(&path, "/virtual/new".into(), true)
        .unwrap();
    assert_eq!(
        replace(&mut running, &kept, original).unwrap_err(),
        "favorites_changed"
    );
    assert_eq!(
        Config::load(&path).favorites,
        ["/virtual/new", "/virtual/Z", "/virtual/A"]
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn favorites_never_evict_a_pin_at_capacity() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(0);
    config.favorites = (0..100).map(|i| format!("/virtual/{i}")).collect();
    let mut running = RunningConfig::new(config);
    assert!(!running
        .set_favorite(&path, "/virtual/0".into(), true)
        .unwrap());
    assert_eq!(
        running
            .set_favorite(&path, "/new".into(), true)
            .unwrap_err(),
        "favorites_full"
    );
    assert_eq!(running.favorites.len(), 100);
    assert!(running
        .set_favorite(&path, "/virtual/1".into(), false)
        .unwrap());
    assert!(running.set_favorite(&path, "/new".into(), true).unwrap());
    let restored = Config::load(&path);
    assert_eq!(restored.favorites.len(), 100);
    assert_eq!(restored.favorites[0], "/new");
    assert_eq!(restored.favorites[99], "/virtual/99");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recent_batch_cleanup_restores_pins_and_rejects_changed_snapshots() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let row = |i: u32, time, pin: Option<u32>| RecentFile {
        path: format!("/virtual/{i}.pdf"),
        open_count: i + 1,
        last_opened: time,
        pinned: pin.is_some(),
        pin_order: pin,
    };
    let original = vec![row(0, 20, Some(1)), row(1, 20, None), row(2, 10, Some(0))];
    let mut config = sample(1);
    config.recent_files = original.clone();
    let mut running = RunningConfig::new(config);
    let kept = vec![row(0, 20, Some(0)), row(1, 20, None)];
    for invalid in [
        vec![row(0, 20, Some(1))],
        vec![row(0, 20, None), row(0, 10, None)],
        vec![row(0, 10, None), row(1, 20, None)],
    ] {
        assert_eq!(
            running
                .replace_recent_files_if_unchanged(&path, &original, invalid)
                .unwrap_err(),
            "invalid_recent_files"
        );
    }
    assert!(running
        .replace_recent_files_if_unchanged(&path, &original, kept.clone())
        .unwrap());
    assert_eq!(Config::load(&path).recent_files, kept);
    assert!(running
        .replace_recent_files_if_unchanged(&path.join("bad"), &kept, original.clone())
        .is_err());
    assert_eq!(running.recent_files, kept);
    assert_eq!(Config::load(&path).recent_files, kept);
    assert!(running
        .replace_recent_files_if_unchanged(&path, &kept, original.clone())
        .unwrap());
    assert_eq!(Config::load(&path).recent_files, original);
    let mut stale = original.clone();
    stale[1].open_count += 1;
    assert_eq!(
        running
            .replace_recent_files_if_unchanged(&path, &stale, vec![])
            .unwrap_err(),
        "recent_files_changed"
    );
    assert!(running
        .replace_recent_files_if_unchanged(&path, &original, vec![])
        .unwrap());
    assert!(running
        .replace_recent_files_if_unchanged(&path, &[], original.clone())
        .unwrap());
    assert_eq!(Config::load(&path).recent_files, original);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recent_files_survive_restart_and_failed_edits_without_changing_settings() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(1));
    let file = "/virtual/example.pdf";
    for at in [100, 200] {
        running
            .edit_recent_files(&path, |files| {
                RecentFile::record(files, file.into(), at);
            })
            .unwrap();
    }
    let restored = Config::load(&path);
    assert_eq!(restored.recent_files, running.recent_files);
    assert_eq!(restored.recent_files.len(), 1);
    assert_eq!(restored.recent_files[0].open_count, 2);
    assert_eq!(restored.recent_files[0].last_opened, 200);
    assert!(running
        .edit_recent_files(&path.join("invalid"), Vec::clear)
        .is_err());
    assert_eq!(running.recent_files, restored.recent_files);
    assert_eq!(running.revision, 0);
    let settings = to_value(running.settings()).unwrap();
    assert!(settings.get("recent_files").is_none());
    running.edit_recent_files(&path, Vec::clear).unwrap();
    assert!(Config::load(&path).recent_files.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recent_check_keeps_offline_entries_out_of_cleanup() {
    let mut config = sample(0);
    // An impossible mount name cannot overlap a real drive.
    let offline = format!("/Volumes/{}/report.pdf", "v".repeat(5000));
    RecentFile::record(&mut config.recent_files, offline, 1);
    let snapshot = config.recent_files.clone();
    let state = Mutex::new(RunningConfig::new(config));
    assert_eq!(
        to_value(check_recent_paths(&state, &snapshot).unwrap()).unwrap(),
        json!(["offline"])
    );
    assert!(missing_recent_paths(&state, &snapshot).unwrap().is_empty());
    assert_eq!(state.lock().unwrap().recent_files, snapshot);
}

#[test]
fn recent_cleanup_rechecks_paths_and_commits_only_the_confirmed_history() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let file = |name: &str| dir.join(name).to_str().unwrap().to_owned();
    let (present, gone, other) = (file("keep"), file("gone"), file("other"));
    // An overlong component makes try_exists fail even with elevated permissions.
    let unknown = file(&"x".repeat(5000));
    std::fs::write(&present, b"synthetic").unwrap();
    let mut config = sample(1);
    config.favorites.push(gone.clone());
    for (i, name) in [&unknown, &present, &other, &gone].iter().enumerate() {
        RecentFile::record(&mut config.recent_files, name.to_string(), i as u64 + 1);
    }
    let mut running = RunningConfig::new(config);
    running.set_recent_file_pinned(&path, &gone, true).unwrap();
    let snapshot = running
        .set_recent_file_pinned(&path, &present, true)
        .unwrap();
    let state = Mutex::new(running);
    let states = check_recent_paths(&state, &snapshot).unwrap();
    assert_eq!(
        to_value(&states).unwrap(),
        json!(["missing", "missing", "present", "unknown"])
    );
    assert_eq!(state.lock().unwrap().recent_files, snapshot);
    assert_eq!(
        check_recent_paths(&state, &snapshot[1..]).unwrap_err(),
        "recent_files_changed"
    );
    let missing = missing_recent_paths(&state, &snapshot).unwrap();
    assert_eq!(missing, [gone.clone(), other.clone()]);
    let cleanup = |path: &std::path::Path, targets: &[String]| {
        remove_missing_recent_files(&state, path, &snapshot, targets)
    };
    // The count stays at two but the original target has returned.
    std::fs::rename(&present, &gone).unwrap();
    assert_eq!(
        cleanup(&path, &missing).unwrap_err(),
        "recent_files_changed"
    );
    std::fs::rename(&gone, &present).unwrap();
    for targets in [
        &missing[..0],
        &missing[..1],
        &[present.clone(), other.clone()],
    ] {
        assert_eq!(cleanup(&path, targets).unwrap_err(), "recent_files_changed");
    }
    assert!(cleanup(&path.join("invalid"), &missing).is_err());
    assert_eq!(state.lock().unwrap().recent_files, snapshot);
    assert_eq!(Config::load(&path).recent_files, snapshot);

    // A concurrent re-open must invalidate the preview, even for the same paths.
    state
        .lock()
        .unwrap()
        .edit_recent_files(&path, |files| RecentFile::record(files, gone.clone(), 9))
        .unwrap();
    assert_eq!(
        cleanup(&path, &missing).unwrap_err(),
        "recent_files_changed"
    );
    let updated = state.lock().unwrap().recent_files.clone();
    assert_eq!(updated[0].open_count, 2);
    assert_eq!(
        remove_missing_recent_files(&state, &path, &updated, &missing).unwrap(),
        2
    );
    let restored = Config::load(&path);
    assert_eq!(restored.recent_files, state.lock().unwrap().recent_files);
    assert_eq!(restored.recent_files.len(), 2);
    assert_eq!(restored.recent_files[0].path, present);
    assert_eq!(restored.recent_files[0].pin_order, Some(0));
    assert_eq!(restored.recent_files[1].path, unknown);
    assert_eq!(restored.favorites, [gone]);
    assert_eq!(state.lock().unwrap().revision, 0);
    assert_eq!(std::fs::read(&present).unwrap(), b"synthetic");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recent_pin_moves_persist_without_reordering_history() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(1));
    running
        .edit_recent_files(&path, |files| {
            files.clear();
            RecentFile::record(files, "/a".into(), 1);
            RecentFile::record(files, "/b".into(), 2);
            RecentFile::record(files, "/c".into(), 3);
        })
        .unwrap();
    for file in ["/b", "/c", "/a", "/b"] {
        running.set_recent_file_pinned(&path, file, true).unwrap();
    }
    let ranks = |files: &[RecentFile]| files.iter().map(|f| f.pin_order).collect::<Vec<_>>();
    let previous = running.recent_files.clone();
    assert_eq!(ranks(&previous), [Some(1), Some(0), Some(2)]);
    assert!(running
        .move_recent_file_pin(&path.join("invalid"), "/a", "/c", 2, 1)
        .is_err());
    assert_eq!(running.recent_files, previous);
    assert!(running
        .move_recent_file_pin(&path, "/a", "/c", 2, 1)
        .unwrap());
    let moved = running.recent_files.clone();
    assert_eq!(ranks(&moved), [Some(2), Some(0), Some(1)]);
    for (before, after) in previous.iter().zip(&moved) {
        assert_eq!(before.path, after.path);
        assert_eq!(before.last_opened, after.last_opened);
        assert_eq!(before.open_count, after.open_count);
    }
    assert_eq!(Config::load(&path).recent_files, moved);
    // Replays and single-sided conflicts must skip persistence altogether.
    let invalid = path.join("invalid");
    for (from, to) in [(2, 1), (0, 2), (1, 0)] {
        assert!(!running
            .move_recent_file_pin(&invalid, "/a", "/c", from, to)
            .unwrap());
    }
    assert!(!running
        .move_recent_file_pin(&invalid, "/a", "/a", 1, 1)
        .unwrap());
    assert_eq!(running.recent_files, moved);
    // A type filter can make nonconsecutive ranks visible neighbors.
    assert!(running
        .move_recent_file_pin(&path, "/b", "/c", 0, 2)
        .unwrap());
    assert_eq!(
        ranks(&Config::load(&path).recent_files),
        [Some(0), Some(2), Some(1)]
    );
    assert!(running
        .move_recent_file_pin(&path, "/b", "/c", 2, 0)
        .unwrap());
    running.set_recent_file_pinned(&path, "/b", false).unwrap();
    assert!(!running
        .move_recent_file_pin(&path, "/b", "/a", 0, 1)
        .unwrap());
    assert_eq!(ranks(&running.recent_files), [Some(1), None, Some(0)]);
    let again = running.set_recent_file_pinned(&path, "/b", true).unwrap();
    assert_eq!(ranks(&again), [Some(1), Some(2), Some(0)]);
    assert_eq!(Config::load(&path).recent_files, again);
    assert_eq!(running.revision, 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recent_file_pins_commit_or_roll_back_and_ignore_stale_cleanup() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let file_path = dir.join("test.pdf");
    let file = file_path.to_str().unwrap();
    std::fs::write(&file_path, b"synthetic").unwrap();
    assert!(!recent_path_missing(file));
    let mut running = RunningConfig::new(sample(1));
    running
        .edit_recent_files(&path, |files| RecentFile::record(files, file.into(), 1))
        .unwrap();
    let invalid = path.join("invalid");
    assert!(running
        .set_recent_file_pinned(&invalid, file, true)
        .is_err());
    assert!(!running.recent_files[0].pinned);
    let pinned = running.set_recent_file_pinned(&path, file, true).unwrap();
    assert!(pinned[0].pinned);
    assert_eq!(Config::load(&path).recent_files, pinned);
    assert!(running
        .set_recent_file_pinned(&invalid, file, false)
        .is_err());
    assert_eq!(running.recent_files, pinned);
    std::fs::remove_file(&file_path).unwrap();
    assert!(recent_path_missing(file));
    running
        .edit_recent_files(&path, |files| RecentFile::record(files, file.into(), 2))
        .unwrap();
    let latest = running.clear_missing_recent_pins(&path, &pinned).unwrap();
    assert!(latest[0].pinned);
    let cleaned = running.clear_missing_recent_pins(&path, &latest).unwrap();
    assert!(!cleaned[0].pinned);
    assert_eq!(cleaned[0].open_count, 2);
    assert_eq!(cleaned[0].last_opened, 2);
    assert_eq!(Config::load(&path).recent_files, cleaned);
    running.edit_recent_files(&path, Vec::clear).unwrap();
    assert!(running
        .set_recent_file_pinned(&path, file, true)
        .unwrap()
        .is_empty());
    assert!(Config::load(&path).recent_files.is_empty());
    assert_eq!(running.revision, 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn quick_settings_share_builtin_themes_and_preserve_other_values() {
    let mut c = Config::default();
    for theme in ["auto", "dark", "light", "Dark", "自訂\"主題", ""] {
        c.theme = theme.into();
        let reply = QuickSettings::from(&c);
        c.theme.clear();
        assert_eq!(to_value(&reply).unwrap()["theme"], theme);
        assert_eq!(
            matches!(reply.theme, Cow::Borrowed(_)),
            matches!(theme, "auto" | "dark" | "light")
        );
    }
}

#[test]
fn only_matching_settings_can_skip_the_payload() {
    let mut guarded = sample(2);
    guarded.scope_needs_review = true;
    guarded.roots.clear();
    let running = RunningConfig::new(guarded);
    let (settings, revision) = running.snapshot(Some(SnapshotView::Settings), None);
    assert_eq!(revision, Some(0));
    let fields = to_value(settings).unwrap();
    assert_eq!(fields["scope_needs_review"], true);
    assert_eq!(fields["roots"], json!([]));
    let (unchanged, same) = running.snapshot(Some(SnapshotView::Settings), revision);
    assert_eq!(same, revision);
    assert_eq!(to_value(unchanged).unwrap(), json!(null));
    let (quick, rev) = running.snapshot(Some(SnapshotView::Quick), revision);
    assert_eq!(rev, None);
    assert_eq!(to_value(quick).unwrap()["scope_needs_review"], true);
    let (full, rev) = running.snapshot(None, revision);
    assert_eq!(rev, revision);
    assert_eq!(to_value(full).unwrap(), to_value(&*running).unwrap());
}

#[test]
fn preferences_reuse_only_confirmed_scope_lists() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let refresh = |r: &RunningConfig, view| {
        let view = serde_json::from_value(view).unwrap();
        let (config, revision) = r.snapshot(Some(view), None);
        assert_eq!(revision, Some(r.revision));
        to_value(config).unwrap()
    };
    let preferences = |r: &RunningConfig| {
        let mut fields = to_value(uncached_settings(r)).unwrap();
        for key in ["roots", "excluded_paths", "excluded_names"] {
            fields.as_object_mut().unwrap().remove(key);
        }
        fields
    };
    running.save_paused(&path, true).unwrap();
    assert_eq!(
        refresh(&running, json!({"knownSettings": 0})),
        preferences(&running)
    );
    assert_eq!(
        refresh(&running, json!({"knownScope": 1})),
        preferences(&running)
    );
    assert_eq!(refresh(&running, json!({"knownSettings": 1})), json!(null));
    assert!(running.scope.get().is_none());
    for unknown in [
        json!("settings"),
        json!({"knownScope": 2}),
        json!({"knownSettings": 2}),
    ] {
        assert_eq!(
            refresh(&running, unknown),
            to_value(uncached_settings(&running)).unwrap()
        );
    }

    // A failed save leaves the same lists usable. Successful writes and
    // rollbacks each invalidate older clients, even after another pause.
    for edit in [
        SettingsEdit {
            roots: Some(vec!["/Documents//example".into()]),
            ..Default::default()
        },
        SettingsEdit {
            excluded_paths: Some(vec![]),
            ..Default::default()
        },
        SettingsEdit {
            excluded_names: Some(vec!["Cache".into()]),
            ..Default::default()
        },
    ] {
        let old = running.revision;
        let failed = SettingsEdit {
            excluded_names: Some(vec!["Temp".into()]),
            ..Default::default()
        };
        assert!(running.apply(&path.join("invalid"), failed).is_err());
        assert_eq!(
            refresh(&running, json!({"knownScope": old})),
            preferences(&running)
        );
        let undo = running.apply(&path, edit).unwrap();
        let updated = running.revision;
        running
            .save_paused(&path, !running.background_paused)
            .unwrap();
        assert_eq!(
            refresh(&running, json!({"knownSettings": old})),
            to_value(uncached_settings(&running)).unwrap()
        );
        assert_eq!(
            refresh(&running, json!({"knownScope": updated})),
            preferences(&running)
        );
        running.apply(&path, undo).unwrap();
        assert_eq!(
            refresh(&running, json!({"knownScope": updated})),
            to_value(uncached_settings(&running)).unwrap()
        );
    }
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn list_deltas_follow_successful_changes_and_keep_the_requested_version() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let read = |r: &RunningConfig, view| {
        let (config, revision) = r.snapshot(Some(serde_json::from_value(view).unwrap()), None);
        assert_eq!(revision, Some(r.revision));
        config
    };
    let expected = |r: &RunningConfig, omit: &[&str]| {
        let mut fields = to_value(uncached_settings(r)).unwrap();
        for key in omit {
            fields.as_object_mut().unwrap().remove(*key);
        }
        fields
    };
    let lists = ["roots", "excluded_paths", "excluded_names"];
    assert!(read(&running, json!({"since": 0})).is_none());
    assert_eq!(
        to_value(read(&running, json!({"listsSince": 0}))).unwrap(),
        expected(&running, &lists)
    );

    // A spelling-only path change is visible, an identical list in the
    // same command is not. Serialize after a later edit and a rollback.
    let edit = SettingsEdit {
        roots: Some(vec!["/Documents//example".into()]),
        excluded_names: Some(running.excluded_names.clone()),
        ..Default::default()
    };
    let undo = running.apply(&path, edit).unwrap();
    let pending = read(&running, json!({"since": 0}));
    let original = expected(&running, &lists[1..]);
    assert_eq!(original["roots"], json!(["/Documents//example"]));
    assert!(running.scope.get().is_none());
    let clear = || SettingsEdit {
        excluded_paths: Some(vec![]),
        ..Default::default()
    };
    assert!(running.apply(&path.join("invalid"), clear()).is_err());
    assert_eq!(
        to_value(read(&running, json!({"since": 0}))).unwrap(),
        original
    );
    running.apply(&path, clear()).unwrap();
    for (view, omitted) in [
        (json!({"listsSince": 0}), &["excluded_names"][..]),
        (json!({"since": 1}), &["roots", "excluded_names"][..]),
        (json!({"listsSince": 2}), &lists[..]),
    ] {
        assert_eq!(
            to_value(read(&running, view)).unwrap(),
            expected(&running, omitted)
        );
    }
    assert!(running.scope.get().is_none());
    running.apply(&path, undo).unwrap();
    assert_eq!(to_value(pending).unwrap(), original);
    assert_eq!(
        to_value(read(&running, json!({"since": 2}))).unwrap(),
        expected(&running, &lists[1..])
    );
    assert!(read(&running, json!({"since": 3})).is_none());
    for view in [
        json!({"since": 4}),
        json!({"listsSince": 4}),
        json!({"knownSettings": 2}),
        json!({"knownScope": 2}),
    ] {
        assert_eq!(
            to_value(read(&running, view)).unwrap(),
            expected(&running, &[])
        );
    }
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn command_patches_only_include_fields_touched_by_the_edit() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(64));

    let previous = running
        .apply(
            &path,
            SettingsEdit {
                theme: Some("light".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        to_value(running.patch(&previous)).unwrap(),
        json!({ "theme": "light", "settingsRevision": 1 })
    );

    let pending = running.patch(&previous);
    // The next refresh after a single edit needs no scope projection.
    assert!(running
        .snapshot(Some(SnapshotView::Settings), Some(1))
        .0
        .is_none());
    assert!(running.scope.get().is_none());

    let roots = vec![PathBuf::from("/Documents/selected")];
    let previous = running
        .apply(
            &path,
            SettingsEdit {
                roots: Some(roots.clone()),
                scope_needs_review: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        to_value(running.patch(&previous)).unwrap(),
        json!({ "roots": roots, "scope_needs_review": false, "settingsRevision": 2 })
    );

    // Serialization may finish after a later write. The old patch still
    // names its own revision, which now requires a full settings refresh.
    let stale = to_value(pending).unwrap();
    assert_eq!(stale, json!({ "theme": "light", "settingsRevision": 1 }));
    let (fresh, rev) = running.snapshot(
        Some(SnapshotView::Settings),
        stale["settingsRevision"].as_u64(),
    );
    assert_eq!(rev, Some(2));
    assert_eq!(to_value(fresh).unwrap()["roots"], json!(roots));

    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn list_snapshots_preserve_string_boundaries_and_escaping() {
    let values = ["", "α\0β", "", "💡", "a\n\\\"", "繁體", ""].map(String::from);
    for count in 0..=values.len() {
        let items = &values[..count];
        let names = ListSnapshot::names(items);
        assert_eq!(to_vec(&names).unwrap(), to_vec(items).unwrap());
        let paths: Vec<_> = items.iter().map(PathBuf::from).collect();
        assert_eq!(
            to_vec(&ListSnapshot::paths(&paths)).unwrap(),
            to_vec(&paths).unwrap()
        );
    }
}

#[cfg(unix)]
#[test]
fn list_snapshots_reject_non_utf8_paths_like_the_original_list() {
    use std::os::unix::ffi::OsStrExt;

    let paths = [
        PathBuf::from("/Documents"),
        PathBuf::from(std::ffi::OsStr::from_bytes(b"/bad-\xff")),
        PathBuf::from("/Downloads"),
    ];
    // Together these bytes spell a valid light bulb, but neither fragment
    // is a valid path string. The empty entry repeats the split point.
    let split = [
        PathBuf::from(std::ffi::OsStr::from_bytes(b"/a/\xf0\x9f")),
        PathBuf::new(),
        PathBuf::from(std::ffi::OsStr::from_bytes(b"\x92\xa1/b")),
    ];
    for items in [&paths[1..2], &paths[..2], &paths[..], &split[..]] {
        let expected = to_vec(items).unwrap_err().to_string();
        assert_eq!(
            to_vec(&ListSnapshot::paths(items)).unwrap_err().to_string(),
            expected
        );
        let mut c = sample(3);
        c.roots = items.to_vec();
        let running = RunningConfig::new(c);
        let patch = running.patch(&SettingsEdit {
            roots: Some(vec![]),
            ..Default::default()
        });
        assert_eq!(to_vec(&patch).unwrap_err().to_string(), expected);
        let reply = running.settings();
        assert_eq!(to_vec(&reply).unwrap_err().to_string(), expected);
    }
}

#[test]
fn cached_scope_preserves_pending_lists_across_replacement_and_rollback() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut c = sample(3);
    c.roots = vec![
        "/Documents//资料".into(),
        "/Pictures".into(),
        "/Music".into(),
    ];
    let mut running = RunningConfig::new(c);
    let pending = running.settings();
    let original = to_vec(&pending).unwrap();
    assert!(Arc::get_mut(&mut running.config).is_some());
    let replace = || SettingsEdit {
        roots: Some(vec!["/Documents/资料".into()]),
        excluded_paths: Some(vec![]),
        excluded_names: Some(vec!["暫存".into()]),
        ..Default::default()
    };
    assert!(running.apply(&dir, replace()).is_err());
    assert_eq!(running.revision, 0);
    assert_eq!(to_vec(&uncached_settings(&running)).unwrap(), original);
    assert!(Arc::ptr_eq(&pending.scope, &running.settings().scope));
    let undo = running.apply(&path, replace()).unwrap();
    assert!(running.scope.get().is_none());
    let replaced = running.settings();
    running.apply(&path, replace()).unwrap();
    assert!(Arc::ptr_eq(&replaced.scope, &running.settings().scope));
    running.apply(&path, undo).unwrap();
    assert_eq!(to_vec(&running.settings()).unwrap(), original);
    assert_eq!(to_vec(&pending).unwrap(), original);
    assert_eq!(
        to_value(replaced.scope.as_ref()).unwrap(),
        json!({
            "roots": ["/Documents/资料"], "excluded_paths": [], "excluded_names": ["暫存"]
        })
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn list_patches_keep_the_saved_version_across_edits_and_rollback() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let original = sample(3);
    let mut running = RunningConfig::new(original.clone());
    let edit = || SettingsEdit {
        roots: Some(vec![
            "/Documents/新建".into(),
            "/Pictures".into(),
            "/Music".into(),
        ]),
        excluded_paths: Some(vec![
            "/Documents/新建/./Cache".into(),
            "/Pictures//Temp".into(),
            "/Music/Cache".into(),
        ]),
        excluded_names: Some(vec!["*.log".into(), "暫存".into(), "备份".into()]),
        scope_needs_review: Some(false),
        ..Default::default()
    };
    let previous = running.apply(&path, edit()).unwrap();
    let pending = running.patch(&previous);
    let same = running.apply(&path, edit()).unwrap();
    let repeated = running.patch(&same);
    assert!(Arc::get_mut(&mut running.config).is_some());
    assert!(running.scope.get().is_none());

    // A failed write must leave both the saved revision and its reply intact.
    let clear = || SettingsEdit {
        excluded_paths: Some(vec![]),
        excluded_names: Some(vec![]),
        ..Default::default()
    };
    assert!(running.apply(&dir, clear()).is_err());
    assert_eq!(running.revision, 2);
    let cleared = running.apply(&path, clear()).unwrap();
    let empty = running.patch(&cleared);
    assert!(Arc::get_mut(&mut running.config).is_some());
    running.apply(&path, previous).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&original).unwrap());
    assert_eq!(
        to_value(empty).unwrap(),
        json!({
            "settingsRevision": 3, "excluded_paths": [], "excluded_names": []
        })
    );
    for (revision, patch) in [(2, repeated), (1, pending)] {
        assert_eq!(
            to_value(patch).unwrap(),
            json!({
                "settingsRevision": revision, "roots": ["/Documents/新建", "/Pictures", "/Music"],
                "excluded_paths": ["/Documents/新建/./Cache", "/Pictures//Temp", "/Music/Cache"],
                "excluded_names": ["*.log", "暫存", "备份"], "scope_needs_review": false
            })
        );
    }
    std::fs::remove_dir_all(dir).unwrap();
}

fn test_dir() -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("lumen-settings-{}-{nonce}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    dir
}

#[test]
fn repeated_saves_recheck_disk_and_only_reuse_successful_edits() {
    use std::fs;

    let dir = test_dir();
    let path = dir.join("config.json");
    let mut c = sample(2);
    let mut running = RunningConfig::new(c.clone());
    let theme = || SettingsEdit {
        theme: Some("dark".into()),
        ..Default::default()
    };
    let first = running.settings();
    running.apply(&path, theme()).unwrap();
    let original = to_vec(&c).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);

    // Same file length, different bytes. Restoring the original preference
    // still requires a real write, even with an unchanged in-memory value.
    let mut other = c.clone();
    other.theme = "auto".into();
    other.save(&path).unwrap();
    assert_eq!(fs::metadata(&path).unwrap().len(), original.len() as u64);
    running.apply(&path, theme()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
    assert!(Arc::ptr_eq(&first.scope, &running.settings().scope));
    running.save_paused(&path, !c.background_paused).unwrap();
    let paused = running.settings();
    assert!(Arc::ptr_eq(&first.scope, &paused.scope));
    assert_ne!(
        first.preferences.background_paused,
        paused.preferences.background_paused
    );
    running.save_paused(&path, c.background_paused).unwrap();
    let revision = running.revision;
    assert!(running.apply(&path.join("invalid"), theme()).is_err());
    let invalid = SettingsEdit {
        excluded_names: Some(vec!["a/b".into()]),
        ..Default::default()
    };
    assert!(running.apply(&path, invalid).is_err());
    assert_eq!(running.revision, revision);
    assert!(Arc::ptr_eq(&first.scope, &running.settings().scope));

    fs::remove_file(&path).unwrap();
    running.save_paused(&path, c.background_paused).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
    #[cfg(unix)]
    {
        let link = dir.join("alias.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        running.apply(&link, theme()).unwrap();
        assert!(!link.is_symlink());
        assert_eq!(fs::read(&link).unwrap(), original);
    }

    // Equivalent Path values can have different JSON representations.
    let roots = vec![PathBuf::from("/Documents//example")];
    assert_eq!(roots, c.roots);
    c.roots = roots.clone();
    running
        .apply(
            &path,
            SettingsEdit {
                roots: Some(roots),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        to_value(running.settings()).unwrap()["roots"],
        json!(["/Documents//example"])
    );
    assert_eq!(fs::read(&path).unwrap(), to_vec(&c).unwrap());
    c.saved_searches[0].query = "updated".into();
    running
        .save_preset(&path, c.saved_searches[0].clone())
        .unwrap();
    let mut failed = c.saved_searches[0].clone();
    failed.query = "rejected".into();
    assert!(running.save_preset(&path.join("invalid"), failed).is_err());
    fs::remove_file(&path).unwrap();
    running.apply(&path, theme()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), to_vec(&c).unwrap());
    assert_eq!(to_vec(&*running).unwrap(), to_vec(&c).unwrap());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_import_appends_to_latest_rows_and_drops_local_fields() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let stale = running.saved_searches.clone();
    let mut renamed = stale[0].clone();
    renamed.name = "Café".into();
    running.save_saved_search(&path, renamed.clone()).unwrap();
    running
        .record_saved_search_use(&path, &renamed, 500)
        .unwrap();
    running
        .set_saved_search_pinned(&path, &renamed, true)
        .unwrap();
    running
        .delete_saved_search(&path, &stale[1].id, Some(&stale[1]))
        .unwrap();
    let latest = running.saved_searches[0].clone();
    let mut row = to_value(&latest).unwrap();
    row["name"] = json!(" Cafe\u{301} ");
    row["query"] = json!(" imported ");
    let mut bad_filter = row.clone();
    bad_filter["kinds"] = json!(["image", "obsolete"]);
    let mut empty = row.clone();
    empty["query"] = json!(" ");
    empty["semantic"] = json!(true);
    let rows = vec![row.clone(), json!(null), bad_filter, empty, row];
    let result = running.import_saved_searches(&path, rows).unwrap();
    assert_eq!((result.added, result.invalid, result.over_limit), (2, 3, 0));
    let searches = &running.saved_searches;
    assert_eq!(searches.len(), 3);
    assert_eq!(searches[0], latest);
    assert_eq!(searches[1].name, "Cafe\u{301} (2)");
    assert_eq!(searches[2].name, "Cafe\u{301} (3)");
    assert_ne!(searches[1].id, searches[2].id);
    for copy in &searches[1..] {
        assert!(copy.id.starts_with("search-"));
        assert_eq!(copy.query, "imported");
        assert!(!copy.pinned && copy.pin_order.is_none());
        assert_eq!((copy.use_count, copy.last_used_at), (0, 0));
    }
    assert_eq!(
        to_value(result).unwrap(),
        json!({"searches": searches, "added": 2, "invalid": 3, "overLimit": 0})
    );
    assert_eq!(&Config::load(&path).saved_searches, searches);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_import_rejects_positional_rules_and_invalid_pin_types() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(0));
    let mut rule = to_value(&sample(1).saved_searches[0]).unwrap();
    let mut rows = vec![json!(["Array", "q", [], "name", false])];
    for pin in [json!("true"), json!(null), json!(true)] {
        rule["pinned"] = pin;
        rows.push(rule.clone());
    }
    let result = running.import_saved_searches(&path, rows).unwrap();
    assert_eq!((result.added, result.invalid, result.over_limit), (1, 3, 0));
    assert_eq!(running.saved_searches[0].name, "Project 0");
    assert!(!running.saved_searches[0].pinned);
    assert_eq!(Config::load(&path).saved_searches, running.saved_searches);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_import_shares_capacity_and_skips_empty_writes() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let bad = path.join("unwritable");
    let mut config = sample(1);
    let mut row = config.saved_searches[0].clone();
    row.name = "🔍".repeat(120);
    config.saved_searches = (0..SAVED_SEARCH_LIMIT - 1)
        .map(|i| SavedSearch {
            id: format!("s{i}"),
            name: if i == 0 {
                row.name.clone()
            } else {
                format!("R{i}")
            },
            ..row.clone()
        })
        .collect();
    let mut running = RunningConfig::new(config);
    let valid = to_value(&row).unwrap();
    let batch = vec![valid.clone(), json!({}), valid.clone()];
    let result = running.import_saved_searches(&path, batch).unwrap();
    assert_eq!((result.added, result.invalid, result.over_limit), (1, 1, 1));
    assert_eq!(running.saved_searches.len(), SAVED_SEARCH_LIMIT);
    assert_eq!(
        running.saved_searches.last().unwrap().name,
        format!("{} (2)", "🔍".repeat(116))
    );
    let before = std::fs::read(&path).unwrap();
    let result = running.import_saved_searches(&bad, vec![valid]).unwrap();
    assert_eq!((result.added, result.over_limit), (0, 1));
    let new = SavedSearch {
        id: "extra".into(),
        name: "Extra".into(),
        ..row.clone()
    };
    assert_eq!(
        running.save_saved_search(&path, new).err().as_deref(),
        Some("saved_search_limit")
    );
    assert_eq!(
        running
            .duplicate_saved_search(&path, &row, "copy")
            .err()
            .as_deref(),
        Some("saved_search_limit")
    );
    assert_eq!(std::fs::read(&path).unwrap(), before);
    row.name = "Renamed".into();
    running.save_saved_search(&path, row.clone()).unwrap();
    assert_eq!(running.saved_searches[0], row);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_import_rolls_back_the_entire_batch_on_failure() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let config = sample(1);
    config.save(&path).unwrap();
    let before = std::fs::read(&path).unwrap();
    let mut running = RunningConfig::new(config.clone());
    let batch = sample(3)
        .saved_searches
        .into_iter()
        .map(|row| to_value(row).unwrap())
        .collect();
    assert!(running
        .import_saved_searches(&path.join("blocked"), batch)
        .is_err());
    assert_eq!(running.saved_searches, config.saved_searches);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_health_legacy_rule_without_language_or_sort_can_be_repaired() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let config = json!({
        "roots": ["/virtual"],
        "saved_searches": [
            {"id": "old", "name": "Old", "query": "report in:/Missing"},
            {"id": "retired", "name": "Retired", "query": "report in:/Missing", "sort": "legacy"}
        ]
    });
    std::fs::write(&path, to_vec(&config).unwrap()).unwrap();
    let mut running = RunningConfig::new(Config::load(&path));
    assert_eq!(running.language, UiLanguage::English);
    assert_eq!(running.saved_searches.len(), 2);
    let mut expected = running.saved_searches.clone();
    for row in &mut expected {
        let reply = running.repair_saved_search(&path, row, "report".into(), vec![]).unwrap();
        assert!(matches!(reply, SavedSearchWrite::Saved(_)));
        row.query = "report".into();
    }
    let reopened = Config::load(&path);
    assert_eq!(reopened.saved_searches, expected);
    assert_eq!(reopened.language, UiLanguage::English);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_health_folders_only_check_absolute_directories() {
    let dir = test_dir();
    let present = dir.to_string_lossy().into_owned();
    let file = format!("{present}/file.txt");
    std::fs::write(&file, b"fixture").unwrap();
    let missing = format!("{present}/no match");
    let invalid = format!("{present}/../outside");
    let states = folder_states(vec![
        present.clone(), file.clone(), missing.clone(), invalid.clone(),
        "relative".into(), present.clone(),
    ]);
    assert_eq!(states.len(), 4);
    assert_eq!(states[&present], PathState::Present);
    assert_eq!(states[&file], PathState::Missing);
    assert_eq!(states[&missing], PathState::Missing);
    assert_eq!(states[&invalid], PathState::Unknown);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_health_repair_is_conditional_and_preserves_usage() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(2);
    let row = &mut config.saved_searches[0];
    row.query = "in:/missing report".into();
    row.pinned = true;
    row.pin_order = Some(0);
    let original = row.clone();
    let mut running = RunningConfig::new(config);
    running.record_saved_search_use(&path, &original, 5000).unwrap();
    let before = running.saved_searches.clone();
    let fix = |cfg: &mut RunningConfig, path: &Path| {
        cfg.repair_saved_search(path, &original, "report".into(), vec!["pdf".into()])
    };
    assert!(running.repair_saved_search(&path, &original, String::new(), vec![]).is_err());
    assert!(fix(&mut running, &path.join("bad")).is_err());
    assert_eq!(running.saved_searches, before);
    assert!(matches!(fix(&mut running, &path), Ok(SavedSearchWrite::Saved(_))));
    let mut expected = before;
    expected[0].query = "report".into();
    assert_eq!(running.saved_searches, expected);
    assert_eq!(Config::load(&path).saved_searches, expected);
    assert!(matches!(fix(&mut running, &path), Ok(SavedSearchWrite::Stale(_))));
    running.delete_saved_search(&path, &original.id, Some(&expected[0])).unwrap();
    assert!(matches!(fix(&mut running, &path), Ok(SavedSearchWrite::Stale(_))));
    assert_eq!(Config::load(&path).saved_searches, expected[1..]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_usage_loads_legacy_and_survives_restart() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let config = sample(2);
    let legacy = to_value(&config).unwrap();
    for row in legacy["saved_searches"].as_array().unwrap() {
        assert!(row.get("useCount").is_none() && row.get("lastUsedAt").is_none());
    }
    std::fs::write(&path, to_vec(&legacy).unwrap()).unwrap();
    let mut running = RunningConfig::new(Config::load(&path));
    assert_eq!(running.saved_searches, config.saved_searches);
    let row = &config.saved_searches[1];
    assert_eq!((row.last_used_at, row.use_count), (0, 0));
    let first = running.record_saved_search_use(&path, row, 5000).unwrap();
    running.record_saved_search_use(&path, row, 7000).unwrap();
    let reply = to_value(first).unwrap();
    assert_eq!(reply["status"], "saved");
    assert_eq!(reply["searches"][1]["useCount"], 1);
    assert_eq!(reply["searches"][1]["lastUsedAt"], 5000);
    let mut expected = config.saved_searches;
    expected[1].last_used_at = 7000;
    expected[1].use_count = 2;
    assert_eq!(Config::load(&path).saved_searches, expected);
    assert_eq!(running.saved_searches, expected);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_usage_merges_interleaved_runs_edits_and_pins() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let stale = running.saved_searches[0].clone();
    running.record_saved_search_use(&path, &stale, 900).unwrap();
    let mut peer = running.saved_searches[1].clone();
    peer.name = "Updated in quick search".into();
    running.save_saved_search(&path, peer.clone()).unwrap();
    let added = sample(3).saved_searches.pop().unwrap();
    running.save_saved_search(&path, added.clone()).unwrap();
    running.record_saved_search_use(&path, &stale, 800).unwrap();
    assert!(running
        .set_saved_search_pinned(&path, &stale, true)
        .unwrap());
    let mut edit = stale;
    edit.name = "New title".into();
    running.save_saved_search(&path, edit.clone()).unwrap();
    edit.use_count = 2;
    edit.last_used_at = 900;
    edit.pinned = true;
    edit.pin_order = Some(0);
    assert_eq!(running.saved_searches, [edit.clone(), peer, added]);
    running
        .duplicate_saved_search(&path, &edit, "copy")
        .unwrap();
    let copy = &running.saved_searches[3];
    assert_eq!((copy.use_count, copy.last_used_at), (0, 0));
    assert_eq!(Config::load(&path).saved_searches, running.saved_searches);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_usage_rejects_stale_and_deleted_rules_and_rolls_back() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(1));
    let old = running.saved_searches[0].clone();
    let mut current = old.clone();
    current.name = "New name".into();
    running.save_saved_search(&path, current.clone()).unwrap();
    let bad = path.join("cannot-write");
    assert!(running.record_saved_search_use(&bad, &current, 1).is_err());
    assert_eq!(running.saved_searches, [current.clone()]);
    for deleted in [false, true] {
        if deleted {
            running
                .delete_saved_search(&path, &current.id, Some(&current))
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let expected = if deleted { &current } else { &old };
        let result = running.record_saved_search_use(&bad, expected, 2).unwrap();
        assert_eq!(
            to_value(result).unwrap(),
            json!({ "status": "stale", "searches": running.saved_searches })
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(Config::load(&path).saved_searches, running.saved_searches);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_pin_is_conditional_persistent_and_independent_of_edits() {
    use std::fs;

    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let old = running.saved_searches[1].clone();
    assert!(!old.pinned);
    assert!(running.set_saved_search_pinned(&path, &old, true).unwrap());
    let pinned = running.saved_searches[1].clone();
    assert!(pinned.pinned);
    assert_eq!(pinned.id, old.id);
    let disk: Config = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(disk.saved_searches, running.saved_searches);
    assert!(!running
        .set_saved_search_pinned(&path, &pinned, true)
        .unwrap());
    assert!(!running.set_saved_search_pinned(&path, &old, true).unwrap());
    assert!(running
        .set_saved_search_pinned(&path.join("bad"), &pinned, false)
        .is_err());
    assert_eq!(running.saved_searches, disk.saved_searches);
    let mut edit = old.clone();
    edit.name = "Renamed".into();
    running.save_saved_search(&path, edit).unwrap();
    assert!(!running
        .set_saved_search_pinned(&path, &pinned, false)
        .unwrap());
    let renamed = running.saved_searches[1].clone();
    assert!(renamed.pinned);
    assert!(running
        .set_saved_search_pinned(&path, &renamed, false)
        .unwrap());
    assert!(!running.saved_searches[1].pinned);
    running
        .delete_preset::<SavedSearch>(&path, &old.id)
        .unwrap();
    assert!(!running.set_saved_search_pinned(&path, &old, true).unwrap());
    assert_eq!(running.saved_searches.len(), 1);
    assert!(!running.saved_searches[0].pinned);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_pin_batch_appends_in_display_order_and_compacts_once() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(5);
    config.saved_searches[2].pinned = true;
    let mut running = RunningConfig::new(config);
    let targets = [4, 0, 3].map(|i| running.saved_searches[i].clone());
    running
        .record_saved_search_use(&path, &targets[1], 500)
        .unwrap();
    assert!(matches!(
        running
            .set_saved_search_pins(&path, &targets, true)
            .unwrap(),
        SavedSearchWrite::Saved(_)
    ));
    let ranks = |c: &RunningConfig| {
        c.saved_searches
            .iter()
            .map(|s| s.pin_order)
            .collect::<Vec<_>>()
    };
    assert_eq!(ranks(&running), [Some(2), None, Some(0), Some(3), Some(1)]);
    let targets = [2, 0].map(|i| running.saved_searches[i].clone());
    let before = running.saved_searches.clone();
    assert!(running
        .set_saved_search_pins(&path.join("bad"), &targets, false)
        .is_err());
    assert_eq!(running.saved_searches, before);
    assert!(matches!(
        running
            .set_saved_search_pins(&path, &targets, false)
            .unwrap(),
        SavedSearchWrite::Saved(_)
    ));
    assert_eq!(ranks(&running), [None, None, None, Some(1), Some(0)]);
    assert_eq!(running.saved_searches[0].last_used_at, 500);
    assert_eq!(running.saved_searches[0].use_count, 1);
    let disk: Config = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(disk.saved_searches, running.saved_searches);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_pin_batch_rejects_stale_or_duplicate_targets_without_writing() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(3));
    let before = running.saved_searches.clone();
    let mut stale = before[1].clone();
    stale.query.push_str(" changed");
    for targets in [
        vec![],
        vec![before[0].clone(), stale],
        vec![before[0].clone(), before[0].clone()],
    ] {
        assert!(matches!(
            running
                .set_saved_search_pins(&path, &targets, true)
                .unwrap(),
            SavedSearchWrite::Stale(_)
        ));
        assert_eq!(running.saved_searches, before);
        assert!(!path.exists());
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_delete_batch_compacts_surviving_pins_and_rolls_back_on_failure() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(6);
    for (rank, index) in [4, 2, 5, 0].into_iter().enumerate() {
        let row = &mut config.saved_searches[index];
        row.pinned = true;
        row.pin_order = Some(rank as u32);
    }
    config.saved_searches[5].use_count = 8;
    config.saved_searches[5].last_used_at = 500;
    let mut running = RunningConfig::new(config);
    let before = running.saved_searches.clone();
    let targets = [3, 2, 4].map(|i| before[i].clone());
    std::fs::write(&path, b"blocked").unwrap();
    assert!(running
        .delete_saved_searches(&path.join("bad"), &targets)
        .is_err());
    assert_eq!(running.saved_searches, before);
    let result = running.delete_saved_searches(&path, &targets).unwrap();
    assert_eq!(result.deleted, 3);
    let mut expected = vec![before[0].clone(), before[1].clone(), before[5].clone()];
    expected[0].pin_order = Some(1);
    expected[2].pin_order = Some(0);
    assert_eq!(running.saved_searches, expected);
    let disk: Config = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(disk.saved_searches, expected);
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({ "deleted": 3, "searches": expected })
    );
    let cleared = running.delete_saved_searches(&path, &expected).unwrap();
    assert_eq!(cleared.deleted, 3);
    assert!(running.saved_searches.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_delete_batch_rejects_any_unconfirmed_row_without_writing() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(5);
    config.saved_searches[2].id = " ".into();
    config.saved_searches[4].id = "s3".into();
    let mut running = RunningConfig::new(config);
    let before = running.saved_searches.clone();
    let mut edited = before[1].clone();
    edited.query.push_str(" changed");
    let mut used = before[1].clone();
    used.use_count = 1;
    used.last_used_at = 123;
    for targets in [
        vec![],
        vec![before[0].clone(), edited],
        vec![before[0].clone(), used],
        vec![before[0].clone(), before[0].clone()],
        vec![before[0].clone(), before[2].clone()],
        vec![before[0].clone(), before[3].clone()],
    ] {
        let result = running.delete_saved_searches(&path, &targets).unwrap();
        assert_eq!(result.deleted, 0);
        assert_eq!(running.saved_searches, before);
        assert!(!path.exists());
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_pin_order_moves_only_adjacent_current_pins() {
    use std::fs;

    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(4));
    for index in [0, 1, 2] {
        let row = running.saved_searches[index].clone();
        assert!(running.set_saved_search_pinned(&path, &row, true).unwrap());
    }
    let ranks = |config: &RunningConfig| {
        config
            .saved_searches
            .iter()
            .map(|row| (row.id.clone(), row.pin_order))
            .collect::<Vec<_>>()
    };
    assert_eq!(ranks(&running), vec![
        ("s0".into(), Some(0)),
        ("s1".into(), Some(1)),
        ("s2".into(), Some(2)),
        ("s3".into(), None),
    ]);
    let first = running.saved_searches[0].clone();
    let third = running.saved_searches[2].clone();
    let before = fs::read(&path).unwrap();
    assert!(!running
        .move_saved_search_pin(&path, &first, &third)
        .unwrap());
    assert_eq!(fs::read(&path).unwrap(), before);

    let second = running.saved_searches[1].clone();
    assert!(running
        .move_saved_search_pin(&path, &first, &second)
        .unwrap());
    assert_eq!(ranks(&running)[..3], [
        ("s0".into(), Some(1)),
        ("s1".into(), Some(0)),
        ("s2".into(), Some(2)),
    ]);
    let stale = first;
    let before_stale = fs::read(&path).unwrap();
    assert!(!running
        .move_saved_search_pin(&path, &stale, &second)
        .unwrap());
    assert_eq!(fs::read(&path).unwrap(), before_stale);

    let current_first = running.saved_searches[0].clone();
    let current_third = running.saved_searches[2].clone();
    assert!(running
        .move_saved_search_pin(&path, &current_first, &current_third)
        .unwrap());
    let current_first = running.saved_searches[0].clone();
    assert!(running
        .set_saved_search_pinned(&path, &current_first, false)
        .unwrap());
    assert_eq!(ranks(&running)[..3], [
        ("s0".into(), None),
        ("s1".into(), Some(0)),
        ("s2".into(), Some(1)),
    ]);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_delete_checks_the_confirmed_rule_before_writing() {
    use std::fs;

    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(2));
    let before = running.saved_searches[0].clone();
    let mut edited = before.clone();
    edited.name = "Edited elsewhere".into();
    running.save_saved_search(&path, edited.clone()).unwrap();
    let bytes = fs::read(&path).unwrap();
    let other = running.saved_searches[1].clone();
    let mut pinned = edited.clone();
    pinned.pinned = true;
    let mut query = edited.clone();
    query.query.push('!');
    let mut kinds = edited.clone();
    kinds.kinds.push("image".into());
    let mut sort = edited.clone();
    sort.sort = "oldest".into();
    let mut semantic = edited.clone();
    semantic.semantic = true;
    for stale in [
        None,
        Some(&before),
        Some(&pinned),
        Some(&other),
        Some(&query),
        Some(&kinds),
        Some(&sort),
        Some(&semantic),
    ] {
        assert!(matches!(
            running.delete_saved_search(&path, &edited.id, stale),
            Err(error) if error == "saved_search_changed"
        ));
        assert_eq!(running.saved_searches, [edited.clone(), other.clone()]);
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    assert!(running
        .delete_saved_search(&path.join("bad"), &edited.id, Some(&edited))
        .is_err());
    assert_eq!(running.saved_searches[0], edited);
    running
        .delete_saved_search(&path, &edited.id, Some(&edited))
        .unwrap();
    assert_eq!(Config::load(&path).saved_searches, [other]);
    assert!(running
        .delete_saved_search(&path, &edited.id, Some(&edited))
        .is_err());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_duplicate_appends_an_unpinned_copy_of_the_current_rule() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut config = sample(2);
    let source = &mut config.saved_searches[0];
    source.name = "Café".into();
    source.semantic = true;
    source.kinds.push("image".into());
    source.pinned = true;
    source.pin_order = Some(0);
    let mut running = RunningConfig::new(config);
    let original = running.saved_searches[0].clone();
    // Another window reserves the first name after the original was displayed.
    let mut other = running.saved_searches[1].clone();
    other.name = " Cafe\u{301} copy ".into();
    running.save_saved_search(&path, other).unwrap();
    let before = running.saved_searches.clone();
    let result = running
        .duplicate_saved_search(&path, &original, "copy")
        .unwrap();
    assert_eq!(
        to_value(result).unwrap(),
        json!({
            "status": "saved", "searches": running.saved_searches
        })
    );
    assert_eq!(running.saved_searches[..2], before);
    let copy = &running.saved_searches[2];
    assert!(!copy.id.is_empty() && before.iter().all(|row| row.id != copy.id));
    assert_eq!(
        *copy,
        SavedSearch {
            id: copy.id.clone(),
            name: "Café copy 2".into(),
            pinned: false,
            pin_order: None,
            ..original.clone()
        }
    );
    assert_eq!(Config::load(&path).saved_searches, running.saved_searches);
    let committed = running.saved_searches.clone();
    assert!(running
        .duplicate_saved_search(&path.join("bad"), &original, "copy")
        .is_err());
    assert_eq!(running.saved_searches, committed);

    let mut renamed = original.clone();
    renamed.name = "Updated".into();
    running.save_saved_search(&path, renamed.clone()).unwrap();
    for deleted in [false, true] {
        if deleted {
            running
                .delete_saved_search(&path, &renamed.id, Some(&renamed))
                .unwrap();
        }
        let latest = running.saved_searches.clone();
        let stale = running
            .duplicate_saved_search(&path.join("bad"), &original, "copy")
            .unwrap();
        assert_eq!(
            to_value(stale).unwrap(),
            json!({"status": "stale", "searches": latest})
        );
        assert_eq!(running.saved_searches, latest);
        assert_eq!(Config::load(&path).saved_searches, latest);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_duplicate_preserves_the_suffix_at_the_name_limit() {
    let name = "🔍".repeat(120);
    let taken = SavedSearch {
        name: format!("{} 副本", "🔍".repeat(117)),
        ..Default::default()
    };
    let next = saved_search_copy_name(&[taken], &name, "副本").unwrap();
    assert_eq!(next, format!("{} 副本 2", "🔍".repeat(115)));
    assert!(saved_search_copy_name(&[], &name, "").is_err());
    assert!(saved_search_copy_name(&[], &name, &name).is_err());
}

#[test]
fn saved_search_pin_and_delete_reject_ambiguous_or_blank_ids_without_writing() {
    let dir = test_dir();
    let path = dir.join("config.json");
    for id in ["s0", " "] {
        let mut config = sample(2);
        config.saved_searches[1].id = id.into();
        let original = config.saved_searches.clone();
        let mut running = RunningConfig::new(config);
        for row in original.iter().filter(|row| row.id == id) {
            assert!(matches!(
                running.record_saved_search_use(&path, row, 100).unwrap(),
                SavedSearchWrite::Stale(_)
            ));
            assert!(matches!(
                running.duplicate_saved_search(&path, row, "copy").unwrap(),
                SavedSearchWrite::Stale(_)
            ));
            assert!(matches!(
                running.delete_saved_search(&path, &row.id, Some(row)),
                Err(error) if error == "saved_search_changed"
            ));
            assert!(!running.set_saved_search_pinned(&path, row, true).unwrap());
        }
        assert_eq!(running.saved_searches, original);
        assert!(!path.exists());
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_search_write_rechecks_the_current_row_and_preserves_the_winner() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(0));
    let winner = SavedSearch {
        id: "other-window".into(),
        name: "Cafe\u{301}".into(),
        query: "original".into(),
        sort: "recent".into(),
        ..Default::default()
    };
    let imported = SavedSearch {
        id: "import".into(),
        name: "\u{feff} Café\u{a0}".into(),
        query: "must not replace original".into(),
        ..winner.clone()
    };
    let photos = SavedSearch {
        id: "photos".into(),
        name: "Photos".into(),
        query: "pictures".into(),
        ..winner.clone()
    };

    // The importer has already checked its empty snapshot. Another window
    // commits this very name before the importer enters the config lock.
    let stale = running.presets::<SavedSearch>();
    running.save_saved_search(&path, winner.clone()).unwrap();
    assert_eq!(to_value(stale).unwrap(), json!([]));
    let before = std::fs::read(&path).unwrap();
    let conflict = running.save_saved_search(&path, imported).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let saved = running.save_saved_search(&path, photos.clone()).unwrap();
    assert_eq!(
        to_value(conflict).unwrap(),
        json!({"status": "duplicate", "searches": [winner]})
    );
    assert_eq!(
        to_value(saved).unwrap(),
        json!({"status": "saved", "searches": [winner, photos]})
    );
    let mut edit = photos.clone();
    edit.name = "Café".into();
    // A name conflict never reaches the filesystem, even on a rename.
    assert!(matches!(
        running.save_saved_search(&path.join("bad"), edit).unwrap(),
        SavedSearchWrite::Duplicate(_)
    ));
    assert_eq!(running.saved_searches, [winner.clone(), photos.clone()]);
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&*running).unwrap());

    let mut edit = winner;
    edit.query = "same id".into();
    running.save_saved_search(&path, edit.clone()).unwrap();
    let mut distinct = photos;
    distinct.name = "café".into();
    running.save_saved_search(&path, distinct.clone()).unwrap();
    assert_eq!(running.saved_searches, [edit, distinct]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn empty_preset_replies_do_not_retain_the_config() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut running = RunningConfig::new(sample(1));
    let searches = running.delete_preset::<SavedSearch>(&path, "s0").unwrap();
    let collections = running
        .delete_preset::<UserCollection>(&path, "c0")
        .unwrap();
    assert!(Arc::get_mut(&mut running.config).is_some());
    running
        .save_preset(&path, sample(1).saved_searches.remove(0))
        .unwrap();
    assert_eq!(to_vec(&searches).unwrap(), b"[]");
    assert_eq!(to_vec(&collections).unwrap(), b"[]");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn boot_and_preset_replies_share_one_version_until_an_edit_changes_it() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let original = sample(3);
    let mut running = RunningConfig::new(original.clone());
    let (Some(SnapshotConfig::Full(boot)), Some(0)) = running.snapshot(None, None) else {
        panic!("expected full startup snapshot");
    };
    let searches = running.presets::<SavedSearch>();
    let collections = running.presets::<UserCollection>();
    assert!(Arc::ptr_eq(&boot, searches.0.as_ref().unwrap()));
    assert!(Arc::ptr_eq(&boot, collections.0.as_ref().unwrap()));

    // Same-value writes still check disk, even with outstanding replies.
    let search = original.saved_searches[0].clone();
    let saved = running.save_preset(&path, search.clone()).unwrap();
    assert!(Arc::ptr_eq(&boot, saved.0.as_ref().unwrap()));
    std::fs::remove_file(&path).unwrap();
    let unchanged = running
        .delete_preset::<UserCollection>(&path, "absent")
        .unwrap();
    assert!(Arc::ptr_eq(&boot, unchanged.0.as_ref().unwrap()));
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&original).unwrap());
    running
        .save_paused(&path, original.background_paused)
        .unwrap();
    assert!(Arc::ptr_eq(&boot, &running.config));
    assert_eq!(running.revision, 1);

    let mut expected = original.clone();
    expected.saved_searches[0].query = "new".into();
    let updated = running
        .save_preset(&path, expected.saved_searches[0].clone())
        .unwrap();
    assert!(!Arc::ptr_eq(&boot, &running.config));
    assert!(Arc::ptr_eq(updated.0.as_ref().unwrap(), &running.config));
    let deleted = running
        .delete_preset::<UserCollection>(&path, "c1")
        .unwrap();
    expected.user_collections.remove(1);
    assert_eq!(running.revision, 1);
    assert!(running
        .save_preset(&path.join("bad"), search.clone())
        .is_err());
    assert_eq!(to_vec(&*running).unwrap(), to_vec(&expected).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&expected).unwrap());

    // Serialize out of order after a second edit and after dropping the state.
    running.save_preset(&path, search).unwrap();
    running
        .save_paused(&path, !original.background_paused)
        .unwrap();
    drop(running);
    assert_eq!(
        to_vec(&deleted).unwrap(),
        to_vec(&expected.user_collections).unwrap()
    );
    assert_eq!(
        to_vec(&updated).unwrap(),
        to_vec(&expected.saved_searches).unwrap()
    );
    assert_eq!(
        to_vec(&collections).unwrap(),
        to_vec(&original.user_collections).unwrap()
    );
    assert_eq!(
        to_vec(&searches).unwrap(),
        to_vec(&original.saved_searches).unwrap()
    );
    assert_eq!(
        to_vec(&SnapshotConfig::Full(boot)).unwrap(),
        to_vec(&original).unwrap()
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn deletion_rolls_back_duplicate_ids_in_order_and_keeps_settings_reusable() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let mut c = sample(5);
    c.user_collections[2].id = "c0".into();
    c.user_collections[4].id = "c0".into();
    let mut running = RunningConfig::new(c.clone());
    let reply = running.settings();
    running
        .delete_preset::<UserCollection>(&path, "absent")
        .unwrap();
    assert!(running
        .delete_preset::<UserCollection>(&path.join("child"), "c0")
        .is_err());
    assert_eq!(running.user_collections, c.user_collections);
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&c).unwrap());
    let kept = running
        .delete_preset::<UserCollection>(&path, "c0")
        .unwrap();
    c.user_collections.retain(|item| item.id != "c0");
    assert_eq!(to_vec(&kept).unwrap(), to_vec(&c.user_collections).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&c).unwrap());
    assert_eq!(running.revision, 0);
    assert!(Arc::ptr_eq(&reply.scope, &running.settings().scope));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn settings_and_preset_writes_preserve_the_other_fields_and_rollback_on_error() {
    let dir = test_dir();
    let path = dir.join("config.json");
    let original = sample(2);
    let mut running = RunningConfig::new(original.clone());
    let edit = || SettingsEdit {
        theme: Some("light".into()),
        language: Some(UiLanguage::English),
        content_search: Some(true),
        hotkey: Some("Ctrl+Space".into()),
        roots: Some(vec!["/Documents/another".into()]),
        excluded_paths: Some(vec![]),
        excluded_names: Some(vec![".git".into()]),
        ..Default::default()
    };
    let original_reply = running.settings();
    assert!(Arc::ptr_eq(
        &original_reply.scope,
        &running.settings().scope
    ));
    let undo = running.apply(&path, edit()).unwrap();
    assert!(!Arc::ptr_eq(
        &original_reply.scope,
        &running.settings().scope
    ));
    assert_eq!(
        to_value(&original_reply).unwrap(),
        to_value(uncached_settings(&original)).unwrap()
    );
    let changed = running.snapshot(Some(SnapshotView::Settings), Some(0));
    assert_eq!(changed.1, Some(1));
    assert_eq!(
        to_value(changed.0).unwrap(),
        to_value(running.settings()).unwrap()
    );
    assert_eq!(running.theme, "light");
    assert_eq!(running.hotkey, "Ctrl+Space");
    assert_eq!(running.language, UiLanguage::English);
    assert!(running.content_search);
    assert!(running.excluded_paths.is_empty());
    assert_eq!(running.excluded_names, [".git"]);
    assert_eq!(running.roots, [PathBuf::from("/Documents/another")]);
    assert_eq!(running.saved_searches, original.saved_searches);
    assert_eq!(running.user_collections, original.user_collections);

    // A later index failure must not undo an intervening preset edit.
    let saved = running.delete_preset::<SavedSearch>(&path, "s0").unwrap();
    assert_eq!(
        to_vec(&saved).unwrap(),
        to_vec(&original.saved_searches[1..]).unwrap()
    );
    assert!(running
        .snapshot(Some(SnapshotView::Settings), changed.1)
        .0
        .is_none());
    running.apply(&path, undo).unwrap();
    let mut expected = original;
    expected.saved_searches.remove(0);
    assert_eq!(to_value(&*running).unwrap(), to_value(&expected).unwrap());

    running.save_paused(&path, true).unwrap();
    expected.background_paused = true;
    let (reply, revision) = running.snapshot(Some(SnapshotView::Settings), Some(2));
    assert_eq!(revision, Some(3));
    assert_eq!(to_value(reply).unwrap()["background_paused"], true);
    let invalid = path.join("child");
    assert!(running.apply(&invalid, edit()).is_err());
    assert!(running.save_paused(&invalid, false).is_err());
    let mut search = running.saved_searches[0].clone();
    search.name = "Updated".into();
    assert!(running.save_preset(&invalid, search.clone()).is_err());
    search.id = "added".into();
    assert!(running.save_preset(&invalid, search).is_err());
    assert!(running
        .delete_preset::<UserCollection>(&invalid, "c0")
        .is_err());
    assert!(running
        .snapshot(Some(SnapshotView::Settings), revision)
        .0
        .is_none());
    assert_eq!(to_value(&*running).unwrap(), to_value(&expected).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), to_vec(&expected).unwrap());
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

// Only configuration fields and preset lists, without status, disk writes or IPC.
// Compare owned copies against shared replies, including JSON serialization.
#[test]
#[ignore = "short release benchmark, run with --ignored --nocapture --test-threads=1"]
fn settings_sync_latency() {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Reply<T> {
        config: Option<T>,
        #[serde(skip_serializing_if = "Option::is_none")]
        settings_revision: Option<u64>,
    }

    // Same wire format as a command saving only the excluded paths.
    #[derive(Serialize)]
    struct OwnedPaths {
        #[serde(rename = "settingsRevision")]
        settings_revision: u64,
        excluded_paths: Vec<PathBuf>,
    }

    // Isolate the three lists on a cache miss. Both sides build and drop
    // the scope on each iteration, without preferences or preset lists.
    #[derive(Serialize)]
    struct OwnedScope {
        roots: Vec<PathBuf>,
        excluded_paths: Vec<PathBuf>,
        excluded_names: Vec<String>,
    }

    for (count, batch) in [(0, 1024), (1, 1024), (100, 64)] {
        let running = RunningConfig::new(sample(count));
        let paths_edit = SettingsEdit {
            excluded_paths: Some(vec![]),
            ..Default::default()
        };
        let measure = |encode: &dyn Fn() -> Vec<u8>| {
            let start = Instant::now();
            for _ in 0..batch {
                black_box(encode());
            }
            start.elapsed().as_secs_f64() * 1e6 / batch as f64
        };
        for name in [
            "reused",
            "settings",
            "scope",
            "patch",
            "paths",
            "quick",
            "full",
            "searches",
            "collections",
        ] {
            let known = (name == "reused").then_some(0);
            let baseline = || {
                let config = black_box(&*running);
                match name {
                    "searches" => to_vec(&config.saved_searches.clone()),
                    "collections" => to_vec(&config.user_collections.clone()),
                    "patch" => to_vec(&uncached_settings(config)),
                    "scope" => to_vec(&OwnedScope {
                        roots: config.roots.clone(),
                        excluded_paths: config.excluded_paths.clone(),
                        excluded_names: config.excluded_names.clone(),
                    }),
                    "paths" => to_vec(&OwnedPaths {
                        settings_revision: running.revision,
                        excluded_paths: config.excluded_paths.clone(),
                    }),
                    "full" => to_vec(&Reply {
                        config: Some(config.clone()),
                        settings_revision: Some(running.revision),
                    }),
                    "quick" => to_vec(&Reply {
                        config: Some(QuickSettings::from(config)),
                        settings_revision: None,
                    }),
                    _ => to_vec(&Reply {
                        config: Some(uncached_settings(config)),
                        settings_revision: None,
                    }),
                }
                .unwrap()
            };
            let current = || {
                let running = black_box(&running);
                let view = match name {
                    "searches" => return to_vec(&running.presets::<SavedSearch>()).unwrap(),
                    "collections" => return to_vec(&running.presets::<UserCollection>()).unwrap(),
                    "scope" => return to_vec(&Scope::from(running.config.as_ref())).unwrap(),
                    "paths" => return to_vec(&running.patch(&paths_edit)).unwrap(),
                    "patch" => {
                        let edit = SettingsEdit {
                            theme: Some("light".into()),
                            ..Default::default()
                        };
                        return to_vec(&running.patch(&edit)).unwrap();
                    }
                    "full" => None,
                    "quick" => Some(SnapshotView::Quick),
                    _ => Some(SnapshotView::Settings),
                };
                let (config, settings_revision) = running.snapshot(view, black_box(known));
                to_vec(&Reply {
                    config,
                    settings_revision,
                })
                .unwrap()
            };
            if !matches!(name, "reused" | "settings" | "patch") {
                assert_eq!(baseline(), current());
            }
            let mut old = Vec::new();
            let mut new = Vec::new();
            let mut wins = 0;
            for round in 0..13 {
                let (a, b) = if round % 2 == 0 {
                    (measure(&baseline), measure(&current))
                } else {
                    let b = measure(&current);
                    (measure(&baseline), b)
                };
                if round >= 2 {
                    old.push(a);
                    new.push(b);
                    wins += usize::from(b < a);
                }
            }
            old.sort_by(f64::total_cmp);
            new.sort_by(f64::total_cmp);
            println!(
                "{name} n={count} bytes {} -> {} us {:.3} -> {:.3} wins {wins}/11",
                baseline().len(),
                current().len(),
                old[5],
                new[5]
            );
        }
    }
}

#[test]
fn workspace_package_is_one_durable_edit_or_no_change() {
    use std::fs;
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut live = RunningConfig::new(sample(1));
    live.persist(&path, true).unwrap();
    let before = live.workspace();
    let original = fs::read(&path).unwrap();
    let mut next = RunningConfig::new(sample(2)).workspace();
    next.collections[1].query.clear();
    next.collections[1].kinds.clear();
    next.collections[1].group = Some(lumen_core::config::ConditionGroup {
        mode: "or".into(),
        conditions: vec![lumen_core::config::CollectionCondition::Name { value: "annual".into() }],
    });
    next.searches[1].pinned = true;
    next.searches[1].pin_order = Some(0);
    next.history.push(SearchHistory {
        name: "年度".into(), pinned: true, sort: "name".into(), query: "report".into(),
        ..SearchHistory::default()
    });
    next.favorites.push("/virtual/demo.txt".into());
    next.groups.push(FavoriteGroup { name: "Reports".into(), paths: next.favorites.clone() });
    for kind in 0..5 {
        let mut rejected = next.clone();
        match kind {
            0 => rejected.searches[1].name = before.searches[0].name.clone(),
            1 => rejected.collections[1].name = before.collections[0].name.clone(),
            2 => rejected.favorites[0] = "/virtual/../other".into(),
            3 => rejected.groups[0].paths.push("/absent".into()),
            _ => rejected.collections[1].group.as_mut().unwrap().mode = "bad".into(),
        }
        assert_eq!(live.import_workspace(&path, before.clone(), rejected).unwrap_err(), "workspace_invalid");
        assert_eq!(live.workspace(), before);
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    // Writing the temp file succeeds, but renaming it over a directory fails.
    let blocked = dir.join("directory");
    fs::create_dir(&blocked).unwrap();
    assert_eq!(live.import_workspace(&blocked, before.clone(), next.clone()).unwrap_err(), "workspace_write");
    assert_eq!(live.workspace(), before);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    live.import_workspace(&path, before.clone(), next.clone()).unwrap();
    assert_eq!(live.workspace(), next);
    let loaded = RunningConfig::new(Config::load(&path));
    assert_eq!(loaded.workspace(), next);
    assert_eq!(loaded.theme, "dark");
    assert_eq!(loaded.language, UiLanguage::Traditional);
    assert_eq!(live.import_workspace(&path, before, next.clone()).unwrap_err(), "workspace_changed");
    assert_eq!(live.workspace(), next);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rename_file_lists_follow_only_successes_and_preserve_pin_order() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut cfg = sample(1);
    let a = "/virtual/a.txt".to_string();
    let b = "/virtual/b.txt".to_string();
    let renamed = "/virtual/after-a.txt".to_string();
    cfg.favorites = vec![b.clone(), a.clone()];
    cfg.favorite_groups = vec![FavoriteGroup { name: "Review".into(), paths: vec![a.clone(), b.clone()] }];
    cfg.recent_files = vec![
        RecentFile { path: b.clone(), open_count: 1, last_opened: 20, pinned: true, pin_order: Some(1) },
        RecentFile { path: a.clone(), open_count: 2, last_opened: 10, pinned: true, pin_order: Some(0) },
    ];
    let original = cfg.recent_files.clone();
    let mut live = RunningConfig::new(cfg);
    live.persist(&path, true).unwrap();
    let before = live.workspace();
    let moves = [PathBuf::from(&a), PathBuf::from(&renamed)];
    let conflicts = live.rename_conflicts();
    assert!(conflicts(&moves[0], Path::new(&b)));
    assert!(!conflicts(&moves[0], &moves[1]));
    assert!(live.follow_renames(&path.join("blocked"), &moves).is_err());
    assert_eq!(live.workspace(), before);
    assert_eq!(live.recent_files, original);
    assert_eq!(live.follow_renames(&path, &moves).unwrap(), (true, true));
    let mut expected = original.clone();
    expected[1].path = renamed.clone();
    let mut restarted = RunningConfig::new(Config::load(&path));
    assert_eq!(restarted.recent_files, expected);
    assert_eq!(restarted.favorites, [b.clone(), renamed.clone()]);
    assert_eq!(restarted.favorite_groups[0].paths, [renamed, b]);
    assert_eq!(restarted.follow_renames(&path, &[moves[1].clone(), moves[0].clone()]).unwrap(), (true, true));
    let restored = RunningConfig::new(Config::load(&path));
    assert_eq!(restored.workspace(), before);
    assert_eq!(restored.recent_files, original);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn quick_action_history_is_bounded_atomic_and_backward_compatible() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut config = sample(1);
    assert!(config.quick_actions.is_empty());
    let mut old = serde_json::to_value(&config).unwrap();
    assert!(old.get("quick_actions").is_none());
    old["quick_actions"] = serde_json::json!(["open", 4, "unknown", "open", "copy"]);
    config = serde_json::from_value(old).unwrap();
    assert_eq!(config.quick_actions, ["open", "copy"]);
    let mut running = RunningConfig::new(config);
    for action in ["rename", "favorite", "rename", "preview"] {
        running.quick_actions(&path, Some(action.into()), None).unwrap();
    }
    let history = running.quick_actions(&path, None, None).unwrap();
    assert_eq!(history, ["preview", "rename", "favorite"]);
    assert_eq!(Config::load(&path).quick_actions, history);
    assert!(running.quick_actions(&path, Some("other".into()), None).is_err());
    assert_eq!(running.quick_actions(&path, None, Some(vec![])).unwrap(), history);
    assert!(running.quick_actions(&path.join("bad"), None, Some(history.clone())).is_err());
    assert_eq!(running.quick_actions(&path, None, None).unwrap(), history);
    assert_eq!(Config::load(&path).quick_actions, history);
    assert!(running.quick_actions(&path, None, Some(history)).unwrap().is_empty());
    assert!(Config::load(&path).quick_actions.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn collection_history_tracks_sets_and_rolls_back_with_rule_deletion() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let mut running = RunningConfig::new(sample(1));
    let rule = running.user_collections[0].clone();
    let item = |revision, paths: &[&str]| Some(MatchObservation {
        revision, paths: paths.iter().map(|p| p.to_string()).collect(),
    });
    let first = running.collection_history(&path, "c0", Some(&rule), item(0, &["/a", "/b"])).unwrap();
    assert_eq!(first.revision, 1);
    assert_eq!(first.latest, None);
    let second = running.collection_history(&path, "c0", Some(&rule), item(1, &["/b", "/c"])).unwrap();
    let change = second.latest.unwrap();
    assert_eq!(change.added, ["/c"]);
    assert_eq!(change.removed, ["/a"]);
    assert!(change.at > 0);
    let mut running = RunningConfig::new(Config::load(&path));
    let unchanged = running.collection_history(&path, "c0", Some(&rule), item(2, &["/c", "/b"])).unwrap();
    assert_eq!(unchanged.latest, Some(change));
    assert_eq!(unchanged.revision, 2);
    let before = running.collection_history.clone();
    let bad = path.join("not-a-directory");
    assert!(running.collection_history(&path, "c0", Some(&rule), item(1, &[])).is_err());
    assert!(running.collection_history(&path, "c0", Some(&rule), item(2, &["/dup", "/dup"])).is_err());
    let mut edited = rule.clone();
    edited.query = "other".into();
    assert!(running.collection_history(&path, "c0", Some(&edited), item(2, &[])).is_err());
    assert!(running.collection_history(&bad, "c0", Some(&rule), item(2, &[])).is_err());
    assert!(running.delete_user_collection(&bad, "c0", None).is_err());
    assert_eq!(running.collection_history, before);
    assert_eq!(Config::load(&path).collection_history, before);
    running.collection_history(&path, "invoices", None, item(0, &[])).unwrap();
    running.delete_user_collection(&path, "c0", None).unwrap();
    assert!(running.collection_history(&path, "c0", Some(&rule), item(2, &[])).is_err());
    let saved = Config::load(&path);
    assert!(saved.user_collections.is_empty());
    assert_eq!(saved.collection_history.len(), 1);
    assert!(saved.collection_history[0].matches("invoices", true));
    running.save_user_collection(&path, rule.clone(), Some(&[]), Some(0)).unwrap();
    assert_eq!(running.collection_history(&path, "c0", Some(&rule), None).unwrap().revision, 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn collection_history_limits_and_bad_legacy_rows_are_isolated() {
    let mut config = sample(18);
    let paths: Vec<_> = (0..2048).map(|i| format!("/test/{i}")).collect();
    let history = MatchSnapshot::observe(&[], "c0", false, 0, paths, 123).unwrap().unwrap();
    let large = vec![format!("/{}", "a".repeat(256 * 1024))];
    assert_eq!(MatchSnapshot::observe(&history, "c0", false, 1, large, 124), Err("collection_history_limit"));
    let removed = MatchSnapshot::observe(&history, "c0", false, 1, vec![], 124).unwrap().unwrap();
    assert_eq!(removed[0].latest.as_ref().unwrap().removed.len(), 2048);
    for i in 0..18 {
        config.collection_history = MatchSnapshot::observe(
            &config.collection_history, &format!("c{i}"), false, 0, vec![], 125,
        ).unwrap().unwrap();
    }
    assert_eq!(config.collection_history.len(), 16);
    assert_eq!(config.collection_history.last().unwrap().id, "c2");
    let mut old = to_value(&config).unwrap();
    old["collection_history"].as_array_mut().unwrap().insert(0, json!({"id":1}));
    let loaded: Config = serde_json::from_value(old).unwrap();
    assert_eq!(loaded.collection_history, config.collection_history);
}

#[test]
fn index_exclusions_require_current_preview_and_atomic_save() {
    let dir = test_dir();
    let path = dir.join("settings.json");
    let config = sample(1);
    let legacy = to_value(&config).unwrap();
    assert!(legacy.get("index_exclusions").is_none());
    let legacy: Config = serde_json::from_value(legacy).unwrap();
    let mut running = RunningConfig::new(legacy);
    let rules = IndexExclusion::prepare(&[
        IndexExclusion::Path("/virtual/logs/".into()),
        IndexExclusion::Folder(" Build ".into()),
        IndexExclusion::Extension("*.PDF".into()),
    ]).unwrap();
    assert!(running.index_exclusions.is_empty());
    assert!(running.confirm_exclusions(&path, 0, 1).is_err());
    let first = running.review_exclusions(vec![], rules.clone(), 3).unwrap();
    assert_eq!(first.count, 3);
    assert!(!path.exists());
    let second = running.review_exclusions(vec![], rules.clone(), 4).unwrap();
    assert!(running.reviewed_rules(first.ticket).is_err());
    assert!(running.confirm_exclusions(&path, second.ticket, 5).is_err());
    assert!(running.confirm_exclusions(&path, second.ticket, 4).is_err());
    assert!(!path.exists());
    let review = running.review_exclusions(vec![], rules.clone(), 5).unwrap();
    assert_eq!(running.reviewed_rules(review.ticket).unwrap(), rules);
    running.config.save(&path).unwrap();
    assert!(running.confirm_exclusions(&path.join("invalid"), review.ticket, 5).is_err());
    assert!(running.index_exclusions.is_empty());
    let patch = running.confirm_exclusions(&path, review.ticket, 5).unwrap();
    assert_eq!(patch.index_exclusions, Some(rules.clone()));
    assert!(running.confirm_exclusions(&path, review.ticket, 5).is_err());
    assert!(running.review_exclusions(vec![], vec![], 0).is_err());
    let loaded = Config::load(&path);
    assert_eq!(loaded.index_exclusions, rules);
    assert_eq!(loaded.excluded_names, running.excluded_names);
    assert_eq!(to_value(running.settings()).unwrap()["index_exclusions"], json!(rules));
    let remove = running.review_exclusions(rules, vec![], 0).unwrap();
    running.confirm_exclusions(&path, remove.ticket, 0).unwrap();
    assert!(Config::load(&path).index_exclusions.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn scope_presets_restore_all_lists_together_and_recheck_before_writing() {
    use lumen_core::config::{IndexScope, ScopePreset};
    use lumen_core::Index;

    let dir = test_dir();
    let path = dir.join("settings.json");
    let docs = dir.join("docs");
    std::fs::create_dir(&docs).unwrap();
    let mut config = sample(0);
    config.include_external = false;
    config.include_icloud = false;
    config.include_cloud_storage = false;
    config.roots = vec![docs.clone(), dir.join("unavailable")];
    config.excluded_paths = vec![docs.join("private")];
    config.excluded_names = vec!["cache".into(), "*.pdf".into()];
    config.index_exclusions = vec![IndexExclusion::Folder("build".into())];
    let preset = ScopePreset { name: "Documents".into(), scope: IndexScope::from(&config) };
    let mut running = RunningConfig::new(config);
    let invalid = path.join("no-parent");
    std::fs::write(&path, "{}").unwrap();
    assert!(running.edit_scope_preset(&invalid, preset.clone(), false).is_err());
    assert!(running.scope_presets.is_empty());
    running.edit_scope_preset(&path, preset.clone(), false).unwrap();
    assert!(running.edit_scope_preset(&path, preset.clone(), false).is_err());
    let mut duplicate = preset.clone();
    duplicate.name = "Other".into();
    assert!(running.edit_scope_preset(&path, duplicate, false).is_err());
    running.apply(&path, SettingsEdit {
        roots: Some(vec![dir.clone()]), excluded_paths: Some(vec![]),
        excluded_names: Some(vec![]), index_exclusions: Some(vec![]), ..Default::default()
    }).unwrap();
    let current = Mutex::new(RunningConfig::new(Config::load(&path)));
    let expected = IndexScope::from(&**current.lock().unwrap());
    let index = Index::open(dir.join("test.sqlite")).unwrap();
    let insert = |relative: &str| {
        let file = dir.join(relative);
        index.conn().execute("INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
            VALUES (?1,'test','/virtual','txt',1,4,1,1,1,1,1)", [file.to_str().unwrap()]).unwrap();
    };
    for file in ["docs/test.txt", "docs/private/test.txt", "docs/cache/test.txt",
        "docs/build/test.txt", "docs/test.PDF", "docs-old/test.txt"] {
        insert(file);
    }
    let preview = || preview_scope_preset(&current, &index, expected.clone(), preset.clone()).unwrap();
    let first = preview();
    assert_eq!((first.impact.total, first.impact.outside), (6, 5));
    assert_eq!(first.impact.unavailable, vec![dir.join("unavailable")]);
    assert_eq!(IndexScope::from(&Config::load(&path)), expected);
    insert("docs/second.txt");
    assert!(apply_scope_preset(&current, &path, &index, first.ticket).is_err());
    let second = preview();
    current.lock().unwrap().apply(&path, SettingsEdit {
        excluded_names: Some(vec!["added".into()]), ..Default::default()
    }).unwrap();
    assert!(apply_scope_preset(&current, &path, &index, second.ticket).is_err());
    current.lock().unwrap().apply(&path, SettingsEdit {
        excluded_names: Some(vec![]), ..Default::default()
    }).unwrap();
    let ticket = preview().ticket;
    assert!(apply_scope_preset(&current, &invalid, &index, ticket).is_err());
    assert_eq!(IndexScope::from(&**current.lock().unwrap()), expected);
    assert_eq!(IndexScope::from(&Config::load(&path)), expected);
    let patch = apply_scope_preset(&current, &path, &index, ticket).unwrap();
    assert_eq!(patch.settings_revision, 3);
    assert_eq!(patch.index_exclusions.as_ref(), Some(&preset.scope.index_exclusions));
    assert_eq!(IndexScope::from(&Config::load(&path)), preset.scope);
    assert!(apply_scope_preset(&current, &path, &index, ticket).is_err());
    assert!(current.lock().unwrap().edit_scope_preset(&path, preset.clone(), true).unwrap().is_empty());
    let config = Config::load(&path);
    assert_eq!(IndexScope::from(&config), preset.scope);
    assert!(config.scope_presets.is_empty());
    assert!(!config.include_external && !config.include_cloud_storage && !config.include_icloud);
    drop(index);
    std::fs::remove_dir_all(dir).unwrap();
}
