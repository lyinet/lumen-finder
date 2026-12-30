use super::*;
use crate::SearchRequest;
use std::fs;

fn setup(dir: &Path) -> (Index, Config) {
    let root = dir.join("docs");
    fs::create_dir(&root).unwrap();
    let index = Index::open(dir.join("index.db")).unwrap();
    let cfg = Config {
        roots: vec![root],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: false,
        ..Default::default()
    };
    (index, cfg)
}

fn queued_file(path: &Path) -> NewFile {
    NewFile::from_path(path, crate::Kind::Document, &path.metadata().unwrap()).unwrap()
}

#[test]
fn mixed_batch_preserves_search_visibility_generation_and_touched_ids() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let old = root.join("oldname.txt");
    let new = root.join("newname.txt");
    let empty = root.join("empty.txt");
    let keep = root.join("keep.txt");
    let folder = root.join("folder");
    let inner = folder.join("nested.txt");
    for path in [&old, &empty, &keep] {
        fs::write(path, b"a").unwrap();
    }
    apply_paths(
        &mut conn,
        &[old.clone(), empty.clone(), keep.clone()],
        &filter,
        &cfg.roots,
    )
    .unwrap();
    conn.execute("DELETE FROM temp.lumen_touched", []).unwrap();
    let req = SearchRequest {
        query: "oldname".into(),
        ..Default::default()
    };
    assert_eq!(index.search(&req).unwrap().total, 1);
    let tx = conn.transaction().unwrap();
    let gen = reserve_generation(&tx).unwrap();
    tx.commit().unwrap();
    fs::rename(&old, &new).unwrap();
    fs::write(&keep, b"longer").unwrap();
    fs::write(&empty, b"").unwrap();
    fs::create_dir(&folder).unwrap();
    fs::write(&inner, b"inside").unwrap();
    let events = [keep, old, new, folder, empty];
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (3, 2)
    );
    assert_eq!(index.search(&req).unwrap().total, 0);
    let req = SearchRequest {
        query: "newname".into(),
        ..req
    };
    assert_eq!(index.search(&req).unwrap().total, 1);
    let rows: (i64, i64) = conn.query_row(
        "SELECT count(*), sum(size) FROM files JOIN temp.lumen_touched USING(id) WHERE seen_gen = ?1",
        [gen], |r| Ok((r.get(0)?, r.get(1)?))
    ).unwrap();
    assert_eq!(rows, (3, 13));
    assert_eq!(index.file_count().unwrap(), 3);
}

#[test]
fn failed_chunk_rolls_back_inserts_deletes_and_touched_ids() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let old = root.join("original.txt");
    fs::write(&old, b"original").unwrap();
    apply_paths(&mut conn, std::slice::from_ref(&old), &filter, &cfg.roots).unwrap();
    fs::remove_file(&old).unwrap();
    conn.execute_batch(
        "DELETE FROM temp.lumen_touched;
         CREATE TEMP TRIGGER fail_live BEFORE INSERT ON files WHEN new.name='fail.txt'
         BEGIN SELECT RAISE(ABORT, 'live rollback'); END;",
    )
    .unwrap();
    let mut paths = vec![old];
    for name in ["saved.txt", "fail.txt"] {
        let path = root.join(name);
        fs::write(&path, b"new").unwrap();
        paths.push(path);
    }
    let error = apply_paths(&mut conn, &paths, &filter, &cfg.roots).unwrap_err();
    assert!(error.to_string().contains("live rollback"));
    let name: String = conn
        .query_row("SELECT name FROM files", [], |r| r.get(0))
        .unwrap();
    assert_eq!(name, "original.txt");
    assert_eq!(index.file_count().unwrap(), 1);
    let n: i64 = conn
        .query_row("SELECT count(*) FROM temp.lumen_touched", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 0);
    conn.execute_batch("DROP TRIGGER fail_live").unwrap();
    assert_eq!(
        apply_paths(&mut conn, &paths, &filter, &cfg.roots).unwrap(),
        (2, 1)
    );
}

#[test]
fn waiting_changes_recheck_replaced_files_and_nested_links() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let file = root.join("changed.txt");
    fs::write(&file, b"a").unwrap();
    let mut files = vec![queued_file(&file)];
    #[cfg(unix)]
    {
        // Group different parents under one root. A safe parent must not
        // authorize the next one.
        let folder = root.join("sub");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("outside.txt");
        fs::write(&path, b"before").unwrap();
        files.push(queued_file(&path));
        let outside = dir.path().join("outside");
        fs::rename(&folder, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &folder).unwrap();
    }
    let mut changes = vec![
        LiveChange::Files { root, files },
        LiveChange::Missing {
            path: file.clone(),
            root,
            missing: 0,
        },
        LiveChange::Excluded {
            path: file.clone(),
            root,
        },
    ];
    fs::write(&file, b"replacement").unwrap();
    let mut counts = (0, 0);
    flush_live(&mut conn, &mut changes, &filter, &mut counts).unwrap();
    assert_eq!(counts, (1, 0));
    let size: i64 = conn
        .query_row("SELECT size FROM files", [], |r| r.get(0))
        .unwrap();
    assert_eq!(size, 11);
}

