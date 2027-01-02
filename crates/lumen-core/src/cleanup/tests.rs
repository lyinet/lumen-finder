use super::*;
use crate::{FileRecord, Kind};
use std::io::Write;

// Finish delayed writes before taking the preview's change-time snapshot.
fn write(path: impl AsRef<Path>, data: &[u8]) {
    let mut file = fs::File::create(path).unwrap();
    file.write_all(data).unwrap();
    file.sync_all().unwrap();
}

fn copies(dir: &Path, n: usize, data: &[u8]) -> DuplicateGroup {
    fs::create_dir_all(dir).unwrap();
    let dir = dir.canonicalize().unwrap(); // macOS temporary roots can start with /var
    let size = data.len() as i64;
    let files = (0..n)
        .map(|i| {
            let path = dir.join(format!("file-{i}"));
            write(&path, data);
            FileRecord {
                id: i as i64,
                path: path.to_str().unwrap().to_string(),
                size,
                name: format!("file-{i}"),
                kind: Kind::Document,
                parent: String::new(),
                ext: String::new(),
                mtime: 0,
                offline: false,
                cloud: false,
                provider: None,
                snippet: None,
                snippet_edges: None,
                ocr: false,
            }
        })
        .collect();
    // Independently construct the cached detection key for each size class.
    let mut h = blake3::Hasher::new();
    if data.len() <= 3 * 256 * 1024 {
        h.update(&size.to_le_bytes());
    }
    h.update(data);
    let digest = h.finalize().to_hex()[..32].to_string();
    DuplicateGroup {
        size,
        files,
        wasted: size * (n as i64 - 1),
        digest,
    }
}

fn choice(keep: usize) -> DuplicateChoice {
    DuplicateChoice { group: 0, keep }
}

fn never_trash(_: &str) -> io::Result<()> {
    panic!("a rejected group must never reach Trash")
}

fn move_aside(path: &str) -> io::Result<()> {
    fs::rename(path, format!("{path}.trashed"))
}

fn rejected(review: &mut DuplicateReview, rev: u64, keep: usize, file: Option<usize>, reason: Reason) {
    let result = review.cleanup(rev, &[choice(keep)], never_trash).pop().unwrap();
    assert!(result.moved.is_empty());
    let issue = result.issue.unwrap();
    assert_eq!((issue.file, issue.reason), (file, reason));
}

#[test]
fn missing_keeper_or_last_target_rejects_the_entire_group() {
    let dir = tempfile::tempdir().unwrap();
    for i in [0, 2] {
        let g = copies(dir.path(), 3, b"original");
        let mut review = DuplicateReview::default();
        let rev = review.replace(std::slice::from_ref(&g));
        move_aside(&g.files[i].path).unwrap();
        rejected(&mut review, rev, 0, Some(i), Reason::Missing);
        assert_eq!(fs::read(&g.files[1].path).unwrap(), b"original");
    }
}

#[test]
fn missing_members_take_precedence_over_a_stale_digest() {
    let dir = tempfile::tempdir().unwrap();
    for (count, missing) in [(2, 1), (2, 0), (4, 3)] {
        let mut group = copies(dir.path(), count, b"original");
        // Reading any member before finishing preflight would report Changed.
        group.digest.clear();
        let mut review = DuplicateReview::default();
        let rev = review.replace(std::slice::from_ref(&group));
        move_aside(&group.files[missing].path).unwrap();
        rejected(&mut review, rev, 1, Some(missing), Reason::Missing);
    }
}

#[test]
fn changed_keeper_or_last_target_rejects_the_entire_group() {
    let dir = tempfile::tempdir().unwrap();
    for i in [0, 2] {
        for data in [b"new".as_slice(), b"modified"] {
            let g = copies(dir.path(), 3, b"original");
            let mut review = DuplicateReview::default();
            let rev = review.replace(std::slice::from_ref(&g));
            fs::write(&g.files[i].path, data).unwrap();
            rejected(&mut review, rev, 0, Some(i), Reason::Changed);
        }
    }
}

#[test]
fn full_digest_catches_stale_cache_even_if_all_copies_now_match_each_other() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = vec![7; 1024 * 1024];
    let g = copies(dir.path(), 2, &data);
    data[300 * 1024] = 8; // outside head, middle and tail
    for f in &g.files {
        write(&f.path, &data);
    }
    // The metadata at preview time already reflects the new bytes.
    let mut review = DuplicateReview::default();
    let rev = review.replace(&[g]);
    // Both changed. The target is read first so the keeper is checked last.
    rejected(&mut review, rev, 1, Some(0), Reason::Changed);
}

#[test]
fn cached_small_target_is_checked_against_the_detection_key() {
    let dir = tempfile::tempdir().unwrap();
    let g = copies(dir.path(), 3, b"before");
    write(&g.files[2].path, b"after!");
    let mut review = DuplicateReview::default();
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(2), Reason::Changed);
}

