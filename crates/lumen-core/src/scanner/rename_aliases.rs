// A completed case change on a case-insensitive disk leaves both spellings
// openable. The normal watcher refresh can therefore put the old path back.
use std::path::{Path, PathBuf};

#[cfg(unix)]
fn same_entry(old: &Path, new: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(a) = old.symlink_metadata() else {
        return false;
    };
    let Ok(b) = new.symlink_metadata() else {
        return false;
    };
    a.is_file()
        && b.is_file()
        && a.nlink() == 1
        && b.nlink() == 1
        && (a.dev(), a.ino()) == (b.dev(), b.ino())
}

#[cfg(not(unix))]
fn same_entry(_: &Path, _: &Path) -> bool {
    false
}

pub(super) fn stale(paths: &[PathBuf]) -> Vec<&str> {
    stale_if(paths, same_entry)
}

fn stale_if(paths: &[PathBuf], same: impl Fn(&Path, &Path) -> bool) -> Vec<&str> {
    use std::collections::{HashMap, HashSet};
    let mut listings = HashMap::new();
    let mut stale = Vec::new();
    for pair in paths.chunks_exact(2) {
        let (old, new) = (&pair[0], &pair[1]);
        let (Some(parent), Some(a), Some(b)) = (old.parent(), old.file_name(), new.file_name())
        else {
            continue;
        };
        if new.parent() != Some(parent) || a == b || !same(old, new) {
            continue;
        }
        // A real sibling or a rename already reversed outside the app must
        // survive. Only trust complete directory listings.
        let listed = listings.entry(parent).or_insert_with(|| {
            std::fs::read_dir(parent)
                .ok()?
                .map(|entry| entry.ok().map(|e| e.file_name()))
                .collect::<Option<HashSet<_>>>()
        });
        if listed
            .as_ref()
            .is_some_and(|set| !set.contains(a) && set.contains(b))
        {
            if let Some(path) = old.to_str() {
                stale.push(path);
            }
        }
    }
    stale
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unlisted_aliases_of_a_completed_move_are_stale() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-alias-{}",
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let old = dir.join("Cat.txt");
        let new = dir.join("CAT.txt");
        std::fs::write(&new, b"fixture").unwrap();
        let pair = [old.clone(), new.clone()];
        assert_eq!(stale_if(&pair, |_, _| true), [old.to_str().unwrap()]);
        assert!(stale_if(&pair, |_, _| false).is_empty());
        assert!(stale_if(&[new.clone(), old], |_, _| true).is_empty());
        let link = dir.join("sibling.txt");
        std::fs::hard_link(&new, &link).unwrap();
        assert!(stale(&[new, link]).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