#[test]
fn overlapping_roots_cache_ancestor_rules_per_selected_root() {
    let dir = tempfile::tempdir().unwrap();
    let outer = dir.path().join("docs");
    let inner = outer.join("chosen");
    fs::create_dir_all(&inner).unwrap();
    fs::write(inner.join("inside.txt"), b"inside").unwrap();
    let outside = outer.join("outside.txt");
    fs::write(&outside, b"outside").unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config {
        roots: vec![PathBuf::from("/"), inner.clone()],
        excluded_paths: vec![outer.clone()],
        ..Default::default()
    };
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();

    assert_eq!(
        apply_paths(&mut conn, &[inner, outside], &filter, &cfg.roots).unwrap(),
        (1, 0)
    );
    assert_eq!(index.file_count().unwrap(), 1);
    let name: String = conn
        .query_row("SELECT name FROM files", [], |r| r.get(0))
        .unwrap();
    assert_eq!(name, "inside.txt");
}

#[test]
fn listed_twins_prefer_the_exact_spelling_and_aliases_use_a_listed_name() {
    use std::ffi::OsStr;

    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    // Some disks keep the two names distinct. Others expose only one.
    for name in ["Å.txt", "A\u{30a}.txt", "가.txt", "plain.txt", "笔记.txt"] {
        fs::write(home.join(name), b"x").unwrap();
    }
    let disk: Vec<_> = fs::read_dir(home)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    let mut listing = Listing::read(home);
    for name in ["Å.txt", "A\u{30a}.txt", "Å.txt", "가.txt", "가.txt"] {
        let name = OsStr::new(name);
        let found = listing.find(name).unwrap();
        assert!(disk.iter().any(|entry| entry == found));
        if disk.iter().any(|entry| entry == name) {
            assert_eq!(found, name);
        } else {
            assert!(same_name(found, name));
        }
    }
    assert_eq!(listing.find(OsStr::new("Ä.txt")), None);
}

#[test]
fn listing_keeps_the_first_equivalent_as_fallback_in_either_order() {
    // Exercise both insertion orders even on disks that merge these names.
    for (first, second) in [("Å.txt", "A\u{30a}.txt"), ("A\u{30a}.txt", "Å.txt")] {
        let mut listing = Listing {
            pending: vec![first.into(), second.into()],
            ..Listing::default()
        };
        for (query, expected) in [
            (first, first),
            (second, second),
            ("Å.txt", first),
            (second, second),
            (first, first),
        ] {
            assert_eq!(
                listing.find(query.as_ref()),
                Some(std::ffi::OsStr::new(expected))
            );
        }
    }
}

#[test]
fn full_listing_keys_match_whole_name_nfc_across_ascii_suffixes() {
    use std::ffi::OsStr;

    for stem in [
        "Cafe\u{301}",
        "Café",
        "A\u{301}\u{323}",
        "각",
        "A\u{30a}K",
        "Å-mid-e\u{301}",
        "plain",
    ] {
        let mut listing = Listing::default();
        for suffix in ["", "K", "-001.txt", "-002.txt"] {
            let name = format!("{stem}{suffix}");
            let key = crate::nfc(&name);
            listing.index_name(name.clone());
            assert!(listing.by_form.contains_key(key.as_ref()));
            assert_eq!(
                listing.find(OsStr::new(key.as_ref())),
                Some(OsStr::new(&name))
            );
        }
        assert_eq!(listing.by_form.len(), 4);
        assert!(listing.twins.is_empty());
    }
}

#[test]
fn full_listing_keeps_the_last_ascii_starter_after_a_prefix() {
    use std::ffi::OsStr;
    use unicode_normalization::UnicodeNormalization;

    for prefix in ["", "x", "2026-12-30-project-photos-export-"] {
        for stem in [
            "e\u{301}",
            "A\u{301}\u{323}-e\u{301}.txt",
            "é-001.txt",
            "K-002.txt",
            "각",
            "\u{344}.txt",
        ] {
            let name = format!("{prefix}{stem}");
            let key: String = name.nfc().collect();
            let mut listing = Listing::default();
            listing.index_name(name.clone());
            assert!(listing.by_form.contains_key(&key));
            for query in [&name, &key] {
                assert_eq!(listing.find(OsStr::new(query)), Some(OsStr::new(&name)));
            }
        }
    }
}

