//! Shared by reviewed renames and file transfers. Never overwrite a target.
use std::ffi::CString;
use std::fs::Metadata;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

pub mod transfer;

#[cfg(test)]
mod tests;

pub(crate) type Identity = (u64, u64, u64, i64, i64, i64, i64);

pub(crate) fn identity(path: &Path) -> Option<Identity> {
    file_identity(&path.symlink_metadata().ok()?)
}

fn file_identity(m: &Metadata) -> Option<Identity> {
    m.is_file().then_some((
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec(),
    ))
}

pub(crate) fn exclusive(from: &Path, to: &Path) -> io::Result<()> {
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // Both paths remain live, NUL-terminated strings throughout the call.
    #[cfg(target_os = "macos")]
    let rc = unsafe {
        extern "C" {
            fn renamex_np(from: *const i8, to: *const i8, flags: u32) -> i32;
        }
        renamex_np(from.as_ptr(), to.as_ptr(), 0x4) // RENAME_EXCL
    };
    #[cfg(target_os = "linux")]
    let rc = unsafe {
        use std::ffi::c_char;
        extern "C" {
            fn renameat2(a: i32, old: *const c_char, b: i32, new: *const c_char, flags: u32)
                -> i32;
        }
        renameat2(-100, from.as_ptr(), -100, to.as_ptr(), 1) // AT_FDCWD, RENAME_NOREPLACE
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let rc = -1;
    if rc == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}
