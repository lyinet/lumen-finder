use super::*;
use rusqlite::params;
use std::fs;
use std::path::PathBuf;

const MIB: u64 = 1 << 20;

struct Fixture {
    root: PathBuf,
    conn: Connection,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "lumen-large-{}-{}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, size INTEGER,
            kind INTEGER, cloud INTEGER DEFAULT 0, stamp BLOB);",
        )
        .unwrap();
        Self { root, conn }
    }

    fn add(&self, name: &str, size: u64, kind: Kind) -> PathBuf {
        let path = self.root.join(name);
        let file = fs::File::create(&path).unwrap();
        file.set_len(size).unwrap();
        file.sync_all().unwrap();
        drop(file);
        let fingerprint = stamp(&path.metadata().unwrap());
        self.conn
            .execute(
                "INSERT INTO files(path, size, kind, stamp) VALUES (?1, ?2, ?3, ?4)",
                params![path.to_str(), size, kind.as_i64(), fingerprint],
            )
            .unwrap();
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn inclusive_threshold_group_totals_and_stable_order() {
    let f = Fixture::new();
    f.add("small.pdf", MIB - 1, Kind::Pdf);
    f.add("b.mp4", MIB, Kind::Video);
    f.add("a.mp4", MIB, Kind::Video);
    f.add("c.mp4", 2 * MIB, Kind::Video);
    f.add("doc.pdf", 3 * MIB, Kind::Pdf);
    let mut review = LargeReview::default();
    let scan = review.replace(candidates(&f.conn, 1).unwrap());
    assert_eq!(scan.groups.len(), 2);
    let video = &scan.groups[0];
    assert_eq!((video.kind, video.bytes), (Kind::Video, 4 * MIB));
    assert_eq!(scan.groups[1].bytes, 3 * MIB);
    let names: Vec<_> = video
        .files
        .iter()
        .map(|file| file.path.rsplit('/').next().unwrap())
        .collect();
    assert_eq!(names, ["c.mp4", "a.mp4", "b.mp4"]);
    assert!(candidates(&f.conn, u32::MAX).unwrap().is_empty());
    let json = serde_json::to_string(scan).unwrap();
    assert!(!json.contains("\"stamp\"") && !json.contains("\"id\""));
}

#[test]
fn refuses_missing_stale_cloud_unstamped_trash_and_links() {
    let f = Fixture::new();
    f.add("remote.pdf", MIB, Kind::Pdf);
    f.add("pending.pdf", MIB, Kind::Pdf);
    f.conn
        .execute_batch(
            "UPDATE files SET cloud = 1 WHERE id = 1; UPDATE files SET stamp = NULL WHERE id = 2;",
        )
        .unwrap();
    assert!(candidates(&f.conn, 1).unwrap().is_empty());
    fs::remove_file(f.add("missing.pdf", MIB, Kind::Pdf)).unwrap();
    fs::write(f.add("changed.pdf", MIB, Kind::Pdf), b"edited").unwrap();
    fs::create_dir(f.root.join(".Trash")).unwrap();
    f.add(".Trash/doc.pdf", MIB, Kind::Pdf);
    #[cfg(unix)]
    {
        let path = f.add("linked.pdf", MIB, Kind::Pdf);
        fs::hard_link(&path, f.root.join("other.pdf")).unwrap();
        f.conn
            .execute(
                "UPDATE files SET stamp = ?1 WHERE path = ?2",
                params![stamp(&path.metadata().unwrap()), path.to_str()],
            )
            .unwrap();
        let link = f.add("link.pdf", MIB, Kind::Pdf);
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(path, link).unwrap();
    }
    assert!(LargeReview::default()
        .replace(candidates(&f.conn, 1).unwrap())
        .groups
        .is_empty());
}

#[test]
fn selection_is_exact_and_authorizes_only_one_commit() {
    let f = Fixture::new();
    let original = f.add("one.pdf", MIB, Kind::Pdf);
    f.add("two.zip", 2 * MIB, Kind::Archive);
    let mut review = LargeReview::default();
    let rev = review.replace(candidates(&f.conn, 1).unwrap()).revision;
    for keys in [&[][..], &[1, 1], &[0, 42]] {
        assert_eq!(review.preview(rev, keys).unwrap_err(), "invalidSelection");
    }
    let estimate = review.preview(rev, &[1, 0]).unwrap();
    assert_eq!((estimate.count, estimate.bytes), (2, 3 * MIB));
    let next = review.preview(rev, &[1]).unwrap();
    assert_eq!(next.bytes, MIB);
    assert!(review.take(estimate.ticket).is_err());
    fs::rename(&original, f.root.join("old.pdf")).unwrap();
    fs::File::create(&original).unwrap().set_len(MIB).unwrap();
    let selected = review.take(next.ticket).unwrap();
    assert_eq!(selected.len(), 1);
    assert!(!selected[0].unchanged());
    assert!(review.take(next.ticket).is_err());
    assert!(review.preview(rev, &[0]).is_err());
}

#[test]
fn rescanning_invalidates_old_review_and_confirmation() {
    let f = Fixture::new();
    f.add("one.pdf", MIB, Kind::Pdf);
    let mut review = LargeReview::default();
    let rev = review.replace(candidates(&f.conn, 1).unwrap()).revision;
    let ticket = review.preview(rev, &[0]).unwrap().ticket;
    review.replace(candidates(&f.conn, 2).unwrap());
    assert!(review.take(ticket).is_err());
    assert_eq!(review.preview(rev, &[0]).unwrap_err(), "staleCleanup");
}