#[test]
fn offline_volume_and_evicted_files_cannot_authorize_a_move() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let mut g = copies(dir.path(), 2, b"original");
    g.files[0].path = format!("/Volumes/lumen-absent-{}/copy", std::process::id());
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(0), Reason::Offline);

    let mut g = copies(dir.path(), 2, b"original");
    g.files[1].offline = true;
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(1), Reason::Offline);

    let mut g = copies(dir.path(), 2, b"original");
    let placeholder = dir.path().canonicalize().unwrap().join(".cloud.icloud");
    fs::rename(&g.files[1].path, &placeholder).unwrap();
    g.files[1].path = placeholder.to_str().unwrap().to_string();
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(1), Reason::Unavailable);
}

#[cfg(unix)]
#[test]
fn links_and_same_content_replacements_are_not_independent_verified_copies() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let g = copies(dir.path(), 2, b"original");
    let a = &g.files[0].path;
    let b = &g.files[1].path;
    let rev = review.replace(std::slice::from_ref(&g));
    fs::rename(a, dir.path().join("old")).unwrap();
    write(a, b"original");
    rejected(&mut review, rev, 0, Some(0), Reason::Changed);

    let rev = review.replace(std::slice::from_ref(&g));
    fs::rename(a, dir.path().join("moved")).unwrap();
    std::os::unix::fs::symlink(b, a).unwrap();
    rejected(&mut review, rev, 0, Some(0), Reason::Symlink);

    fs::rename(a, dir.path().join("link")).unwrap();
    fs::hard_link(b, a).unwrap();
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(0), Reason::Alias);
}

#[test]
fn keeps_the_selected_copy_and_moves_only_verified_targets_once() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    for len in [8, 3 * 256 * 1024, 3 * 256 * 1024 + 1, 5 * 1024 * 1024] {
        let data = vec![9; len];
        let g = copies(&dir.path().join(len.to_string()), 3, &data);
        let rev = review.replace(std::slice::from_ref(&g));
        let result = review.cleanup(rev, &[choice(1)], move_aside).pop().unwrap();
        assert!(result.issue.is_none());
        assert_eq!(result.moved, [0, 2]);
        assert_eq!(fs::read(&g.files[1].path).unwrap(), data);
        for i in result.moved {
            let path = &g.files[i].path;
            assert!(!Path::new(path).exists());
            assert_eq!(fs::read(format!("{path}.trashed")).unwrap(), data);
        }
        rejected(&mut review, rev, 0, None, Reason::Stale);
    }
}

#[test]
fn mixed_groups_recheck_the_last_byte_and_recover_after_a_bad_digest() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = vec![7; 1024 * 1024 + 1];
    let large = copies(&dir.path().join("large"), 2, &data);
    data[0] = 6;
    let bad = copies(&dir.path().join("bad"), 3, &data);
    let small = copies(&dir.path().join("small"), 2, b"other");
    // Snapshot the changed file so only hashing the final short read can catch it.
    *data.last_mut().unwrap() = 8;
    write(&bad.files[2].path, &data);
    let mut review = DuplicateReview::default();
    let rev = review.replace(&[large, bad.clone(), small]);
    let choices = [
        choice(1),
        DuplicateChoice { group: 1, keep: 0 },
        DuplicateChoice { group: 2, keep: 0 },
    ];
    let results = review.cleanup(rev, &choices, move_aside);
    assert_eq!(results[0].moved, [0]);
    assert!(results[1].moved.is_empty());
    let issue = results[1].issue.as_ref().unwrap();
    assert_eq!((issue.file, issue.reason), (Some(2), Reason::Changed));
    assert!(bad.files.iter().all(|f| Path::new(&f.path).is_file()));
    assert_eq!(results[2].moved, [1]);
}

#[test]
fn rejects_stale_revisions_conflicting_choices_and_invalid_keepers() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let g = copies(dir.path(), 2, b"original");
    let old = review.replace(std::slice::from_ref(&g));
    let rev = review.replace(&[g]);
    rejected(&mut review, old, 0, None, Reason::Stale);
    let results = review.cleanup(rev, &[choice(0), choice(1)], never_trash);
    assert!(results
        .iter()
        .all(|r| r.issue.as_ref().unwrap().reason == Reason::Stale));
    rejected(&mut review, rev, 2, None, Reason::Stale);
    let rev = review.replace(&[copies(dir.path(), 1, b"only")]);
    rejected(&mut review, rev, 0, None, Reason::Stale);
}

