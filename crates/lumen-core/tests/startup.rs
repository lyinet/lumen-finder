//! Short engine benchmark, including the two webview snapshots. Run with
//! cargo test --locked --release -j 1 -p lumen-core --test startup -- --ignored --nocapture --test-threads=1
//! Each sample reopens an on-disk fixture in a fresh process so building
//! the fixture contributes neither time nor peak resident memory. On Linux,
//! append `--exact cold_startup_to_search` for verified cold file pages or
//! `--exact startup_to_search` for the original warm run. On Linux,
//! `--exact cold_startup_with_scattered_schema` also exercises schema
//! pages allocated after the index has grown. Use `--exact startup_with_cached_header`
//! for a warm first 128 KiB only, `--exact startup_with_cached_prefix`
//! for the first 256 KiB, or `--exact startup_with_cached_probes`
//! for warm sample offsets with cold gaps. `--exact startup_with_cached_windows`
//! warms the first 512 KiB of each MiB. `--exact startup_with_cached_halves`
//! warms the first 128 KiB of each 256 KiB hint window. Use
//! `--exact startup_with_split_blocks` for a warm 256 KiB prefix
//! followed by 128 KiB blocks with only the first 64 KiB cached.

mod common;
use common::peak_kib;
use lumen_core::{index::NewFile, Index, Kind, SearchRequest};
use std::path::Path;
use std::time::Instant;

const FILES: i64 = 10_000;
const NEEDLE: &str = "firstsearchneedle.txt";

fn seed(path: &Path, rich: bool, scattered_schema: bool) {
    let index = Index::open(path).unwrap();
    index.set_ocr_enabled(true).unwrap();
    let files: Vec<_> = (1..=FILES)
        .map(|i| {
            let name = if i == FILES {
                NEEDLE.to_string()
            } else {
                format!("report-{i}.txt")
            };
            NewFile {
                path: format!("/synthetic/{name}"),
                parent: "/synthetic".into(),
                name,
                name_py: String::new(),
                ext: "txt".into(),
                kind: Kind::Document,
                size: 16_384,
                mtime: 1,
                ctime: 1,
                cloud: false,
            }
        })
        .collect();
    index.insert_files(&files).unwrap();
    if rich {
        index
            .conn()
            .execute_batch(
                "BEGIN;
             INSERT INTO content(id,mtime,size,body)
                SELECT id,mtime,size,printf('%-16384s','sample') FROM files WHERE id % 10 = 0;
             INSERT INTO content_fts(rowid,toks) SELECT id,'sample' FROM content;
             INSERT INTO vectors(id,mtime,size,model,vec)
                SELECT id,mtime,size,1,zeroblob(516) FROM files;
             COMMIT;",
            )
            .unwrap();
    }
    if scattered_schema {
        // Model tables added in stages. Long definitions fill sqlite_schema
        // pages, with 1 MiB of unrelated data between successive additions.
        // These tables do not participate in the search or status snapshots.
        let conn = index.conn();
        conn.execute_batch("BEGIN").unwrap();
        let value = "x".repeat(3300);
        for i in 0..6 {
            conn.execute_batch(&format!(
                "CREATE TABLE gap_{i}(x BLOB DEFAULT '{value}');
                 INSERT INTO gap_{i} VALUES(zeroblob(1048576));"
            ))
            .unwrap();
        }
        conn.execute_batch("COMMIT").unwrap();
    }
}

fn measure(path: &Path, rich: bool) {
    let req = SearchRequest {
        query: "firstsearchneedle".into(),
        ..Default::default()
    };
    let start = Instant::now();
    let (index, recovery) = Index::open_or_recover(path).unwrap();
    let opened = start.elapsed();
    assert!(recovery.is_none());
    index.set_content_search(true);
    index.set_ocr_enabled(true).unwrap();
    assert!(index.has_completed_scan().unwrap());
    let setup = start.elapsed();
    for _ in 0..2 {
        let (status, vectors) = index.snapshot_status().unwrap();
        assert_eq!((status.files, status.bytes), (FILES, FILES * 16_384));
        assert_eq!(status.generation, 1);
        assert_eq!(status.content_files, if rich { FILES / 10 } else { 0 });
        assert_eq!(vectors, if rich { FILES } else { 0 });
    }
    let ready = start.elapsed();
    let response = index.search(&req).unwrap();
    let hit = start.elapsed();
    assert_eq!(response.total, 1);
    assert_eq!(response.hits[0].name, NEEDLE);
    let peak = peak_kib();
    // The app schedules this separately after the first frame.
    assert!(index.check_integrity().unwrap());
    let rechecked_peak = peak_kib();
    println!(
        "rich={rich} open_us={} setup_us={} ready_us={} hit_us={} peak_kib={peak} rechecked_peak_kib={}",
        opened.as_micros(), setup.as_micros(), ready.as_micros(), hit.as_micros(), rechecked_peak
    );
}

#[test]
#[ignore]
fn startup_to_search() {
    if let Ok(mode) = std::env::var("LUMEN_STARTUP_SAMPLE") {
        assert!(matches!(mode.as_str(), "names" | "rich"));
        let path = Path::new("startup-fixture.db");
        assert!(path.is_file());
        return measure(path, mode == "rich");
    }
    samples("warm", false, |_| {});
}