#[test]
fn long_exact_bursts_keep_raw_names_through_four_misses() {
    use std::ffi::OsStr;

    for (first, second) in [("Å.txt", "A\u{30a}.txt"), ("A\u{30a}.txt", "Å.txt")] {
        let mut listing = Listing {
            pending: vec![first.into(), first.into(), second.into(), "é.txt".into()],
            ..Listing::default()
        };
        for _ in 0..Listing::MAX_EXACT_SCANS {
            assert_eq!(listing.find(second.as_ref()), Some(OsStr::new(second)));
        }
        assert!(listing.exact.is_empty());
        assert!(listing.by_form.is_empty());
        for i in Listing::MAX_EXACT_SCANS..LIVE_BATCH {
            let name = if i % 2 == 0 { first } else { second };
            assert_eq!(listing.find(name.as_ref()), Some(OsStr::new(name)));
        }
        assert!(listing.pending.is_empty());
        assert_eq!(listing.exact.len(), 3);
        assert!(listing.by_form.is_empty());

        assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new(first)));
        assert_eq!(listing.exact.len(), 3);
        assert!(listing.by_form.is_empty());
        assert_eq!(listing.find(second.as_ref()), Some(OsStr::new(second)));
        assert_eq!(
            listing.find("e\u{301}.txt".as_ref()),
            Some(OsStr::new("é.txt"))
        );
        assert_eq!(listing.exact.len(), 3);
        assert!(listing.by_form.is_empty());
        assert_eq!(listing.find(second.as_ref()), Some(OsStr::new(second)));
        for _ in 2..Listing::MAX_FORM_PROBES {
            assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new(first)));
            assert_eq!(listing.find(second.as_ref()), Some(OsStr::new(second)));
            assert_eq!(listing.exact.len(), 3);
            assert!(listing.by_form.is_empty());
        }
        assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new(first)));
        assert!(listing.exact.is_empty());
        assert_eq!(listing.by_form.len(), 2);
        assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new(first)));
        assert_eq!(listing.find(second.as_ref()), Some(OsStr::new(second)));
        assert_eq!(listing.find("Ä.txt".as_ref()), None);
    }
}

#[test]
fn fallbacks_preserve_disk_order_and_the_scan_limit() {
    use std::ffi::OsStr;

    for (query, expected) in [
        ("A\u{30a}.txt", Some("Å.txt")),
        ("É.txt", Some("E\u{301}.txt")),
        ("가.txt", Some("가.txt")),
        ("B\u{30a}.txt", None),
    ] {
        for hits in [0, Listing::MAX_EXACT_SCANS - 1, Listing::MAX_EXACT_SCANS] {
            let mut listing = Listing {
                pending: ["Né.txt", "Å.txt", "Å.txt", "E\u{301}.txt", "가.txt"]
                    .map(String::from)
                    .into(),
                ..Listing::default()
            };
            for _ in 0..hits {
                assert!(listing.find("Å.txt".as_ref()).is_some());
            }
            assert_eq!(listing.find(query.as_ref()), expected.map(OsStr::new));
            assert!(listing.by_form.is_empty());
            assert_eq!(listing.exact.is_empty(), hits < Listing::MAX_EXACT_SCANS);
            for _ in hits..=Listing::MAX_EXACT_SCANS {
                assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new("Å.txt")));
            }
            for _ in 1..Listing::MAX_FORM_PROBES {
                assert_eq!(listing.find(query.as_ref()), expected.map(OsStr::new));
                assert_eq!(listing.exact.len(), 5);
                assert!(listing.by_form.is_empty());
            }
            assert_eq!(listing.find(query.as_ref()), expected.map(OsStr::new));
            assert_eq!(listing.by_form.len(), 4);
            assert!(listing.exact.is_empty());
            assert_eq!(listing.find("Å.txt".as_ref()), Some(OsStr::new("Å.txt")));
        }
    }
}

