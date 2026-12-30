//! Duplicate cleanup uses a single-use, server-side copy of each displayed
//! group. A caller chooses a keeper, never paths, sizes or expected hashes.

use crate::insights::{DuplicateBuffer, DuplicateGroup};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata, OpenOptions};
use std::io;
use std::path::Path;
use std::time::SystemTime;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DuplicateChoice {
    pub group: usize,
    pub keep: usize,
}

fn distinct_groups(choices: &[DuplicateChoice]) -> bool {
    // The desktop preview has at most 40 groups. Track them in one word,
    // but still check every larger index, even one outside the preview.
    let mut seen = 0u64;
    let mut overflow = HashSet::new();
    choices.iter().all(|c| {
        if c.group >= u64::BITS as usize {
            return overflow.insert(c.group);
        }
        let bit = 1u64 << c.group;
        let fresh = seen & bit == 0;
        seen |= bit;
        fresh
    })
}

#[derive(Debug, Serialize)]
pub struct CleanupResult {
    pub group: usize,
    /// Positions actually moved. A later OS error cannot undo earlier moves.
    pub moved: Vec<usize>,
    pub issue: Option<CleanupIssue>,
}

#[derive(Debug, Serialize)]
pub struct CleanupIssue {
    pub file: Option<usize>,
    pub reason: Reason,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Stale,
    Missing,
    Changed,
    Offline,
    Unavailable,
    Symlink,
    Alias,
    TrashFailed,
}

#[derive(Default)]
pub struct DuplicateReview {
    revision: u64,
    groups: Vec<Option<Group>>,
    // All stored paths, including failed snapshots, were checked and distinct.
    paths_distinct: bool,
}

#[derive(Default)]
struct Group {
    size: u64,
    digest: String,
    files: Vec<Member>,
}

struct Member {
    path: String,
    snapshot: Result<Stamp, Reason>,
}

#[cfg(unix)]
type Identity = (u64, u64);
#[cfg(not(unix))]
type Identity = std::path::PathBuf;

#[derive(PartialEq, Eq)]
struct Stamp {
    id: Identity,
    modified: SystemTime,
    #[cfg(unix)]
    changed: (i64, i64),
}

impl DuplicateReview {
    /// Call before returning the matching array to the view. Reject aliases
    /// even across groups (e.g. a scan root and a link to that same root).
    pub fn replace(&mut self, groups: &[DuplicateGroup]) -> u64 {
        let mut count = 0;
        let mut stamped = 0;
        let mut check_paths = !self.paths_distinct;
        // Reuse storage across rescans, but always take new snapshots.
        // Detach it first so a partial refresh cannot serve the old revision.
        let mut next = std::mem::take(&mut self.groups);
        next.reserve_exact(groups.len().saturating_sub(next.len()));
        next.resize_with(groups.len(), || None);
        for (slot, g) in next.iter_mut().zip(groups) {
            count += g.files.len();
            let group = slot.get_or_insert_with(Group::default);
            group.size = u64::try_from(g.size).unwrap_or(0);
            group.digest.clone_from(&g.digest);
            // Keep the overlapping path buffers when a rescan adds or removes
            // copies. Drop removed members, and release oversized backing storage.
            let len = g.files.len();
            if len > group.files.len() {
                group.files.reserve_exact(len - group.files.len());
            } else if len < group.files.len() {
                group.files.truncate(len);
                if group.files.capacity() > len.saturating_mul(2) {
                    group.files.shrink_to_fit();
                }
            }
            for (i, f) in g.files.iter().enumerate() {
                let snapshot = if f.offline {
                    Err(Reason::Offline)
                } else if f.cloud {
                    Err(Reason::Unavailable)
                } else if f.size != g.size || group.size == 0 {
                    Err(Reason::Changed)
                } else {
                    stamp(Path::new(&f.path), group.size)
                };
                stamped += usize::from(snapshot.is_ok());
                if let Some(member) = group.files.get_mut(i) {
                    // Removing members preserves distinctness. Any added or
                    // changed path invalidates it, even for an offline row.
                    if member.path != f.path {
                        member.path.clone_from(&f.path);
                        check_paths = true;
                    }
                    member.snapshot = snapshot;
                } else {
                    check_paths = true;
                    group.files.push(Member {
                        path: f.path.clone(),
                        snapshot,
                    });
                }
            }
        }
        self.paths_distinct = if stamped == 0 {
            // No alias pass this time. Never certify an unchecked set.
            !check_paths
        } else {
            Self::reject_aliases(&mut next, count, stamped, check_paths)
        };
        self.groups = next;
        self.revision += 1;
        self.revision
    }

