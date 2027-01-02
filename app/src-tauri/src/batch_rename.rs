//! Keep reviewed paths and undo identities in the native process. Only a
//! revision crosses the bridge on apply/undo. Never overwrite a destination.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
mod pattern;
mod spelling;
use crate::file_ops::{exclusive, identity, Identity};
pub use pattern::replace_stems;
use spelling::Outcome;
#[cfg(test)]
use std::fs;
use std::io;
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
    #[serde(skip)]
    pub log_rows: Vec<(PathBuf, PathBuf, &'static str, bool)>,
    revision: u64,
    statuses: Vec<&'static str>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    reasons: HashMap<usize, &'static str>,
    undoable: bool,
    pub delayed: bool,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    parked: HashMap<usize, PathBuf>,
    #[serde(rename = "listsFailed")]
    pub lists_failed: bool,
}

fn valid(name: &str) -> bool {
    !matches!(name.trim(), "" | "." | "..")
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c))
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
        let mut sources = HashMap::new();
        let mut reasons = HashMap::new();
        for item in &items {
            *sources.entry(item.path.clone()).or_insert(0) += 1;
        }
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
                row.status = if sources[&path] > 1 {
                    reasons.insert(rows.len(), "duplicateSource");
                    "conflict"
                } else if row.from == row.to {
                    "same"
                } else if !indexed(id, &path) {
                    "missing"
                } else if let Some(key) = identity(&row.from) {
                    let absent = row
                        .to
                        .symlink_metadata()
                        .is_err_and(|e| e.kind() == io::ErrorKind::NotFound);
                    if !absent && !spelling::alias(&row.from, &row.to, key) {
                        reasons.insert(rows.len(), "occupied");
                        "conflict"
                    } else if conflicts(&row.from, &row.to) {
                        reasons.insert(rows.len(), "listConflict");
                        "conflict"
                    } else {
                        row.identity = Some(key);
                        *targets.entry(target_key(&row.to)).or_insert(0) += 1;
                        "ready"
                    }
                } else {
                    "missing"
                };
            }
            rows.push(row);
        }
        for (index, row) in rows.iter_mut().enumerate() {
            if row.status == "ready" && targets[&target_key(&row.to)] > 1 {
                row.status = "conflict";
                reasons.insert(index, "duplicateTarget");
            }
        }
        let revision = self.revision;
        let statuses = rows.iter().map(|r| r.status).collect();
        self.pending = Some(Batch { revision, rows });
        Report {
            log_rows: Vec::new(),
            revision,
            statuses,
            reasons,
            undoable: false,
            parked: HashMap::new(),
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
        let mut parked = HashMap::new();
        // Renaming one hard link changes ctime for the other names. Only
        // carry forward a fingerprint observed after our own verified move.
        let mut moved: HashMap<Identity, Identity> = HashMap::new();
        for (i, row) in batch.rows.iter_mut().enumerate() {
            if row.status != (if undo { "done" } else { "ready" }) {
                statuses.push(row.status);
                continue;
            }
            let (from, to) = if undo {
                (&row.to, &row.from)
            } else {
                (&row.from, &row.to)
            };
            let reviewed = row.identity;
            let expected = reviewed.map(|key| moved.get(&key).copied().unwrap_or(key));
            let Some(expected) = expected.filter(|key| identity(from) == Some(*key)) else {
                statuses.push("missing");
                if !undo {
                    row.status = "missing";
                }
                continue;
            };
            let mut record = |after: Option<Identity>| {
                if let (Some(before), Some(after)) = (reviewed, after) {
                    moved.insert(before, after);
                }
            };
            let outcome = if conflicts(from, to) {
                "conflict"
            } else {
                match spelling::move_file(from, to, expected) {
                    Outcome::Moved => {
                        changed.extend([from.clone(), to.clone()]);
                        record(spelling::after_move(to, expected));
                        if undo {
                            "restored"
                        } else {
                            "done"
                        }
                    }
                    Outcome::Blocked(code) => code,
                    Outcome::RolledBack(code, key) => {
                        record(key);
                        code
                    }
                    Outcome::Parked(path) => {
                        changed.extend([from.clone(), path.clone()]);
                        record(spelling::after_move(&path, expected));
                        row.to = path.clone();
                        parked.insert(i, path);
                        row.status = "done";
                        statuses.push("temporary");
                        continue;
                    }
                }
            };
            statuses.push(outcome);
            // Retry only the previously successful moves that still need restoring.
            if !undo || outcome == "restored" {
                row.status = outcome;
            }
        }
        let undoable = batch.rows.iter().any(|r| r.status == "done");
        // The reported status can be a retryable conflict. The verifier's
        // retained status determines whether another undo is permitted.
        let log_rows = batch
            .rows
            .iter()
            .zip(&statuses)
            .map(|(row, &status)| {
                (
                    row.from.clone(),
                    row.to.clone(),
                    status,
                    row.status == "done",
                )
            })
            .collect();
        if undoable {
            // A previously blocked undo may share its inode with a row
            // restored later in this pass. Keep the final verified ctime.
            for row in &mut batch.rows {
                if row.status == "done" {
                    if let Some(next) = row.identity.and_then(|key| moved.get(&key)) {
                        row.identity = Some(*next);
                    }
                }
            }
            self.undo = Some(batch);
        }
        Ok((
            Report {
                log_rows,
                revision,
                statuses,
                reasons: HashMap::new(),
                undoable,
                parked,
                delayed: false,
                lists_failed: false,
            },
            changed,
        ))
    }
}