#[test]
fn broad_fallbacks_build_the_index_when_the_budget_is_exceeded() {
    use std::ffi::OsStr;

    for total in [
        Listing::MAX_FORM_CANDIDATES,
        Listing::MAX_FORM_CANDIDATES + 1,
    ] {
        for hits in [0, Listing::MAX_EXACT_SCANS] {
            let mut listing = Listing::default();
            listing.pending.push("Å.txt".into());
            listing
                .pending
                .extend((1..total).map(|i| format!("A{i}é.txt")));
            // Neither a different ASCII initial nor a different ASCII suffix
            // should count toward the limit.
            listing.pending.extend(["Bé.txt".into(), "Aé.csv".into()]);
            for _ in 0..hits {
                assert!(listing.find("Bé.txt".as_ref()).is_some());
            }
            assert_eq!(
                listing.find("A\u{30a}.txt".as_ref()),
                Some(OsStr::new("Å.txt"))
            );
            assert_eq!(
                listing.by_form.is_empty(),
                total == Listing::MAX_FORM_CANDIDATES
            );
            assert_eq!(
                listing.find("Ae\u{301}.csv".as_ref()),
                Some(OsStr::new("Aé.csv"))
            );
            assert_eq!(listing.by_form.len(), total + 2);
        }
    }
}

#[test]
fn two_fallbacks_share_the_candidate_limit() {
    use std::ffi::OsStr;

    for hits in [0, Listing::MAX_EXACT_SCANS] {
        for extra in [0, 1] {
            let half = Listing::MAX_FORM_CANDIDATES / 2;
            let mut listing = Listing::default();
            listing.pending.extend(["Å.txt".into(), "É.csv".into()]);
            listing
                .pending
                .extend((1..half).map(|i| format!("A{i}é.txt")));
            listing
                .pending
                .extend((1..half + extra).map(|i| format!("E{i}é.csv")));
            for _ in 0..hits {
                assert!(listing.find("Å.txt".as_ref()).is_some());
            }
            assert_eq!(
                listing.find("A\u{30a}.txt".as_ref()),
                Some(OsStr::new("Å.txt"))
            );
            assert!(listing.by_form.is_empty());
            assert_eq!(listing.find("É.csv".as_ref()), Some(OsStr::new("É.csv")));
            assert_eq!(
                listing.find("E\u{301}.csv".as_ref()),
                Some(OsStr::new("É.csv"))
            );
            assert_eq!(listing.by_form.is_empty(), extra == 0);
            assert_eq!(listing.find("Ä.txt".as_ref()), None);
            assert_eq!(listing.by_form.len(), Listing::MAX_FORM_CANDIDATES + extra);
        }
    }
}

#[test]
fn fourth_fallback_uses_only_the_remaining_candidate_slots() {
    use std::ffi::OsStr;

    for hits in [0, Listing::MAX_EXACT_SCANS] {
        for extra in [0, 1] {
            let mut listing = Listing::default();
            for i in 0..4 {
                listing
                    .pending
                    .extend((0..16).map(|j| format!("A{j}é-{i}.txt")));
            }
            if extra == 1 {
                listing.pending.push("A16é-3.txt".into());
            }
            for _ in 0..hits {
                assert!(listing.find("A0é-0.txt".as_ref()).is_some());
            }
            for i in 0..4 {
                let event = format!("A0e\u{301}-{i}.txt");
                let disk = format!("A0é-{i}.txt");
                assert_eq!(listing.find(event.as_ref()), Some(OsStr::new(&disk)));
                assert_eq!(listing.by_form.is_empty(), i < 3 || extra == 0);
            }
            assert_eq!(listing.probed_candidates, if extra == 0 { 64 } else { 48 });
            // An exact hit must still win even with no slots remaining.
            assert_eq!(
                listing.find("A1é-3.txt".as_ref()),
                Some(OsStr::new("A1é-3.txt"))
            );
            assert_eq!(listing.by_form.is_empty(), extra == 0);
            assert_eq!(
                listing.find("A0e\u{301}-0.txt".as_ref()),
                Some(OsStr::new("A0é-0.txt"))
            );
            assert_eq!(listing.by_form.len(), 64 + extra);
        }
    }
}

#[test]
fn empty_candidate_sets_still_count_towards_the_probe_limit() {
    let mut listing = Listing {
        pending: vec!["Café.md".into()],
        ..Listing::default()
    };
    for name in ["Dé.md", "Café.txt", "É.txt", "Bé.md"] {
        assert_eq!(listing.find(name.as_ref()), None);
        assert!(listing.by_form.is_empty());
    }
    assert_eq!(
        listing.find("Cafe\u{301}.md".as_ref()),
        Some(std::ffi::OsStr::new("Café.md"))
    );
    assert_eq!(listing.by_form.len(), 1);
}

