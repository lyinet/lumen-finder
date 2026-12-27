//! Peak resident memory of the current benchmark process, in KiB.

#[cfg(target_os = "linux")]
pub fn peak_kib() -> i64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let peak = status.lines().find(|l| l.starts_with("VmHWM:")).unwrap();
    peak.split_whitespace().nth(1).unwrap().parse().unwrap()
}

#[cfg(target_os = "macos")]
pub fn peak_kib() -> i64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    // SAFETY: getrusage initializes the whole struct on success. Darwin
    // reports ru_maxrss in bytes.
    unsafe {
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
        usage.assume_init().ru_maxrss / 1024
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn peak_kib() -> i64 {
    -1
}
