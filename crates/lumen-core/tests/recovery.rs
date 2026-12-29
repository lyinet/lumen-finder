//! Short, warm, on-disk recovery benchmark. Run with
//! cargo test --locked --release -j 1 -p lumen-core --test recovery -- --include-ignored --nocapture --test-threads=1

use lumen_core::{
    index::{NewFile, SCHEMA_VERSION},
    Index, Kind, RecoveryReason,
};
use rusqlite::{config::DbConfig, Connection};
use std::fs;
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug)]
enum Damage {
    Header,
    Tree,
    Wal,
    FutureWal,
}

fn damage(path: &Path, case: Damage) {
    match case {
        Damage::Header => fs::write(path, b"interrupted index write").unwrap(),
        Damage::Tree => {
            // Break the files B-tree while leaving the header, schema and
            // a large intact content tree readable.
            let offset = {
                let index = Index::open(path).unwrap();
                let conn = index.conn();
                conn.execute_batch(
                    "WITH RECURSIVE ids(i) AS (
                         VALUES(1) UNION ALL SELECT i + 1 FROM ids WHERE i < 2048
                     ) INSERT INTO content(id,mtime,size,body)
                       SELECT i,1,3072,zeroblob(3072) FROM ids;",
                )
                .unwrap();
                conn.query_row(
                    "SELECT (rootpage - 1) * page_size FROM sqlite_schema, pragma_page_size
                     WHERE name = 'files'",
                    [],
                    |row| row.get::<_, u64>(0),
                )
                .unwrap()
            };
            assert!(offset > 0);
            let mut file = fs::OpenOptions::new().write(true).open(path).unwrap();
            file.seek(SeekFrom::Start(offset)).unwrap();
            file.write_all(&[0xff]).unwrap();
        }
        Damage::Wal | Damage::FutureWal => {
            drop(Index::open(path).unwrap());
            let conn = Connection::open(path).unwrap();
            conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
                .unwrap();
            // Only the uncheckpointed commit violates the constraint.
            conn.execute_batch(
                "PRAGMA wal_autocheckpoint=0;
                 PRAGMA ignore_check_constraints=ON;
                 BEGIN;
                 CREATE TABLE broken(data BLOB CHECK(length(data) < 10));
                 INSERT INTO broken VALUES(zeroblob(4194304));
                 COMMIT;",
            )
            .unwrap();
            if matches!(case, Damage::FutureWal) {
                conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
                    .unwrap();
            }
        }
    }
}

