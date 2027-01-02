//! One-way sync. Only the native, single-use revision authorizes writes.
//! Old versions and undone copies live outside both reviewed trees.
use super::tree::{private_dir, roots, Tree};
use super::{
    exclusive, file_identity, identity, issue, occupied, relocate, verified_input, write_checked,
    Batch, Identity, Issue, Row, Transfers,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Preview { source: PathBuf, target: PathBuf },
    Commit { revision: u64 },
}

#[derive(Default)]
pub struct Planner {
    revision: u64,
    pending: Option<(Tree, Tree, Plan)>,
}

#[derive(Serialize)]
pub struct Plan {
    revision: u64,
    source: PathBuf,
    target: PathBuf,
    rows: Vec<Entry>,
}

#[derive(Serialize)]
struct Entry {
    relative: PathBuf,
    kind: Issue,
    source: Option<Stamp>,
    target: Option<Stamp>,
}

#[derive(Serialize)]
struct Stamp {
    size: u64,
    mtime: i64,
    nanos: i64,
    #[serde(skip)]
    id: Identity,
}

impl From<Identity> for Stamp {
    fn from(id: Identity) -> Self {
        Self {
            size: id.2,
            mtime: id.3,
            nanos: id.4,
            id,
        }
    }
}

impl Planner {
    pub fn preview(&mut self, source: PathBuf, target: PathBuf) -> Result<&Plan, Issue> {
        self.pending = None;
        let (mut src, mut dst) = roots(source, target)?;
        let left = src.scan()?;
        let right = dst.scan()?;
        let paths: BTreeSet<_> = left.keys().chain(right.keys()).collect();
        let mut rows = Vec::with_capacity(paths.len());
        for path in paths {
            let kind = match (left.get(path), right.get(path)) {
                (Some(Some(a)), Some(Some(b))) => match (a.3, a.4).cmp(&(b.3, b.4)) {
                    std::cmp::Ordering::Greater => "newer",
                    std::cmp::Ordering::Less => "targetNewer",
                    std::cmp::Ordering::Equal if a.2 == b.2 => "same",
                    _ => "conflict",
                },
                (Some(Some(_)), None)
                    if !dst.dirs.contains_key(path)
                        && !path.ancestors().any(|p| right.contains_key(p)) =>
                {
                    "sourceOnly"
                }
                (None, Some(Some(_))) if !src.dirs.contains_key(path) => "targetOnly",
                _ => "conflict",
            };
            rows.push(Entry {
                relative: path.clone(),
                kind,
                source: left.get(path).copied().flatten().map(Stamp::from),
                target: right.get(path).copied().flatten().map(Stamp::from),
            });
        }
        self.revision += 1;
        let plan = Plan {
            revision: self.revision,
            source: src.root.clone(),
            target: dst.root.clone(),
            rows,
        };
        Ok(&self.pending.insert((src, dst, plan)).2)
    }

    pub fn commit<'a, R>(
        &mut self,
        revision: u64,
        log: &'a mut Transfers<R>,
    ) -> Result<(&'a mut Batch<R>, Vec<PathBuf>), Issue> {
        if !self.pending.as_ref().is_some_and(|(_, _, p)| {
            p.revision == revision
                && p.rows
                    .iter()
                    .any(|r| matches!(r.kind, "sourceOnly" | "newer"))
        }) {
            return Err("stale");
        }
        let (source, mut target, plan) = self.pending.take().unwrap();
        source.check(Path::new(""))?;
        target.check(Path::new(""))?;
        let mut vault = private_dir(target.root.parent().ok_or("invalidFolder")?, ".lumen-sync-")?;
        let mut rows = vec![];
        let mut changed = vec![];
        let mut originals = HashMap::new();
        for entry in plan.rows {
            let rel = entry.relative;
            let from = source.root.join(&rel);
            let to = target.root.join(&rel);
            let mut row = Row {
                from,
                to,
                status: entry.kind,
                undoable: false,
                id: 0,
                source: entry.target.map(|m| m.id),
                parent: None,
                destination: None,
                written: None,
            };
            if matches!(entry.kind, "sourceOnly" | "newer") {
                let expected = entry.source.unwrap().id;
                let result = publish(
                    &source,
                    &mut target,
                    &mut vault,
                    &rel,
                    expected,
                    row.source,
                    &mut originals,
                );
                match result {
                    Ok(written) => {
                        row.written = Some(written);
                        row.undoable = true;
                        row.status = "done";
                        changed.push(row.to.clone());
                    }
                    Err(reason) => {
                        row.status = reason;
                        if originals.contains_key(&rel) {
                            changed.push(row.to.clone());
                        }
                    }
                }
            }
            rows.push(row);
        }
        let batch = log.record("sync", plan.target, rows);
        batch.sync = Some(Recovery {
            vault,
            target,
            originals,
        });
        Ok((batch, changed))
    }
}

