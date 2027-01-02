//! All writes are anchored to a directory descriptor. A rename or symlink
//! swap during decompression cannot redirect a path lookup through another tree.
use super::{Error, Result};
use crate::file_ops::{file_identity, Identity};
use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};
use std::sync::atomic::{AtomicU64, Ordering};

fn component(name: &[u8]) -> Result<CString> {
    if matches!(name, b"" | b"." | b"..") || name.contains(&b'/') {
        return Err(Error::Unsafe);
    }
    CString::new(name).map_err(|_| Error::Unsafe)
}

fn open_at(parent: &File, name: &CStr, flags: i32) -> io::Result<File> {
    // SAFETY: parent and the NUL-terminated leaf live through openat. The
    // returned descriptor is newly owned and is handed to File exactly once.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600 as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn directory(path: &Path) -> Result<File> {
    if !path.is_absolute() {
        return Err(Error::Unsafe);
    }
    let mut dir = File::open("/").map_err(|_| Error::Write)?;
    for part in path.components().skip(1) {
        let Component::Normal(part) = part else {
            return Err(Error::Unsafe);
        };
        let part = component(part.as_bytes())?;
        dir = open_at(&dir, &part, libc::O_RDONLY | libc::O_DIRECTORY).map_err(|_| Error::Write)?;
    }
    Ok(dir)
}

fn commit(dir: &File, from: &CStr, to: &CStr) -> Result<()> {
    let fd = dir.as_raw_fd();
    // SAFETY: both names are single, live C strings relative to this open
    // directory. The kernel must reject any existing destination atomically.
    #[cfg(target_os = "macos")]
    let rc = unsafe { libc::renameatx_np(fd, from.as_ptr(), fd, to.as_ptr(), libc::RENAME_EXCL) };
    #[cfg(target_os = "linux")]
    let rc = unsafe { libc::renameat2(fd, from.as_ptr(), fd, to.as_ptr(), libc::RENAME_NOREPLACE) };
    if rc == 0 {
        return Ok(());
    }
    match io::Error::last_os_error().kind() {
        io::ErrorKind::AlreadyExists => Err(Error::Exists),
        _ => Err(Error::Write),
    }
}

fn same_file(dir: &File, name: &CStr, output: &File) -> bool {
    let Ok(meta) = output.metadata() else {
        return false;
    };
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: only read the stat buffer if fstatat initialized it.
    unsafe {
        if libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        ) != 0
        {
            return false;
        }
        let info = info.assume_init();
        info.st_dev as u64 == meta.dev() && info.st_ino as u64 == meta.ino()
    }
}

pub(super) fn publish(
    path: &Path,
    leaf: &str,
    write: impl FnOnce(&mut File) -> Result<()>,
) -> Result<()> {
    publish_in(&directory(path)?, leaf, write).map(|_| ())
}

pub(super) fn open(path: &Path) -> Result<(File, (u64, u64))> {
    let dir = directory(path)?;
    let meta = dir.metadata().map_err(|_| Error::Write)?;
    Ok((dir, (meta.dev(), meta.ino())))
}

pub(super) fn occupied(dir: &File, leaf: &str) -> Result<bool> {
    let name = component(leaf.as_bytes())?;
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: only existence matters. Never follow links (including dangling ones).
    let rc = unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if rc == 0 {
        Ok(true)
    } else if io::Error::last_os_error().kind() == io::ErrorKind::NotFound {
        Ok(false)
    } else {
        Err(Error::Write)
    }
}

/// Undo is confined to one created regular file with its original identity.
pub(super) fn remove_created(dir: &File, leaf: &str, expected: Identity) -> Result<()> {
    let name = component(leaf.as_bytes())?;
    let file = match open_at(dir, &name, libc::O_RDONLY | libc::O_NONBLOCK) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(Error::Changed),
    };
    if file_identity(&file.metadata().map_err(|_| Error::Write)?) != Some(expected)
        || !same_file(dir, &name, &file)
    {
        return Err(Error::Changed);
    }
    // SAFETY: name is a validated single leaf under the held directory.
    if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) } == 0 {
        Ok(())
    } else {
        Err(Error::Write)
    }
}

pub(super) fn publish_in(
    dir: &File,
    leaf: &str,
    write: impl FnOnce(&mut File) -> Result<()>,
) -> Result<Identity> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let target = component(leaf.as_bytes())?;
    for _ in 0..32 {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let temp = component(format!(".lumen-zip-{}-{n}", std::process::id()).as_bytes())?;
        if temp == target {
            continue;
        }
        let mut output = match open_at(dir, &temp, libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(Error::Write),
        };
        let result = (|| {
            write(&mut output)?;
            output.sync_all().map_err(|_| Error::Write)?;
            if !same_file(dir, &temp, &output) {
                return Err(Error::Changed);
            }
            commit(dir, &temp, &target)?;
            file_identity(&output.metadata().map_err(|_| Error::Write)?).ok_or(Error::Write)
        })();
        if result.is_err() && same_file(dir, &temp, &output) {
            // SAFETY: only unlink our staging leaf in the held directory.
            unsafe {
                libc::unlinkat(dir.as_raw_fd(), temp.as_ptr(), 0);
            }
        }
        return result;
    }
    Err(Error::Write)
}
