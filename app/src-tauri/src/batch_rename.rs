//! Keep reviewed paths and undo identities in the native process. Only a
//! revision crosses the bridge on apply/undo. Never overwrite a destination.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::CString;
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub struct Proposal {
    id: i64,
    path: String,
    name: String,
}

#[derive(Default)]
pub struct Review {
    revision: u64,
    pending: Option<Batch>,
    undo: Option<Batch>,
}

struct Batch {
    revision: u64,
    rows: Vec<Row>,
}

struct Row {
    from: PathBuf,
    to: PathBuf,
    identity: Option<Identity>,
    status: &'static str,
}

#[derive(Serialize)]
pub struct Report {
    revision: u64,
    statuses: Vec<&'static str>,
    undoable: bool,
    pub delayed: bool,
    #[serde(rename = "listsFailed")]
    pub lists_failed: bool,
}

type Identity = (u64, u64, u64, i64, i64, i64, i64);

fn identity(path: &Path) -> Option<Identity> {
    let m = path.symlink_metadata().ok()?;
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

fn valid(name: &str) -> bool {
    !matches!(name.trim(), "" | "." | "..")
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c))
}

fn exclusive(from: &Path, to: &Path) -> io::Result<()> {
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

impl Review {
    pub fn preview(
        &mut self,
        items: Vec<Proposal>,
        indexed: impl Fn(i64, &str) -> bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
    ) -> Report {
        self.revision += 1;
        let mut targets = HashMap::new();
        let mut rows = Vec::with_capacity(items.len());
        for Proposal { id, path, name } in items {
            let from = PathBuf::from(&path);
            let mut row = Row {
                from,
                to: PathBuf::new(),
                identity: None,
                status: "invalid",
            };
            if valid(&name) && lumen_core::config::valid_file_path(&path) {
                row.to = row.from.with_file_name(&name);
                row.status = if row.from == row.to {
                    "same"
                } else if !indexed(id, &path) {
                    "missing"
                } else if conflicts(&row.from, &row.to)
                    || !row
                        .to
                        .symlink_metadata()
                        .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
                {
                    "conflict"
                } else if let Some(key) = identity(&row.from) {
                    row.identity = Some(key);
                    *targets.entry(target_key(&row.to)).or_insert(0) += 1;
                    "ready"
                } else {
                    "missing"
                };
            }
            rows.push(row);
        }
        for row in &mut rows {
            if row.status == "ready" && targets[&target_key(&row.to)] > 1 {
                row.status = "conflict";
            }
        }
        let revision = self.revision;
        let statuses = rows.iter().map(|r| r.status).collect();
        self.pending = Some(Batch { revision, rows });
        Report {
            revision,
            statuses,
            undoable: false,
            delayed: false,
            lists_failed: false,
        }
    }

    pub fn commit(
        &mut self,
        revision: u64,
        undo: bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
    ) -> Result<(Report, Vec<PathBuf>), String> {
        let slot = if undo {
            &mut self.undo
        } else {
            &mut self.pending
        };
        if slot.as_ref().map(|b| b.revision) != Some(revision) {
            return Err("stale_rename".into());
        }
        let mut batch = slot.take().unwrap();
        let mut changed = Vec::new();
        let mut statuses = Vec::with_capacity(batch.rows.len());
        for row in &mut batch.rows {
            if row.status != (if undo { "done" } else { "ready" }) {
                statuses.push(row.status);
                continue;
            }
            let (from, to) = if undo {
                (&row.to, &row.from)
            } else {
                (&row.from, &row.to)
            };
            let outcome = if row.identity.is_none() || identity(from) != row.identity {
                "missing"
            } else if conflicts(from, to) {
                "conflict"
            } else {
                match exclusive(from, to) {
                    Ok(()) => {
                        changed.extend([from.clone(), to.clone()]);
                        if undo {
                            "restored"
                        } else {
                            let new = identity(to);
                            row.identity = new.filter(|n| {
                                row.identity.is_some_and(|old| (n.0, n.1) == (old.0, old.1))
                            });
                            "done"
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => "conflict",
                    Err(_) => "failed",
                }
            };
            statuses.push(outcome);
            // Retry only the previously successful moves that still need restoring.
            if !undo || outcome == "restored" {
                row.status = outcome;
            }
        }
        let undoable = batch.rows.iter().any(|r| r.status == "done");
        if undoable {
            self.undo = Some(batch);
        }
        Ok((
            Report {
                revision,
                statuses,
                undoable,
                delayed: false,
                lists_failed: false,
            },
            changed,
        ))
    }
}

fn target_key(path: &Path) -> String {
    lumen_core::nfc(&path.to_string_lossy()).to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviewed_moves_skip_collisions_and_undo_only_successes() {
        let nonce = std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let root =
            std::env::temp_dir().join(format!("lumen-rename-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = |name: &str| root.join(name);
        for name in ["a", "b", "c", "d", "e", "f", "g", "h", "i"] {
            fs::write(path(name), name).unwrap();
            fs::File::open(path(name)).unwrap().sync_all().unwrap();
        }
        let input = |old, new: &str| Proposal {
            id: 1,
            path: path(old).to_str().unwrap().into(),
            name: new.into(),
        };
        let mut review = Review::default();
        let preview = review.preview(
            vec![
                input("a", "out"),
                input("b", "taken"),
                input("c", "e"),
                input("d", "../bad"),
                input("e", "é"),
                input("f", "e\u{301}"),
                input("g", "stale"),
                input("h", "ok"),
                input("i", "i"),
            ],
            |_, _| true,
            |_, _| false,
        );
        assert_eq!(
            preview.statuses,
            [
                "ready", "ready", "conflict", "invalid", "conflict", "conflict", "ready", "ready",
                "same"
            ]
        );
        assert!(review
            .commit(preview.revision + 1, false, |_, _| false)
            .is_err());
        fs::write(path("taken"), "keep").unwrap();
        fs::write(path("g"), "changed").unwrap();
        let (result, changes) = review
            .commit(preview.revision, false, |_, _| false)
            .unwrap();
        assert_eq!(changes.len(), 4);
        assert_eq!(
            result.statuses,
            [
                "done", "conflict", "conflict", "invalid", "conflict", "conflict", "missing",
                "done", "same"
            ]
        );
        assert_eq!(fs::read_to_string(path("taken")).unwrap(), "keep");
        assert_eq!(fs::read_to_string(path("out")).unwrap(), "a");
        assert!(review
            .commit(preview.revision, false, |_, _| false)
            .is_err());
        fs::write(path("a"), "occupied").unwrap();
        let (partial, _) = review.commit(preview.revision, true, |_, _| false).unwrap();
        assert!(partial.undoable);
        assert_eq!(partial.statuses[0], "conflict");
        assert_eq!(fs::read_to_string(path("a")).unwrap(), "occupied");
        assert_eq!(fs::read_to_string(path("h")).unwrap(), "h");
        fs::remove_file(path("a")).unwrap();
        let (restored, changes) = review.commit(preview.revision, true, |_, _| false).unwrap();
        assert!(!restored.undoable);
        assert_eq!(changes.len(), 2);
        assert_eq!(fs::read_to_string(path("a")).unwrap(), "a");
        assert!(review.commit(preview.revision, true, |_, _| false).is_err());
        for name in [
            "",
            " ",
            ".",
            "..",
            "w:y",
            "x/y",
            "\n",
            "a\\b",
            "a?",
            &"x".repeat(256),
        ] {
            assert!(!valid(name));
        }
        fs::remove_dir_all(root).unwrap();
    }
}