#[test]
fn ascii_suffix_can_have_a_non_ascii_equivalent() {
    for (disk, query) in [("ÅK", "A\u{30a}K"), ("A\u{30a}K", "ÅK")] {
        let mut listing = Listing {
            pending: vec!["ÅX".into(), disk.into()],
            ..Listing::default()
        };
        assert_eq!(
            listing.find(query.as_ref()),
            Some(std::ffi::OsStr::new(disk))
        );
        assert!(listing.by_form.is_empty());
    }
}

#[test]
fn late_aliases_replace_stale_rows_with_disk_spellings() {
    for aliases in 2..=5 {
        check_late_aliases(aliases);
    }
}

fn check_late_aliases(aliases: usize) {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    for i in 0..Listing::MAX_EXACT_SCANS + aliases {
        fs::write(root.join(format!("Café-{i}.txt")), b"x").unwrap();
    }
    let mut listed: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    listed.sort();
    let mut events = listed.clone();
    let late = &mut events[Listing::MAX_EXACT_SCANS..];
    assert_eq!(
        apply_paths(&mut conn, late, &filter, &cfg.roots).unwrap(),
        (aliases, 0)
    );
    // Simulate rows left under the event spellings by an older index.
    for path in late {
        let alias = alternate_spellings(path, 1).pop().unwrap();
        assert_eq!(
            conn.execute(
                "UPDATE files SET path = ?1 WHERE path = ?2",
                [alias.to_str().unwrap(), path.to_str().unwrap()]
            )
            .unwrap(),
            1
        );
        *path = alias;
    }
    conn.execute("DELETE FROM temp.lumen_touched", []).unwrap();
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (events.len(), aliases)
    );
    let mut paths = conn
        .prepare("SELECT path FROM files JOIN temp.lumen_touched USING (id) ORDER BY path")
        .unwrap();
    let touched = paths
        .query_map([], |row| row.get::<_, String>(0).map(PathBuf::from))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(touched, listed);
    assert_eq!(index.file_count().unwrap(), listed.len() as i64);
}

#[test]
fn late_alias_and_deletion_after_a_burst_use_disk_spellings() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    for i in 0..Listing::MAX_EXACT_SCANS + 3 {
        fs::write(root.join(format!("Café-{i}.txt")), b"x").unwrap();
    }
    let mut events: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    let removed = events.pop().unwrap();
    let listed = events.pop().unwrap();
    let alias = alternate_spellings(&listed, 1).pop().unwrap();
    apply_paths(
        &mut conn,
        std::slice::from_ref(&removed),
        &filter,
        &cfg.roots,
    )
    .unwrap();
    fs::remove_file(&removed).unwrap();

    // The first miss must still find an untouched name in the exact index.
    events.push(alias);
    events.push(removed);
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (events.len() - 1, 1)
    );
    assert_eq!(index.file_count().unwrap(), (events.len() - 1) as i64);
    let matches: i64 = conn
        .query_row(
            "SELECT count(*) FROM files WHERE path = ?1",
            [listed.to_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(matches, 1);
}

#[test]
fn sibling_matches_respect_root_depth_and_unicode_spelling() {
    // Kelvin sign normalizes to ASCII K. The first two siblings are at
    // root depth, and the last three alternate literal and Unicode lookup.
    let roots = [PathBuf::from("docs"), PathBuf::from("docs/\u{212a}")];
    let events = [
        PathBuf::from("docs/笔记.txt"),
        roots[1].clone(),
        PathBuf::from("docs/K/a.txt"),
        PathBuf::from("docs/K/笔记.txt"),
        PathBuf::from("docs/K/b.txt"),
    ];
    let mut batch = EventRoots::new(&roots, &events);
    let mut listings = Listings::new();
    for (path, expected) in events.iter().zip([0, 1, 0, 1, 0]) {
        let (i, spelled) = batch.resolve(path, &mut listings).unwrap();
        assert_eq!(i, expected, "{path:?}");
        assert!(spelled.path.starts_with(&roots[expected]));
    }
    assert!(batch.targets.is_none());
}

#[test]
fn unicode_events_keep_the_innermost_root_before_and_after_a_link_target() {
    let dir = tempfile::tempdir().unwrap();
    let (index, mut cfg) = setup(dir.path());
    let skipped = cfg.roots[0].join("跳过");
    let inner = skipped.join("Cafe\u{301}");
    let target = dir.path().join("target");
    let link = dir.path().join("链接");
    fs::create_dir_all(&inner).unwrap();
    fs::create_dir(&target).unwrap();
    std::os::unix::fs::symlink(&target, &link).unwrap();
    cfg.excluded_paths.push(skipped.clone());
    cfg.roots.extend([inner.clone(), link.clone()]);
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();

    // In the event's spelling only the outer root matches. After resolving
    // the accent the inner root takes precedence over the skipped directory.
    let direct = inner.join("笔记.txt");
    let alias = skipped.join("Café/笔记.txt");
    let linked = link.join("图片.txt");
    fs::write(&direct, b"one").unwrap();
    fs::write(&linked, b"two").unwrap();
    let real = fs::canonicalize(&target).unwrap().join("图片.txt");
    let events = [alias, real, direct.clone()];
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (3, 0)
    );
    let paths: Vec<String> = conn
        .prepare("SELECT path FROM files ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(paths, [direct.to_string_lossy(), linked.to_string_lossy()]);

    fs::remove_file(&direct).unwrap();
    fs::remove_file(&linked).unwrap();
    assert_eq!(
        apply_paths(&mut conn, &events[..2], &filter, &cfg.roots).unwrap(),
        (0, 2)
    );
    assert_eq!(index.file_count().unwrap(), 0);
}

#[test]
fn stale_spelling_removes_an_exact_row_and_preserves_its_neighbor() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    fs::write(root.join("Café.txt"), b"old").unwrap();
    let path = fs::read_dir(root).unwrap().next().unwrap().unwrap().path();
    let neighbor = path.with_extension("txt0.txt");
    fs::write(&neighbor, b"keep").unwrap();
    let events = [path.clone(), neighbor.clone()];
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (2, 0)
    );
    fs::remove_file(&path).unwrap();
    let stale = || LiveChange::Stale {
        path: path.clone(),
        root,
        alias_parent: None,
    };
    let mut changes = vec![stale(), stale()];
    let mut counts = (0, 0);
    flush_live(&mut conn, &mut changes, &filter, &mut counts).unwrap();
    assert_eq!(counts, (0, 1));
    let remaining: String = conn
        .query_row("SELECT path FROM files", [], |row| row.get(0))
        .unwrap();
    assert_eq!(Path::new(&remaining), neighbor);
}