fn recover(path: &Path, case: Damage) -> (Duration, Duration) {
    let original = fs::read(path).unwrap();
    let wal = matches!(case, Damage::Wal | Damage::FutureWal)
        .then(|| fs::read(path.with_extension("db-wal")).unwrap());
    let expected = if matches!(case, Damage::FutureWal) {
        // The same CHECK violation must not mask a newer schema version.
        assert!(Index::open(path).is_err());
        RecoveryReason::VersionMismatch
    } else {
        RecoveryReason::Corrupt
    };

    let start = Instant::now();
    let (index, recovery) = Index::open_or_recover(path).unwrap();
    let elapsed = start.elapsed();

    let recovery = recovery.unwrap();
    assert_eq!(recovery.reason, expected);
    assert!(recovery.backup_created);
    let backup = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .contains(".damaged-")
                && p.extension().is_some_and(|ext| ext == "db")
        })
        .unwrap();
    assert!(fs::read(&backup).unwrap() == original, "main file changed");
    if let Some(wal) = wal {
        assert!(!wal.is_empty());
        assert!(
            fs::read(backup.with_extension("db-wal")).unwrap() == wal,
            "WAL changed"
        );
        assert!(backup.with_extension("db-shm").is_file());
    }
    assert!(index.ocr_enabled());
    assert_eq!(index.meta("cjk_v1").unwrap().as_deref(), Some("1"));
    assert_eq!(index.file_count().unwrap(), 0);
    assert!(!index.has_completed_scan().unwrap());
    assert!(index.check_integrity().unwrap());
    {
        let conn = index.conn();
        let pragma = |name| {
            conn.pragma_query_value(None, name, |r| r.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(pragma("user_version"), SCHEMA_VERSION);
        assert_eq!(pragma("synchronous"), 1); // NORMAL
        assert_eq!(pragma("foreign_keys"), 1);
        let mode: String = conn
            .pragma_query_value(None, "journal_mode", |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
    }
    // Account for the first real WAL write separately. The schema may
    // already be present in the main file after recovery.
    let file = NewFile {
        path: "/synthetic/recovered.txt".into(),
        name: "recovered.txt".into(),
        parent: "/synthetic".into(),
        name_py: String::new(),
        ext: "txt".into(),
        kind: Kind::Document,
        size: 42,
        mtime: 1,
        ctime: 1,
        cloud: false,
    };
    let write_start = Instant::now();
    index.insert_files(&[file]).unwrap();
    let first_write = write_start.elapsed();
    drop(index);
    assert!(
        !path.with_extension("db-wal").exists(),
        "last close must checkpoint"
    );
    let (reopened, recovery) = Index::open_or_recover(path).unwrap();
    assert!(recovery.is_none());
    assert_eq!(reopened.file_count().unwrap(), 1);
    let hits: i64 = reopened
        .conn()
        .query_row(
            "SELECT count(*) FROM files_fts WHERE files_fts MATCH 'recovered'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(hits, 1);
    (elapsed, first_write)
}

#[test]
fn recovery_preserves_damaged_pages_and_uncheckpointed_changes() {
    for case in [Damage::Header, Damage::Tree, Damage::Wal, Damage::FutureWal] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        damage(&path, case);
        recover(&path, case);
    }
}

#[test]
fn recovery_preserves_stale_staging_paths_from_previous_launches() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.db");
    let pid = std::process::id();
    let occupied = path.with_extension(format!("building-{pid}"));
    fs::create_dir(&occupied).unwrap();
    let marker = occupied.join("empty.db");
    fs::write(&marker, b"unrelated file").unwrap();
    let other = path.with_extension(format!("building-{pid}-1"));
    fs::write(&other, b"also unrelated").unwrap();
    damage(&path, Damage::Header);
    recover(&path, Damage::Header);
    assert_eq!(fs::read(marker).unwrap(), b"unrelated file");
    assert_eq!(fs::read(other).unwrap(), b"also unrelated");
}

#[test]
fn failed_unversioned_initialization_rolls_back_and_can_retry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta VALUES('ocr_enabled','0');
             CREATE TRIGGER fail_init BEFORE INSERT ON meta WHEN new.key = 'cjk_v1'
             BEGIN SELECT RAISE(ABORT, 'interrupted initialization'); END;",
        )
        .unwrap();
    }
    let Err(error) = Index::open_or_recover(&path) else {
        panic!("initialization should have failed");
    };
    assert!(format!("{error:#}").contains("interrupted initialization"));
    {
        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 0);
        let tables: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name <> 'meta'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0, "partial schema survived failed initialization");
        conn.execute_batch("DROP TRIGGER fail_init").unwrap();
    }
    let (index, recovery) = Index::open_or_recover(&path).unwrap();
    assert!(recovery.is_none());
    assert!(!index.ocr_enabled());
    assert_eq!(index.meta("cjk_v1").unwrap().as_deref(), Some("1"));
    assert!(index.check_integrity().unwrap());
}

#[test]
#[ignore = "short on-disk recovery benchmark"]
fn recovery_latency() {
    // With a 255-byte component limit the backup and the first staging
    // name fit, but the timestamped retry does not. Exercise the fallback
    // without disabling filesystem operations or timing fixture creation.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let long_name = format!("{}.db", "x".repeat(226));
    for (case, occupied, name) in [
        (Damage::Header, 0, "index.db"),
        (Damage::Tree, 0, "index.db"),
        (Damage::Wal, 0, "index.db"),
        (Damage::FutureWal, 0, "index.db"),
        (Damage::Header, 1, "index.db"),
        (Damage::Header, 2, "index.db"),
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        (Damage::Header, 1, long_name.as_str()),
    ] {
        // Build the large trees once. Each trial gets a pristine copy and
        // times open_or_recover and the first insert independently.
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join(name);
        damage(&source, case);
        let trial = || {
            let dir = tempfile::tempdir().unwrap();
            for entry in fs::read_dir(fixture.path()).unwrap() {
                let entry = entry.unwrap();
                fs::copy(entry.path(), dir.path().join(entry.file_name())).unwrap();
            }
            let path = dir.path().join(name);
            let pid = std::process::id();
            if occupied >= 1 {
                fs::create_dir(path.with_extension(format!("building-{pid}"))).unwrap();
            }
            if occupied >= 2 {
                fs::create_dir(path.with_extension(format!("building-{pid}-1"))).unwrap();
            }
            recover(&path, case)
        };
        trial();
        let mut samples = [Duration::ZERO; 9];
        let mut with_write = [Duration::ZERO; 9];
        for (elapsed, total) in samples.iter_mut().zip(&mut with_write) {
            let (open, write) = trial();
            *elapsed = open;
            *total = open + write;
        }
        samples.sort_unstable();
        with_write.sort_unstable();
        println!(
            "recovery {case:?} occupied={occupied} name_bytes={} n=9 p50_us={} with_first_insert_p50_us={}",
            name.len(),
            samples[4].as_micros(),
            with_write[4].as_micros()
        );
    }
}