// Check only as far as the first component missing at preview. A newly
// introduced directory or link must not be traversed, even for metadata.
fn check_destination(target: &Tree, rel: &Path, previous: Option<Identity>) -> Result<(), Issue> {
    let mut next = rel;
    while let Some(parent) = next.parent() {
        if target.dirs.contains_key(parent) {
            target.check(parent)?;
            let path = target.root.join(next);
            return match previous {
                Some(old) if next != rel || identity(&path) != Some(old) => Err("changed"),
                None if occupied(&path)? => Err("conflict"),
                _ => Ok(()),
            };
        }
        next = parent;
    }
    Err("folderChanged")
}

fn publish(
    source: &Tree,
    target: &mut Tree,
    vault: &mut Tree,
    rel: &Path,
    expected: Identity,
    previous: Option<Identity>,
    originals: &mut HashMap<PathBuf, Identity>,
) -> Result<Identity, Issue> {
    let parent = rel.parent().unwrap();
    let from = source.root.join(rel);
    let to = target.root.join(rel);
    source.check(parent)?;
    // Skip known conflicts before staging bytes. Recheck at publication
    // because the destination can change during a long copy.
    check_destination(target, rel, previous)?;
    let (input, meta) = verified_input(&from, expected)?;
    let stage = Path::new("copies").join(rel);
    vault.ensure(stage.parent().unwrap())?;
    let stage = vault.root.join(stage);
    let output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(meta.mode() & 0o777)
        .open(&stage)
        .map_err(issue)?;
    let written =
        file_identity(&write_checked(&from, expected, input, &output, true)?).ok_or("changed")?;
    source.check(parent)?;
    target.ensure(parent)?;
    let saved = Path::new("originals").join(rel);
    if let Some(old) = previous {
        vault.ensure(saved.parent().unwrap())?;
        let backup = relocate(&to, &vault.root.join(&saved), old)?;
        originals.insert(rel.to_owned(), backup);
    } else if occupied(&to)? {
        return Err("conflict");
    }
    let result = relocate(&stage, &to, written);
    if result.is_err() {
        if let Some(&old) = originals.get(rel) {
            if relocate(&vault.root.join(saved), &to, old).is_ok() {
                originals.remove(rel);
            } else {
                return Err("retained");
            }
        }
    }
    result
}

pub(super) struct Recovery {
    pub(super) vault: Tree,
    target: Tree,
    originals: HashMap<PathBuf, Identity>,
}

impl Recovery {
    pub(super) fn undo(
        &mut self,
        rows: &mut [Row],
        changed: &mut Vec<PathBuf>,
        restored: &mut HashMap<PathBuf, (Identity, Identity)>,
    ) -> Result<(), Issue> {
        self.target.check(Path::new(""))?;
        self.vault.check(Path::new(""))?;
        for row in rows.iter_mut().filter(|r| r.undoable) {
            let rel = row.to.strip_prefix(&self.target.root).unwrap();
            let result = (|| {
                self.target.check(rel.parent().unwrap())?;
                let copy = Path::new("copies").join(rel);
                self.vault.check(copy.parent().unwrap())?;
                let copy = self.vault.root.join(copy);
                let saved = Path::new("originals").join(rel);
                let backup = self.vault.root.join(&saved);
                let old = self.originals.get(rel).copied();
                if old.is_some() {
                    self.vault.check(saved.parent().unwrap())?;
                    if identity(&backup) != old {
                        return Err("changed");
                    }
                }
                let moved = relocate(&row.to, &copy, row.written.unwrap())?;
                changed.push(row.to.clone());
                if let Some(old) = old {
                    match relocate(&backup, &row.to, old) {
                        Ok(now) => {
                            restored.insert(row.to.clone(), (row.source.unwrap(), now));
                        }
                        Err(e) => {
                            row.written = relocate(&copy, &row.to, moved).ok();
                            row.undoable = row.written.is_some();
                            return Err(if row.undoable { e } else { "retained" });
                        }
                    }
                }
                row.undoable = false;
                Ok(())
            })();
            row.status = result.err().unwrap_or("restored");
        }
        // Only move our own now-empty directories. Never take user additions.
        for (i, rel) in self.target.created.iter().enumerate().rev() {
            let dir = self.target.root.join(rel);
            if self.target.check(rel).is_ok()
                && fs::read_dir(&dir).is_ok_and(|mut iter| iter.next().is_none())
            {
                let _ = exclusive(&dir, &self.vault.root.join(format!("empty-{i}")));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