#[test]
fn conflicts_across_small_and_large_group_indices_leave_the_preview_intact() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let mut offline = copies(&dir.path().join("offline"), 2, b"offline");
    for file in &mut offline.files {
        file.offline = true;
    }
    let mut groups = vec![offline; 65];
    groups[0] = copies(&dir.path().join("a"), 2, b"first");
    groups[64] = copies(&dir.path().join("b"), 2, b"second");
    let rev = review.replace(&groups);
    assert!(review.cleanup(rev, &[], never_trash).is_empty());
    let last = usize::MAX;
    for ids in [[0, 63, 63], [0, 64, 0], [64, 0, 64], [0, last, last]] {
        let choices = ids.map(|group| DuplicateChoice { group, keep: 0 });
        let results = review.cleanup(rev, &choices, never_trash);
        assert_eq!(results.len(), ids.len());
        for (result, id) in results.iter().zip(ids) {
            assert_eq!(result.group, id);
            assert!(result.moved.is_empty());
            let issue = result.issue.as_ref().unwrap();
            assert_eq!((issue.file, issue.reason), (None, Reason::Stale));
        }
    }

    // A unique but out-of-range group only fails its own choice. Both live
    // groups must still be available, and move in the caller's order.
    let choices = [64, last, 63, 0].map(|group| DuplicateChoice { group, keep: 1 });
    let mut paths = Vec::new();
    let results = review.cleanup(rev, &choices, |path| {
        paths.push(path.to_owned());
        move_aside(path)
    });
    let expected = [64, 0].map(|i: usize| groups[i].files[0].path.as_str());
    assert_eq!(paths, expected);
    assert_eq!(results[0].moved, [0]);
    assert_eq!(results[1].issue.as_ref().unwrap().reason, Reason::Stale);
    assert_eq!(results[2].issue.as_ref().unwrap().reason, Reason::Offline);
    assert_eq!(results[3].moved, [0]);
    let replay = review.cleanup(rev, &choices, never_trash);
    assert!(replay
        .iter()
        .all(|r| r.issue.as_ref().unwrap().reason == Reason::Stale));
}

#[test]
fn valid_groups_still_run_and_a_trash_error_reports_only_real_moves() {
    let dir = tempfile::tempdir().unwrap();
    let bad = copies(&dir.path().join("bad"), 2, b"original");
    let good = copies(&dir.path().join("good"), 4, b"other");
    let mut review = DuplicateReview::default();
    let rev = review.replace(&[bad.clone(), good.clone()]);
    move_aside(&bad.files[0].path).unwrap();
    let choices = [choice(0), DuplicateChoice { group: 1, keep: 0 }];
    let results = review.cleanup(rev, &choices, |p| {
        if p == good.files[2].path {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        move_aside(p)
    });
    assert_eq!(results[0].issue.as_ref().unwrap().reason, Reason::Missing);
    assert!(results[0].moved.is_empty());
    assert_eq!(results[1].moved, [1]);
    assert_eq!(results[1].issue.as_ref().unwrap().reason, Reason::TrashFailed);
    for i in [0, 2, 3] {
        assert_eq!(fs::read(&good.files[i].path).unwrap(), b"other");
    }
}

#[test]
fn rechecks_keeper_between_individual_moves() {
    let dir = tempfile::tempdir().unwrap();
    let g = copies(dir.path(), 3, b"original");
    let mut review = DuplicateReview::default();
    let rev = review.replace(std::slice::from_ref(&g));
    let results = review.cleanup(rev, &[choice(0)], |p| {
        move_aside(p)?;
        move_aside(&g.files[0].path)
    });
    assert_eq!(results[0].moved, [1]);
    assert_eq!(results[0].issue.as_ref().unwrap().reason, Reason::Missing);
    assert_eq!(fs::read(&g.files[2].path).unwrap(), b"original");
}

#[test]
fn a_skipped_group_does_not_block_an_independent_group_or_consume_unselected_groups() {
    let dir = tempfile::tempdir().unwrap();
    let groups = ["first", "second", "third"].map(|name| copies(&dir.path().join(name), 2, name.as_bytes()));
    let mut review = DuplicateReview::default();
    let rev = review.replace(&groups);
    write(&groups[0].files[1].path, b"changed");
    let choices = [choice(0), DuplicateChoice { group: 1, keep: 1 }];
    let results = review.cleanup(rev, &choices, move_aside);
    assert_eq!(results[0].issue.as_ref().unwrap().reason, Reason::Changed);
    assert!(groups[0].files.iter().all(|f| Path::new(&f.path).is_file()));
    assert_eq!(results[1].moved, [0]);
    assert!(results[1].issue.is_none());
    assert!(groups[2].files.iter().all(|f| Path::new(&f.path).is_file()));
    let remaining = review.cleanup(rev, &[DuplicateChoice { group: 2, keep: 0 }], move_aside);
    assert_eq!(remaining[0].moved, [1]);
}

#[cfg(unix)]
#[test]
fn rejects_symlinked_parents_even_when_the_file_identity_is_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let mut review = DuplicateReview::default();
    let mut g = copies(&root.join("original"), 2, b"original");
    let link = root.join("link");
    std::os::unix::fs::symlink(root.join("original"), &link).unwrap();
    g.files[1].path = link.join("file-1").to_str().unwrap().to_string();
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(1), Reason::Symlink);

    let g = copies(&root.join("before"), 2, b"original");
    let rev = review.replace(&[g]);
    fs::rename(root.join("before"), root.join("after")).unwrap();
    std::os::unix::fs::symlink(root.join("after"), root.join("before")).unwrap();
    rejected(&mut review, rev, 0, Some(0), Reason::Symlink);
}

