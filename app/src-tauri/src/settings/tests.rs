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
        });
        c.user_collections.push(UserCollection {
            id: format!("c{i}"),
            name: format!("Invoices {i}"),
            query: format!("发票 {i}"),
            kinds: vec!["image".into()],
            sort: "name".into(),
            semantic: false,
        });
    }
    c
}

#[test]
fn snapshot_fields_match_the_full_config() {
    let mut guarded = sample(2);
    guarded.scope_needs_review = true;
    guarded.roots.clear();
    for c in [Config::default(), sample(2), guarded] {
        let running = RunningConfig::new(c.clone());
        let snapshot = |view| to_value(running.snapshot(view, None).0).unwrap();
        let mut expected = to_value(&c).unwrap();
        assert_eq!(snapshot(None), expected);
        let settings = serde_json::from_value(json!("settings")).unwrap();
        expected.as_object_mut().unwrap().remove("saved_searches");
        expected.as_object_mut().unwrap().remove("user_collections");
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
    assert_eq!(rev, None);
    assert_eq!(to_value(full).unwrap(), to_value(&*running).unwrap());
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
    assert_ne!(first.background_paused, paused.background_paused);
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
    assert_eq!(
        kept,
        [c.user_collections[1].clone(), c.user_collections[3].clone()]
    );
    c.user_collections = kept;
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
    assert_eq!(saved, original.saved_searches[1..]);
    assert!(running
        .snapshot(Some(SnapshotView::Settings), changed.1)
        .0
        .is_none());
    running.apply(&path, undo).unwrap();
    let mut expected = original;
    expected.saved_searches = saved;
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

// Compare the previous per-view projection with the conditional reply.
// Only the config and revision fields, without status, disk writes or IPC.
#[test]
#[ignore = "short release benchmark, run with --ignored --nocapture --test-threads=1"]
fn settings_sync_latency() {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Reply {
        config: Option<SnapshotConfig>,
        #[serde(skip_serializing_if = "Option::is_none")]
        settings_revision: Option<u64>,
    }

    for (count, batch) in [(0, 1024), (100, 64)] {
        let running = RunningConfig::new(sample(count));
        let measure = |encode: &dyn Fn() -> Vec<u8>| {
            let start = Instant::now();
            for _ in 0..batch {
                black_box(encode());
            }
            start.elapsed().as_secs_f64() * 1e6 / batch as f64
        };
        for name in ["reused", "settings", "quick", "full"] {
            let view = || match name {
                "quick" => Some(SnapshotView::Quick),
                "full" => None,
                _ => Some(SnapshotView::Settings),
            };
            let known = (name == "reused").then_some(0);
            let baseline = || {
                to_vec(&Reply {
                    config: Some(match view() {
                        None => SnapshotConfig::Full(black_box(&running.config).clone()),
                        Some(SnapshotView::Quick) => {
                            SnapshotConfig::Quick(QuickSettings::from(black_box(&running.config)))
                        }
                        Some(SnapshotView::Settings) => {
                            SnapshotConfig::Settings(uncached_settings(black_box(&running.config)))
                        }
                    }),
                    settings_revision: None,
                })
                .unwrap()
            };
            let current = || {
                let (config, settings_revision) =
                    black_box(&running).snapshot(view(), black_box(known));
                to_vec(&Reply {
                    config,
                    settings_revision,
                })
                .unwrap()
            };
            if matches!(name, "quick" | "full") {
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
