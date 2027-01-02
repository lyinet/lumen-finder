use super::*;
use rusqlite::params;
use std::fs::{self, File, FileTimes};
use std::time::Duration;

const MIB: u64 = 1024 * 1024;

struct Fixture {
    base: PathBuf,
    cfg: Config,
    db: Connection,
}

impl Fixture {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!(
            "storage-analysis-{}-{}",
            std::process::id(),
            UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&base).unwrap();
        let mut cfg = Config::default();
        cfg.roots = vec![base.join("library"), base.join("library-two")];
        cfg.include_external = false;
        cfg.include_icloud = false;
        cfg.include_cloud_storage = false;
        cfg.min_size = 1;
        cfg.excluded_paths = vec![base.join("library/excluded")];
        for root in &cfg.roots {
            fs::create_dir(root).unwrap()
        }
        let db = Connection::open(base.join("index.db")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind INTEGER, size INTEGER, mtime INTEGER, cloud INTEGER);
            CREATE TABLE opens(id INTEGER PRIMARY KEY, count INTEGER, last INTEGER);").unwrap();
        Self { base, cfg, db }
    }

    fn put(&self, rel: &str, size: u64, opened: Option<i64>) {
        let path = self.base.join(rel);
        let kind = Kind::from_ext(path.extension().unwrap().to_str().unwrap()).unwrap();
        self.db
            .execute(
                "INSERT INTO files(path,kind,size,mtime,cloud) VALUES (?1,?2,?3,1,0)",
                params![path.to_str().unwrap(), kind.as_i64(), size],
            )
            .unwrap();
        if let Some(t) = opened {
            self.db
                .execute("INSERT INTO opens VALUES(last_insert_rowid(),1,?1)", [t])
                .unwrap();
        }
    }

    fn report(&self, root: Option<&str>) -> Result<Report, &'static str> {
        analyze(&self.base.join("index.db"), &self.cfg, root, 50)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.base).unwrap()
    }
}

#[test]
fn aggregates_direct_folders_and_kinds_with_exact_scope_boundaries() {
    let mut f = Fixture::new();
    f.put("library/sub/a.pdf", 8, None);
    f.put("library/sub/b.jpg", 6, None);
    f.put("library/other.pdf", 10, None);
    f.put("library-two/other.pdf", 2, None);
    f.put("library/excluded/ignored.pdf", 30, None);
    f.put("elsewhere/file.pdf", 70, None);
    f.put("library/../elsewhere/file.pdf", 70, None);
    f.put("library/cloud.pdf", 90, None);
    f.db.execute("UPDATE files SET cloud=1 WHERE size=90", [])
        .unwrap();
    let r = f.report(None).unwrap();
    assert_eq!((r.files, r.bytes), (4, 26));
    assert_eq!(
        r.folders
            .iter()
            .map(|g| (g.files, g.bytes))
            .collect::<Vec<_>>(),
        [(2, 14), (1, 10), (1, 2)]
    );
    assert!(r.folders[0].key.ends_with("/library/sub"));
    assert_eq!(
        r.kinds
            .iter()
            .map(|g| (g.key.as_str(), g.bytes))
            .collect::<Vec<_>>(),
        [("pdf", 20), ("image", 6)]
    );
    let r = f.report(f.cfg.roots[0].to_str()).unwrap();
    assert_eq!((r.files, r.bytes), (3, 24));
    assert!(r.oldest.is_empty());
    assert_eq!(f.report(f.base.to_str()).unwrap_err(), "scope");
    f.cfg.scope_needs_review = true;
    assert_eq!(f.report(None).unwrap_err(), "scope");
}

#[test]
fn ranks_access_not_modification_and_resolves_ties_deterministically() {
    let f = Fixture::new();
    f.put("library/z.pdf", 70 * MIB, Some(20));
    f.put("library/a.pdf", 70 * MIB, Some(20));
    f.put("library/b.pdf", 90 * MIB, Some(20));
    f.put("library/c.pdf", 50 * MIB, Some(10));
    f.put("library/small.pdf", 50 * MIB - 1, Some(2));
    f.put("library/unknown.pdf", 100 * MIB, None);
    f.put("library/future.pdf", 80 * MIB, Some(999));
    let roots = &f.cfg.roots;
    let (r, rows) = aggregate(&f.db, roots, &f.cfg.filter_for(roots), None, 50 * MIB).unwrap();
    let r = rank_files(r, rows, 50 * MIB, 100, |p, _| {
        p.ends_with("c.pdf").then_some(30)
    });
    let names = |rows: &[Entry]| {
        rows.iter()
            .map(|r| r.path.rsplit('/').next().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(&r.largest),
        [
            "unknown.pdf",
            "b.pdf",
            "future.pdf",
            "a.pdf",
            "z.pdf",
            "c.pdf",
            "small.pdf"
        ]
    );
    assert_eq!(names(&r.oldest), ["b.pdf", "a.pdf", "z.pdf", "c.pdf"]);
    assert_eq!(r.oldest[3].accessed, Some(30));
    assert_eq!((r.large_files, r.unknown_access), (6, 2));
}

#[test]
fn oldest_considers_files_beyond_largest_page_and_refresh_reads_latest_commit() {
    let f = Fixture::new();
    for i in 0..105 {
        f.put(&format!("library/{i}.pdf"), (60 + i) * MIB, Some(200));
    }
    f.put("library/old.pdf", 50 * MIB, Some(50));
    f.db.execute_batch("BEGIN IMMEDIATE; UPDATE files SET size=1 WHERE size=52428800;")
        .unwrap();
    let before = f.report(None).unwrap();
    assert_eq!((before.largest.len(), before.oldest.len()), (LIMIT, LIMIT));
    assert!(before.oldest[0].path.ends_with("/old.pdf"));
    assert!(before.largest.iter().all(|r| !r.path.ends_with("/old.pdf")));
    f.db.execute_batch("COMMIT").unwrap();
    let after = f.report(None).unwrap();
    assert_eq!(before.bytes - after.bytes, 50 * MIB - 1);
    assert_eq!(after.large_files, 105);
    assert!(after.oldest.iter().all(|r| r.accessed == Some(200)));
}

#[test]
fn reads_only_metadata_and_uses_the_newest_known_access() {
    let f = Fixture::new();
    let t = 1_600_000_000;
    let path = f.base.join("library/sample.pdf");
    let file = File::create_new(&path).unwrap();
    file.set_len(MIB).unwrap();
    file.set_times(FileTimes::new().set_accessed(UNIX_EPOCH + Duration::from_secs(t)))
        .unwrap();
    f.put("library/sample.pdf", MIB, Some(10));
    let report = analyze(&f.base.join("index.db"), &f.cfg, None, 1).unwrap();
    assert_eq!(report.oldest[0].accessed, Some(t as i64));
    assert_eq!(access_time(&path, MIB), Some(t as i64));
    assert_eq!(access_time(&path, MIB + 1), None);
    assert_eq!(
        analyze(&f.base.join("index.db"), &f.cfg, None, 0).unwrap_err(),
        "scope"
    );
}