#[cfg(unix)]
#[test]
fn rejects_a_link_above_an_unchanged_parent_directory() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let before = root.join("before");
    let after = root.join("after");
    let group = copies(&before.join("nested/parent"), 2, b"original");
    let mut review = DuplicateReview::default();
    let revision = review.replace(std::slice::from_ref(&group));

    fs::rename(&before, &after).unwrap();
    std::os::unix::fs::symlink(&after, &before).unwrap();
    let parent = before.join("nested/parent");
    assert!(!fs::symlink_metadata(&parent).unwrap().is_symlink());
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    assert!(open_no_links(&parent).is_err());
    rejected(&mut review, revision, 1, Some(1), Reason::Symlink);

    let revision = review.replace(&[group]);
    rejected(&mut review, revision, 0, Some(0), Reason::Symlink);
    assert_eq!(
        stamp(&before.join("missing/file"), 8).err(),
        Some(Reason::Missing)
    );
}

#[test]
fn only_parent_components_invalidate_dotted_paths() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let nested = root.join("folder..name");
    fs::create_dir(&nested).unwrap();
    let path = root.join("report..pdf");
    write(&path, b"original");

    assert!(stamp(&root.join("./report..pdf"), 8).is_ok());
    assert_eq!(
        stamp(&nested.join("../report..pdf"), 8).err(),
        Some(Reason::Unavailable)
    );
    assert_eq!(
        stamp(Path::new("report..pdf"), 8).err(),
        Some(Reason::Unavailable)
    );
}

#[cfg(target_os = "linux")]
#[test]
fn no_links_preserves_raw_paths_and_rejects_nuls_across_the_stack_limit() {
    use std::ffi::OsStr;
    use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let leaf = OsStr::from_bytes(b"copy-\xff");
    let path = root.join(leaf);
    write(&path, b"original");
    let inode = fs::metadata(&path).unwrap().ino();
    match open_no_links(&path) {
        Ok(file) => assert_eq!(file.metadata().unwrap().ino(), inode),
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOSYS | libc::EPERM)) => return,
        Err(e) => panic!("{e}"),
    }

    // Repeated separators reach the boundary without exceeding NAME_MAX.
    for len in [path.as_os_str().len(), 382, 383, 384, 385] {
        let mut bytes = root.as_os_str().as_bytes().to_vec();
        bytes.resize((len - leaf.len()).max(bytes.len() + 1), b'/');
        bytes.extend_from_slice(leaf.as_bytes());
        let open = |b: &[u8]| open_no_links(Path::new(OsStr::from_bytes(b)));
        assert_eq!(open(&bytes).unwrap().metadata().unwrap().ino(), inode);
        let invalid = io::ErrorKind::InvalidInput;
        bytes.push(0);
        assert_eq!(open(&bytes).unwrap_err().kind(), invalid);
        bytes.extend_from_slice(b"suffix");
        assert_eq!(open(&bytes).unwrap_err().kind(), invalid);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn no_links_handle_pins_the_leaf_without_following_a_link_to_it() {
    use std::os::unix::fs::{symlink, MetadataExt};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = root.join("copy");
    let saved = root.join("saved");
    write(&path, b"original");
    let file = match open_no_links(&path) {
        Ok(file) => file,
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOSYS | libc::EPERM)) => return,
        Err(e) => panic!("{e}"),
    };
    fs::rename(&path, &saved).unwrap();
    write(&path, b"replaced");
    let inode = file.metadata().unwrap().ino();
    assert_eq!(inode, fs::metadata(&saved).unwrap().ino());
    assert_ne!(inode, fs::metadata(&path).unwrap().ino());
    fs::remove_file(&path).unwrap();
    symlink(&saved, &path).unwrap();
    let link = open_no_links(&path).unwrap();
    assert!(link.metadata().unwrap().is_symlink());
    assert_eq!(stamp(&path, 8).err(), Some(Reason::Symlink));
}

#[cfg(unix)]
#[test]
fn rechecks_parent_directories_after_each_move() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let before = root.join("before");
    let after = root.join("after");
    let group = copies(&before, 3, b"original");
    let mut review = DuplicateReview::default();
    let rev = review.replace(std::slice::from_ref(&group));
    let results = review.cleanup(rev, &[choice(0)], |path| {
        move_aside(path)?;
        // Both remaining paths still resolve to the original inodes.
        fs::rename(&before, &after)?;
        std::os::unix::fs::symlink(&after, &before)
    });
    assert_eq!(results[0].moved, [1]);
    let issue = results[0].issue.as_ref().unwrap();
    assert_eq!((issue.file, issue.reason), (Some(2), Reason::Symlink));
    assert!(after.join("file-0").is_file());
    assert!(after.join("file-2").is_file());
}