#[test]
fn waiting_stale_spelling_preserves_a_restored_directory() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    fs::create_dir(root.join("Café")).unwrap();
    // Use the exact name returned by this file system, including on macOS.
    let folder = fs::read_dir(root).unwrap().next().unwrap().unwrap().path();
    let parked = dir.path().join("parked");
    fs::rename(&folder, &parked).unwrap();
    let stale = || LiveChange::Stale {
        path: folder.clone(),
        root,
        alias_parent: None,
    };
    let mut changes = vec![stale()];

    // A second writer has already indexed the restored subtree.
    fs::rename(&parked, &folder).unwrap();
    let file = folder.join("restored.txt");
    fs::write(&file, b"restored").unwrap();
    let mut other = index.writer().unwrap();
    assert_eq!(
        apply_paths(&mut other, &[file], &filter, &cfg.roots).unwrap(),
        (1, 0)
    );
    let mut counts = (0, 0);
    flush_live(&mut conn, &mut changes, &filter, &mut counts).unwrap();
    assert_eq!(counts, (0, 0));
    assert_eq!(index.file_count().unwrap(), 1);

    fs::rename(&folder, &parked).unwrap();
    changes.push(stale());
    flush_live(&mut conn, &mut changes, &filter, &mut counts).unwrap();
    assert_eq!(counts, (0, 1));
    assert_eq!(index.file_count().unwrap(), 0);
}

#[cfg(unix)]
#[test]
fn replacing_the_parent_invalidates_a_cached_unicode_alias() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join("old");
    fs::create_dir(&parent).unwrap();
    fs::write(parent.join("Café.txt"), b"old").unwrap();
    let mut listed = Listing::read(&parent);
    let actual = listed.find(std::ffi::OsStr::new("Café.txt")).unwrap();
    let alternate = ["Cafe\u{301}.txt", "Café.txt"]
        .into_iter()
        .find(|name| std::ffi::OsStr::new(name) != actual)
        .unwrap();
    let path = parent.join(alternate);
    let stamp = listed.stamp.as_deref().unwrap();
    assert!(still_stale(&path, Some(stamp)));

    // Keep the first directory alive so the replacement has a different id.
    fs::rename(&parent, dir.path().join("parked")).unwrap();
    fs::create_dir(&parent).unwrap();
    fs::write(&path, b"replacement").unwrap();
    assert!(!still_stale(&path, Some(stamp)));
}

