//! Short engine benchmark, including the two webview snapshots. Run with
//! cargo test --locked --release -j 1 -p lumen-core --test startup -- --ignored --nocapture --test-threads=1
//! Each sample reopens a warm on-disk fixture in a fresh process so building
//! the fixture contributes neither time nor peak resident memory.

use lumen_core::{index::NewFile, Index, Kind, SearchRequest};
use std::path::Path;
use std::time::Instant;

const FILES: i64 = 10_000;
const NEEDLE: &str = "firstsearchneedle.txt";

fn seed(path: &Path, rich: bool) {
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
}

#[cfg(target_os = "linux")]
fn peak_kib() -> i64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let peak = status.lines().find(|l| l.starts_with("VmHWM:")).unwrap();
    peak.split_whitespace().nth(1).unwrap().parse().unwrap()
}

#[cfg(target_os = "macos")]
fn peak_kib() -> i64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    // SAFETY: getrusage initializes the whole struct on success. Darwin
    // reports ru_maxrss in bytes.
    unsafe {
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
        usage.assume_init().ru_maxrss / 1024
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn peak_kib() -> i64 {
    -1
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
    const CHILD: &str = "LUMEN_STARTUP_SAMPLE";
    if let Ok(mode) = std::env::var(CHILD) {
        assert!(matches!(mode.as_str(), "names" | "rich"));
        let path = Path::new("startup-fixture.db");
        assert!(path.is_file());
        return measure(path, mode == "rich");
    }
    for mode in ["names", "rich"] {
        let dir = tempfile::tempdir().unwrap();
        seed(&dir.path().join("startup-fixture.db"), mode == "rich");
        for _ in 0..3 {
            let sample = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "startup_to_search",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .current_dir(dir.path())
                .env(CHILD, mode)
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
            println!("rich={}", line.1);
        }
    }
}