#[test]
fn repeated_paths_are_rejected_within_and_across_groups() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let mut g = copies(dir.path(), 2, b"original");
    g.files[1].path = g.files[0].path.clone();
    let rev = review.replace(&[g]);
    rejected(&mut review, rev, 0, Some(0), Reason::Alias);

    let a = copies(&dir.path().join("a"), 2, b"original");
    let mut b = copies(&dir.path().join("b"), 2, b"original");
    b.files[1].path = a.files[0].path.clone();
    let rev = review.replace(&[a, b]);
    let choices = [choice(0), DuplicateChoice { group: 1, keep: 0 }];
    let results = review.cleanup(rev, &choices, never_trash);
    assert!(results
        .iter()
        .all(|r| r.issue.as_ref().unwrap().reason == Reason::Alias));
}

#[test]
fn same_length_edits_after_one_move_protect_the_remaining_copies() {
    let dir = tempfile::tempdir().unwrap();
    for changed in [0, 2] {
        let g = copies(&dir.path().join(changed.to_string()), 3, b"original");
        let mut review = DuplicateReview::default();
        let rev = review.replace(std::slice::from_ref(&g));
        let results = review.cleanup(rev, &[choice(0)], |p| {
            move_aside(p)?;
            write(&g.files[changed].path, b"modified");
            Ok::<_, io::Error>(())
        });
        assert_eq!(results[0].moved, [1]);
        let issue = results[0].issue.as_ref().unwrap();
        assert_eq!((issue.file, issue.reason), (Some(changed), Reason::Changed));
        assert!(Path::new(&g.files[2].path).is_file());
    }
}

#[cfg(unix)]
#[test]
fn an_empty_mount_directory_is_not_a_mounted_drive() {
    let dir = tempfile::tempdir().unwrap();
    let mount = dir.path().join("unmounted");
    fs::create_dir(&mount).unwrap();
    assert_eq!(check_volume(&mount), Err(Reason::Offline));
}

#[test]
fn a_pair_preserves_failed_snapshots_and_reserves_their_paths() {
    let dir = tempfile::tempdir().unwrap();
    let mut pair = copies(dir.path(), 2, b"original");
    let parent = Path::new(&pair.files[1].path).parent().unwrap();
    pair.files[0].path = format!("{}//./file-1", parent.display());
    pair.files[0].offline = true;
    let mut review = DuplicateReview::default();
    for (keep, reason) in [(0, Reason::Offline), (1, Reason::Alias)] {
        let rev = review.replace(std::slice::from_ref(&pair));
        rejected(&mut review, rev, keep, Some(keep), reason);
    }

    pair.files[1].cloud = true;
    let rev = review.replace(&[pair]);
    rejected(&mut review, rev, 1, Some(1), Reason::Unavailable);
    rejected(&mut review, rev, 1, None, Reason::Stale);
}

#[test]
fn an_all_offline_preview_invalidates_the_previous_live_revision() {
    let dir = tempfile::tempdir().unwrap();
    let mut group = copies(dir.path(), 2, b"original");
    let mut review = DuplicateReview::default();
    let live = review.replace(std::slice::from_ref(&group));

    for file in &mut group.files {
        file.offline = true;
    }
    let offline = review.replace(&[group]);
    rejected(&mut review, live, 0, None, Reason::Stale);
    rejected(&mut review, offline, 1, Some(1), Reason::Offline);
    rejected(&mut review, offline, 1, None, Reason::Stale);
}

#[test]
fn refreshing_a_partial_review_replaces_paths_sizes_digests_and_group_lengths() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let old = copies(&dir.path().join("old"), 2, b"old");
    let mut offline = old.clone();
    offline.files[0].offline = true;
    let first = review.replace(&[offline, old.clone(), old]);
    rejected(&mut review, first, 0, Some(0), Reason::Offline);

    // Refill a consumed slot, overwrite an alias with a new pair, grow a group.
    let mut groups = [
        copies(&dir.path().join("a"), 2, b"first"),
        copies(&dir.path().join("b"), 2, b"second"),
        copies(&dir.path().join("c"), 3, b"third"),
    ];
    let second = review.replace(&groups);
    rejected(&mut review, first, 0, None, Reason::Stale);
    let choices = [1, 0].map(|group| DuplicateChoice { group, keep: 1 });
    let results = review.cleanup(second, &choices, move_aside);
    for (result, index) in results.iter().zip([1, 0]) {
        assert_eq!(result.group, index);
        assert_eq!(result.moved, [0]);
        assert!(result.issue.is_none());
        assert!(!Path::new(&groups[index].files[0].path).exists());
        assert!(Path::new(&groups[index].files[1].path).is_file());
    }

    groups[2].files.remove(0);
    let third = review.replace(&groups);
    let last = [DuplicateChoice { group: 2, keep: 0 }];
    let result = review.cleanup(third, &last, move_aside).pop().unwrap();
    assert_eq!(result.moved, [1]);
    assert!(result.issue.is_none());
    assert!(Path::new(&groups[2].files[0].path).is_file());
    assert!(!Path::new(&groups[2].files[1].path).exists());
    let empty = review.replace(&[]);
    rejected(&mut review, empty, 0, None, Reason::Stale);
}