#[cfg(unix)]
#[test]
fn directory_walk_rechecks_ancestors_after_flushing() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let parent = root.join("parent");
    let folder = parent.join("folder");
    fs::create_dir_all(&folder).unwrap();
    assert!(event_metadata(&folder, root).unwrap().is_dir());
    // The earlier transaction may have waited for the write lock.
    let outside = dir.path().join("outside");
    fs::rename(&parent, &outside).unwrap();
    fs::write(outside.join("folder/outside.txt"), b"outside").unwrap();
    std::os::unix::fs::symlink(&outside, &parent).unwrap();
    assert_eq!(
        index_tree(&mut conn, &folder, root, &filter).unwrap(),
        (0, 0)
    );
    assert_eq!(index.file_count().unwrap(), 0);
}

#[test]
fn later_chunk_failure_keeps_the_committed_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let mut events = Vec::new();
    for i in 0..LIVE_BATCH {
        let path = cfg.roots[0].join(format!("item-{i}.txt"));
        fs::write(&path, b"a").unwrap();
        events.push(path);
    }
    let fail = cfg.roots[0].join("fail.txt");
    fs::write(&fail, b"x").unwrap();
    events.push(fail);
    conn.execute_batch(
        "CREATE TEMP TRIGGER fail_live BEFORE INSERT ON files WHEN new.name='fail.txt'
         BEGIN SELECT RAISE(ABORT, 'live rollback'); END;",
    )
    .unwrap();
    assert!(apply_paths(&mut conn, &events, &filter, &cfg.roots).is_err());
    assert_eq!(index.file_count().unwrap(), LIVE_BATCH as i64);
}

#[test]
fn replay_marks_touched_without_committing_an_unchanged_row() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let filter = cfg.filter_for(&cfg.roots);
    let path = cfg.roots[0].join("中文筆記.txt");
    fs::write(&path, b"saved").unwrap();
    fs::File::open(&path).unwrap().sync_all().unwrap();
    let paths = std::slice::from_ref(&path);
    let mut conn = index.writer().unwrap();
    let observer = index.writer().unwrap();
    let revision = || -> i64 {
        observer
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .unwrap()
    };
    let replay = |c: &mut rusqlite::Connection| {
        assert_eq!(apply_paths(c, paths, &filter, &cfg.roots).unwrap(), (1, 0));
    };
    replay(&mut conn);
    conn.execute("DELETE FROM temp.lumen_touched", []).unwrap();
    let before = revision();
    replay(&mut conn);
    replay(&mut conn);
    assert_eq!(revision(), before);
    let touched: i64 = conn
        .query_row(
            "SELECT count(*) FROM files JOIN temp.lumen_touched USING(id)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(touched, 1);

    // A new scan still needs its coverage marker, even for this same stamp.
    let tx = conn.transaction().unwrap();
    let gen = reserve_generation(&tx).unwrap();
    tx.commit().unwrap();
    replay(&mut conn);
    let gens: (i64, i64) = conn
        .query_row("SELECT seen_gen, changed_gen FROM files", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(gens, (gen, 0));

    // A NULL stamp is invalid, even if size and times still match.
    conn.execute("UPDATE files SET stamp = NULL", []).unwrap();
    conn.execute("UPDATE files SET hash = 'old'", []).unwrap();
    replay(&mut conn);
    let refreshed: (i64, Vec<u8>, Option<String>) = conn
        .query_row("SELECT changed_gen, stamp, hash FROM files", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(
        refreshed,
        (gen, crate::version::stamp(&path.metadata().unwrap()), None)
    );
}

#[test]
fn replay_still_removes_stale_descendants_and_flushes_pending_names() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let filter = cfg.filter_for(&cfg.roots);
    let path = cfg.roots[0].join("資料.txt");
    let neighbor = cfg.roots[0].join("資料.txt0.txt");
    fs::write(&path, b"data").unwrap();
    fs::write(&neighbor, b"keep").unwrap();
    let mut conn = index.writer().unwrap();
    apply_paths(&mut conn, &[path.clone(), neighbor], &filter, &cfg.roots).unwrap();
    conn.execute(
        "INSERT INTO files (path, name, parent, ext, kind, size, mtime, ctime, first_gen, seen_gen, changed_gen)
         VALUES (?1, 'stale.txt', ?2, 'txt', 1, 1, 1, 1, 0, 0, 0)",
        rusqlite::params![path.join("stale.txt").to_str().unwrap(), path.to_str().unwrap()],
    ).unwrap();
    conn.execute_batch(
        "DELETE FROM files_cjk;
         INSERT OR IGNORE INTO cjk_pending SELECT id FROM files;",
    )
    .unwrap();
    assert_eq!(
        apply_paths(&mut conn, &[path], &filter, &cfg.roots).unwrap(),
        (1, 1)
    );
    let counts: (i64, i64, i64) = conn
        .query_row(
            "SELECT (SELECT count(*) FROM files), (SELECT count(*) FROM cjk_pending),
                (SELECT count(*) FROM files_cjk WHERE files_cjk MATCH '資料')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(counts, (2, 0, 2));
}

#[cfg(unix)]
#[test]
fn live_replacement_with_same_size_and_time_invalidates_cached_content() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let filter = cfg.filter_for(&cfg.roots);
    let path = cfg.roots[0].join("replace.txt");
    let paths = std::slice::from_ref(&path);
    let mut conn = index.writer().unwrap();
    let replace = |body| {
        let temp = path.with_extension("tmp");
        fs::write(&temp, body).unwrap();
        let file = fs::File::options().write(true).open(&temp).unwrap();
        file.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000))
            .unwrap();
        file.sync_all().unwrap();
        fs::rename(temp, &path).unwrap();
    };
    replace("first");
    apply_paths(&mut conn, paths, &filter, &cfg.roots).unwrap();
    conn.execute_batch(
        "UPDATE files SET hash = 'original';
         INSERT INTO content(id, mtime, size, body) SELECT id, mtime, size, 'first' FROM files;",
    )
    .unwrap();
    for changed in [false, true] {
        if changed {
            replace("other");
        }
        assert_eq!(
            apply_paths(&mut conn, paths, &filter, &cfg.roots).unwrap(),
            (1, 0)
        );
        let cached: (bool, bool) = conn
            .query_row(
                "SELECT hash IS NOT NULL, EXISTS(SELECT 1 FROM content) FROM files",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(cached, (!changed, !changed));
    }
}