    /// Return whether the paths are distinct, independent of file identities.
    fn reject_aliases(
        groups: &mut [Option<Group>],
        count: usize,
        stamped: usize,
        check_paths: bool,
    ) -> bool {
        // A single pair needs no tables. Even a failed snapshot still
        // reserves its path so another choice cannot move that keeper.
        if let [Some(group)] = groups {
            if let [a, b] = group.files.as_mut_slice() {
                let same_path = Path::new(&a.path) == Path::new(&b.path);
                if same_path || matches!((&a.snapshot, &b.snapshot), (Ok(x), Ok(y)) if x.id == y.id)
                {
                    a.reject_alias();
                    b.reject_alias();
                }
                return !same_path;
            }
        }

        // Identical names can now refer to different files or new hard links.
        let mut paths = check_paths.then(|| HashMap::with_capacity(count));
        let mut identities = HashMap::with_capacity(stamped);
        let mut aliases = None;
        let files = groups.iter().flatten().flat_map(|g| &g.files);
        for (index, file) in files.enumerate() {
            // Each insertion returns the previous occurrence. Flag both ends
            // of every match, keeping all identities intact until the end.
            let mut record = |previous: Option<usize>| {
                if let Some(previous) = previous {
                    let flags = aliases.get_or_insert_with(|| vec![false; count]);
                    flags[previous] = true;
                    flags[index] = true;
                }
            };
            if let Some(paths) = &mut paths {
                record(paths.insert(Path::new(&file.path), index));
            }
            if let Ok(s) = &file.snapshot {
                record(identities.insert(&s.id, index));
            }
        }
        let distinct = paths.is_none_or(|paths| paths.len() == count);
        if let Some(flags) = aliases {
            let files = groups.iter_mut().flatten().flat_map(|g| &mut g.files);
            for (file, alias) in files.zip(flags) {
                if alias {
                    file.reject_alias();
                }
            }
        }
        distinct
    }

    /// The shell serializes calls through this mutable review. Invalid, stale
    /// and replayed requests cannot target files from a different preview.
    pub fn cleanup<E>(
        &mut self,
        revision: u64,
        choices: &[DuplicateChoice],
        mut trash: impl FnMut(&str) -> Result<(), E>,
    ) -> Vec<CleanupResult> {
        let valid = revision == self.revision && distinct_groups(choices);
        // Reuse only the read buffer. Every verification opens and hashes the file anew.
        let mut buffer = DuplicateBuffer::default();
        choices
            .iter()
            .map(|c| {
                let mut moved = Vec::new();
                let group = if valid {
                    self.groups.get_mut(c.group).and_then(Option::take)
                } else {
                    None
                };
                let issue = match group {
                    Some(g) if g.files.len() >= 2 && c.keep < g.files.len() => {
                        g.execute(c.keep, &mut moved, &mut buffer, &mut trash).err()
                    }
                    _ => Some(CleanupIssue {
                        file: None,
                        reason: Reason::Stale,
                    }),
                };
                CleanupResult {
                    group: c.group,
                    moved,
                    issue,
                }
            })
            .collect()
    }
}

