//! Shared by reviewed renames and file transfers. Never overwrite a target.
use std::ffi::CString;
use std::fs::Metadata;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

pub mod transfer;

#[cfg(target_os = "macos")]
pub fn move_to_trash(path: &Path) -> Result<Option<std::path::PathBuf>, &'static str> {
    use std::ffi::{c_char, CStr, OsStr};
    extern "C" {
        fn lumen_trash(path: *const c_char, destination: *mut c_char, capacity: usize) -> i32;
    }
    let source = CString::new(path.as_os_str().as_bytes()).map_err(|_| "invalid")?;
    let mut destination = [0u8; 4096];
    // Foundation copies a terminated path into our buffer only on return 1.
    match unsafe {
        lumen_trash(
            source.as_ptr(),
            destination.as_mut_ptr().cast(),
            destination.len(),
        )
    } {
        1 => Ok(CStr::from_bytes_until_nul(&destination)
            .ok()
            .map(|s| std::path::PathBuf::from(OsStr::from_bytes(s.to_bytes())))
            .filter(|p| p.is_absolute() && p.to_str().is_some())),
        2 => Ok(None),
        -1 => Err("permission"),
        _ => Err("failed"),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn move_to_trash(_: &Path) -> Result<Option<std::path::PathBuf>, &'static str> {
    Err("failed")
}

#[cfg(test)]
mod tests;

pub(crate) type Identity = (u64, u64, u64, i64, i64, i64, i64);

pub(crate) fn identity(path: &Path) -> Option<Identity> {
    file_identity(&path.symlink_metadata().ok()?)
}

pub(crate) fn file_identity(m: &Metadata) -> Option<Identity> {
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