#[test]
fn resizing_a_group_reserves_new_offline_paths_and_drops_removed_members() {
    let dir = tempfile::tempdir().unwrap();
    let mut groups = [
        copies(&dir.path().join("peer"), 2, b"data"),
        copies(&dir.path().join("changing"), 3, b"data"),
    ];
    let mut extra = groups[1].files.pop().unwrap();
    let mut review = DuplicateReview::default();
    review.replace(&groups);

    // Only the appended row conflicts with the other group's target.
    extra.offline = true;
    extra.path = groups[0].files[1].path.clone();
    groups[1].files.push(extra);
    let grown = review.replace(&groups);
    rejected(&mut review, grown, 0, Some(1), Reason::Alias);

    // The enlarged group was never consumed. Its removed row must neither
    // reserve the peer's path nor participate in the new cleanup.
    groups[1].files.pop();
    let shrunk = review.replace(&groups);
    let choices = [choice(0), DuplicateChoice { group: 1, keep: 1 }];
    let results = review.cleanup(shrunk, &choices, move_aside);
    assert_eq!(results.len(), choices.len());
    for (i, result) in results.iter().enumerate() {
        assert!(result.issue.is_none());
        assert_eq!(result.moved, [1 - i]);
        assert!(Path::new(&groups[i].files[i].path).is_file());
        assert!(!Path::new(&groups[i].files[1 - i].path).exists());
    }
}

#[test]
fn a_rescan_checks_changed_and_previously_rejected_paths_across_groups() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let mut groups = [
        copies(&dir.path().join("a"), 2, b"same"),
        copies(&dir.path().join("b"), 2, b"same"),
    ];
    review.replace(&groups);
    let parent = Path::new(&groups[0].files[0].path).parent().unwrap();
    groups[1].files[1].path = format!("{}//./file-0", parent.display());
    groups[1].files[1].offline = true;

    // A failed row has no identity. Its normalized path still protects the
    // live copy, both when the path first changes and on an identical rescan.
    for repeat in [false, true] {
        if repeat {
            review.replace(&groups);
        }
        let rev = review.replace(&groups);
        rejected(&mut review, rev, 0, Some(0), Reason::Alias);
    }
}

#[test]
fn duplicate_offline_paths_still_protect_a_returning_copy() {
    let dir = tempfile::tempdir().unwrap();
    let a = copies(&dir.path().join("a"), 2, b"same");
    let b = copies(&dir.path().join("b"), 2, b"same");
    let parent = Path::new(&a.files[0].path).parent().unwrap();
    for all_offline in [true, false] {
        let mut review = DuplicateReview::default();
        let mut groups = [a.clone(), b.clone()];
        review.replace(&groups);
        for group in &mut groups {
            group.files[0].offline = true;
            group.files[1].offline = all_offline;
        }
        // Neither colliding path has a snapshot. The whole alias pass may
        // even be skipped, but the old set of distinct paths no longer applies.
        groups[1].files[0].path = format!("{}//./file-0", parent.display());
        review.replace(&groups);
        review.replace(&groups);
        groups[0].files[0].offline = false;
        groups[0].files[1].offline = false;
        let rev = review.replace(&groups);
        rejected(&mut review, rev, 0, Some(0), Reason::Alias);
    }
}

#[cfg(unix)]
#[test]
fn identical_preview_paths_recheck_new_hard_links_and_restored_copies() {
    let dir = tempfile::tempdir().unwrap();
    let mut review = DuplicateReview::default();
    let groups = [
        copies(&dir.path().join("a"), 2, b"same"),
        copies(&dir.path().join("b"), 2, b"same"),
    ];
    let files = &groups[0].files;
    let first = review.replace(&groups);
    move_aside(&files[1].path).unwrap();
    fs::hard_link(&files[0].path, &files[1].path).unwrap();
    let linked = review.replace(&groups);
    rejected(&mut review, first, 0, None, Reason::Stale);
    rejected(&mut review, linked, 0, Some(0), Reason::Alias);

    review.replace(&groups);
    fs::remove_file(&files[1].path).unwrap();
    fs::rename(format!("{}.trashed", files[1].path), &files[1].path).unwrap();
    let restored = review.replace(&groups);
    let result = review
        .cleanup(restored, &[choice(0)], move_aside)
        .pop()
        .unwrap();
    assert!(result.issue.is_none());
    assert_eq!(result.moved, [1]);
    rejected(&mut review, restored, 0, None, Reason::Stale);
}