impl Group {
    fn execute<E>(
        &self,
        keep: usize,
        moved: &mut Vec<usize>,
        buffer: &mut DuplicateBuffer,
        trash: &mut impl FnMut(&str) -> Result<(), E>,
    ) -> Result<(), CleanupIssue> {
        let at = |i, reason| CleanupIssue { file: Some(i), reason };
        let others = || (0..self.files.len()).filter(|&i| i != keep);
        let check = |i: usize| self.files[i].check(self.size).map_err(|e| at(i, e));
        let mut verify = |i: usize| {
            self.files[i]
                .verify_contents(self.size, &self.digest, buffer)
                .map_err(|e| at(i, e))
        };
        // Reject missing or offline members before reading any content. With
        // two copies, the first verify below checks the only target on entry.
        check(keep)?;
        if self.files.len() > 2 {
            for i in others() {
                check(i)?;
            }
            for i in others().skip(1) {
                verify(i)?;
            }
        }
        for (step, i) in others().enumerate() {
            // A prior move can take time. On a coarse-timestamp filesystem
            // both files can change in place without a distinguishable stamp.
            verify(i)?;
            verify(keep)?;
            // Recheck paths after both reads, including all preflighted
            // members before the first move. Check the keeper last.
            if step == 0 {
                for later in others().skip(1) {
                    check(later)?;
                }
            }
            check(i)?;
            check(keep)?;
            trash(&self.files[i].path).map_err(|_| at(i, Reason::TrashFailed))?;
            moved.push(i);
        }
        Ok(())
    }
}

impl Member {
    fn reject_alias(&mut self) {
        if self.snapshot.is_ok() {
            self.snapshot = Err(Reason::Alias);
        }
    }

    fn check(&self, size: u64) -> Result<(), Reason> {
        let expected = self.snapshot.as_ref().map_err(|&e| e)?;
        if stamp(Path::new(&self.path), size)? != *expected {
            return Err(Reason::Changed);
        }
        Ok(())
    }

    // The opened handle is checked before and after the read. The caller also
    // checks the path again immediately before moving, which covers a path
    // or parent-directory replacement during the read.
    fn verify_contents(
        &self,
        size: u64,
        digest: &str,
        buffer: &mut DuplicateBuffer,
    ) -> Result<(), Reason> {
        // Preserve the preview-time reason without repeating the full path
        // metadata walk. A valid snapshot is checked by the opened handle,
        // then the path is checked again immediately before moving.
        self.snapshot.as_ref().map_err(|&e| e)?;
        let path = Path::new(&self.path);
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options.open(path).map_err(io_reason)?;
        let check_handle = |file: &fs::File| {
            let opened = file_stamp(path, size, file.metadata().map_err(io_reason)?)?;
            if self.snapshot.as_ref() != Ok(&opened) {
                return Err(Reason::Changed);
            }
            Ok(())
        };
        check_handle(&file)?;
        let actual = buffer
            .duplicate_digest(&mut file, size)
            .map_err(io_reason)?;
        if actual != digest {
            return Err(Reason::Changed);
        }
        if let Err(reason) = check_handle(&file) {
            // Unlinking or replacing the path can also change the inode's
            // ctime. Preserve a more specific path error, e.g. Missing.
            self.check(size)?;
            return Err(reason);
        }
        Ok(())
    }
}

fn io_reason(err: io::Error) -> Reason {
    if err.kind() == io::ErrorKind::NotFound {
        Reason::Missing
    } else {
        Reason::Unavailable
    }
}

fn stamp(path: &Path, size: u64) -> Result<Stamp, Reason> {
    // Only parse every component when a parent reference is possible.
    // Names such as "report..pdf" are still ordinary file names.
    if !path.is_absolute()
        || (memchr::memmem::find(path.as_os_str().as_encoded_bytes(), b"..").is_some()
            && path
                .components()
                .any(|c| c == std::path::Component::ParentDir))
    {
        return Err(Reason::Unavailable);
    }
    if let Some(root) = crate::config::volume_root(path) {
        if crate::config::volume_root_offline(&root) {
            return Err(Reason::Offline);
        }
        #[cfg(unix)]
        check_volume(&root)?;
    }
    file_stamp(path, size, checked_metadata(path)?)
}

#[cfg(target_os = "macos")]
fn open_no_links(parent: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY | libc::O_EVTONLY | libc::O_NONBLOCK)
        .open(parent)
}