pub(crate) fn target_key(path: &Path) -> String {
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
        let conflicts = review.preview(
            vec![
                input("a", "same"),
                input("b", "SAME"),
                input("c", "d"),
                input("e", "pinned"),
                input("f", "other"),
                input("f", "another"),
            ],
            |_, _| true,
            |_, to| to == path("pinned"),
        );
        assert_eq!(conflicts.statuses, ["conflict"; 6]);
        assert_eq!(conflicts.reasons[&0], "duplicateTarget");
        assert_eq!(conflicts.reasons[&1], "duplicateTarget");
        assert_eq!(conflicts.reasons[&2], "occupied");
        assert_eq!(conflicts.reasons[&3], "listConflict");
        assert_eq!(conflicts.reasons[&4], "duplicateSource");
        assert_eq!(conflicts.reasons[&5], "duplicateSource");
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
        let mut log = crate::file_ops::transfer::Transfers::<()>::default();
        let batch = log
            .record_rename(preview.revision, false, result.log_rows)
            .unwrap();
        assert_eq!(batch.rows[0].from, path("a"));
        assert_eq!(batch.rows[0].to, path("out"));
        assert_eq!(batch.rows.iter().filter(|r| r.undoable).count(), 2);
        let ticket = batch.revision;
        assert!(log
            .commit(ticket, true, |_, _| true, |_, _| false, |_| panic!())
            .is_err());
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
        let batch = log
            .record_rename(preview.revision, true, partial.log_rows)
            .unwrap();
        assert_eq!(batch.revision, ticket);
        assert_eq!(batch.rows[0].status, "conflict");
        assert!(batch.rows[0].undoable);
        assert!(!batch.rows[7].undoable);
        assert_eq!(partial.statuses[0], "conflict");
        assert_eq!(fs::read_to_string(path("a")).unwrap(), "occupied");
        assert_eq!(fs::read_to_string(path("h")).unwrap(), "h");
        fs::remove_file(path("a")).unwrap();
        let (restored, changes) = review.commit(preview.revision, true, |_, _| false).unwrap();
        assert!(!restored.undoable);
        let batch = log
            .record_rename(preview.revision, true, restored.log_rows)
            .unwrap();
        assert!(batch.rows.iter().all(|r| !r.undoable));
        assert_eq!(log.history.len(), 1);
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
