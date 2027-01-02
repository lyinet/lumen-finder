//! Case-insensitive volumes resolve a different spelling to the source itself.
//! A direct no-replace move can then fail with AlreadyExists. Never fall back
//! to an overwriting rename, even when rolling back an interrupted move.
use super::{exclusive, identity, target_key, Identity};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) fn alias(from: &Path, to: &Path, expected: Identity) -> bool {
    target_key(from) == target_key(to)
        && to
            .symlink_metadata()
            .is_ok_and(|m| m.nlink() == 1 && crate::file_ops::file_identity(&m) == Some(expected))
}

pub(super) enum Outcome {
    Moved,
    Blocked(&'static str),
    RolledBack(&'static str, Option<Identity>),
    Parked(PathBuf),
}

fn issue(error: io::Error) -> &'static str {
    if error.kind() == io::ErrorKind::AlreadyExists {
        "conflict"
    } else {
        "failed"
    }
}

pub(super) fn move_file(from: &Path, to: &Path, expected: Identity) -> Outcome {
    if alias(from, to, expected) {
        change_spelling(from, to, expected, exclusive)
    } else {
        match exclusive(from, to) {
            Ok(()) => Outcome::Moved,
            Err(err) => Outcome::Blocked(issue(err)),
        }
    }
}

pub(super) fn after_move(path: &Path, before: Identity) -> Option<Identity> {
    // A move can change ctime, but never inode, length or mtime.
    identity(path).filter(|now| {
        now.0 == before.0
            && now.1 == before.1
            && now.2 == before.2
            && now.3 == before.3
            && now.4 == before.4
    })
}

fn change_spelling(
    from: &Path,
    to: &Path,
    expected: Identity,
    mut move_one: impl FnMut(&Path, &Path) -> io::Result<()>,
) -> Outcome {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let temp = from.with_file_name(format!(".lumen-rename-{}-{id}", std::process::id()));
    if temp == to || temp == from {
        return Outcome::Blocked("conflict");
    }
    if let Err(err) = move_one(from, &temp) {
        return Outcome::Blocked(issue(err));
    }
    if after_move(&temp, expected).is_none() {
        return Outcome::Parked(temp);
    }
    match move_one(&temp, to) {
        Ok(()) => Outcome::Moved,
        Err(err) => {
            if after_move(&temp, expected).is_some() && move_one(&temp, from).is_ok() {
                Outcome::RolledBack(issue(err), after_move(from, expected))
            } else {
                // Expose the actual location and keep it eligible for undo.
                Outcome::Parked(temp)
            }
        }
    }
}

#[cfg(test)]
mod tests;
