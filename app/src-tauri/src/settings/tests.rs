use super::*;
use lumen_core::{SavedSearch, UserCollection};
use serde_json::{json, to_value, to_vec};
use std::{hint::black_box, time::Instant};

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
        let snapshot = |view| to_value(SnapshotConfig::new(&c, view)).unwrap();
        let mut expected = to_value(&c).unwrap();
        assert_eq!(snapshot(None), expected);
        let settings = serde_json::from_value(json!("settings")).unwrap();
        expected.as_object_mut().unwrap().remove("saved_searches");
        expected.as_object_mut().unwrap().remove("user_collections");
        assert_eq!(snapshot(Some(settings)), expected);
        assert_eq!(to_value(Settings::from(&c)).unwrap(), expected);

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

// Compare the old clone + JSON encoding with each window's actual reply.
// No database, WebView, disk writes or IPC transport in this measurement.
#[test]
#[ignore = "short release benchmark, run with --ignored --nocapture --test-threads=1"]
fn settings_sync_latency() {
    for (count, batch) in [(0, 1024), (100, 64)] {
        let c = sample(count);
        let baseline = || to_vec(&black_box(&c).clone()).unwrap();
        let measure = |encode: &dyn Fn() -> Vec<u8>| {
            let start = Instant::now();
            for _ in 0..batch {
                black_box(encode());
            }
            start.elapsed().as_secs_f64() * 1e6 / batch as f64
        };
        for name in ["quick", "settings", "full"] {
            let current = || {
                let view = match name {
                    "quick" => Some(SnapshotView::Quick),
                    "settings" => Some(SnapshotView::Settings),
                    _ => None,
                };
                to_vec(&SnapshotConfig::new(black_box(&c), view)).unwrap()
            };
            if name == "full" {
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