#[cfg(unix)]
#[test]
fn repeated_paths_do_not_hide_overlapping_hard_links() {
    let dir = tempfile::tempdir().unwrap();
    let mut group = copies(dir.path(), 4, b"original");
    let path = group.files[0].path.clone();
    let link = Path::new(&path).with_file_name("link");
    fs::hard_link(&path, &link).unwrap();
    group.files[1].path = path.clone();
    group.files[1].offline = true;
    group.files[2].path = path;
    group.files[3].path = link.to_str().unwrap().to_string();

    let mut review = DuplicateReview::default();
    for keep in 0..4 {
        let rev = review.replace(std::slice::from_ref(&group));
        let reason = if keep == 1 {
            Reason::Offline
        } else {
            Reason::Alias
        };
        rejected(&mut review, rev, keep, Some(keep), reason);
    }
}

#[test]
fn stale_offline_row_cannot_let_another_group_move_its_keeper() {
    let dir = tempfile::tempdir().unwrap();
    let mut offline = copies(&dir.path().join("offline"), 2, b"original");
    let other = copies(&dir.path().join("other"), 2, b"original");
    offline.files[0].path = other.files[1].path.clone();
    offline.files[0].offline = true;
    let mut review = DuplicateReview::default();
    let rev = review.replace(&[offline, other]);
    let choices = [choice(0), DuplicateChoice { group: 1, keep: 0 }];
    let results = review.cleanup(rev, &choices, never_trash);
    assert_eq!(results[0].issue.as_ref().unwrap().reason, Reason::Offline);
    assert_eq!(results[1].issue.as_ref().unwrap().reason, Reason::Alias);
}

#[cfg(unix)]
#[test]
fn path_and_identity_collisions_reject_only_the_affected_groups() {
    let dir = tempfile::tempdir().unwrap();
    let pair = |name: &str| copies(&dir.path().join(name), 2, b"original");
    let mut offline = pair("offline");
    let target = pair("target");
    let left = pair("left");
    let right = pair("right");
    let independent = pair("independent");

    // The offline row has no identity. Its path still compares equal after
    // normalization, independently of the hard link in the other two groups.
    let path = Path::new(&target.files[1].path);
    offline.files[0].path = format!("{}//./file-1", path.parent().unwrap().display());
    offline.files[0].offline = true;
    fs::remove_file(&right.files[0].path).unwrap();
    fs::hard_link(&left.files[1].path, &right.files[0].path).unwrap();

    let mut review = DuplicateReview::default();
    let rev = review.replace(&[offline, target, left, right, independent]);
    let choices: Vec<_> = (0..5)
        .map(|group| DuplicateChoice { group, keep: 0 })
        .collect();
    let results = review.cleanup(rev, &choices, move_aside);
    for (result, (file, reason)) in results.iter().zip([
        (0, Reason::Offline),
        (1, Reason::Alias),
        (1, Reason::Alias),
        (0, Reason::Alias),
    ]) {
        assert!(result.moved.is_empty());
        let issue = result.issue.as_ref().unwrap();
        assert_eq!((issue.file, issue.reason), (Some(file), reason));
    }
    assert!(results[4].issue.is_none());
    assert_eq!(results[4].moved, [1]);
}