#[test]
fn repeated_missing_directory_removes_only_its_descendants() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let folder = root.join("report");
    fs::create_dir(&folder).unwrap();
    let child = folder.join("child.txt");
    let before = root.join("report.txt");
    let after = root.join("report0.txt");
    for path in [&child, &before, &after] {
        fs::write(path, b"keep").unwrap();
    }
    let paths = [child.clone(), before.clone(), after.clone()];
    assert_eq!(
        apply_paths(&mut conn, &paths, &filter, &cfg.roots).unwrap(),
        (3, 0)
    );
    fs::remove_file(child).unwrap();
    fs::remove_dir(&folder).unwrap();
    // No exact row exists for a directory. The range starts between two
    // sibling files and must be checked again after the first deletion.
    let events = [folder.join(""), folder];
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (0, 1)
    );
    let names = conn
        .prepare("SELECT path FROM files ORDER BY path")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(names, [before.to_str().unwrap(), after.to_str().unwrap()]);
}

#[test]
fn interleaved_save_and_rename_index_only_the_surviving_cjk_names() {
    let dir = tempfile::tempdir().unwrap();
    let (index, cfg) = setup(dir.path());
    let root = &cfg.roots[0];
    let filter = cfg.filter_for(&cfg.roots);
    let mut conn = index.writer().unwrap();
    let first = root.join("清單.txt");
    let old = root.join("旧名.txt");
    let new = root.join("新名.txt");
    fs::write(&first, b"keep").unwrap();
    fs::write(&old, b"move").unwrap();
    let initial = [first.clone(), old.clone()];
    apply_paths(&mut conn, &initial, &filter, &cfg.roots).unwrap();
    let id_for = |conn: &rusqlite::Connection, path: &Path| {
        conn.query_row(
            "SELECT id FROM files WHERE path = ?1",
            [path.to_str().unwrap()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
    };
    let reused = id_for(&conn, &old);
    conn.execute_batch(
        "DELETE FROM temp.lumen_touched;
        INSERT INTO cjk_pending SELECT id FROM files;",
    )
    .unwrap();
    fs::rename(&old, &new).unwrap();
    let events = [first, old, new.clone()];
    assert_eq!(
        apply_paths(&mut conn, &events, &filter, &cfg.roots).unwrap(),
        (2, 1)
    );
    assert_eq!(id_for(&conn, &new), reused);
    let hits = |term: &str| {
        index
            .search(&SearchRequest {
                query: term.into(),
                names_only: true,
                ..Default::default()
            })
            .unwrap()
            .total
    };
    assert_eq!((hits("清單"), hits("旧名"), hits("新名")), (1, 0, 1));
    let state: (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT (SELECT count(*) FROM cjk_pending),
                (SELECT count(*) FROM files JOIN temp.lumen_touched USING(id)),
                (SELECT count(*) FROM files_cjk WHERE files_cjk MATCH '旧名'),
                (SELECT count(*) FROM files_cjk WHERE files_cjk MATCH '新名' AND rowid = ?1)",
            [reused],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(state, (0, 2, 0, 1));
}