// Control only the temporary fixture's file pages. This says nothing about
// the drive's own cache or the executable's pages.
#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn cold_startup_to_search() {
    samples("cold", false, |path| prepare_pages(path, Layout::Cold));
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn cold_startup_with_scattered_schema() {
    samples("cold-scattered", true, |path| {
        prepare_pages(path, Layout::Cold)
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_cached_header() {
    samples("cached-header", false, |path| {
        prepare_pages(path, Layout::Prefix(128 * 1024))
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_cached_prefix() {
    samples("cached-prefix", false, |path| {
        prepare_pages(path, Layout::Prefix(256 * 1024))
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_cached_probes() {
    samples("cached-probes", false, |path| {
        prepare_pages(path, Layout::Probes)
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_cached_windows() {
    samples("cached-windows", false, |path| {
        prepare_pages(
            path,
            Layout::Windows {
                prefix: 0,
                window: 512 * 1024,
            },
        )
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_cached_halves() {
    samples("cached-halves", false, |path| {
        prepare_pages(
            path,
            Layout::Windows {
                prefix: 0,
                window: 128 * 1024,
            },
        )
    });
}

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn startup_with_split_blocks() {
    samples("split-blocks", false, |path| {
        // Two fully cached blocks qualify even a small file for a refresh.
        prepare_pages(
            path,
            Layout::Windows {
                prefix: 256 * 1024,
                window: 64 * 1024,
            },
        )
    });
}

#[cfg(target_os = "linux")]
enum Layout {
    Cold,
    Prefix(usize),
    Probes,
    Windows { prefix: usize, window: usize },
}

#[cfg(target_os = "linux")]
fn prepare_pages(path: &Path, layout: Layout) {
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::FileExt;

    let file = std::fs::File::open(path).unwrap();
    file.sync_all().unwrap();
    let fd = file.as_raw_fd();
    let len = usize::try_from(file.metadata().unwrap().len()).unwrap();
    // SAFETY: sysconf takes no pointers.
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    assert!(page > 0 && len > 0);
    let page = page as usize;
    let mut expected = vec![0u8; len.div_ceil(page)];
    let mut ranges = Vec::new();
    if !matches!(layout, Layout::Cold) {
        // Suppress adjacent read-ahead on this preparation handle only.
        const BLOCK: usize = 128 * 1024;
        let step = match layout {
            Layout::Windows { window, .. } => window.min(BLOCK),
            _ => BLOCK,
        };
        assert_eq!(step % page, 0);
        // SAFETY: the temporary fixture stays open throughout preparation.
        let rc = unsafe { libc::posix_fadvise(fd, 0, 0, libc::POSIX_FADV_RANDOM) };
        assert_eq!(rc, 0, "{}", std::io::Error::from_raw_os_error(rc));
        for start in (0..len).step_by(step) {
            let warm = match layout {
                Layout::Cold => false,
                Layout::Prefix(bytes) => start < bytes,
                Layout::Probes => start == 0 || start % (1024 * 1024) == 256 * 1024,
                Layout::Windows { prefix, window } => {
                    start < prefix || (start - prefix) % (2 * window) < window
                }
            };
            if warm {
                let end = (start + step).min(len);
                expected[start / page..end.div_ceil(page)].fill(1);
                ranges.push((start, end));
            }
        }
        assert!(expected.contains(&0));
    }

    // Eviction is advisory. Verify every page before accepting a sample,
    // including the cold gaps between the intentionally warm blocks.
    let prepare = || {
        // SAFETY: fd belongs to the open temporary fixture.
        let rc = unsafe { libc::posix_fadvise(fd, 0, 0, libc::POSIX_FADV_DONTNEED) };
        assert_eq!(rc, 0, "{}", std::io::Error::from_raw_os_error(rc));
        for &(start, end) in &ranges {
            file.read_exact_at(&mut vec![0; end - start], start as u64)
                .unwrap();
        }
        if let Layout::Windows { prefix, window } = layout {
            // A large read can populate adjacent pages despite the advice.
            // Evict only the gaps and verify the complete layout below.
            for start in (prefix + window..len).step_by(2 * window) {
                let size = window.min(len - start);
                // SAFETY: both offsets are within the open fixture.
                let rc = unsafe {
                    libc::posix_fadvise(fd, start as _, size as _, libc::POSIX_FADV_DONTNEED)
                };
                assert_eq!(rc, 0, "{}", std::io::Error::from_raw_os_error(rc));
            }
        }
        let mut pages = vec![0u8; expected.len()];
        // SAFETY: mincore needs one byte per OS page, rounded up.
        // Never dereference or fault in the mapping.
        unsafe {
            let map = libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_NONE,
                libc::MAP_PRIVATE,
                fd,
                0,
            );
            assert_ne!(map, libc::MAP_FAILED);
            let rc = libc::mincore(map, len, pages.as_mut_ptr());
            assert_eq!(libc::munmap(map, len), 0);
            assert_eq!(rc, 0);
        }
        pages
            .iter()
            .zip(&expected)
            .filter(|(actual, wanted)| **actual & 1 != **wanted)
            .count()
    };
    // Pages may remain pinned briefly after the preceding process exits.
    let mut mismatches = prepare();
    for _ in 0..2 {
        if mismatches == 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
        mismatches = prepare();
    }
    assert_eq!(
        mismatches,
        0,
        "unexpected cache state ({} pages)",
        expected.len()
    );
}

fn samples(cache: &str, scattered_schema: bool, prepare: impl Fn(&Path)) {
    for mode in ["names", "rich"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("startup-fixture.db");
        seed(&path, mode == "rich", scattered_schema);
        for _ in 0..3 {
            prepare(&path);
            let sample = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "startup_to_search",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .current_dir(dir.path())
                .env("LUMEN_STARTUP_SAMPLE", mode)
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&sample.stdout);
            assert!(
                sample.status.success(),
                "{stdout}{}",
                String::from_utf8_lossy(&sample.stderr)
            );
            // A stale --exact filter also exits successfully with zero tests.
            let line = stdout.lines().find_map(|l| l.split_once("rich=")).unwrap();
            println!("cache={cache} rich={}", line.1);
        }
    }
}