// Only replace is timed. Preview reads metadata, so the payload can stay small.
#[test]
#[ignore = "Duplicate preview benchmark / 重复预览短基准 / 重複預覽短基準"]
fn duplicate_preview_latency() {
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let mut triples: Vec<_> = (0..40)
        .map(|i| copies(&dir.path().join(i.to_string()), 3, b"preview"))
        .collect();
    let mut groups = triples.clone();
    for group in &mut groups {
        group.files.truncate(2);
        group.wasted = group.size;
    }
    let mut first = [std::time::Duration::ZERO; 9];
    for sample in &mut first {
        let mut review = DuplicateReview::default();
        let start = Instant::now();
        std::hint::black_box(review.replace(&groups));
        *sample = start.elapsed();
    }
    first.sort_unstable();
    eprintln!("40 × 2 (first / 首次 / 首次) replace P50={:?}", first[4]);

    let mut review = DuplicateReview::default();
    let mut measure = |label: &str, fixtures: &[DuplicateGroup], next: &[DuplicateGroup]| {
        review.replace(fixtures);
        let mut samples = [std::time::Duration::ZERO; 9];
        for sample in &mut samples {
            let start = Instant::now();
            for _ in 0..4 {
                std::hint::black_box(review.replace(next));
                std::hint::black_box(review.replace(fixtures));
            }
            *sample = start.elapsed() / 8;
        }
        samples.sort_unstable();
        eprintln!("{label} replace P50={:?}", samples[4]);
    };
    measure("1 × 2", &groups[..1], &groups[..1]);
    measure("40 × 2", &groups, &groups);
    measure("40 × (2 ↔ 3)", &groups, &triples);
    let mut alternate = groups.clone();
    alternate.reverse();
    measure("40 × 2 (reordered / 重排 / 重排)", &alternate, &groups);
    let alias = groups[0].files[0].path.clone();
    let original = std::mem::replace(&mut groups[39].files[1].path, alias);
    measure("40 × 2 (alias / 别名 / 別名)", &groups, &groups);
    groups[39].files[1].path = original;
    for online in [20, 4] {
        for file in groups[online..].iter_mut().flat_map(|g| &mut g.files) {
            file.offline = true;
        }
        let label = format!("40 × 2 ({online} online groups / {online} 组在线 / {online} 組線上)");
        measure(&label, &groups, &groups);
    }
    for file in groups
        .iter_mut()
        .chain(&mut triples)
        .flat_map(|g| &mut g.files)
    {
        file.offline = true;
    }
    measure("40 × 2 (offline / 离线 / 離線)", &groups, &groups);
    measure("40 × (2 ↔ 3) (offline / 离线 / 離線)", &groups, &triples);
}

// Isolate batch handling from file I/O. Each timed call consumes a fresh
// offline review, including the result allocation and disposal of the groups.
#[test]
#[ignore = "Cleanup choices benchmark / 清理选组短基准 / 清理選組短基準"]
fn cleanup_choices_latency() {
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let mut group = copies(dir.path(), 2, b"offline");
    for file in &mut group.files {
        file.offline = true;
    }
    let groups = vec![group; 40];
    let mut review = DuplicateReview::default();
    for step in [40, 10, 1] {
        let choices: Vec<_> = (0..groups.len())
            .step_by(step)
            .map(|group| DuplicateChoice { group, keep: 0 })
            .collect();
        let mut samples = Vec::new();
        for round in 0..=51 {
            let rev = review.replace(&groups);
            let start = Instant::now();
            let results = review.cleanup(rev, &choices, never_trash);
            let elapsed = start.elapsed();
            assert_eq!(results.len(), choices.len());
            for result in results {
                assert_eq!(result.issue.unwrap().reason, Reason::Offline);
            }
            if round > 0 {
                samples.push(elapsed);
            }
        }
        samples.sort_unstable();
        eprintln!(
            "{} / 40 (offline / 离线 / 離線) P50={:?}",
            choices.len(),
            samples[samples.len() / 2]
        );
    }
}

// Time verification and same-directory renames. Keep setup and restoration
// outside the timed section and never send benchmark fixtures to the OS Trash.
#[test]
#[ignore = "Cleanup benchmark / 清理短基准 / 清理短基準"]
fn cleanup_latency() {
    use std::time::Instant;

    for (groups, count, mib) in [(1, 2, 1), (1, 5, 1), (4, 2, 1), (1, 2, 8)] {
        let dir = tempfile::tempdir().unwrap();
        let fixtures: Vec<_> = (0..groups)
            .map(|i| {
                let data = vec![i as u8 + 7; mib * 1024 * 1024];
                copies(&dir.path().join(i.to_string()), count, &data)
            })
            .collect();
        let mut review = DuplicateReview::default();
        let choices: Vec<_> = (0..groups)
            .map(|group| DuplicateChoice { group, keep: 1 })
            .collect();
        let expected: Vec<_> = (0..count).filter(|&i| i != 1).collect();
        let mut previews = Vec::new();
        let mut samples = Vec::new();
        for round in 0..=9 {
            let preview = Instant::now();
            let rev = review.replace(&fixtures);
            let preview_elapsed = preview.elapsed();
            let start = Instant::now();
            let results = review.cleanup(rev, &choices, move_aside);
            let elapsed = start.elapsed();
            assert_eq!(results.len(), groups);
            for (index, result) in results.iter().enumerate() {
                assert_eq!(result.group, index);
                assert!(result.issue.is_none());
                assert_eq!(result.moved, expected);
                let files = &fixtures[index].files;
                assert!(Path::new(&files[1].path).is_file());
                for &i in &expected {
                    let path = &files[i].path;
                    fs::rename(format!("{path}.trashed"), path).unwrap();
                }
            }
            if round > 0 {
                previews.push(preview_elapsed);
                samples.push(elapsed);
            }
        }
        previews.sort_unstable();
        samples.sort_unstable();
        eprintln!(
            "{groups} × {count} × {mib} MiB  replace P50={:?}  cleanup P50={:?}",
            previews[previews.len() / 2],
            samples[samples.len() / 2]
        );
    }
}