#[cfg(target_os = "linux")]
fn open_no_links(path: &Path) -> io::Result<fs::File> {
    use std::ffi::{CStr, CString};
    use std::os::fd::FromRawFd;
    use std::os::unix::ffi::OsStrExt;

    // Avoid a heap allocation on each preview and pre-move path check.
    // Both branches reject embedded NULs and keep the bytes alive through openat2.
    let bytes = path.as_os_str().as_bytes();
    const STACK_CAPACITY: usize = 384;
    let mut buf;
    let owned;
    let name: &CStr = if bytes.len() < STACK_CAPACITY {
        buf = [0; STACK_CAPACITY];
        buf[..bytes.len()].copy_from_slice(bytes);
        CStr::from_bytes_with_nul(&buf[..=bytes.len()]).map_err(|_| io::ErrorKind::InvalidInput)?
    } else {
        owned = CString::new(bytes)?;
        &owned
    };
    let mut how: libc::open_how = unsafe { std::mem::zeroed() };
    // O_NOFOLLOW with O_PATH lets file_stamp reject a final symlink by
    // its own metadata. Links in parent directories still fail resolution.
    how.flags = (libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC) as u64;
    how.resolve = libc::RESOLVE_NO_SYMLINKS;
    let fd = unsafe {
        libc::syscall(
            libc::SYS_openat2,
            libc::AT_FDCWD,
            name.as_ptr(),
            &how as *const libc::open_how,
            std::mem::size_of_val(&how),
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { fs::File::from_raw_fd(fd as libc::c_int) })
}

fn checked_metadata(path: &Path) -> Result<Metadata, Reason> {
    // O_PATH resolves the leaf without opening it for I/O. Use that same
    // handle for metadata so a second lookup cannot follow a replaced parent.
    #[cfg(target_os = "linux")]
    let saw_link = match open_no_links(path) {
        Ok(file) => return file.metadata().map_err(io_reason),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(Reason::Missing),
        Err(error) => error.raw_os_error() == Some(libc::ELOOP),
    };
    #[cfg(target_os = "macos")]
    let saw_link = match path.parent().map(open_no_links) {
        Some(Ok(_)) => return fs::symlink_metadata(path).map_err(io_reason),
        Some(Err(error)) => error.raw_os_error() == Some(libc::ELOOP),
        None => false,
    };
    // symlink_metadata and O_NOFOLLOW alone protect only the last component.
    // A directory replaced by a link to its old contents preserves file IDs.
    for parent in path.ancestors().skip(1) {
        if fs::symlink_metadata(parent).map_err(io_reason)?.is_symlink() {
            return Err(Reason::Symlink);
        }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if saw_link {
        return Err(Reason::Symlink);
    }
    fs::symlink_metadata(path).map_err(io_reason)
}

// An unmounted /Volumes drive can leave an ordinary directory behind.
#[cfg(unix)]
fn check_volume(root: &Path) -> Result<(), Reason> {
    use std::os::unix::fs::MetadataExt;
    let drive = fs::symlink_metadata(root).map_err(|_| Reason::Offline)?;
    let parent = fs::metadata(root.parent().ok_or(Reason::Offline)?).map_err(|_| Reason::Offline)?;
    if drive.is_symlink() {
        return Err(Reason::Symlink);
    }
    if !drive.is_dir() || drive.dev() == parent.dev() {
        return Err(Reason::Offline);
    }
    Ok(())
}

fn file_stamp(path: &Path, size: u64, meta: Metadata) -> Result<Stamp, Reason> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    if meta.is_symlink() {
        return Err(Reason::Symlink);
    }
    if !meta.is_file() || crate::index::is_cloud(path, &meta) {
        return Err(Reason::Unavailable);
    }
    if meta.len() != size {
        return Err(Reason::Changed);
    }
    Ok(Stamp {
        #[cfg(unix)]
        id: (meta.dev(), meta.ino()),
        #[cfg(not(unix))]
        id: path.canonicalize().map_err(io_reason)?,
        modified: meta.modified().map_err(io_reason)?,
        #[cfg(unix)]
        changed: (meta.ctime(), meta.ctime_nsec()),
    })
}

#[cfg(test)]
mod tests;
